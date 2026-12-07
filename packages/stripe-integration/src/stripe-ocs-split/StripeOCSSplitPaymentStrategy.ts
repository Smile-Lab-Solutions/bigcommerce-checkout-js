/* eslint-disable @typescript-eslint/naming-convention */
import {
    type OrderRequestBody,
    type PaymentInitializeOptions,
    type PaymentMethod,
    type PaymentRequestOptions,
} from '@bigcommerce/checkout-sdk';

import {
    BLOCKED_CARD_BRANDS,
    getExcludedPaymentMethodTypesForRow,
    getRowGroup,
    isWalletRow,
    SplitRow,
    STRIPE_OCS_GATEWAY,
    STRIPE_OCS_METHOD_ID,
    toMinorUnits,
} from '@bigcommerce/checkout/stripe-utils';

import {
    createNotInitializedError,
    createOrderFinalizationNotRequiredError,
    createSplitPaymentError,
} from './splitErrors';
import {
    type AdditionalActionRequestError,
    type SplitInitializationData,
    type SplitPaymentIntegrationService,
    type SplitPaymentPayload,
    type SplitStripeClient,
    type SplitStripeElement,
    type SplitStripeElements,
    type SplitStripeWindow,
    type StripeConstructor,
    type StripeOCSSplitInitializeOptions,
    type StripeSplitEvent,
    type StripeSplitResult,
    type WithStripeOCSSplitInitializeOptions,
} from './stripeSplitTypes';

const STRIPE_JS_CLOVER_URL = 'https://js.stripe.com/clover/stripe.js';
const PI_SUCCEEDED = 'succeeded';
const CARD_ERROR_BRAND =
    'We do not accept this type of card. Please use Visa, Mastercard or American Express.';
const CARD_ERROR_INCOMPLETE = 'Please enter your full card details.';
const WALLET_SUBMIT_GUARD_MS = 4000;
const CARD_STYLE = {
    base: {
        fontSize: '16px',
        color: '#14181E',
        fontFamily: 'inherit',
        '::placeholder': { color: '#6B7280' },
    },
    invalid: { color: '#B42318' },
};

export function loadStripeJs(win: SplitStripeWindow = window): Promise<StripeConstructor> {
    if (win.Stripe) {
        return Promise.resolve(win.Stripe);
    }

    return new Promise((resolve, reject) => {
        const script = win.document.createElement('script');

        script.src = STRIPE_JS_CLOVER_URL;
        script.async = true;
        script.onload = () =>
            win.Stripe ? resolve(win.Stripe) : reject(new Error('Stripe.js did not load.'));
        script.onerror = () => reject(new Error('Stripe.js did not load.'));
        win.document.head.appendChild(script);
    });
}

function readInitializationData(method: PaymentMethod): SplitInitializationData {
    const data: unknown = method.initializationData;

    if (!data || typeof data !== 'object') {
        return {};
    }

    const pick = (key: string): unknown => (key in data ? Reflect.get(data, key) : undefined);
    const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);

    return {
        stripePublishableKey: asString(pick('stripePublishableKey')),
        stripeConnectedAccount: asString(pick('stripeConnectedAccount')),
        captureMethod: asString(pick('captureMethod')),
        sendSecondPaymentRequestOnStripeError:
            pick('sendSecondPaymentRequestOnStripeError') === true,
        asyncPaymentValidation: pick('asyncPaymentValidation') === true,
    };
}

function isAdditionalActionError(error: unknown): error is AdditionalActionRequestError {
    if (!error || typeof error !== 'object' || !('body' in error)) {
        return false;
    }

    const body: unknown = Reflect.get(error, 'body');

    if (!body || typeof body !== 'object' || !('errors' in body)) {
        return false;
    }

    const errors: unknown = Reflect.get(body, 'errors');

    return (
        Array.isArray(errors) &&
        errors.some(
            (item: unknown) =>
                !!item &&
                typeof item === 'object' &&
                Reflect.get(item, 'code') === 'additional_action_required',
        )
    );
}

const CSS_COLOUR = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([^)]*\))$/i;

// INFO: theme computed styles can leak a box-shadow into colour variables, which Stripe rejects with a console warning.
export function sanitiseAppearance<T>(appearance: T): T {
    if (!appearance || typeof appearance !== 'object') {
        return appearance;
    }

    const variables: unknown = Reflect.get(appearance, 'variables');

    if (!variables || typeof variables !== 'object') {
        return appearance;
    }

    const cleaned: Record<string, unknown> = {};

    Object.entries(variables).forEach(([key, value]) => {
        if (
            key.startsWith('color') &&
            typeof value === 'string' &&
            !CSS_COLOUR.test(value.trim())
        ) {
            return;
        }

        cleaned[key] = value;
    });

    return { ...appearance, variables: cleaned };
}

/**
 * Payment strategy for BigCommerce's `stripeocs` gateway for the UK split checkout.
 *
 * Server side nothing changes: BigCommerce still creates and owns the PaymentIntent, and the order
 * flow (submitOrder, submitPayment, `additional_action_required`, Stripe confirmation, a second
 * submitPayment) is the one the SDK's own Stripe OCS strategy uses. The difference is client side.
 * Instead of one Stripe Payment Element, the page has instasmile-styled rows and this strategy
 * mounts only what the picked row needs:
 *  - Card: Stripe's separate card number, expiry and security code elements (no cycling brand icon).
 *  - Apple Pay and Google Pay: an Express Checkout Element for that one wallet, shown only when
 *    the device supports it. Its button runs BigCommerce's normal place order flow.
 *  - Klarna and Clearpay: a Payment Element limited to that one method (deferred-intent mode).
 */
export class StripeOCSSplitPaymentStrategy {
    private stripeClient?: SplitStripeClient;
    private split?: StripeOCSSplitInitializeOptions;
    private cardNumber?: SplitStripeElement;
    private cardExpiry?: SplitStripeElement;
    private cardCvc?: SplitStripeElement;
    private cardState = { number: false, expiry: false, cvc: false, brandBlocked: false };
    private rowGroups: Partial<Record<SplitRow, SplitStripeElements>> = {};
    private rowElements: Partial<Record<SplitRow, SplitStripeElement>> = {};
    private activeRow: SplitRow = SplitRow.Card;
    private mountedRow?: SplitRow;
    private pendingWallet?: StripeSplitEvent;
    private walletRunning = false;
    private amount = 0;
    private currencyCode = 'GBP';
    private captureMethod: 'automatic' | 'manual' = 'automatic';

    constructor(
        private paymentIntegrationService: SplitPaymentIntegrationService,
        private win: SplitStripeWindow = window,
    ) {}

    async initialize(
        options: PaymentInitializeOptions & WithStripeOCSSplitInitializeOptions,
    ): Promise<void> {
        const { stripeocssplit: split, methodId, gatewayId } = options;

        if (!split) {
            throw createNotInitializedError();
        }

        if (!gatewayId || !methodId) {
            throw createSplitPaymentError('Missing gatewayId or methodId.', 'invalid_argument');
        }

        try {
            await this.prepare(split, gatewayId, methodId);
        } catch (error) {
            if (error instanceof Error) {
                split.onError?.(error);
            }
        }
    }

    async execute(orderRequest: OrderRequestBody, options?: PaymentRequestOptions): Promise<void> {
        try {
            await this.run(orderRequest, options);
        } catch (error) {
            this.failPendingWallet();

            throw error;
        }
    }

    finalize(): Promise<void> {
        return Promise.reject(createOrderFinalizationNotRequiredError());
    }

    deinitialize(): Promise<void> {
        this.unmountActive();
        this.pendingWallet = undefined;
        this.rowGroups = {};
        this.rowElements = {};
        this.activeRow = SplitRow.Card;
        this.split = undefined;

        return Promise.resolve();
    }

    /** The Stripe payment method type in use (card, apple_pay, klarna and so on). */
    getSelectedSubMethodId(): string | undefined {
        return this.activeRow;
    }

    /** Mounts the Stripe element for the picked row and unmounts the previous one. */
    selectRow(row: SplitRow): void {
        const { split } = this;

        if (!split || !this.stripeClient) {
            return;
        }

        if (this.mountedRow === row) {
            return;
        }

        this.unmountActive();
        this.activeRow = row;
        this.mountedRow = row;
        split.setSubmitHidden?.(isWalletRow(row));

        try {
            this.mountRow(row, split);
        } catch (error) {
            this.mountedRow = undefined;
            split.onRowUnavailable?.(row);

            if (error instanceof Error) {
                split.onError?.(error);
            }

            return;
        }

        split.onGroupSelect?.(getRowGroup(row));
    }

    private async run(
        orderRequest: OrderRequestBody,
        options?: PaymentRequestOptions,
    ): Promise<void> {
        const { payment, ...order } = orderRequest;
        const { useStoreCredit } = orderRequest;
        const methodId = payment?.methodId || STRIPE_OCS_METHOD_ID;
        const gatewayId = payment?.gatewayId || STRIPE_OCS_GATEWAY;
        const row = this.activeRow;

        if (!this.stripeClient || !this.split) {
            throw createNotInitializedError();
        }

        const { isStoreCreditApplied } = this.paymentIntegrationService
            .getState()
            .getCheckoutOrThrow();

        if (useStoreCredit !== undefined && useStoreCredit !== isStoreCreditApplied) {
            await this.paymentIntegrationService.applyStoreCredit(useStoreCredit);
        }

        // INFO: keep Stripe's amount in step with the BigCommerce total before validating.
        this.updateAmount(this.getOutstandingAmount());

        // INFO: validate before the order is created, so a bad card never leaves an incomplete order behind.
        if (row === SplitRow.Card) {
            this.assertCardReady();
        } else {
            const elements = this.rowGroups[row];

            if (!elements) {
                throw createNotInitializedError();
            }

            const { error: submitError } = await elements.submit();

            if (submitError) {
                throw createSplitPaymentError(
                    submitError.message || 'Please check your payment details.',
                );
            }
        }

        this.walletRunning = isWalletRow(row);

        // INFO: same as the SDK strategy: this asks BigCommerce to bring its PaymentIntent up to
        // date (amount, payment method type) before the order is submitted.
        await this.paymentIntegrationService.loadPaymentMethod(gatewayId, {
            params: { method: methodId },
        });

        await this.paymentIntegrationService.submitOrder(order, options);

        const { clientToken } = this.paymentIntegrationService
            .getState()
            .getPaymentMethodOrThrow(methodId, gatewayId);

        try {
            await this.paymentIntegrationService.submitPayment(
                this.getPaymentPayload(methodId, clientToken || '', row),
            );
        } catch (error) {
            await this.processAdditionalAction(error, methodId, gatewayId, row);
        }
    }

    private assertCardReady(): void {
        if (this.cardState.brandBlocked) {
            throw createSplitPaymentError(CARD_ERROR_BRAND);
        }

        if (!this.cardState.number || !this.cardState.expiry || !this.cardState.cvc) {
            this.showCardError(CARD_ERROR_INCOMPLETE);

            throw createSplitPaymentError(CARD_ERROR_INCOMPLETE);
        }
    }

    private async prepare(
        split: StripeOCSSplitInitializeOptions,
        gatewayId: string,
        methodId: string,
    ): Promise<void> {
        let paymentMethod = this.paymentIntegrationService
            .getState()
            .getPaymentMethodOrThrow(methodId, gatewayId);

        if (!paymentMethod.clientToken) {
            const loaded = await this.paymentIntegrationService.loadPaymentMethod(gatewayId, {
                params: { method: methodId },
            });

            paymentMethod = loaded.getPaymentMethodOrThrow(methodId, gatewayId);
        }

        const { stripePublishableKey, stripeConnectedAccount, captureMethod } =
            readInitializationData(paymentMethod);

        if (!stripePublishableKey) {
            throw createSplitPaymentError('Stripe is not configured for this store.');
        }

        this.stripeClient = await this.getStripeClient(
            stripePublishableKey,
            stripeConnectedAccount,
        );
        this.split = split;
        this.captureMethod = captureMethod === 'manual' ? 'manual' : 'automatic';
        this.currencyCode = (
            this.paymentIntegrationService.getState().getCart()?.currency.code || 'GBP'
        ).toLowerCase();
        this.amount = this.getOutstandingAmount();

        split.handleRowSelect?.((row: SplitRow) => this.selectRow(row));
        split.handleCollapse?.(() => this.collapse());
        split.handleAmountUpdate?.((amount: number) => this.updateAmount(amount));

        this.probeWallets(split);
        split.togglePreloader?.(false);
        split.onReady?.();
    }

    /** Asks Stripe which wallets this device supports, then discards the probe. */
    private probeWallets(split: StripeOCSSplitInitializeOptions): void {
        const { stripeClient } = this;

        if (!stripeClient || !this.win.document.getElementById(split.walletProbeContainerId)) {
            split.onWalletAvailability?.({ apple_pay: false, google_pay: false });

            return;
        }

        try {
            const elements = stripeClient.elements(this.getDeferredOptions(split));
            const probe = elements.create('expressCheckout', {
                paymentMethods: this.getWalletMethods(undefined, true),
                buttonHeight: 40,
            });
            let answered = false;
            const answer = (apple: boolean, google: boolean) => {
                if (answered) {
                    return;
                }

                answered = true;
                split.onWalletAvailability?.({ apple_pay: apple, google_pay: google });
                probe.unmount();
                probe.destroy();
            };

            probe.on('ready', (event) => {
                const available = event.availablePaymentMethods;

                answer(!!available?.applePay, !!available?.googlePay);
            });
            probe.on('loaderror', () => answer(false, false));
            probe.mount(`#${split.walletProbeContainerId}`);
            // INFO: if Stripe never answers, the wallet rows simply stay hidden.
            this.win.setTimeout(() => answer(false, false), 8000);
        } catch {
            split.onWalletAvailability?.({ apple_pay: false, google_pay: false });
        }
    }

    private getWalletMethods(row: SplitRow | undefined, probe = false) {
        const apple = probe || row === SplitRow.ApplePay ? 'auto' : 'never';
        const google = probe || row === SplitRow.GooglePay ? 'auto' : 'never';

        return {
            applePay: apple,
            googlePay: google,
            link: 'never',
            amazonPay: 'never',
            paypal: 'never',
            klarna: 'never',
        };
    }

    private getDeferredOptions(split: StripeOCSSplitInitializeOptions): Record<string, unknown> {
        return {
            mode: 'payment',
            amount: this.amount,
            currency: this.currencyCode,
            captureMethod: this.captureMethod,
            appearance: sanitiseAppearance(split.appearance),
            fonts: split.fonts,
        };
    }

    private mountRow(row: SplitRow, split: StripeOCSSplitInitializeOptions): void {
        const { stripeClient } = this;

        if (!stripeClient) {
            throw createNotInitializedError();
        }

        if (row === SplitRow.Card) {
            this.mountCard(stripeClient, split);

            return;
        }

        const containerId = split.rowContainerIds[row];

        if (!this.win.document.getElementById(containerId)) {
            throw createSplitPaymentError('The payment option could not be shown.');
        }

        if (isWalletRow(row)) {
            this.mountWallet(stripeClient, split, row, containerId);

            return;
        }

        this.mountPaymentElement(stripeClient, split, row, containerId);
    }

    private mountCard(
        stripeClient: SplitStripeClient,
        split: StripeOCSSplitInitializeOptions,
    ): void {
        const { cardContainerIds: ids } = split;
        const document = this.win.document;

        if (!document.getElementById(ids.number)) {
            throw createSplitPaymentError('The card fields could not be shown.');
        }

        const elements = stripeClient.elements({ fonts: split.fonts });

        this.cardState = { number: false, expiry: false, cvc: false, brandBlocked: false };
        this.showCardError('');

        this.cardNumber = elements.create('cardNumber', {
            showIcon: false,
            disableLink: true,
            placeholder: '1234 1234 1234 1234',
            style: CARD_STYLE,
        });
        this.cardExpiry = elements.create('cardExpiry', {
            placeholder: 'MM / YY',
            style: CARD_STYLE,
        });
        this.cardCvc = elements.create('cardCvc', { placeholder: '3 digits', style: CARD_STYLE });

        const track = (
            element: SplitStripeElement,
            key: 'number' | 'expiry' | 'cvc',
            containerId: string,
        ) => {
            element.on('change', (event) => {
                this.cardState[key] = !!event.complete && !event.error;

                if (key === 'number') {
                    this.cardState.brandBlocked = BLOCKED_CARD_BRANDS.includes(event.brand || '');
                }

                const message = this.cardState.brandBlocked
                    ? CARD_ERROR_BRAND
                    : event.error?.message || '';

                this.showCardError(message);
                document.getElementById(containerId)?.classList.toggle('is-invalid', !!message);
            });
            element.on('focus', () =>
                document.getElementById(containerId)?.classList.add('is-focus'),
            );
            element.on('blur', () =>
                document.getElementById(containerId)?.classList.remove('is-focus'),
            );
        };

        track(this.cardNumber, 'number', ids.number);
        track(this.cardExpiry, 'expiry', ids.expiry);
        track(this.cardCvc, 'cvc', ids.cvc);

        this.cardNumber.on('ready', () => split.render());
        this.cardNumber.mount(`#${ids.number}`);
        this.cardExpiry.mount(`#${ids.expiry}`);
        this.cardCvc.mount(`#${ids.cvc}`);
    }

    private mountWallet(
        stripeClient: SplitStripeClient,
        split: StripeOCSSplitInitializeOptions,
        row: SplitRow,
        containerId: string,
    ): void {
        const elements = stripeClient.elements(this.getDeferredOptions(split));
        const element = elements.create('expressCheckout', {
            paymentMethods: this.getWalletMethods(row),
            buttonHeight: 48,
            buttonType: { applePay: 'plain', googlePay: 'plain' },
            layout: { maxColumns: 1, maxRows: 1, overflow: 'never' },
        });

        element.on('click', (event) => {
            // INFO: the terms box lives in the checkout form. If it is not ticked, show BigCommerce's
            // own validation message and keep the wallet sheet shut.
            const terms = this.win.document.querySelector<HTMLInputElement>('input#terms');

            if (terms && !terms.checked) {
                split.requestSubmit?.();

                return;
            }

            event.resolve?.({});
        });
        element.on('confirm', (event) => {
            this.pendingWallet = event;
            split.requestSubmit?.();
            // INFO: if BigCommerce's form refuses to submit, close the wallet sheet instead of leaving it hanging.
            this.win.setTimeout(() => {
                if (this.pendingWallet === event && !this.walletRunning) {
                    this.failPendingWallet();
                }
            }, WALLET_SUBMIT_GUARD_MS);
        });
        element.on('loaderror', () => split.onRowUnavailable?.(row));

        this.rowGroups[row] = elements;
        this.rowElements[row] = element;
        element.mount(`#${containerId}`);
    }

    private mountPaymentElement(
        stripeClient: SplitStripeClient,
        split: StripeOCSSplitInitializeOptions,
        row: SplitRow,
        containerId: string,
    ): void {
        const state = this.paymentIntegrationService.getState();
        const billingAddress = state.getBillingAddress();
        // INFO: details we already hold are sent at confirmation (getBillingDetails), so Stripe must not ask again.
        // Clearpay fails with "Please provide your full name" if the name field is shown and left empty.
        const fullName =
            `${billingAddress?.firstName || ''} ${billingAddress?.lastName || ''}`.trim();
        const elements = stripeClient.elements({
            ...this.getDeferredOptions(split),
            excludedPaymentMethodTypes: getExcludedPaymentMethodTypesForRow(row),
        });
        const element = elements.create('payment', {
            layout: { type: 'accordion', defaultCollapsed: false, radios: false },
            fields: {
                billingDetails: {
                    name: fullName ? 'never' : 'auto',
                    email: 'never',
                    address: {
                        country: 'never',
                        city: 'never',
                        postalCode: billingAddress?.postalCode ? 'never' : 'auto',
                    },
                },
            },
            wallets: { applePay: 'never', googlePay: 'never', link: 'never' },
            defaultValues: {
                billingDetails: { name: fullName, email: billingAddress?.email || '' },
            },
            terms: { card: 'never' },
        });

        element.on('loaderror', () => split.onRowUnavailable?.(row));
        element.on('ready', () => split.render());

        this.rowGroups[row] = elements;
        this.rowElements[row] = element;
        element.mount(`#${containerId}`);
    }

    private failPendingWallet(): void {
        const event = this.pendingWallet;

        this.pendingWallet = undefined;
        this.walletRunning = false;
        event?.paymentFailed?.({ reason: 'fail' });
    }

    private showCardError(message: string): void {
        const id = this.split?.cardContainerIds.error;
        const node = id ? this.win.document.getElementById(id) : null;

        if (node) {
            node.textContent = message;
            node.hidden = !message;
        }
    }

    private unmountActive(): void {
        [this.cardNumber, this.cardExpiry, this.cardCvc].forEach((element) => {
            element?.unmount();
            element?.destroy();
        });
        this.cardNumber = undefined;
        this.cardExpiry = undefined;
        this.cardCvc = undefined;
        Object.values(this.rowElements).forEach((element) => {
            element.unmount();
            element.destroy();
        });
        this.rowElements = {};
        this.rowGroups = {};
        this.mountedRow = undefined;
    }

    private collapse(): void {
        this.unmountActive();
    }

    private async getStripeClient(
        publishableKey: string,
        connectedAccount?: string,
    ): Promise<SplitStripeClient> {
        if (this.win.sqSplitStripeClient) {
            return this.win.sqSplitStripeClient;
        }

        const createStripe = await loadStripeJs(this.win);
        const locale = this.paymentIntegrationService.getState().getCartLocale?.();
        const client = createStripe(publishableKey, {
            ...(connectedAccount ? { stripeAccount: connectedAccount } : {}),
            ...(locale ? { locale } : {}),
            // INFO: hides Stripe's sandbox "testing assistant" (the black "stripe >" pill). It only
            // ever renders in test mode, so this keeps sandbox checkout looking like live.
            developerTools: { assistant: { enabled: false } },
        });

        // INFO: share the instance so SDK code that asks for `bcStripeClient` reuses it instead of
        // creating a second Stripe instance with the assistant switched on.
        Object.assign(this.win, { sqSplitStripeClient: client, bcStripeClient: client });

        return client;
    }

    private updateAmount(amount: number): void {
        if (!amount || amount === this.amount) {
            return;
        }

        this.amount = amount;
        Object.values(this.rowGroups).forEach((elements) => elements.update({ amount }));
    }

    private getOutstandingAmount(): number {
        const state = this.paymentIntegrationService.getState();
        const { outstandingBalance, grandTotal } = state.getCheckoutOrThrow();
        const decimalPlaces = state.getCart()?.currency.decimalPlaces ?? 2;

        return toMinorUnits(outstandingBalance || grandTotal || 0, decimalPlaces);
    }

    /** BigCommerce expects the Stripe payment method type. Wallet payments are card payments. */
    private getBigCommerceMethodType(row: SplitRow): string {
        return row === SplitRow.Card || isWalletRow(row) ? 'card' : row;
    }

    private getPaymentPayload(
        methodId: string,
        token: string,
        row: SplitRow,
        clientSideError = false,
    ): SplitPaymentPayload {
        const cartId = this.paymentIntegrationService.getState().getCart()?.id || '';

        return {
            methodId,
            paymentData: {
                formattedPayload: {
                    cart_id: cartId,
                    confirm: false,
                    method: this.getBigCommerceMethodType(row),
                    vault_payment_instrument: false,
                    credit_card_token: { token },
                    ...(clientSideError ? { client_side_error: true } : {}),
                },
            },
        };
    }

    private async confirmWithStripe(
        row: SplitRow,
        clientSecret: string,
        redirectUrl?: string,
    ): Promise<StripeSplitResult> {
        const { stripeClient } = this;

        if (!stripeClient) {
            throw createNotInitializedError();
        }

        if (row === SplitRow.Card) {
            return stripeClient.confirmCardPayment(clientSecret, {
                payment_method: {
                    card: this.cardNumber,
                    billing_details: this.getBillingDetails(),
                },
            });
        }

        const elements = this.rowGroups[row];

        if (!elements) {
            throw createNotInitializedError();
        }

        return stripeClient.confirmPayment({
            elements,
            clientSecret,
            redirect: 'if_required',
            confirmParams: {
                payment_method_data: { billing_details: this.getBillingDetails() },
                ...(redirectUrl ? { return_url: redirectUrl } : {}),
            },
        });
    }

    private async processAdditionalAction(
        error: unknown,
        methodId: string,
        gatewayId: string,
        row: SplitRow,
    ): Promise<void> {
        if (!isAdditionalActionError(error)) {
            throw error;
        }

        if (!this.stripeClient) {
            throw createNotInitializedError();
        }

        const { token, redirect_url: redirectUrl } =
            error.body.additional_action_required?.data || {};
        const paymentMethod = this.paymentIntegrationService
            .getState()
            .getPaymentMethodOrThrow(methodId, gatewayId);
        const { sendSecondPaymentRequestOnStripeError, asyncPaymentValidation } =
            readInitializationData(paymentMethod);
        const clientSecret = token || paymentMethod.clientToken || '';

        const result: StripeSplitResult = (await this.isPaymentCompleted(clientSecret))
            ? await this.stripeClient.retrievePaymentIntent(clientSecret)
            : await this.confirmWithStripe(row, clientSecret, redirectUrl);

        const { paymentIntent, error: stripeError } = result;
        const confirmedSecret = paymentIntent?.client_secret || clientSecret;

        if (stripeError || !paymentIntent) {
            if (sendSecondPaymentRequestOnStripeError) {
                try {
                    await this.paymentIntegrationService.submitPayment(
                        this.getPaymentPayload(methodId, confirmedSecret, row, true),
                    );
                } catch {
                    // INFO: ignored on purpose. The Stripe message below is what the shopper needs.
                }
            }

            throw createSplitPaymentError(
                stripeError?.message ||
                    'Your payment could not be completed. Please try again or choose another way to pay.',
                stripeError?.type || 'payment_method_invalid_split',
            );
        }

        const payload = this.getPaymentPayload(methodId, confirmedSecret, row);

        if (asyncPaymentValidation) {
            this.paymentIntegrationService.submitPayment(payload).catch(() => undefined);
            this.pendingWallet = undefined;

            return;
        }

        try {
            await this.paymentIntegrationService.submitPayment(payload);
            this.pendingWallet = undefined;
        } catch {
            throw createSplitPaymentError(
                "We've received your order and are processing your payment. Once the payment is verified, your order will be completed. We will send you an email when it's completed.",
            );
        }
    }

    private async isPaymentCompleted(clientSecret: string): Promise<boolean> {
        if (!clientSecret || !this.stripeClient) {
            return false;
        }

        try {
            const { paymentIntent } = await this.stripeClient.retrievePaymentIntent(clientSecret);

            return paymentIntent?.status === PI_SUCCEEDED;
        } catch {
            return false;
        }
    }

    private getBillingDetails() {
        const billing = this.paymentIntegrationService.getState().getBillingAddress();

        return {
            name: `${billing?.firstName || ''} ${billing?.lastName || ''}`.trim(),
            email: billing?.email || '',
            ...(billing?.phone ? { phone: billing.phone } : {}),
            address: {
                line1: billing?.address1 || '',
                line2: billing?.address2 || '',
                city: billing?.city || '',
                postal_code: billing?.postalCode || '',
                country: billing?.countryCode || '',
                state: billing?.stateOrProvinceCode || billing?.stateOrProvince || '',
            },
        };
    }
}

export const createStripeOCSSplitPaymentStrategy = Object.assign(
    (paymentIntegrationService: SplitPaymentIntegrationService) =>
        new StripeOCSSplitPaymentStrategy(paymentIntegrationService),
    {
        resolveIds: [{ gateway: STRIPE_OCS_GATEWAY, id: STRIPE_OCS_METHOD_ID }],
    },
);
