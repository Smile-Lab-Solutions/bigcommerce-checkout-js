export type TypedError = Error & { type: string };

function typedError(name: string, message: string, type: string): TypedError {
    return Object.assign(new Error(message), { name, type });
}

/** checkout-js shows `message` in its error modal (see mapSubmitOrderErrorMessage). */
export function createSplitPaymentError(
    message: string,
    type = 'payment_method_invalid_split',
): TypedError {
    return typedError('StripeOCSSplitPaymentError', message, type);
}

/** The SDK treats this type as "nothing to finalise" (same as the SDK's own Stripe OCS strategy). */
export function createOrderFinalizationNotRequiredError(): TypedError {
    return typedError(
        'OrderFinalizationNotRequiredError',
        'The current order does not need to be finalized at this stage.',
        'order_finalization_not_required',
    );
}

export function createNotInitializedError(): TypedError {
    return typedError(
        'NotInitializedError',
        'Unable to proceed because the payment step of checkout has not been initialized.',
        'not_initialized',
    );
}
