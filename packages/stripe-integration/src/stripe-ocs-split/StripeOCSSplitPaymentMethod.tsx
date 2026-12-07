/* eslint-disable @typescript-eslint/naming-convention */
import { type PaymentInitializeOptions } from '@bigcommerce/checkout-sdk';
import { noop, some } from 'lodash';
import React, {
    type FunctionComponent,
    type ReactNode,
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
import {
    getSplitPayPalContainerId,
    setSplitSubmitLabel,
    SPLIT_PAYPAL_METHOD_IDS,
    SplitGroup,
    SplitRow,
    SPREAD_INSTALMENTS,
    toMinorUnits,
} from '@bigcommerce/checkout/stripe-utils';
import { AccordionContext, ChecklistSkeleton } from '@bigcommerce/checkout/ui';

import {
    CheckoutTheme,
    getAppearanceForOCSElement,
    getFonts,
} from '../stripe-ocs/getStripeOCSStyles';

import {
    LOGO_AMEX,
    LOGO_APPLE_PAY,
    LOGO_GOOGLE_PAY,
    LOGO_MASTERCARD,
    LOGO_PAYPAL,
    LOGO_VISA,
} from './splitLogos';
import { createStripeOCSSplitPaymentStrategy } from './StripeOCSSplitPaymentStrategy';
import { type WithStripeOCSSplitInitializeOptions } from './stripeSplitTypes';

/* Copy: plain British English, no em dashes, lower-case instasmile. */
export const SPLIT_COPY = {
    payInFullHeading: 'Pay in full',
    payInFullIntro: 'Pay now by card, Apple Pay or Google Pay.',
    payInFullNote: 'All transactions are secure and encrypted.',
    spreadHeading: 'Spread the cost',
    spreadIntro:
        'Choose a plan that works for you. The provider shows the full terms before you agree.',
    spreadStatus: "Subject to status. You'll apply securely with the provider.",
    cardLabel: 'Card',
    cardNumberLabel: 'Card number',
    cardExpiryLabel: 'Expiry date',
    cardCvcLabel: 'Security code',
    applePayLabel: 'Apple Pay',
    applePayHint: 'Tap the Apple Pay button to confirm with Face ID or Touch ID.',
    applePayUnsupported: 'Open on an iPhone or Safari to use Apple Pay.',
    googlePayLabel: 'Google Pay',
    googlePayHint: 'Tap the Google Pay button to confirm.',
    googlePayUnsupported: 'Available in Chrome or on Android.',
    paypalLabel: 'PayPal',
    paypalHint: 'Use the PayPal button to log in and pay. You will be brought back here.',
    paypalPayInThreeTitle: 'Pay in 3',
    paypalPayInThreeHint:
        'Use the PayPal button to continue. PayPal shows the full terms before you agree.',
    testSiteOnly: 'Not available on the test site.',
    klarnaTitle: 'Pay in 3 or in 30 days',
    klarnaHint:
        'You will continue to Klarna to apply. Klarna shows the full terms before you agree.',
    clearpayTitle: 'Pay in 4',
    clearpayHint:
        'You will continue to Clearpay to apply. Clearpay shows the full terms before you agree.',
};

const DEFAULT_ROW = SplitRow.Card;
const PAYPAL_ROW = 'paypal';
const PAYPAL_PAY_IN_3_ROW = 'paypal_pay_in_3';

type UiRow = SplitRow | typeof PAYPAL_ROW | typeof PAYPAL_PAY_IN_3_ROW;

const ROW_ORDER_FULL: UiRow[] = [SplitRow.Card, SplitRow.ApplePay, SplitRow.GooglePay, PAYPAL_ROW];
const ROW_ORDER_SPREAD: UiRow[] = [SplitRow.Klarna, PAYPAL_PAY_IN_3_ROW, SplitRow.Clearpay];

function isTestSite(): boolean {
    return /sandbox|localhost/i.test(window.location.hostname);
}

function formatPounds(minorUnits: number): string {
    return `£${(minorUnits / 100).toFixed(2)}`;
}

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
    const selectRowRef = useRef<(row: SplitRow) => void>();
    const { onToggle, selectedItemId } = useContext(AccordionContext);
    const [isLoading, setIsLoading] = useState(false);
    const [isReady, setIsReady] = useState(false);
    const [selectedRow, setSelectedRow] = useState<SplitRow>(DEFAULT_ROW);
    const [unavailable, setUnavailable] = useState<SplitRow[]>([]);
    const [wallets, setWallets] = useState({ apple_pay: false, google_pay: false });
    const { enhancedThemeV1 } = useThemeContext();
    const methodSelector = `${method.gateway}-${method.id}`;
    const containerId = `${methodSelector}-component-field`;
    const idFor = (suffix: string) => `${methodSelector}-${suffix}`;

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
    const isMethodActive = selectedItemId === methodSelector;
    const availableMethods = checkoutState.data.getPaymentMethods() || [];
    const hasPayPal = availableMethods.some((item) => item.id === SPLIT_PAYPAL_METHOD_IDS.paypal);
    const hasPayLater = availableMethods.some(
        (item) => item.id === SPLIT_PAYPAL_METHOD_IDS.payLater,
    );
    const isPayPalSelected = selectedItemId === SPLIT_PAYPAL_METHOD_IDS.paypal;
    const isPayLaterSelected = selectedItemId === SPLIT_PAYPAL_METHOD_IDS.payLater;

    const paymentFormRef = useRef(paymentForm);

    paymentFormRef.current = paymentForm;

    // INFO: when another BigCommerce method (for example PayPal) is picked, unmount the Stripe elements.
    useEffect(() => {
        if (selectedItemId && selectedItemId !== methodSelector) {
            collapseAll.current?.();
        }
    }, [selectedItemId, methodSelector]);

    // INFO: mount the picked row once Stripe is ready, and again when the method is picked again.
    useEffect(() => {
        if (isReady && isMethodActive) {
            selectRowRef.current?.(selectedRow);
        }
    }, [isReady, isMethodActive, selectedRow]);

    // INFO: BigCommerce's place order button reads "Continue to Klarna" or "Continue to Clearpay" for those rows.
    useEffect(() => {
        const labels: Partial<Record<SplitRow, string>> = {
            [SplitRow.Klarna]: 'Klarna',
            [SplitRow.Clearpay]: 'Clearpay',
        };

        setSplitSubmitLabel(isMethodActive ? labels[selectedRow] : undefined);

        return () => setSplitSubmitLabel(undefined);
    }, [isMethodActive, selectedRow]);

    useEffect(() => {
        updateAmount.current?.(amountInMinorUnits);
    }, [amountInMinorUnits]);

    const renderSubmitButton = useCallback(() => {
        paymentFormRef.current.hidePaymentSubmitButton(method, false);
    }, [method]);

    const setSubmitHidden = useCallback(
        (hidden: boolean) => {
            paymentFormRef.current.hidePaymentSubmitButton(method, hidden);
        },
        [method],
    );

    const requestSubmit = useCallback(() => {
        paymentFormRef.current.submitForm();
    }, []);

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

    const rowContainerIds: Record<SplitRow, string> = {
        [SplitRow.Card]: idFor('row-card'),
        [SplitRow.ApplePay]: idFor('row-apple-pay'),
        [SplitRow.GooglePay]: idFor('row-google-pay'),
        [SplitRow.Klarna]: idFor('row-klarna'),
        [SplitRow.Clearpay]: idFor('row-clearpay'),
    };
    const cardContainerIds = {
        number: idFor('card-number'),
        expiry: idFor('card-expiry'),
        cvc: idFor('card-cvc'),
        error: idFor('card-error'),
    };
    const walletProbeContainerId = idFor('wallet-probe');

    const initializeSplitPayment = useCallback(
        async (options: PaymentInitializeOptions) => {
            setIsLoading(true);
            setIsReady(false);

            const theme = enhancedThemeV1 ? CheckoutTheme.ENHANCED_THEME_V1 : CheckoutTheme.DEFAULT;

            const splitOptions: PaymentInitializeOptions & WithStripeOCSSplitInitializeOptions = {
                ...options,
                integrations: [createStripeOCSSplitPaymentStrategy],
                stripeocssplit: {
                    rowContainerIds,
                    cardContainerIds,
                    walletProbeContainerId,
                    appearance: getAppearanceForOCSElement(containerId, theme),
                    fonts: getFonts(),
                    onError: onUnhandledError,
                    render: renderSubmitButton,
                    onGroupSelect: handleGroupSelect,
                    onReady: () => setIsReady(true),
                    handleRowSelect: (select: (row: SplitRow) => void) => {
                        selectRowRef.current = select;
                    },
                    onWalletAvailability: setWallets,
                    onRowUnavailable: (row: SplitRow) => {
                        setUnavailable((current) => [...current, row]);
                        setSelectedRow((current) => (current === row ? DEFAULT_ROW : current));
                    },
                    setSubmitHidden,
                    requestSubmit,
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
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [
            containerId,
            enhancedThemeV1,
            checkoutService,
            onUnhandledError,
            renderSubmitButton,
            handleGroupSelect,
            setSubmitHidden,
            requestSubmit,
        ],
    );

    if (!isPaymentDataRequired()) {
        return null;
    }

    interface RowState {
        visible: boolean;
        disabled: boolean;
        note?: string;
    }

    const getRowState = (row: UiRow): RowState => {
        if (row === SplitRow.ApplePay) {
            return wallets.apple_pay
                ? { visible: true, disabled: false }
                : { visible: true, disabled: true, note: SPLIT_COPY.applePayUnsupported };
        }

        if (row === SplitRow.GooglePay) {
            return wallets.google_pay
                ? { visible: true, disabled: false }
                : { visible: true, disabled: true, note: SPLIT_COPY.googlePayUnsupported };
        }

        if (row === PAYPAL_ROW || row === PAYPAL_PAY_IN_3_ROW) {
            const present = row === PAYPAL_ROW ? hasPayPal : hasPayLater;

            if (present) {
                return { visible: true, disabled: false };
            }

            // INFO: on the live store a missing PayPal method hides the row. The test site shows it greyed so the design can be reviewed.
            return isTestSite()
                ? { visible: true, disabled: true, note: SPLIT_COPY.testSiteOnly }
                : { visible: false, disabled: true };
        }

        return { visible: !unavailable.includes(row), disabled: false };
    };

    const isRowOn = (row: UiRow) => {
        if (row === PAYPAL_ROW) {
            return isPayPalSelected;
        }

        if (row === PAYPAL_PAY_IN_3_ROW) {
            return isPayLaterSelected;
        }

        return !isPayPalSelected && !isPayLaterSelected && selectedRow === row;
    };

    const handlePick = (row: UiRow) => {
        if (row === PAYPAL_ROW) {
            onToggle(SPLIT_PAYPAL_METHOD_IDS.paypal);
        } else if (row === PAYPAL_PAY_IN_3_ROW) {
            onToggle(SPLIT_PAYPAL_METHOD_IDS.payLater);
        } else {
            setSelectedRow(row);

            if (!isMethodActive) {
                onToggle(methodSelector);
            }
        }
    };

    const renderRow = (
        row: UiRow,
        title: string,
        mark: ReactNode,
        body: ReactNode,
        hint?: string,
    ) => {
        const state = getRowState(row);
        const isOn = !state.disabled && isRowOn(row);
        const inputId = idFor(`radio-${row}`);

        return (
            <div
                className={`sq-row${isOn ? ' is-on' : ''}${state.disabled ? ' is-disabled' : ''}`}
                data-sq-row={row}
                key={row}
            >
                <label className="sq-row__label" htmlFor={inputId}>
                    <input
                        checked={isOn}
                        className="sq-row__radio"
                        disabled={state.disabled}
                        id={inputId}
                        name={idFor('choice')}
                        onChange={() => handlePick(row)}
                        type="radio"
                        value={row}
                    />
                    <span className="sq-row__name">
                        {title}
                        {state.note || hint ? <small>{state.note || hint}</small> : null}
                    </span>
                    <span className="sq-row__mark">{mark}</span>
                </label>
                <div className="sq-row__body" hidden={!isOn}>
                    {body}
                </div>
            </div>
        );
    };

    const instalment = (row: SplitRow) => {
        const count = SPREAD_INSTALMENTS[row] || 1;

        return `${count} interest-free payments of ${formatPounds(
            Math.round(amountInMinorUnits / count),
        )}`;
    };

    const cardBody = (
        <div className="sq-card">
            <div className="sq-field">
                <span className="sq-field__label">{SPLIT_COPY.cardNumberLabel}</span>
                <div className="sq-input" id={cardContainerIds.number} />
            </div>
            <div className="sq-two">
                <div className="sq-field">
                    <span className="sq-field__label">{SPLIT_COPY.cardExpiryLabel}</span>
                    <div className="sq-input" id={cardContainerIds.expiry} />
                </div>
                <div className="sq-field">
                    <span className="sq-field__label">{SPLIT_COPY.cardCvcLabel}</span>
                    <div className="sq-input" id={cardContainerIds.cvc} />
                </div>
            </div>
            <p className="sq-card__error" hidden id={cardContainerIds.error} role="alert" />
        </div>
    );

    const walletBody = (row: SplitRow, hint: string) => (
        <div className="sq-wallet">
            <div className="sq-wallet__button" id={rowContainerIds[row]} />
            <p className="sq-hint">{hint}</p>
        </div>
    );

    const spreadBody = (row: SplitRow, hint: string) => (
        <div className="sq-spread">
            <p className="sq-hint">{hint}</p>
            <div className="sq-spread__element" id={rowContainerIds[row]} />
        </div>
    );

    const paypalBody = (methodId: string, hint: string) => (
        <div className="sq-paypal">
            <p className="sq-hint">{hint}</p>
            <div className="sq-paypal__button" id={getSplitPayPalContainerId(methodId)} />
        </div>
    );

    const renderFullRow = (row: UiRow) => {
        switch (row) {
            case SplitRow.Card:
                return renderRow(
                    row,
                    SPLIT_COPY.cardLabel,
                    <>
                        <img alt="Visa" height="22" src={LOGO_VISA} />
                        <img alt="Mastercard" height="22" src={LOGO_MASTERCARD} />
                        <img alt="American Express" height="22" src={LOGO_AMEX} />
                    </>,
                    cardBody,
                );

            case SplitRow.ApplePay:
                return renderRow(
                    row,
                    SPLIT_COPY.applePayLabel,
                    <img alt="" height="22" src={LOGO_APPLE_PAY} />,
                    walletBody(row, SPLIT_COPY.applePayHint),
                );

            case SplitRow.GooglePay:
                return renderRow(
                    row,
                    SPLIT_COPY.googlePayLabel,
                    <img alt="" height="20" src={LOGO_GOOGLE_PAY} />,
                    walletBody(row, SPLIT_COPY.googlePayHint),
                );

            default:
                return renderRow(
                    row,
                    SPLIT_COPY.paypalLabel,
                    <img alt="" height="20" src={LOGO_PAYPAL} />,
                    paypalBody(SPLIT_PAYPAL_METHOD_IDS.paypal, SPLIT_COPY.paypalHint),
                );
        }
    };

    const renderSpreadRow = (row: UiRow) => {
        switch (row) {
            case SplitRow.Klarna:
                return renderRow(
                    row,
                    SPLIT_COPY.klarnaTitle,
                    <span className="sq-pill sq-pill--klarna">Klarna</span>,
                    spreadBody(row, SPLIT_COPY.klarnaHint),
                    instalment(row),
                );

            case SplitRow.Clearpay:
                return renderRow(
                    row,
                    SPLIT_COPY.clearpayTitle,
                    <span className="sq-pill sq-pill--clearpay">Clearpay</span>,
                    spreadBody(row, SPLIT_COPY.clearpayHint),
                    instalment(row),
                );

            default:
                return renderRow(
                    row,
                    SPLIT_COPY.paypalPayInThreeTitle,
                    <img alt="PayPal" height="20" src={LOGO_PAYPAL} />,
                    paypalBody(SPLIT_PAYPAL_METHOD_IDS.payLater, SPLIT_COPY.paypalPayInThreeHint),
                );
        }
    };

    const renderSections = () => (
        <div className="sq-split" data-sq-split="1" data-test="stripe-ocs-split">
            <section
                aria-labelledby={idFor('full-heading')}
                className="sq-split-section sq-split-section--full"
                data-sq-split-group={SplitGroup.PayInFull}
            >
                <h3 className="sq-split-heading" id={idFor('full-heading')}>
                    {SPLIT_COPY.payInFullHeading}
                </h3>
                <p className="sq-split-intro">{SPLIT_COPY.payInFullIntro}</p>
                <div aria-labelledby={idFor('full-heading')} className="sq-rows" role="radiogroup">
                    {ROW_ORDER_FULL.filter((row) => getRowState(row).visible).map(renderFullRow)}
                </div>
                <p className="sq-split-note">{SPLIT_COPY.payInFullNote}</p>
            </section>
            <section
                aria-labelledby={idFor('spread-heading')}
                className="sq-split-section sq-split-section--spread"
                data-sq-split-group={SplitGroup.SpreadTheCost}
                hidden={!ROW_ORDER_SPREAD.some((row) => getRowState(row).visible)}
            >
                <h3 className="sq-split-heading" id={idFor('spread-heading')}>
                    {SPLIT_COPY.spreadHeading}
                </h3>
                <p className="sq-split-intro">{SPLIT_COPY.spreadIntro}</p>
                <div
                    aria-labelledby={idFor('spread-heading')}
                    className="sq-rows"
                    role="radiogroup"
                >
                    {ROW_ORDER_SPREAD.filter((row) => getRowState(row).visible).map(
                        renderSpreadRow,
                    )}
                </div>
                <p className="sq-split-status">{SPLIT_COPY.spreadStatus}</p>
            </section>
            <div aria-hidden="true" className="sq-probe" id={walletProbeContainerId} />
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
                    .sq-split { padding: 16px 16px 0; font-family: inherit; color: #14181E; }
                    .sq-split-section { margin: 0 0 24px; }
                    .sq-split-section[hidden], .sq-row__body[hidden], .sq-card__error[hidden] { display: none; }
                    .sq-split-heading { margin: 0 0 4px; font-size: 17px; font-weight: 800; line-height: 1.3; }
                    .sq-split-intro { margin: 0 0 10px; font-size: 13px; line-height: 1.45; color: #454749; }
                    .sq-split-note, .sq-split-status { margin: 10px 0 0; font-size: 13px; line-height: 1.45; color: #454749; }
                    .sq-rows { border: 1px solid #E5E7EB; border-radius: 12px; overflow: hidden; background: #fff; }
                    .sq-row { border-top: 1px solid #E5E7EB; }
                    .sq-row:first-child { border-top: 0; }
                    .sq-row.is-on { background: #F4F9FB; }
                    .sq-row.is-disabled { opacity: .6; }
                    .sq-row.is-disabled .sq-row__label { cursor: not-allowed; }
                    .sq-row.is-disabled .sq-row__mark img { filter: grayscale(1); }
                    .sq-row__label { display: flex; align-items: center; gap: 12px; padding: 14px; min-height: 56px; margin: 0; cursor: pointer; }
                    .sq-row__radio { width: 20px; height: 20px; margin: 0; flex: none; accent-color: #14181E; }
                    .sq-row__name { flex: 1; min-width: 0; font-weight: 600; font-size: 15px; line-height: 1.3; }
                    .sq-row__name small { display: block; margin-top: 2px; font-weight: 400; font-size: 13px; color: #454749; }
                    .sq-row__mark { flex: none; display: flex; align-items: center; gap: 4px; }
                    .sq-row__mark img { height: 22px; width: auto; }
                    .sq-row__body { padding: 0 14px 16px 46px; font-size: 14px; color: #3D4350; }
                    .sq-field { margin: 0 0 12px; }
                    .sq-field__label { display: block; margin: 0 0 4px; font-size: 14px; color: #30313D; }
                    .sq-input { height: 48px; padding: 14px 12px; background: #fff; border: 1px solid #D1D5DB; border-radius: 8px; box-shadow: 0 1px 2px rgba(0,0,0,.04); box-sizing: border-box; }
                    .sq-input.is-focus { border-color: #14181E; box-shadow: 0 0 0 2px rgba(20,24,30,.15); }
                    .sq-input.is-invalid { border-color: #B42318; }
                    .sq-two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
                    .sq-card__error { margin: 0; font-size: 13px; color: #B42318; }
                    .sq-paypal__button { min-height: 8px; }
                    .sq-hint { margin: 0 0 8px; font-size: 14px; color: #3D4350; }
                    .sq-wallet__button { min-height: 48px; margin: 0 0 8px; }
                    .sq-spread__element { position: absolute; left: -9999px; width: 320px; height: 1px; overflow: hidden; }
                    .sq-pill { display: inline-flex; align-items: center; justify-content: center; height: 24px; padding: 0 10px; border-radius: 6px; font-size: 13px; font-weight: 800; letter-spacing: -.01em; white-space: nowrap; }
                    .sq-pill--klarna { background: #FFB3C7; color: #0B051D; }
                    .sq-pill--clearpay { background: #B2FCE4; color: #000; }
                    .sq-probe { position: absolute; left: -9999px; top: 0; width: 320px; height: 48px; overflow: hidden; }
                    @media (min-width: 801px) {
                        .sq-split-section { margin-bottom: 28px; }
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
