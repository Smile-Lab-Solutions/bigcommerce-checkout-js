/**
 * instasmile UK: split Stripe payment step ("Pay in full" and "Spread the cost").
 *
 * BigCommerce exposes Stripe as ONE payment method (`stripeocs` / `optimized_checkout`) with one
 * PaymentIntent client secret. Stripe Optimized Checkout then renders every Stripe payment method in
 * a single Payment Element. To show two separate sections we mount two Payment Elements, each in its
 * own Elements group created in deferred-intent mode (`mode: 'payment'`), and confirm whichever one
 * the shopper used against the PaymentIntent BigCommerce already created (Stripe "collect payment
 * details before creating an Intent" flow).
 *
 * BigCommerce creates that PaymentIntent with automatic payment methods, so the Elements groups
 * must use dynamic payment methods too. Stripe rejects confirmation if Elements used an explicit
 * `paymentMethodTypes` list. Each group therefore narrows the dashboard list with
 * `excludedPaymentMethodTypes` (every known Stripe type that is not in the group's allow-list).
 */
import { type Checkout, type PaymentMethod, type StoreConfig } from '@bigcommerce/checkout-sdk';

export const STRIPE_OCS_GATEWAY = 'stripeocs';
export const STRIPE_OCS_METHOD_ID = 'optimized_checkout';

export enum SplitGroup {
    PayInFull = 'full',
    SpreadTheCost = 'spread',
}

/**
 * Stripe payment method types per section. Only methods that are live on UK checkout are listed.
 * Apple Pay and Google Pay are card wallets, so they come with `card` (wallets set to `auto`).
 * Affirm, Revolut Pay and Amazon Pay are switched on in the Stripe test account but are not live
 * on UK, so they are deliberately left out.
 */
export const SPLIT_PAYMENT_METHOD_TYPES: Record<SplitGroup, string[]> = {
    [SplitGroup.PayInFull]: ['card'],
    [SplitGroup.SpreadTheCost]: ['klarna', 'afterpay_clearpay'],
};

/**
 * Every Stripe payment method type that can appear in a Payment Element (Stripe API reference,
 * PaymentMethod `type` enum, December 2026, checked against Stripe.js validation). `link` is not
 * accepted here; Link is kept off with `wallets.link: 'never'`. Used to build each group's exclusion list. If Stripe
 * adds a new type and it is switched on in the dashboard, add it here so it stays out of both groups.
 */
export const KNOWN_STRIPE_PAYMENT_METHOD_TYPES = [
    'acss_debit',
    'affirm',
    'afterpay_clearpay',
    'alipay',
    'alma',
    'amazon_pay',
    'au_becs_debit',
    'bacs_debit',
    'bancontact',
    'billie',
    'bizum',
    'blik',
    'boleto',
    'card',
    'cashapp',
    'crypto',
    'eps',
    'fpx',
    'giropay',
    'grabpay',
    'ideal',
    'kakao_pay',
    'klarna',
    'konbini',
    'kr_card',
    'mb_way',
    'mobilepay',
    'multibanco',
    'naver_pay',
    'nz_bank_account',
    'oxxo',
    'pay_by_bank',
    'payco',
    'paynow',
    'paypal',
    'paypay',
    'payto',
    'pix',
    'promptpay',
    'revolut_pay',
    'samsung_pay',
    'satispay',
    'scalapay',
    'sepa_debit',
    'sequra',
    'sofort',
    'sunbit',
    'swish',
    'twint',
    'upi',
    'us_bank_account',
    'wechat_pay',
    'wero',
    'zip',
];

/**
 * Rows of the split layout. Each row is one instasmile-styled radio row; the section it belongs to is
 * fixed here. Card uses Stripe's separate card number, expiry and security code fields (static logos,
 * no cycling brand icon). Apple Pay and Google Pay use Stripe's Express Checkout Element and are
 * shown only when the device supports them. Klarna and Clearpay mount a Payment Element limited to
 * that one method when the row is picked.
 */
export enum SplitRow {
    Card = 'card',
    ApplePay = 'apple_pay',
    GooglePay = 'google_pay',
    Klarna = 'klarna',
    Clearpay = 'afterpay_clearpay',
}

export const SPLIT_ROWS: Record<SplitGroup, SplitRow[]> = {
    [SplitGroup.PayInFull]: [SplitRow.Card, SplitRow.ApplePay, SplitRow.GooglePay],
    [SplitGroup.SpreadTheCost]: [SplitRow.Klarna, SplitRow.Clearpay],
};

export const WALLET_ROWS: SplitRow[] = [SplitRow.ApplePay, SplitRow.GooglePay];

/** Rows that mount a Payment Element limited to a single Stripe payment method type. */
export const PAYMENT_ELEMENT_ROWS: SplitRow[] = [SplitRow.Klarna, SplitRow.Clearpay];

export function getRowGroup(row: SplitRow): SplitGroup {
    return SPLIT_ROWS[SplitGroup.PayInFull].includes(row)
        ? SplitGroup.PayInFull
        : SplitGroup.SpreadTheCost;
}

export function isWalletRow(row: SplitRow): boolean {
    return WALLET_ROWS.includes(row);
}

/** Every known Stripe type except the one this row uses, for a single-method Payment Element. */
export function getExcludedPaymentMethodTypesForRow(row: SplitRow): string[] {
    return KNOWN_STRIPE_PAYMENT_METHOD_TYPES.filter((type) => type !== row);
}

/** Card networks the card row refuses (Stripe's `brand` values). Visa, Mastercard and Amex are fine. */
export const BLOCKED_CARD_BRANDS = ['discover', 'diners', 'jcb', 'unionpay'];

/** Instalment count shown on each spread row (Klarna Pay in 3, Clearpay Pay in 4). */
export const SPREAD_INSTALMENTS: Partial<Record<SplitRow, number>> = {
    [SplitRow.Klarna]: 3,
    [SplitRow.Clearpay]: 4,
};

/** Stripe types to hide in a group: everything known that is not in the group's allow-list. */
export function getExcludedPaymentMethodTypes(group: SplitGroup): string[] {
    const allowed = SPLIT_PAYMENT_METHOD_TYPES[group];

    return KNOWN_STRIPE_PAYMENT_METHOD_TYPES.filter((type) => !allowed.includes(type));
}

/** BigCommerce wallet methods that duplicate the Apple Pay / Google Pay rows inside "Pay in full". */
export const DUPLICATE_WALLET_METHOD_IDS = ['applepay', 'googlepaystripeocs', 'googlepaystripeupe'];

export const SPLIT_CURRENCY = 'GBP';

interface SplitWindow extends Window {
    sqCheckoutSplit?: boolean;
}

/**
 * Kill switch: the theme (or a tester) can set `window.sqCheckoutSplit = false`, or open checkout
 * with `?sqsplit=0`, to fall back to the standard Stripe Optimized Checkout element.
 */
export function isSplitKillSwitchOn(win: SplitWindow = window): boolean {
    try {
        if (win.sqCheckoutSplit === false) {
            return true;
        }

        return new URLSearchParams(win.location.search).get('sqsplit') === '0';
    } catch {
        return false;
    }
}

export function isSplitCurrency(currencyCode?: string): boolean {
    return currencyCode === SPLIT_CURRENCY;
}

export function isStripeOCSMethod(method?: Pick<PaymentMethod, 'gateway' | 'id'>): boolean {
    return !!method && method.gateway === STRIPE_OCS_GATEWAY && method.id === STRIPE_OCS_METHOD_ID;
}

/**
 * The split layout is used only when the shopper pays in GBP (UK store) through Stripe Optimized
 * Checkout and the kill switch is not on. USD and AUD checkouts are unchanged.
 */
export function shouldUseSplitPayment(
    method: Pick<PaymentMethod, 'gateway' | 'id'> | undefined,
    currencyCode: string | undefined,
): boolean {
    return isStripeOCSMethod(method) && isSplitCurrency(currencyCode) && !isSplitKillSwitchOn();
}

export function getCheckoutCurrencyCode(
    checkout?: Pick<Checkout, 'cart'>,
    config?: Pick<StoreConfig, 'shopperCurrency'>,
): string | undefined {
    return checkout?.cart.currency.code || config?.shopperCurrency.code;
}

/** Amount in minor units (pence) for Stripe. */
export function toMinorUnits(amount: number, decimalPlaces = 2): number {
    return Math.round(amount * 10 ** decimalPlaces);
}
