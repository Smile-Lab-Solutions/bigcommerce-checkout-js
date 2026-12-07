import {
    type CheckoutSelectors,
    type CheckoutService,
    createCheckoutService,
    createLanguageService,
    type PaymentMethod,
} from '@bigcommerce/checkout-sdk';
import { createStripeOCSPaymentStrategy } from '@bigcommerce/checkout-sdk/integrations/stripe';
import { render } from '@testing-library/react';
import { Formik } from 'formik';
import { noop } from 'lodash';
import React, { type FunctionComponent } from 'react';

import {
    CheckoutProvider,
    LocaleContext,
    type LocaleContextType,
    ThemeContext,
} from '@bigcommerce/checkout/contexts';
import { createLocaleContext } from '@bigcommerce/checkout/locale';
import { type PaymentMethodProps } from '@bigcommerce/checkout/payment-integration-api';
import {
    getCart,
    getCheckout,
    getPaymentFormServiceMock,
    getPaymentMethod,
    getStoreConfig,
} from '@bigcommerce/checkout/test-mocks';
import { screen } from '@bigcommerce/checkout/test-utils';
import { AccordionContext } from '@bigcommerce/checkout/ui';

import * as getStripeOCSStyles from '../stripe-ocs/getStripeOCSStyles';
import StripeOCSPaymentMethod from '../stripe-ocs/StripeOCSPaymentMethod';

import { SPLIT_COPY } from './StripeOCSSplitPaymentMethod';
import { createStripeOCSSplitPaymentStrategy } from './StripeOCSSplitPaymentStrategy';

describe('instasmile split Stripe payment step', () => {
    const methodId = 'optimized_checkout';
    const gatewayId = 'stripeocs';
    let checkoutService: CheckoutService;
    let checkoutState: CheckoutSelectors;
    let localeContext: LocaleContextType;
    let method: PaymentMethod;
    let props: PaymentMethodProps;
    let Test: FunctionComponent<PaymentMethodProps>;
    let initializePayment: jest.SpyInstance;

    const withCurrency = (code: string) => {
        const checkout = getCheckout();
        const cart = { ...getCart(), currency: { ...getCart().currency, code } };

        jest.spyOn(checkoutState.data, 'getCheckout').mockReturnValue({ ...checkout, cart });
        jest.spyOn(checkoutState.data, 'getCart').mockReturnValue(cart);
    };

    beforeEach(() => {
        checkoutService = createCheckoutService();
        checkoutState = checkoutService.getState();
        localeContext = createLocaleContext(getStoreConfig());
        method = {
            ...getPaymentMethod(),
            id: methodId,
            gateway: gatewayId,
            initializationData: { isCustomChecklistItem: true },
        };
        initializePayment = jest
            .spyOn(checkoutService, 'initializePayment')
            .mockResolvedValue(checkoutState);
        jest.spyOn(checkoutService, 'deinitializePayment').mockResolvedValue(checkoutState);
        jest.spyOn(checkoutState.data, 'getConfig').mockReturnValue(getStoreConfig());
        jest.spyOn(checkoutState.data, 'getInstruments').mockReturnValue([]);
        jest.spyOn(checkoutState.data, 'isPaymentDataRequired').mockReturnValue(true);
        jest.spyOn(getStripeOCSStyles, 'getAppearanceForOCSElement').mockReturnValue({});
        jest.spyOn(getStripeOCSStyles, 'getFonts').mockReturnValue([]);

        props = {
            method,
            checkoutService,
            checkoutState,
            paymentForm: getPaymentFormServiceMock(),
            language: createLanguageService(),
            onUnhandledError: jest.fn(),
        };

        Test = (p) => (
            <CheckoutProvider checkoutService={checkoutService}>
                <LocaleContext.Provider value={localeContext}>
                    <AccordionContext.Provider
                        value={{ onToggle: jest.fn(), selectedItemId: `${gatewayId}-${methodId}` }}
                    >
                        <Formik initialValues={{}} onSubmit={noop}>
                            <ThemeContext.Provider value={{ enhancedThemeV1: false }}>
                                <StripeOCSPaymentMethod {...p} />
                            </ThemeContext.Provider>
                        </Formik>
                    </AccordionContext.Provider>
                </LocaleContext.Provider>
            </CheckoutProvider>
        );
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('shows Pay in full and Spread the cost for GBP and uses the split strategy', () => {
        withCurrency('GBP');

        render(<Test {...props} />);

        expect(
            screen.getByRole('heading', { name: SPLIT_COPY.payInFullHeading }),
        ).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: SPLIT_COPY.spreadHeading })).toBeInTheDocument();
        expect(screen.getByText(SPLIT_COPY.payInFullIntro)).toBeInTheDocument();
        expect(screen.getByText(SPLIT_COPY.spreadIntro)).toBeInTheDocument();
        expect(screen.getByLabelText(/^Card/)).toBeInTheDocument();
        expect(screen.getByText(SPLIT_COPY.klarnaTitle)).toBeInTheDocument();
        expect(screen.getByText(SPLIT_COPY.clearpayTitle)).toBeInTheDocument();
        expect(screen.queryByText(/affirm|amazon|revolut/i)).not.toBeInTheDocument();
        expect(screen.getByText(SPLIT_COPY.spreadStatus)).toBeInTheDocument();
        expect(initializePayment).toHaveBeenCalledWith(
            expect.objectContaining({
                gatewayId,
                methodId,
                integrations: [createStripeOCSSplitPaymentStrategy],
                stripeocssplit: expect.objectContaining({
                    rowContainerIds: expect.objectContaining({
                        klarna: 'stripeocs-optimized_checkout-row-klarna',
                    }),
                    cardContainerIds: expect.objectContaining({
                        number: 'stripeocs-optimized_checkout-card-number',
                    }),
                }),
            }),
        );
    });

    it('always shows every row, greyed with a hint when a wallet or PayPal is unavailable', () => {
        withCurrency('GBP');
        jest.spyOn(checkoutState.data, 'getPaymentMethods').mockReturnValue([method]);

        render(<Test {...props} />);

        [
            /^Card/,
            /^Apple Pay/,
            /^Google Pay/,
            /^PayPal/,
            /^Pay in 3 or in 30 days/,
            /^Pay in 3 Not/,
            /^Pay in 4/,
        ].forEach((name) => {
            expect(screen.getByRole('radio', { name })).toBeInTheDocument();
        });
        expect(screen.getByText(SPLIT_COPY.applePayUnsupported)).toBeInTheDocument();
        expect(screen.getByText(SPLIT_COPY.googlePayUnsupported)).toBeInTheDocument();
        expect(screen.getAllByText(SPLIT_COPY.testSiteOnly)).toHaveLength(2);
        expect(screen.getByAltText('American Express')).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: /^PayPal/ })).toBeDisabled();
    });

    it('enables the PayPal rows when BigCommerce exposes PayPal and Pay Later', () => {
        withCurrency('GBP');
        jest.spyOn(checkoutState.data, 'getPaymentMethods').mockReturnValue([
            method,
            { ...getPaymentMethod(), id: 'paypalcommerce', gateway: undefined },
            { ...getPaymentMethod(), id: 'paypalcommercecredit', gateway: undefined },
        ]);

        render(<Test {...props} />);

        expect(screen.queryByText(SPLIT_COPY.testSiteOnly)).not.toBeInTheDocument();
        expect(screen.getByRole('radio', { name: /^PayPal/ })).toBeEnabled();
        expect(
            screen.getByRole('radio', { name: /^Pay in 3 Use|^Pay in 3$|^Pay in 3 PayPal/ }),
        ).toBeEnabled();
    });

    it.each(['USD', 'AUD'])('keeps the standard Stripe element for %s', (code) => {
        withCurrency(code);

        render(<Test {...props} />);

        expect(
            screen.queryByRole('heading', { name: SPLIT_COPY.payInFullHeading }),
        ).not.toBeInTheDocument();
        expect(initializePayment).toHaveBeenCalledWith(
            expect.objectContaining({
                integrations: expect.arrayContaining([createStripeOCSPaymentStrategy]),
                stripeocs: expect.any(Object),
            }),
        );
    });

    it('uses British English with no em dashes and no provider names in our copy', () => {
        const copy = Object.values(SPLIT_COPY).join(' ');

        expect(copy).not.toMatch(/[\u2013\u2014]/);
        expect(copy).not.toMatch(/afterpay|affirm|amazon|revolut/i);
        expect(`${SPLIT_COPY.paypalHint} ${SPLIT_COPY.paypalPayInThreeHint}`).not.toMatch(
            /interest|apr|credit|loan/i,
        );
        expect(copy).not.toMatch(/Instasmile/);
    });
});
