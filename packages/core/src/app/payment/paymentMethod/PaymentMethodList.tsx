import { type PaymentMethod } from '@bigcommerce/checkout-sdk';
import { find, noop } from 'lodash';
import React, {
    type FunctionComponent,
    memo,
    useCallback,
    useEffect,
    useMemo,
    useState,
} from 'react';
import { createPortal } from 'react-dom';

import { useCheckout, useLocale, useThemeContext } from '@bigcommerce/checkout/contexts';
import {
    getCheckoutCurrencyCode,
    getSplitPayPalContainerId,
    isSplitPayPalMethod,
    isStripeOCSMethod,
    shouldUseSplitPayment,
} from '@bigcommerce/checkout/stripe-utils';
import {
    Checklist,
    ChecklistItem,
    LoadingOverlay,
    PaymentMethodSkeleton,
} from '@bigcommerce/checkout/ui';

import { connectFormik, type ConnectFormikProps } from '../../common/form';

import CustomChecklistItem from './CustomChecklistItem';
import getPaymentMethodName from './getPaymentMethodName';
import getUniquePaymentMethodId, { parseUniquePaymentMethodId } from './getUniquePaymentMethodId';
import PaymentMethodTitle, { getPaymentMethodTitle } from './PaymentMethodTitle';
import PaymentMethodType from './PaymentMethodType';
import PaymentMethodV2 from './PaymentMethodV2';
import { type PoDisabledReason, usePoMethodDisabledReason } from './usePoMethodDisabledReason';

const EXPRESS_PAYMENT_METHOD_TYPES = new Set<string>([
    PaymentMethodType.ApplePay,
    PaymentMethodType.GooglePay,
    PaymentMethodType.PayWithGoogle,
    PaymentMethodType.Paypal,
    PaymentMethodType.PaypalCredit,
    PaymentMethodType.PaypalVenmo,
    PaymentMethodType.VisaCheckout,
]);

export interface PaymentMethodListProps {
    isEmbedded?: boolean;
    isInitializingPayment?: boolean;
    isUsingMultiShipping?: boolean;
    methods: PaymentMethod[];
    onSelect?(method: PaymentMethod): void;
    onUnhandledError?(error: Error): void;
}

function getPaymentMethodFromListValue(methods: PaymentMethod[], value: string): PaymentMethod {
    const { gatewayId: gateway, methodId: id } = parseUniquePaymentMethodId(value);
    const method = gateway ? find(methods, { gateway, id }) : find(methods, { id });

    if (!method) {
        throw new Error(`Unable to find payment method with id: ${id}`);
    }

    return method;
}

const PaymentMethodList: FunctionComponent<
    PaymentMethodListProps & ConnectFormikProps<{ paymentProviderRadio?: string }>
> = ({
    formik: { values },
    isEmbedded,
    isInitializingPayment,
    isUsingMultiShipping,
    methods,
    onSelect = noop,
    onUnhandledError,
}) => {
    const { language } = useLocale();
    const { selectedState: config } = useCheckout(({ data }) => data.getConfig());
    const { selectedState: checkout } = useCheckout(({ data }) => data.getCheckout());
    const { enhancedThemeV1 } = useThemeContext();

    // INFO: instasmile UK split layout. PayPal rows are drawn inside the Stripe section, so BigCommerce's own PayPal items step aside.
    const isSplitPayPal = useMemo(() => {
        const ocs = methods.find((method) => isStripeOCSMethod(method));

        return !!ocs && shouldUseSplitPayment(ocs, getCheckoutCurrencyCode(checkout, config));
    }, [methods, checkout, config]);

    const chequeMethod = find(methods, { id: 'cheque' });
    const chequeDisabledReason = usePoMethodDisabledReason(chequeMethod);

    const titleText = useMemo(() => {
        if (config && values.paymentProviderRadio) {
            const checkoutSettings = config.checkoutSettings;
            const cdnBasePath = config.cdnPath;
            const storeCountryCode = config.storeProfile.storeCountryCode;
            const storeCurrency = config.currency.code;
            const paymentMethod = getPaymentMethodFromListValue(
                methods,
                values.paymentProviderRadio,
            );
            const methodName = getPaymentMethodName(language)(paymentMethod);
            const { titleText } = getPaymentMethodTitle(
                language,
                cdnBasePath,
                checkoutSettings,
                storeCountryCode,
                storeCurrency,
            )(paymentMethod);

            return titleText || methodName;
        }

        return '';
    }, [config, values.paymentProviderRadio]);

    const handleSelect = useCallback(
        (value: string) => {
            onSelect(getPaymentMethodFromListValue(methods, value));
        },
        [methods, onSelect],
    );

    const checklist = (
        <Checklist
            defaultSelectedItemId={values.paymentProviderRadio}
            name="paymentProviderRadio"
            onSelect={handleSelect}
        >
            {methods.map((method) => {
                const value = getUniquePaymentMethodId(method.id, method.gateway);

                return (
                    <PaymentMethodListItem
                        disabledReason={method === chequeMethod ? chequeDisabledReason : undefined}
                        isEmbedded={isEmbedded}
                        isInitializingPayment={isInitializingPayment}
                        isSelected={value === values.paymentProviderRadio}
                        isSplitPayPal={isSplitPayPal}
                        isUsingMultiShipping={isUsingMultiShipping}
                        key={value}
                        method={method}
                        onUnhandledError={onUnhandledError}
                        value={value}
                    />
                );
            })}
        </Checklist>
    );

    return (
        <>
            <div aria-live="assertive" className="is-srOnly" role="status">
                {titleText}
            </div>
            {enhancedThemeV1 ? (
                checklist
            ) : (
                <LoadingOverlay isLoading={Boolean(isInitializingPayment)}>
                    {checklist}
                </LoadingOverlay>
            )}
        </>
    );
};

interface PaymentMethodListItemProps {
    disabledReason?: PoDisabledReason;
    isEmbedded?: boolean;
    isInitializingPayment?: boolean;
    isSelected: boolean;
    isSplitPayPal?: boolean;
    isUsingMultiShipping?: boolean;
    method: PaymentMethod;
    value: string;
    onUnhandledError?(error: Error): void;
}

/** Finds the element in our split section that the PayPal button should be drawn into. */
function useSplitPayPalTarget(elementId?: string): HTMLElement | undefined {
    const [target, setTarget] = useState<HTMLElement | undefined>();

    useEffect(() => {
        if (!elementId) {
            setTarget(undefined);

            return;
        }

        let attempts = 0;
        const find = () => {
            const element = document.getElementById(elementId);

            if (element) {
                setTarget(element);

                return true;
            }

            return false;
        };

        if (find()) {
            return;
        }

        const timer = window.setInterval(() => {
            attempts += 1;

            if (find() || attempts > 50) {
                window.clearInterval(timer);
            }
        }, 200);

        return () => window.clearInterval(timer);
    }, [elementId]);

    return target;
}

const PaymentMethodListItem: FunctionComponent<PaymentMethodListItemProps> = ({
    disabledReason,
    isEmbedded,
    isInitializingPayment,
    isSelected,
    isSplitPayPal,
    isUsingMultiShipping,
    method,
    onUnhandledError,
    value,
}) => {
    const { enhancedThemeV1 } = useThemeContext();
    const isSplitManaged = Boolean(isSplitPayPal) && isSplitPayPalMethod(method);
    const portalTarget = useSplitPayPalTarget(
        isSplitManaged && isSelected ? getSplitPayPalContainerId(method.id) : undefined,
    );
    const isCustomChecklistItem = Boolean(method.initializationData?.isCustomChecklistItem);
    const isExpressPaymentMethod = EXPRESS_PAYMENT_METHOD_TYPES.has(method.method);

    const renderPaymentMethod = useMemo(() => {
        const paymentMethod = (
            <PaymentMethodV2
                isEmbedded={isEmbedded}
                isUsingMultiShipping={isUsingMultiShipping}
                method={method}
                onUnhandledError={onUnhandledError || noop}
            />
        );

        // Express methods do not have a body — the skeleton would flash in and out.
        const shouldShowSkeleton =
            enhancedThemeV1 && !isCustomChecklistItem && !isExpressPaymentMethod;

        return shouldShowSkeleton ? (
            <LoadingOverlay
                hideContentWhenLoading
                isLoading={isSelected && Boolean(isInitializingPayment)}
                loadingSkeleton={<PaymentMethodSkeleton />}
            >
                {paymentMethod}
            </LoadingOverlay>
        ) : (
            paymentMethod
        );
    }, [
        enhancedThemeV1,
        isCustomChecklistItem,
        isExpressPaymentMethod,
        isEmbedded,
        isInitializingPayment,
        isSelected,
        isUsingMultiShipping,
        method,
        onUnhandledError,
    ]);

    const renderPaymentMethodTitle = useCallback(
        (isSelected: boolean) => (
            <PaymentMethodTitle
                disabledReason={disabledReason}
                isSelected={isSelected}
                method={method}
                onUnhandledError={onUnhandledError}
            />
        ),
        [disabledReason, method],
    );

    if (isSplitManaged) {
        // INFO: hidden placeholder. The PayPal button shows inside our own row; if that row is missing, show it here.
        return (
            <li
                className="form-checklist-item optimizedCheckout-form-checklist-item custom-checklist-item"
                hidden={!isSelected || !!portalTarget}
                id={`radio-${value}`}
            >
                {isSelected && portalTarget
                    ? createPortal(renderPaymentMethod, portalTarget)
                    : isSelected
                      ? renderPaymentMethod
                      : null}
            </li>
        );
    }

    if (isCustomChecklistItem) {
        return <CustomChecklistItem content={renderPaymentMethod} htmlId={`radio-${value}`} />;
    }

    return (
        <ChecklistItem
            content={renderPaymentMethod}
            htmlId={`radio-${value}`}
            isDisabled={Boolean(disabledReason)}
            isReadOnly={isInitializingPayment}
            label={renderPaymentMethodTitle}
            value={value}
        />
    );
};

export default connectFormik(memo(PaymentMethodList));
