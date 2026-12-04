/* eslint-disable @typescript-eslint/naming-convention */
import {
    type OrderRequestBody,
    type PaymentInitializeOptions,
    type PaymentMethod,
    type PaymentRequestOptions,
} from '@bigcommerce/checkout-sdk';

import {
    getExcludedPaymentMethodTypes,
    SPLIT_PAYMENT_METHOD_TYPES,
    SplitGroup,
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
    type StripeSplitChangeEvent,
    type StripeSplitResult,
    type WithStripeOCSSplitInitializeOptions,
} from './stripeSplitTypes';

const STRIPE_JS_CLOVER_URL = 'https://js.stripe.com/clover/stripe.js';
const PI_SUCCEEDED = 'succeeded';
const WALLET_TYPES = ['apple_pay', 'google_pay'];
const GROUPS: SplitGroup[] = [SplitGroup.PayInFull, SplitGroup.SpreadTheCost];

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
 * Payment strategy for BigCommerce's `stripeocs` gateway that renders TWO Stripe Payment Elements.
 *
 * Server side nothing changes: BigCommerce still creates and owns the PaymentIntent, and the order
 * flow (submitOrder, submitPayment, `additional_action_required`, Stripe confirmation, a second
 * submitPayment) is the one the SDK's own Stripe OCS strategy uses. The difference is client side:
 * each section is its own Elements group in deferred-intent mode (`mode: 'payment'`) with an
 * `excludedPaymentMethodTypes` list (dynamic payment methods, to match BigCommerce's
 * automatic-payment-methods Intent), and the group the shopper used is confirmed against
 * BigCommerce's PaymentIntent client secret (Stripe's "collect payment details before creating an
 * Intent" flow).
 */
export class StripeOCSSplitPaymentStrategy {
    private stripeClient?: SplitStripeClient;
    private groups: Partial<Record<SplitGroup, SplitStripeElements>> = {};
    private elements: Partial<Record<SplitGroup, SplitStripeElement>> = {};
    private messaging?: SplitStripeElement;
    private activeGroup: SplitGroup = SplitGroup.PayInFull;
    private selectedType: Partial<Record<SplitGroup, string>> = {};
    private amount = 0;

    constructor(
        private paymentIntegrationService: SplitPaymentIntegrationService,
        private win: SplitStripeWindow = window,
    ) {}

    async initialize(
        options: PaymentInitializeOptions & WithStripeOCSSplitInitializeOptions,
    ): Promise<void> {
        const { stripeocssplit: split, methodId, gatewayId } = options;

        if (!split?.payInFullContainerId || !split.spreadContainerId) {
            throw createNotInitializedError();
        }

        if (!gatewayId || !methodId) {
            throw createSplitPaymentError('Missing gatewayId or methodId.', 'invalid_argument');
        }

        try {
            await this.mountElements(split, gatewayId, methodId);
        } catch (error) {
            if (error instanceof Error) {
                split.onError?.(error);
            }
        }
    }

    async execute(orderRequest: OrderRequestBody, options?: PaymentRequestOptions): Promise<void> {
        const { payment, ...order } = orderRequest;
        const { useStoreCredit } = orderRequest;
        const methodId = payment?.methodId || STRIPE_OCS_METHOD_ID;
        const gatewayId = payment?.gatewayId || STRIPE_OCS_GATEWAY;
        const group = this.activeGroup;
        const elements = this.groups[group];

        if (!this.stripeClient || !elements) {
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

        const { error: submitError } = await elements.submit();

        if (submitError) {
            throw createSplitPaymentError(
                submitError.message || 'Please check your payment details.',
            );
        }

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
                this.getPaymentPayload(methodId, clientToken || '', group),
            );
        } catch (error) {
            await this.processAdditionalAction(error, methodId, gatewayId, group);
        }
    }

    finalize(): Promise<void> {
        return Promise.reject(createOrderFinalizationNotRequiredError());
    }

    deinitialize(): Promise<void> {
        Object.values(this.elements).forEach((element) => {
            element.unmount();
            element.destroy();
        });
        this.messaging?.unmount();
        this.messaging?.destroy();
        this.elements = {};
        this.groups = {};
        this.messaging = undefined;
        this.selectedType = {};
        this.activeGroup = SplitGroup.PayInFull;

        return Promise.resolve();
    }

    /** The Stripe payment method type in use (card, apple_pay, klarna and so on). */
    getSelectedSubMethodId(): string | undefined {
        return this.selectedType[this.activeGroup];
    }

    private async mountElements(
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

        const stripeClient = await this.getStripeClient(
            stripePublishableKey,
            stripeConnectedAccount,
        );

        this.stripeClient = stripeClient;

        const state = this.paymentIntegrationService.getState();
        const cart = state.getCart();
        const currencyCode = cart?.currency.code || 'GBP';
        const billingAddress = state.getBillingAddress();
        // INFO: details we already hold are sent at confirmation (getBillingDetails), so Stripe must not ask again.
        // Clearpay fails with "Please provide your full name" if the name field is shown and left empty.
        const postalCode = billingAddress?.postalCode;
        const fullName =
            `${billingAddress?.firstName || ''} ${billingAddress?.lastName || ''}`.trim();

        this.amount = this.getOutstandingAmount();

        GROUPS.forEach((group) => {
            const containerId =
                group === SplitGroup.PayInFull
                    ? split.payInFullContainerId
                    : split.spreadContainerId;

            if (!this.win.document.getElementById(containerId)) {
                return;
            }

            const elements = stripeClient.elements({
                mode: 'payment',
                amount: this.amount,
                currency: currencyCode.toLowerCase(),
                excludedPaymentMethodTypes: getExcludedPaymentMethodTypes(group),
                captureMethod: captureMethod === 'manual' ? 'manual' : 'automatic',
                appearance: sanitiseAppearance(split.appearance),
                fonts: split.fonts,
            });
            const element = elements.create('payment', {
                layout: {
                    type: 'accordion',
                    defaultCollapsed: group !== SplitGroup.PayInFull,
                    radios: 'always',
                    spacedAccordionItems: false,
                    visibleAccordionItemsCount: 0,
                },
                fields: {
                    billingDetails: {
                        name: fullName ? 'never' : 'auto',
                        email: 'never',
                        address: {
                            country: 'never',
                            city: 'never',
                            postalCode: postalCode ? 'never' : 'auto',
                        },
                    },
                },
                wallets:
                    group === SplitGroup.PayInFull
                        ? { applePay: 'auto', googlePay: 'auto', link: 'never' }
                        : { applePay: 'never', googlePay: 'never', link: 'never' },
                defaultValues: {
                    billingDetails: { name: fullName, email: billingAddress?.email || '' },
                },
                terms: { card: 'never' },
            });

            this.groups[group] = elements;
            this.elements[group] = element;

            element.on('loaderstart', () => split.togglePreloader?.(false));
            element.on('loaderror', () => {
                if (group !== SplitGroup.PayInFull) {
                    split.onGroupUnavailable?.(group);
                }
            });

            if (group === SplitGroup.PayInFull) {
                element.on('ready', () => split.render());
            }

            element.on('change', (event?: StripeSplitChangeEvent) =>
                this.handleChange(group, split, event),
            );

            element.mount(`#${containerId}`);
        });

        if (split.spreadMessagingContainerId) {
            this.mountMessaging(split.spreadMessagingContainerId, currencyCode);
        }

        split.handleCollapse?.(() => this.collapseOthers());
        split.handleAmountUpdate?.((amount: number) => this.updateAmount(amount));
    }

    private handleChange(
        group: SplitGroup,
        split: StripeOCSSplitInitializeOptions,
        event?: StripeSplitChangeEvent,
    ): void {
        const type = event?.value?.type;

        if (!event || event.collapsed || !type) {
            return;
        }

        this.selectedType[group] = type;

        if (this.activeGroup !== group) {
            this.activeGroup = group;
            this.collapseOthers(group);
        }

        split.onGroupSelect?.(group);
    }

    private mountMessaging(containerId: string, currencyCode: string): void {
        const elements = this.groups[SplitGroup.SpreadTheCost];

        if (!elements || !this.win.document.getElementById(containerId)) {
            return;
        }

        try {
            const messaging = elements.create('paymentMethodMessaging', {
                amount: this.amount,
                currency: currencyCode,
                countryCode: 'GB',
                paymentMethodTypes: SPLIT_PAYMENT_METHOD_TYPES[SplitGroup.SpreadTheCost],
            });

            messaging.mount(`#${containerId}`);
            this.messaging = messaging;
        } catch {
            // INFO: the instalment message is a nice-to-have. The provider rows still show without it.
            this.messaging = undefined;
        }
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

    private collapseOthers(keep?: SplitGroup): void {
        GROUPS.forEach((group) => {
            if (group !== keep) {
                this.elements[group]?.collapse?.();
            }
        });
    }

    private updateAmount(amount: number): void {
        if (!amount || amount === this.amount) {
            return;
        }

        this.amount = amount;
        Object.values(this.groups).forEach((elements) => elements.update({ amount }));
        this.messaging?.update?.({ amount });
    }

    private getOutstandingAmount(): number {
        const state = this.paymentIntegrationService.getState();
        const { outstandingBalance, grandTotal } = state.getCheckoutOrThrow();
        const decimalPlaces = state.getCart()?.currency.decimalPlaces ?? 2;

        return toMinorUnits(outstandingBalance || grandTotal || 0, decimalPlaces);
    }

    /** BigCommerce expects the Stripe payment method type. Wallet payments are card payments. */
    private getBigCommerceMethodType(group: SplitGroup): string | undefined {
        const type = this.selectedType[group];

        if (!type) {
            return group === SplitGroup.PayInFull ? 'card' : undefined;
        }

        return WALLET_TYPES.includes(type) ? 'card' : type;
    }

    private getPaymentPayload(
        methodId: string,
        token: string,
        group: SplitGroup,
        clientSideError = false,
    ): SplitPaymentPayload {
        const cartId = this.paymentIntegrationService.getState().getCart()?.id || '';

        return {
            methodId,
            paymentData: {
                formattedPayload: {
                    cart_id: cartId,
                    confirm: false,
                    method: this.getBigCommerceMethodType(group),
                    vault_payment_instrument: false,
                    credit_card_token: { token },
                    ...(clientSideError ? { client_side_error: true } : {}),
                },
            },
        };
    }

    private async processAdditionalAction(
        error: unknown,
        methodId: string,
        gatewayId: string,
        group: SplitGroup,
    ): Promise<void> {
        if (!isAdditionalActionError(error)) {
            throw error;
        }

        const elements = this.groups[group];

        if (!this.stripeClient || !elements) {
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
            : await this.stripeClient.confirmPayment({
                  elements,
                  clientSecret,
                  redirect: 'if_required',
                  confirmParams: {
                      payment_method_data: {
                          billing_details: this.getBillingDetails(),
                      },
                      ...(redirectUrl ? { return_url: redirectUrl } : {}),
                  },
              });

        const { paymentIntent, error: stripeError } = result;
        const confirmedSecret = paymentIntent?.client_secret || clientSecret;

        if (stripeError || !paymentIntent) {
            if (sendSecondPaymentRequestOnStripeError) {
                try {
                    await this.paymentIntegrationService.submitPayment(
                        this.getPaymentPayload(methodId, confirmedSecret, group, true),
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

        const payload = this.getPaymentPayload(methodId, confirmedSecret, group);

        if (asyncPaymentValidation) {
            this.paymentIntegrationService.submitPayment(payload).catch(() => undefined);

            return;
        }

        try {
            await this.paymentIntegrationService.submitPayment(payload);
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
