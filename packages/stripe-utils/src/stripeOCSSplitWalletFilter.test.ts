import { type PaymentMethod } from '@bigcommerce/checkout-sdk';

import { type PaymentMethodFilterContext } from '@bigcommerce/checkout/payment-integration-api';

import stripeOCSSplitWalletFilter from './stripeOCSSplitWalletFilter';

const method = (id: string, gateway?: string): PaymentMethod =>
    ({
        id,
        gateway,
        method: id,
        config: {},
        supportedCards: [],
        type: 'PAYMENT_TYPE_API',
    }) as unknown as PaymentMethod;

const context = (code: string): PaymentMethodFilterContext =>
    ({ checkout: { cart: { currency: { code } } } }) as unknown as PaymentMethodFilterContext;

describe('stripeOCSSplitWalletFilter', () => {
    const methods = [
        method('optimized_checkout', 'stripeocs'),
        method('applepay'),
        method('paypalcommerce', 'paypalcommerce'),
    ];

    it('removes the duplicate BigCommerce wallet rows for GBP', () => {
        expect(stripeOCSSplitWalletFilter.apply(methods, context('GBP')).map((m) => m.id)).toEqual([
            'optimized_checkout',
            'paypalcommerce',
        ]);
    });

    it('leaves USD and AUD unchanged', () => {
        expect(stripeOCSSplitWalletFilter.apply(methods, context('USD'))).toBe(methods);
        expect(stripeOCSSplitWalletFilter.apply(methods, context('AUD'))).toBe(methods);
    });

    it('leaves GBP unchanged when Stripe Optimized Checkout is not offered', () => {
        const noOcs = [method('applepay'), method('paypalcommerce', 'paypalcommerce')];

        expect(stripeOCSSplitWalletFilter.apply(noOcs, context('GBP'))).toBe(noOcs);
    });
});
