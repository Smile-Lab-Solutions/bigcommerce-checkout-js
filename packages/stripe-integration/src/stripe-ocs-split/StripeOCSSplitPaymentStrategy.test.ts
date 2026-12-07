/* eslint-disable @typescript-eslint/naming-convention */
import { type PaymentMethod } from '@bigcommerce/checkout-sdk';

import { SplitRow } from '@bigcommerce/checkout/stripe-utils';

import { sanitiseAppearance, StripeOCSSplitPaymentStrategy } from './StripeOCSSplitPaymentStrategy';
import {
    type SplitPaymentIntegrationService,
    type SplitState,
    type SplitStripeWindow,
    type StripeOCSSplitInitializeOptions,
    type StripeSplitEvent,
} from './stripeSplitTypes';

type Handler = (event: StripeSplitEvent) => void;

function createElementMock() {
    const handlers: Record<string, Handler> = {};

    return {
        handlers,
        mount: jest.fn(),
        unmount: jest.fn(),
        destroy: jest.fn(),
        update: jest.fn(),
        on: jest.fn((event: string, handler: Handler) => {
            handlers[event] = handler;
        }),
    };
}

describe('StripeOCSSplitPaymentStrategy', () => {
    const methodId = 'optimized_checkout';
    const gatewayId = 'stripeocs';
    let groups: Array<{
        options: Record<string, unknown>;
        created: Array<{
            type: string;
            options: Record<string, unknown>;
            element: ReturnType<typeof createElementMock>;
        }>;
        create: jest.Mock;
        update: jest.Mock;
        submit: jest.Mock;
    }>;
    let stripeClient: {
        elements: jest.Mock;
        confirmPayment: jest.Mock;
        confirmCardPayment: jest.Mock;
        retrievePaymentIntent: jest.Mock;
    };
    let service: jest.Mocked<SplitPaymentIntegrationService>;
    let state: SplitState;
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

    const additionalAction = {
        body: {
            errors: [{ code: 'additional_action_required' }],
            additional_action_required: { data: { token: 'pi_test_secret_abc' } },
        },
    };

    const lastCreated = (type: string) =>
        groups
            .flatMap((group) => group.created)
            .filter((item) => item.type === type)
            .pop();

    beforeEach(() => {
        document.body.innerHTML = `
            <div id="card-number"></div><div id="card-expiry"></div><div id="card-cvc"></div>
            <p id="card-error" hidden></p>
            <div id="apple"></div><div id="google"></div><div id="klarna"></div><div id="clearpay"></div>
            <div id="probe"></div>`;
        groups = [];
        stripeClient = {
            elements: jest.fn((options: Record<string, unknown> = {}) => {
                const group = {
                    options,
                    created: [] as Array<{
                        type: string;
                        options: Record<string, unknown>;
                        element: ReturnType<typeof createElementMock>;
                    }>,
                    create: jest.fn((type: string, createOptions: Record<string, unknown>) => {
                        const element = createElementMock();

                        group.created.push({ type, options: createOptions, element });

                        return element;
                    }),
                    update: jest.fn(),
                    submit: jest.fn().mockResolvedValue({}),
                };

                groups.push(group);

                return group;
            }),
            confirmPayment: jest.fn().mockResolvedValue({
                paymentIntent: { client_secret: 'pi_test_secret_abc', status: 'succeeded' },
            }),
            confirmCardPayment: jest.fn().mockResolvedValue({
                paymentIntent: { client_secret: 'pi_test_secret_abc', status: 'succeeded' },
            }),
            retrievePaymentIntent: jest
                .fn()
                .mockResolvedValue({ paymentIntent: { status: 'requires_payment_method' } }),
        };

        const win: SplitStripeWindow = Object.assign(window, {
            Stripe: jest.fn(() => stripeClient),
        });

        delete win.sqSplitStripeClient;

        state = {
            getPaymentMethodOrThrow: jest.fn(() => paymentMethod),
            getCheckoutOrThrow: jest.fn(() => ({
                outstandingBalance: 349,
                grandTotal: 349,
                isStoreCreditApplied: false,
            })),
            getCart: jest.fn(() => ({ id: 'cart-1', currency: { code: 'GBP', decimalPlaces: 2 } })),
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
            rowContainerIds: {
                [SplitRow.Card]: 'card',
                [SplitRow.ApplePay]: 'apple',
                [SplitRow.GooglePay]: 'google',
                [SplitRow.Klarna]: 'klarna',
                [SplitRow.Clearpay]: 'clearpay',
            },
            cardContainerIds: {
                number: 'card-number',
                expiry: 'card-expiry',
                cvc: 'card-cvc',
                error: 'card-error',
            },
            walletProbeContainerId: 'probe',
            render: jest.fn(),
            onGroupSelect: jest.fn(),
            onReady: jest.fn(),
            onWalletAvailability: jest.fn(),
            onRowUnavailable: jest.fn(),
            setSubmitHidden: jest.fn(),
            requestSubmit: jest.fn(),
            handleRowSelect: jest.fn(),
            handleCollapse: jest.fn(),
            handleAmountUpdate: jest.fn(),
            onError: jest.fn(),
        };
        strategy = new StripeOCSSplitPaymentStrategy(service);
    });

    const init = () => strategy.initialize({ methodId, gatewayId, stripeocssplit: split });

    const completeCard = () => {
        const number = lastCreated('cardNumber');
        const expiry = lastCreated('cardExpiry');
        const cvc = lastCreated('cardCvc');

        number?.element.handlers.change({ complete: true, brand: 'visa' });
        expiry?.element.handlers.change({ complete: true });
        cvc?.element.handlers.change({ complete: true });
    };

    it('mounts nothing until a row is picked, then asks Stripe which wallets exist', async () => {
        await init();

        expect(split.onReady).toHaveBeenCalled();
        expect(lastCreated('cardNumber')).toBeUndefined();
        expect(lastCreated('payment')).toBeUndefined();

        const probe = lastCreated('expressCheckout');

        expect(probe?.options).toMatchObject({
            paymentMethods: expect.objectContaining({
                applePay: 'auto',
                googlePay: 'auto',
                link: 'never',
                amazonPay: 'never',
                paypal: 'never',
            }),
        });

        probe?.element.handlers.ready({ availablePaymentMethods: { googlePay: true } });

        expect(split.onWalletAvailability).toHaveBeenCalledWith({
            apple_pay: false,
            google_pay: true,
        });
        expect(probe?.element.destroy).toHaveBeenCalled();
    });

    it('mounts separate card fields with no brand icon for the Card row', async () => {
        await init();
        strategy.selectRow(SplitRow.Card);

        expect(lastCreated('cardNumber')?.options).toMatchObject({
            showIcon: false,
            disableLink: true,
        });
        expect(lastCreated('cardNumber')?.element.mount).toHaveBeenCalledWith('#card-number');
        expect(lastCreated('cardExpiry')?.element.mount).toHaveBeenCalledWith('#card-expiry');
        expect(lastCreated('cardCvc')?.element.mount).toHaveBeenCalledWith('#card-cvc');
        expect(lastCreated('payment')).toBeUndefined();
        expect(split.setSubmitHidden).toHaveBeenCalledWith(false);
    });

    it.each([
        [SplitRow.Klarna, 'klarna'],
        [SplitRow.Clearpay, 'afterpay_clearpay'],
    ])('mounts a Payment Element limited to %s', async (row, type) => {
        await init();
        strategy.selectRow(row);

        const group = groups[groups.length - 1];
        const excluded = group.options.excludedPaymentMethodTypes as string[];

        expect(group.options).toMatchObject({ mode: 'payment', amount: 34900, currency: 'gbp' });
        expect(group.options).not.toHaveProperty('paymentMethodTypes');
        expect(excluded).not.toContain(type);
        expect(excluded).toEqual(
            expect.arrayContaining(['card', 'affirm', 'revolut_pay', 'amazon_pay', 'paypal']),
        );
        expect(lastCreated('payment')?.options).toMatchObject({
            wallets: { applePay: 'never', googlePay: 'never', link: 'never' },
        });
    });

    it('unmounts the previous row when another is picked', async () => {
        await init();
        strategy.selectRow(SplitRow.Card);

        const number = lastCreated('cardNumber');

        strategy.selectRow(SplitRow.Klarna);

        expect(number?.element.unmount).toHaveBeenCalled();
        expect(number?.element.destroy).toHaveBeenCalled();
    });

    it('limits a wallet row to its own wallet and hides the place order button', async () => {
        await init();
        strategy.selectRow(SplitRow.ApplePay);

        expect(lastCreated('expressCheckout')?.options).toMatchObject({
            paymentMethods: expect.objectContaining({ applePay: 'auto', googlePay: 'never' }),
        });
        expect(split.setSubmitHidden).toHaveBeenLastCalledWith(true);
    });

    it('keeps the wallet sheet shut until the terms box is ticked', async () => {
        document.body.insertAdjacentHTML('beforeend', '<input id="terms" type="checkbox" />');
        await init();
        strategy.selectRow(SplitRow.GooglePay);

        const wallet = lastCreated('expressCheckout');
        const resolve = jest.fn();

        wallet?.element.handlers.click({ resolve });

        expect(resolve).not.toHaveBeenCalled();
        expect(split.requestSubmit).toHaveBeenCalledTimes(1);

        (document.getElementById('terms') as HTMLInputElement).checked = true;
        wallet?.element.handlers.click({ resolve });

        expect(resolve).toHaveBeenCalledTimes(1);
    });

    describe('paying by card', () => {
        beforeEach(async () => {
            await init();
            strategy.selectRow(SplitRow.Card);
        });

        it('stops before an order is created when the card is incomplete', async () => {
            await expect(strategy.execute({})).rejects.toThrow('full card details');

            expect(service.submitOrder).not.toHaveBeenCalled();
            expect(document.getElementById('card-error')?.textContent).toContain('full card');
        });

        it('refuses card networks that are not Visa, Mastercard or Amex', async () => {
            completeCard();
            lastCreated('cardNumber')?.element.handlers.change({
                complete: true,
                brand: 'discover',
            });

            await expect(strategy.execute({})).rejects.toThrow('Visa or Mastercard');
            expect(service.submitOrder).not.toHaveBeenCalled();
        });

        it('submits the order and confirms the card against the BigCommerce intent', async () => {
            completeCard();
            service.submitPayment
                .mockRejectedValueOnce(additionalAction)
                .mockResolvedValueOnce(undefined);

            await strategy.execute({ useStoreCredit: false });

            expect(service.submitOrder).toHaveBeenCalled();
            expect(stripeClient.confirmCardPayment).toHaveBeenCalledWith(
                'pi_test_secret_abc',
                expect.objectContaining({
                    payment_method: expect.objectContaining({
                        billing_details: expect.objectContaining({ name: 'Jane Sample' }),
                    }),
                }),
            );
            expect(service.submitPayment).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    paymentData: {
                        formattedPayload: expect.objectContaining({
                            method: 'card',
                            confirm: false,
                        }),
                    },
                }),
            );
        });

        it('shows the decline message when Stripe refuses the card', async () => {
            completeCard();
            service.submitPayment.mockRejectedValueOnce(additionalAction);
            stripeClient.confirmCardPayment.mockResolvedValueOnce({
                error: { message: 'Your card has been declined.', type: 'card_error' },
            });

            await expect(strategy.execute({})).rejects.toThrow('declined');
        });
    });

    it('confirms a Klarna row through its Payment Element and sends klarna to BigCommerce', async () => {
        await init();
        strategy.selectRow(SplitRow.Klarna);
        service.submitPayment
            .mockRejectedValueOnce({
                body: {
                    errors: [{ code: 'additional_action_required' }],
                    additional_action_required: {
                        data: {
                            token: 'pi_test_secret_abc',
                            redirect_url: 'https://bigpay/return',
                        },
                    },
                },
            })
            .mockResolvedValueOnce(undefined);

        await strategy.execute({});

        expect(groups[groups.length - 1].submit).toHaveBeenCalled();
        expect(stripeClient.confirmPayment).toHaveBeenCalledWith(
            expect.objectContaining({
                clientSecret: 'pi_test_secret_abc',
                confirmParams: expect.objectContaining({ return_url: 'https://bigpay/return' }),
            }),
        );
        expect(service.submitPayment.mock.calls[0][0].paymentData.formattedPayload.method).toBe(
            'klarna',
        );
    });

    it('closes the wallet sheet when the order fails', async () => {
        await init();
        strategy.selectRow(SplitRow.ApplePay);

        const paymentFailed = jest.fn();

        lastCreated('expressCheckout')?.element.handlers.confirm({ paymentFailed });
        service.submitOrder.mockRejectedValueOnce(new Error('nope'));

        await expect(strategy.execute({})).rejects.toThrow('nope');
        expect(paymentFailed).toHaveBeenCalledWith({ reason: 'fail' });
    });

    it('pushes a new total to Stripe', async () => {
        await init();
        strategy.selectRow(SplitRow.Klarna);

        const update = (split.handleAmountUpdate as jest.Mock).mock.calls[0][0] as (
            amount: number,
        ) => void;

        update(29900);

        expect(groups[groups.length - 1].update).toHaveBeenCalledWith({ amount: 29900 });
    });

    describe('sanitiseAppearance', () => {
        it('drops colour variables that are not colours', () => {
            const cleaned = sanitiseAppearance({
                variables: { colorText: '#000000', colorBackground: '0 1px 2px rgba(0,0,0,.1)' },
            });

            expect(cleaned.variables).toEqual({ colorText: '#000000' });
        });
    });
});
