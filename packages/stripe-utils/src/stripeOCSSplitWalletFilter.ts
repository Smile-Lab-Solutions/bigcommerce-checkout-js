import { type PaymentMethod } from '@bigcommerce/checkout-sdk';

import { type PaymentMethodFilter } from '@bigcommerce/checkout/payment-integration-api';

import {
    DUPLICATE_WALLET_METHOD_IDS,
    isStripeOCSMethod,
    shouldUseSplitPayment,
} from './stripeOCSSplitConfig';

/**
 * instasmile UK: in the split layout, Apple Pay and Google Pay are rows inside the "Pay in full"
 * Stripe Payment Element. BigCommerce's separate Apple Pay / Google Pay methods would show the same
 * wallets twice, so they are removed while the split layout is on. Other currencies are unchanged.
 */
const stripeOCSSplitWalletFilter: PaymentMethodFilter = {
    name: 'stripeOCSSplitWalletFilter',
    apply(methods: PaymentMethod[], { checkout }) {
        const ocs = methods.find((method) => isStripeOCSMethod(method));

        if (!ocs || !shouldUseSplitPayment(ocs, checkout.cart.currency.code)) {
            return methods;
        }

        return methods.filter((method) => !DUPLICATE_WALLET_METHOD_IDS.includes(method.id));
    },
};

export default stripeOCSSplitWalletFilter;
