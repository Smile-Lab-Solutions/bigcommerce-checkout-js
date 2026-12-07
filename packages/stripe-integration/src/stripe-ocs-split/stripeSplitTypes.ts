/* eslint-disable @typescript-eslint/naming-convention */
import {
    type Address,
    type BillingAddress,
    type Cart,
    type Checkout,
    type PaymentMethod,
    type PaymentRequestOptions,
} from '@bigcommerce/checkout-sdk';

import { type SplitGroup, type SplitRow } from '@bigcommerce/checkout/stripe-utils';

/*
 * Minimal local types. The SDK's own Stripe and payment-integration-api types are not part of the
 * public `@bigcommerce/checkout-sdk` exports, so only what the split strategy uses is typed here.
 */

export interface StripeSplitError {
    message?: string;
    type?: string;
    code?: string;
}

export interface StripeSplitPaymentIntent {
    client_secret?: string;
    status?: string;
}

export interface StripeSplitResult {
    paymentIntent?: StripeSplitPaymentIntent;
    error?: StripeSplitError;
}

export interface StripeSplitEvent {
    collapsed?: boolean;
    complete?: boolean;
    empty?: boolean;
    brand?: string;
    error?: { message?: string };
    value?: { type?: string };
    availablePaymentMethods?: { applePay?: boolean; googlePay?: boolean } | undefined;
    resolve?(options?: object): void;
    paymentFailed?(options?: { reason?: string }): void;
}

export interface SplitStripeElement {
    mount(domElement: string | HTMLElement): void;
    unmount(): void;
    destroy(): void;
    on(event: string, handler: (event: StripeSplitEvent) => void): void;
    update?(options: Record<string, unknown>): void;
}

export interface SplitStripeElements {
    create(
        type: 'payment' | 'expressCheckout' | 'cardNumber' | 'cardExpiry' | 'cardCvc',
        options?: object,
    ): SplitStripeElement;
    update(options: Record<string, unknown>): void;
    submit(): Promise<{ error?: StripeSplitError }>;
}

export interface SplitStripeClient {
    elements(options?: object): SplitStripeElements;
    confirmPayment(options: object): Promise<StripeSplitResult>;
    confirmCardPayment(clientSecret: string, data?: object): Promise<StripeSplitResult>;
    retrievePaymentIntent(clientSecret: string): Promise<StripeSplitResult>;
}

export type StripeConstructor = (key: string, options?: object) => SplitStripeClient;

export interface SplitStripeWindow extends Window {
    Stripe?: StripeConstructor;
    bcStripeClient?: unknown;
    sqSplitStripeClient?: SplitStripeClient;
}

export interface SplitInitializationData {
    stripePublishableKey?: string;
    stripeConnectedAccount?: string;
    captureMethod?: string;
    sendSecondPaymentRequestOnStripeError?: boolean;
    asyncPaymentValidation?: boolean;
}

export interface SplitState {
    getPaymentMethodOrThrow(methodId: string, gatewayId?: string): PaymentMethod;
    getCheckoutOrThrow(): Checkout;
    getCart(): Cart | undefined;
    getBillingAddress(): BillingAddress | undefined;
    getShippingAddress(): Address | undefined;
    getCartLocale?(): string | undefined;
    getStoreConfig?(): { links?: { orderConfirmationLink?: string } } | undefined;
}

export interface SplitPaymentPayload {
    methodId: string;
    paymentData: {
        formattedPayload: {
            cart_id: string;
            confirm: boolean;
            method?: string;
            vault_payment_instrument: boolean;
            credit_card_token: { token: string };
            client_side_error?: boolean;
        };
    };
}

export interface SplitPaymentIntegrationService {
    getState(): SplitState;
    loadPaymentMethod(
        gatewayId: string,
        options?: { params: { method: string } },
    ): Promise<SplitState>;
    submitOrder(payload: object, options?: PaymentRequestOptions): Promise<unknown>;
    submitPayment(payment: SplitPaymentPayload): Promise<unknown>;
    applyStoreCredit(useStoreCredit: boolean): Promise<unknown>;
}

export interface StripeOCSSplitInitializeOptions {
    /** Element containers for the rows that mount a Stripe element when picked. */
    rowContainerIds: Record<SplitRow, string>;
    /** Containers for the three separate card fields in the Card row. */
    cardContainerIds: { number: string; expiry: string; cvc: string; error: string };
    /** Off-screen container used once, to ask Stripe which wallets this device supports. */
    walletProbeContainerId: string;
    appearance?: object;
    fonts?: object[];
    onError?(error?: Error): void;
    /** Called once the card fields are ready (shows the place order button). */
    render(): void;
    /** Called with the group the shopper is using, so the BigCommerce method is selected. */
    onGroupSelect?(group: SplitGroup): void;
    /** Called when Stripe has loaded and the rows can be mounted. Gives the component its handles. */
    onReady?(): void;
    /** Hands the component the function that mounts the element for a picked row. */
    handleRowSelect?(select: (row: SplitRow) => void): void;
    /** Tells the component which wallets this device supports. */
    onWalletAvailability?(available: { apple_pay: boolean; google_pay: boolean }): void;
    /** Called when a row cannot be offered (for example an amount outside the provider's limits). */
    onRowUnavailable?(row: SplitRow): void;
    /** Hides or shows BigCommerce's place order button (wallet rows use the wallet button instead). */
    setSubmitHidden?(hidden: boolean): void;
    /** Runs BigCommerce's normal place order flow (terms check, order, payment). */
    requestSubmit?(): void;
    /** Gives the component a way to unmount every element when another BigCommerce method is picked. */
    handleCollapse?(collapse: () => void): void;
    /** Gives the component a way to push a new total to Stripe (coupon, priority production). */
    handleAmountUpdate?(update: (amount: number) => void): void;
    togglePreloader?(showLoader: boolean): void;
}

export interface WithStripeOCSSplitInitializeOptions {
    stripeocssplit?: StripeOCSSplitInitializeOptions;
}

export interface AdditionalActionRequestError {
    body: {
        errors?: Array<{ code?: string }>;
        additional_action_required?: {
            type?: string;
            data?: { token?: string; redirect_url?: string };
        };
    };
}
