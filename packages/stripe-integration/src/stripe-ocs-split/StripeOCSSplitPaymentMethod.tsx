import { type PaymentInitializeOptions } from '@bigcommerce/checkout-sdk';
import { noop, some } from 'lodash';
import React, {
    type FunctionComponent,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
} from 'react';

import { useThemeContext } from '@bigcommerce/checkout/contexts';
import { HostedWidgetPaymentComponent } from '@bigcommerce/checkout/hosted-widget-integration';
import {
    isInstrumentCardCodeRequiredSelector,
    isInstrumentCardNumberRequiredSelector,
} from '@bigcommerce/checkout/instrument-utils';
import { type PaymentMethodProps } from '@bigcommerce/checkout/payment-integration-api';
import { SplitGroup, toMinorUnits } from '@bigcommerce/checkout/stripe-utils';
import { AccordionContext, ChecklistSkeleton } from '@bigcommerce/checkout/ui';

import {
    CheckoutTheme,
    getAppearanceForOCSElement,
    getFonts,
} from '../stripe-ocs/getStripeOCSStyles';

import { createStripeOCSSplitPaymentStrategy } from './StripeOCSSplitPaymentStrategy';
import { type WithStripeOCSSplitInitializeOptions } from './stripeSplitTypes';

/* Copy: plain British English, no em dashes, lower-case instasmile. */
export const SPLIT_COPY = {
    payInFullHeading: 'Pay in full',
    payInFullNote: 'All transactions are secure and encrypted.',
    spreadHeading: 'Spread the cost',
    spreadIntro:
        'Choose a plan that works for you. The provider shows the full terms before you agree.',
    spreadStatus: "Subject to status. You'll apply securely with the provider.",
};

export const StripeOCSSplitPaymentMethod: FunctionComponent<PaymentMethodProps> = ({
    paymentForm,
    checkoutState,
    checkoutService,
    method,
    onUnhandledError = noop,
    ...rest
}) => {
    const collapseAll = useRef<() => void>();
    const updateAmount = useRef<(amount: number) => void>();
    const { onToggle, selectedItemId } = useContext(AccordionContext);
    const [isLoading, setIsLoading] = useState(false);
    const [isSpreadAvailable, setIsSpreadAvailable] = useState(true);
    const { enhancedThemeV1 } = useThemeContext();
    const methodSelector = `${method.gateway}-${method.id}`;
    const containerId = `${methodSelector}-component-field`;
    const payInFullContainerId = `${methodSelector}-pay-in-full`;
    const spreadContainerId = `${methodSelector}-spread-the-cost`;
    const spreadMessagingContainerId = `${methodSelector}-spread-the-cost-message`;

    const {
        hidePaymentSubmitButton,
        disableSubmit,
        setFieldValue,
        setSubmit,
        setValidationSchema,
    } = paymentForm;
    const instruments = checkoutState.data.getInstruments(method) || [];
    const {
        data: { getCheckout, getCart, isPaymentDataRequired },
        statuses: { isLoadingInstruments },
    } = checkoutState;
    const checkout = getCheckout();
    const cart = getCart();
    const outstanding = checkout ? checkout.outstandingBalance : 0;
    const amountInMinorUnits = toMinorUnits(outstanding || 0, cart?.currency.decimalPlaces ?? 2);

    // INFO: when another BigCommerce method (for example PayPal) is picked, collapse both elements.
    useEffect(() => {
        if (selectedItemId && selectedItemId !== methodSelector) {
            collapseAll.current?.();
        }
    }, [selectedItemId, methodSelector]);

    useEffect(() => {
        updateAmount.current?.(amountInMinorUnits);
    }, [amountInMinorUnits]);

    const renderSubmitButton = useCallback(() => {
        paymentForm.hidePaymentSubmitButton(method, false);
    }, [paymentForm, method]);

    const selectedItemIdRef = useRef(selectedItemId);
    const onToggleRef = useRef(onToggle);

    selectedItemIdRef.current = selectedItemId;
    onToggleRef.current = onToggle;

    // INFO: refs keep this callback stable, so the payment widget is not re-initialised on every toggle.
    const handleGroupSelect = useCallback(() => {
        if (selectedItemIdRef.current !== methodSelector) {
            onToggleRef.current(methodSelector);
        }
    }, [methodSelector]);

    const initializeSplitPayment = useCallback(
        async (options: PaymentInitializeOptions) => {
            setIsLoading(true);

            const theme = enhancedThemeV1 ? CheckoutTheme.ENHANCED_THEME_V1 : CheckoutTheme.DEFAULT;

            const splitOptions: PaymentInitializeOptions & WithStripeOCSSplitInitializeOptions = {
                ...options,
                integrations: [createStripeOCSSplitPaymentStrategy],
                stripeocssplit: {
                    payInFullContainerId,
                    spreadContainerId,
                    spreadMessagingContainerId,
                    appearance: getAppearanceForOCSElement(containerId, theme),
                    fonts: getFonts(),
                    onError: onUnhandledError,
                    render: renderSubmitButton,
                    onGroupSelect: handleGroupSelect,
                    onGroupUnavailable: (group: SplitGroup) => {
                        if (group === SplitGroup.SpreadTheCost) {
                            setIsSpreadAvailable(false);
                        }
                    },
                    handleCollapse: (collapse: () => void) => {
                        collapseAll.current = collapse;
                    },
                    handleAmountUpdate: (update: (amount: number) => void) => {
                        updateAmount.current = update;
                    },
                    togglePreloader: setIsLoading,
                },
            };

            return checkoutService.initializePayment(splitOptions);
        },
        [
            containerId,
            payInFullContainerId,
            spreadContainerId,
            spreadMessagingContainerId,
            enhancedThemeV1,
            checkoutService,
            onUnhandledError,
            renderSubmitButton,
            handleGroupSelect,
        ],
    );

    if (!isPaymentDataRequired()) {
        return null;
    }

    const renderSections = () => (
        <div className="sq-split" data-sq-split="1" data-test="stripe-ocs-split">
            <section
                aria-labelledby={`${payInFullContainerId}-heading`}
                className="sq-split-section sq-split-section--full"
                data-sq-split-group={SplitGroup.PayInFull}
            >
                <h3 className="sq-split-heading" id={`${payInFullContainerId}-heading`}>
                    {SPLIT_COPY.payInFullHeading}
                </h3>
                <div className="sq-split-element" id={payInFullContainerId} />
                <p className="sq-split-note">{SPLIT_COPY.payInFullNote}</p>
            </section>
            <section
                aria-labelledby={`${spreadContainerId}-heading`}
                className="sq-split-section sq-split-section--spread"
                data-sq-split-group={SplitGroup.SpreadTheCost}
                hidden={!isSpreadAvailable}
            >
                <h3 className="sq-split-heading" id={`${spreadContainerId}-heading`}>
                    {SPLIT_COPY.spreadHeading}
                </h3>
                <p className="sq-split-intro">{SPLIT_COPY.spreadIntro}</p>
                <div className="sq-split-message" id={spreadMessagingContainerId} />
                <div className="sq-split-element" id={spreadContainerId} />
                <p className="sq-split-status">{SPLIT_COPY.spreadStatus}</p>
            </section>
        </div>
    );

    // INFO: hidden elements whose computed styles feed the Stripe appearance (same as the standard OCS component).
    const renderStylingElements = () => (
        <div style={{ display: 'none' }}>
            <div
                className="form-checklist-item optimizedCheckout-form-checklist-item"
                id={`${containerId}--accordion-header`}
            >
                <input
                    className="form-checklist-checkbox optimizedCheckout-form-checklist-checkbox"
                    id={`${containerId}-radio-input`}
                    type="radio"
                />
                <div className="form-label optimizedCheckout-form-label sub-header" />
            </div>
            <div
                className="form-checklist-item optimizedCheckout-form-checklist-item form-checklist-item--selected optimizedCheckout-form-checklist-item--selected"
                id={`${containerId}--accordion-header-selected`}
            >
                <div className="form-checklist-header--selected">
                    <input
                        className="form-checklist-checkbox optimizedCheckout-form-checklist-checkbox"
                        defaultChecked
                        id={`${containerId}-radio-input-selected`}
                        type="radio"
                    />
                    <div className="form-label optimizedCheckout-form-label" />
                </div>
            </div>
            <div className="optimizedCheckout-form-input" id={`${containerId}--input`}>
                <div className="form-field--error">
                    <div className="optimizedCheckout-form-label" id={`${containerId}--error`} />
                </div>
                <div className="optimizedCheckout-form-label" id={`${containerId}--label`} />
            </div>
        </div>
    );

    return (
        <>
            <style>
                {`
                    .custom-checklist-item#radio-${methodSelector} { border: none; }
                    .sq-split { padding: 16px 16px 0; }
                    .sq-split-section { margin: 0 0 24px; }
                    .sq-split-section[hidden] { display: none; }
                    .sq-split-heading { margin: 0 0 8px; font-size: 16px; font-weight: 700; line-height: 1.3; }
                    .sq-split-intro, .sq-split-note, .sq-split-status { margin: 8px 0 0; font-size: 13px; line-height: 1.45; color: #4A5565; }
                    .sq-split-intro { margin: 0 0 12px; }
                    .sq-split-message:empty { display: none; }
                    .sq-split-message { margin: 0 0 12px; }
                    @media (min-width: 801px) {
                        .sq-split-section { margin-bottom: 28px; }
                        .sq-split-heading { font-size: 17px; }
                    }
                `}
            </style>
            {isLoading && (
                <div data-test="stripe-accordion-skeleton" style={{ padding: '10px 18px' }}>
                    <ChecklistSkeleton />
                </div>
            )}

            <HostedWidgetPaymentComponent
                {...rest}
                containerId={containerId}
                deinitializePayment={checkoutService.deinitializePayment}
                disableSubmit={disableSubmit}
                hideContentWhenSignedOut
                hidePaymentSubmitButton={hidePaymentSubmitButton}
                initializePayment={initializeSplitPayment}
                instruments={instruments}
                isInstrumentCardCodeRequired={isInstrumentCardCodeRequiredSelector(checkoutState)}
                isInstrumentCardNumberRequired={isInstrumentCardNumberRequiredSelector(
                    checkoutState,
                )}
                isInstrumentFeatureAvailable={false}
                isLoadingInstruments={isLoadingInstruments()}
                isPaymentDataRequired={isPaymentDataRequired()}
                isSignedIn={some(checkout?.payments, { providerId: method.id })}
                loadInstruments={checkoutService.loadInstruments}
                method={method}
                renderCustomPaymentForm={renderSections}
                setFieldValue={setFieldValue}
                setSubmit={setSubmit}
                setValidationSchema={setValidationSchema}
                shouldRenderCustomInstrument
                signOut={checkoutService.signOutCustomer}
            />
            {renderStylingElements()}
        </>
    );
};
