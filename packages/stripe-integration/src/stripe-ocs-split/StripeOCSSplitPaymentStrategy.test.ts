/* eslint-disable @typescript-eslint/naming-convention */
import { type PaymentMethod } from '@bigcommerce/checkout-sdk';

import { SplitGroup } from '@bigcommerce/checkout/stripe-utils';

import { sanitiseAppearance, StripeOCSSplitPaymentStrategy } from './StripeOCSSplitPaymentStrategy';
import {
    type SplitPaymentIntegrationService,
    type SplitState,
    type SplitStripeWindow,
    type StripeOCSSplitInitializeOptions,
    type StripeSplitChangeEvent,
} from './stripeSplitTypes';

type Handler = (event?: StripeSplitChangeEvent) => void;

function createElementMock() {
    const handlers: Record<string, Handler> = {};

    return {
        handlers,
        mount: jest.fn(),
        unmount: jest.fn(),
        destroy: jest.fn(),
        collapse: jest.fn(),
        update: jest.fn(),
        on: jest.fn((event: string, handler: Handler) => {
            handlers[event] = handler;
        }),
    };
}

describe('StripeOCSSplitPaymentStrategy', () => {
    const methodId = 'optimized_checkout';
    const gatewayId = 'stripeocs';
    let elementGroups: Array<{
        options: Record<string, unknown>;
        element: ReturnType<typeof createElementMock>;
        messaging: ReturnType<typeof createElementMock>;
        create: jest.Mock;
        update: jest.Mock;
        submit: jest.Mock;
    }>;
    let stripeClient: {
        elements: jest.Mock;
        confirmPayment: jest.Mock;
        retrievePaymentIntent: jest.Mock;
    };
    let stripeConstructor: jest.Mock;
    let service: jest.Mocked<SplitPaymentIntegrationService>;
    let state: SplitState;
    let win: SplitStripeWindow;
    let split: StripeOCSSplitInitializeOptions;
    let strategy: StripeOCSSplitPaymentStrategy;

    const paymentMethod = {
        id: methodId,
        gateway: gatewayId,
        clientToken: 'pi_test_secret_abc',
        initializationData: {
            stripePublishableKey: 'pk_test_123',
            stripeConnectedAccount: 'acct_test',
            captureMethod: 'automatic',
        },
    } as unknown as PaymentMethod;

    beforeEach(() => {
        document.body.innerHTML =
            '<div id="full"></div><div id="spread"></div><div id="msg"></div>';
        elementGroups = [];
        stripeClient = {
            elements: jest.fn((options: Record<string, unknown>) => {
                const element = createElementMock();
                const messaging = createElementMock();
                const group = {
                    options,
                    element,
                    messaging,
                    create: jest.fn((type: string) => (type === 'payment' ? element : messaging)),
                    update: jest.fn(),
                    submit: jest.fn().mockResolvedValue({}),
                };

                elementGroups.push(group);

                return group;
            }),
            confirmPayment: jest.fn().mockResolvedValue({
                paymentIntent: { client_secret: 'pi_test_secret_abc', status: 'succeeded' },
            }),
            retrievePaymentIntent: jest
                .fn()
                .mockResolvedValue({ paymentIntent: { status: 'requires_payment_method' } }),
        };
        stripeConstructor = jest.fn(() => stripeClient);
        win = Object.assign(window, { Stripe: stripeConstructor });
        delete win.sqSplitStripeClient;

        state = {
            getPaymentMethodOrThrow: jest.fn(() => paymentMethod),
            getCheckoutOrThrow: jest.fn(() => ({
                outstandingBalance: 349,
                grandTotal: 349,
                isStoreCreditApplied: false,
            })),
            getCart: jest.fn(() => ({
                id: 'cart-1',
                currency: { code: 'GBP', decimalPlaces: 2 },
            })),
            getBillingAddress: jest.fn(() => ({
                firstName: 'Jane',
                lastName: 'Sample',
                email: 'jane@example.com',
                address1: '1 Sample Road',
                city: 'London',
                postalCode: 'N1 1AA',
                countryCode: 'GB',
            })),
            getShippingAddress: jest.fn(() => undefined),
            getCartLocale: jest.fn(() => 'en'),
        } as unknown as SplitState;

        service = {
            getState: jest.fn(() => state),
            loadPaymentMethod: jest.fn().mockResolvedValue(state),
            submitOrder: jest.fn().mockResolvedValue(undefined),
            submitPayment: jest.fn().mockResolvedValue(undefined),
            applyStoreCredit: jest.fn().mockResolvedValue(undefined),
        };

        split = {
            payInFullContainerId: 'full',
            spreadContainerId: 'spread',
            spreadMessagingContainerId: 'msg',
            render: jest.fn(),
            onGroupSelect: jest.fn(),
            onGroupUnavailable: jest.fn(),
        };

        strategy = new StripeOCSSplitPaymentStrategy(service, win);
    });

    const init = () => strategy.initialize({ methodId, gatewayId, stripeocssplit: split });

    it('creates Stripe with the sandbox testing assistant switched off', async () => {
        await init();

        expect(stripeConstructor).toHaveBeenCalledWith('pk_test_123', {
            stripeAccount: 'acct_test',
            locale: 'en',
            developerTools: { assistant: { enabled: false } },
        });
    });

    it('mounts two deferred-intent Payment Elements that each exclude the other section types', async () => {
        await init();

        expect(elementGroups).toHaveLength(2);
        expect(elementGroups[0].options).toMatchObject({
            mode: 'payment',
            amount: 34900,
            currency: 'gbp',
            captureMethod: 'automatic',
        });
        expect(elementGroups[0].options).not.toHaveProperty('paymentMethodTypes');
        expect(elementGroups[1].options).not.toHaveProperty('paymentMethodTypes');

        const fullExcluded = elementGroups[0].options.excludedPaymentMethodTypes as string[];
        const spreadExcluded = elementGroups[1].options.excludedPaymentMethodTypes as string[];

        expect(fullExcluded).not.toContain('card');
        expect(fullExcluded).toEqual(
            expect.arrayContaining(['klarna', 'afterpay_clearpay', 'affirm']),
        );
        expect(spreadExcluded).not.toContain('klarna');
        expect(spreadExcluded).not.toContain('afterpay_clearpay');
        expect(spreadExcluded).toEqual(
            expect.arrayContaining(['card', 'affirm', 'revolut_pay', 'amazon_pay', 'paypal']),
        );
        expect(elementGroups[1].options).toMatchObject({
            mode: 'payment',
            amount: 34900,
        });
        expect(elementGroups[0].element.mount).toHaveBeenCalledWith('#full');
        expect(elementGroups[1].element.mount).toHaveBeenCalledWith('#spread');
        expect(elementGroups[1].create).toHaveBeenCalledWith(
            'paymentMethodMessaging',
            expect.objectContaining({ amount: 34900, currency: 'GBP', countryCode: 'GB' }),
        );
    });

    it('offers Apple Pay and Google Pay in Pay in full only, and never Link', async () => {
        await init();

        const fullOptions = elementGroups[0].create.mock.calls[0][1];
        const spreadOptions = elementGroups[1].create.mock.calls[0][1];

        expect(fullOptions.wallets).toEqual({ applePay: 'auto', googlePay: 'auto', link: 'never' });
        expect(fullOptions.layout.defaultCollapsed).toBe(false);
        expect(spreadOptions.wallets).toEqual({
            applePay: 'never',
            googlePay: 'never',
            link: 'never',
        });
        expect(spreadOptions.layout.defaultCollapsed).toBe(true);
    });

    it('pays by card through the Pay in full element by default', async () => {
        await init();
        service.submitPayment.mockRejectedValueOnce({
            body: {
                errors: [{ code: 'additional_action_required' }],
                additional_action_required: {
                    type: 'additional_action_requires_payment_method',
                    data: { token: 'pi_test_secret_abc', redirect_url: 'https://return.example' },
                },
            },
        });

        await strategy.execute({ payment: { methodId, gatewayId } });

        expect(elementGroups[0].submit).toHaveBeenCalled();
        expect(elementGroups[1].submit).not.toHaveBeenCalled();
        expect(service.submitOrder).toHaveBeenCalled();
        expect(stripeClient.confirmPayment).toHaveBeenCalledWith(
            expect.objectContaining({
                elements: elementGroups[0],
                clientSecret: 'pi_test_secret_abc',
                redirect: 'if_required',
                confirmParams: expect.objectContaining({ return_url: 'https://return.example' }),
            }),
        );
        expect(service.submitPayment).toHaveBeenLastCalledWith({
            methodId,
            paymentData: {
                formattedPayload: {
                    cart_id: 'cart-1',
                    confirm: false,
                    method: 'card',
                    vault_payment_instrument: false,
                    credit_card_token: { token: 'pi_test_secret_abc' },
                },
            },
        });
    });

    it('switches to Spread the cost when the shopper opens Klarna, and collapses Pay in full', async () => {
        await init();

        elementGroups[1].element.handlers.change({ collapsed: false, value: { type: 'klarna' } });

        expect(elementGroups[0].element.collapse).toHaveBeenCalled();
        expect(split.onGroupSelect).toHaveBeenCalledWith(SplitGroup.SpreadTheCost);
        expect(strategy.getSelectedSubMethodId()).toBe('klarna');

        service.submitPayment.mockRejectedValueOnce({
            body: {
                errors: [{ code: 'additional_action_required' }],
                additional_action_required: { data: { token: 'pi_test_secret_abc' } },
            },
        });

        await strategy.execute({ payment: { methodId, gatewayId } });

        expect(elementGroups[1].submit).toHaveBeenCalled();
        expect(stripeClient.confirmPayment).toHaveBeenCalledWith(
            expect.objectContaining({ elements: elementGroups[1] }),
        );
        expect(service.submitPayment.mock.calls[0][0].paymentData.formattedPayload.method).toBe(
            'klarna',
        );
    });

    it('sends wallet payments to BigCommerce as card payments', async () => {
        await init();

        elementGroups[0].element.handlers.change({
            collapsed: false,
            value: { type: 'apple_pay' },
        });
        await strategy.execute({ payment: { methodId, gatewayId } });

        expect(service.submitPayment.mock.calls[0][0].paymentData.formattedPayload.method).toBe(
            'card',
        );
    });

    it('shows the Stripe message and does not submit the order when validation fails', async () => {
        await init();
        elementGroups[0].submit.mockResolvedValueOnce({
            error: { message: 'Your card number is incomplete.' },
        });

        await expect(strategy.execute({ payment: { methodId, gatewayId } })).rejects.toMatchObject({
            message: 'Your card number is incomplete.',
        });
        expect(service.submitOrder).not.toHaveBeenCalled();
    });

    it('surfaces a decline from Stripe', async () => {
        await init();
        service.submitPayment.mockRejectedValueOnce({
            body: {
                errors: [{ code: 'additional_action_required' }],
                additional_action_required: { data: { token: 'pi_test_secret_abc' } },
            },
        });
        stripeClient.confirmPayment.mockResolvedValueOnce({
            error: { type: 'card_error', message: 'Your card was declined.' },
        });

        await expect(strategy.execute({ payment: { methodId, gatewayId } })).rejects.toMatchObject({
            message: 'Your card was declined.',
        });
    });

    it('hides Spread the cost when Stripe has no plan for the basket', async () => {
        await init();

        elementGroups[1].element.handlers.loaderror();

        expect(split.onGroupUnavailable).toHaveBeenCalledWith(SplitGroup.SpreadTheCost);
    });

    it('keeps the Stripe amount in step with the basket total', async () => {
        await init();

        (state.getCheckoutOrThrow as jest.Mock).mockReturnValue({
            outstandingBalance: 424,
            grandTotal: 424,
            isStoreCreditApplied: false,
        });
        await strategy.execute({ payment: { methodId, gatewayId } });

        expect(elementGroups[0].update).toHaveBeenCalledWith({ amount: 42400 });
        expect(elementGroups[1].update).toHaveBeenCalledWith({ amount: 42400 });
    });

    it('does not need finalising', async () => {
        await expect(strategy.finalize()).rejects.toMatchObject({
            type: 'order_finalization_not_required',
        });
    });

    it('unmounts both elements on deinitialize', async () => {
        await init();
        await strategy.deinitialize();

        expect(elementGroups[0].element.destroy).toHaveBeenCalled();
        expect(elementGroups[1].element.destroy).toHaveBeenCalled();
    });
});

describe('sanitiseAppearance', () => {
    it('drops colour variables that are not plain CSS colours', () => {
        const result = sanitiseAppearance({
            variables: {
                colorPrimary: 'rgba(0, 0, 255, 0) 0px 1px 1px 0px inset',
                colorText: '#333333',
                colorDanger: 'rgb(200, 0, 0)',
                fontFamily: 'Arial',
            },
        });

        expect(result.variables).toEqual({
            colorText: '#333333',
            colorDanger: 'rgb(200, 0, 0)',
            fontFamily: 'Arial',
        });
    });

    it('returns appearance without variables unchanged', () => {
        expect(sanitiseAppearance(undefined)).toBeUndefined();
        expect(sanitiseAppearance({ rules: {} })).toEqual({ rules: {} });
    });
});
