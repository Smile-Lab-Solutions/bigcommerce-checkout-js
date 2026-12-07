import { type PaymentMethod } from '@bigcommerce/checkout-sdk';

/**
 * instasmile UK split checkout: PayPal stays a BigCommerce payment method (PayPal Commerce, direct to
 * PayPal, not through Stripe). In the split layout the BigCommerce list items for these methods are
 * hidden and their content (the PayPal button) is shown inside our own "PayPal" and "PayPal Pay in 3"
 * rows through a portal.
 */
export const SPLIT_PAYPAL_METHOD_IDS = {
    paypal: 'paypalcommerce',
    payLater: 'paypalcommercecredit',
};

export function getSplitPayPalContainerId(methodId: string): string {
    return `sq-split-paypal-${methodId}`;
}

export function isSplitPayPalMethod(method: Pick<PaymentMethod, 'id'>): boolean {
    return Object.values(SPLIT_PAYPAL_METHOD_IDS).includes(method.id);
}

/* The text on BigCommerce's place order button follows the picked row ("Continue to Klarna"). */
type Listener = () => void;

let submitLabel: string | undefined;
const listeners = new Set<Listener>();

export function setSplitSubmitLabel(label?: string): void {
    if (label === submitLabel) {
        return;
    }

    submitLabel = label;
    listeners.forEach((listener) => listener());
}

export function getSplitSubmitLabel(): string | undefined {
    return submitLabel;
}

export function subscribeSplitSubmitLabel(listener: Listener): () => void {
    listeners.add(listener);

    return () => {
        listeners.delete(listener);
    };
}
