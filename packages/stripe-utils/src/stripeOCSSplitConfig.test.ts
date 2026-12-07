import {
    getExcludedPaymentMethodTypes,
    isSplitKillSwitchOn,
    KNOWN_STRIPE_PAYMENT_METHOD_TYPES,
    shouldUseSplitPayment,
    SPLIT_PAYMENT_METHOD_TYPES,
    SplitGroup,
    toMinorUnits,
} from './stripeOCSSplitConfig';

describe('stripeOCSSplitConfig', () => {
    const ocs = { gateway: 'stripeocs', id: 'optimized_checkout' };

    afterEach(() => {
        delete (window as Window & { sqCheckoutSplit?: boolean }).sqCheckoutSplit;
        window.history.replaceState({}, '', '/');
    });

    it('uses the split layout for GBP only', () => {
        expect(shouldUseSplitPayment(ocs, 'GBP')).toBe(true);
        expect(shouldUseSplitPayment(ocs, 'USD')).toBe(false);
        expect(shouldUseSplitPayment(ocs, 'AUD')).toBe(false);
        expect(shouldUseSplitPayment(ocs, undefined)).toBe(false);
    });

    it('ignores other Stripe methods', () => {
        expect(shouldUseSplitPayment({ gateway: 'stripeocs', id: 'checkout_session' }, 'GBP')).toBe(
            false,
        );
        expect(shouldUseSplitPayment({ gateway: 'stripeupe', id: 'card' }, 'GBP')).toBe(false);
    });

    it('honours the kill switch on window and in the URL', () => {
        (window as Window & { sqCheckoutSplit?: boolean }).sqCheckoutSplit = false;
        expect(isSplitKillSwitchOn()).toBe(true);
        expect(shouldUseSplitPayment(ocs, 'GBP')).toBe(false);

        delete (window as Window & { sqCheckoutSplit?: boolean }).sqCheckoutSplit;
        window.history.replaceState({}, '', '/checkout?sqsplit=0');
        expect(shouldUseSplitPayment(ocs, 'GBP')).toBe(false);
    });

    it('keeps only UK live methods in each section', () => {
        expect(SPLIT_PAYMENT_METHOD_TYPES[SplitGroup.PayInFull]).toEqual(['card']);
        expect(SPLIT_PAYMENT_METHOD_TYPES[SplitGroup.SpreadTheCost]).toEqual([
            'klarna',
            'afterpay_clearpay',
        ]);
    });

    it('converts to minor units', () => {
        expect(toMinorUnits(349)).toBe(34900);
        expect(toMinorUnits(116.33)).toBe(11633);
        expect(toMinorUnits(0.1 + 0.2)).toBe(30);
    });

    it('excludes every known type except the group allow-list', () => {
        const full = getExcludedPaymentMethodTypes(SplitGroup.PayInFull);
        const spread = getExcludedPaymentMethodTypes(SplitGroup.SpreadTheCost);

        expect(full).toHaveLength(KNOWN_STRIPE_PAYMENT_METHOD_TYPES.length - 1);
        expect(full).not.toContain('card');
        expect(spread).toHaveLength(KNOWN_STRIPE_PAYMENT_METHOD_TYPES.length - 2);
        expect(spread).toContain('card');
        expect(spread).toContain('affirm');
        expect(spread).not.toContain('klarna');
        expect(spread).not.toContain('afterpay_clearpay');
    });
});
