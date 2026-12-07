import {
    getSplitPayPalContainerId,
    getSplitSubmitLabel,
    isSplitPayPalMethod,
    setSplitSubmitLabel,
    subscribeSplitSubmitLabel,
} from './stripeOCSSplitPayPal';

describe('stripeOCSSplitPayPal', () => {
    it('recognises the two PayPal Commerce methods only', () => {
        expect(isSplitPayPalMethod({ id: 'paypalcommerce' })).toBe(true);
        expect(isSplitPayPalMethod({ id: 'paypalcommercecredit' })).toBe(true);
        expect(isSplitPayPalMethod({ id: 'optimized_checkout' })).toBe(false);
        expect(getSplitPayPalContainerId('paypalcommerce')).toBe('sq-split-paypal-paypalcommerce');
    });

    it('tells subscribers when the place order label changes', () => {
        const listener = jest.fn();
        const unsubscribe = subscribeSplitSubmitLabel(listener);

        setSplitSubmitLabel('Klarna');
        setSplitSubmitLabel('Klarna');

        expect(getSplitSubmitLabel()).toBe('Klarna');
        expect(listener).toHaveBeenCalledTimes(1);

        unsubscribe();
        setSplitSubmitLabel(undefined);

        expect(listener).toHaveBeenCalledTimes(1);
    });
});
