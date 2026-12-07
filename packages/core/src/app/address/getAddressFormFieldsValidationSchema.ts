import { type FormField, type LanguageService } from '@bigcommerce/checkout-sdk';
import { memoize } from 'lodash';
import { type ObjectSchema, string, type StringSchema } from 'yup';

import {
    type FormFieldValues,
    getFormFieldsValidationSchema,
    type TranslateValidationErrorFunction,
} from '../formFields';

import { isUkCountry, isValidUkPostcode, UK_POSTCODE_INVALID_MESSAGE } from './ukPostcode';

export interface AddressFormFieldsValidationSchemaOptions {
    formFields: FormField[];
    language?: LanguageService;
    validateMaxLength?: boolean;
    countryCode?: String;
}

export function getTranslateAddressError(
    formFields: FormField[],
    language?: LanguageService,
    countryCode?: String,
): TranslateValidationErrorFunction {
    const requiredFieldErrorTranslationIds: { [fieldName: string]: string } = {
        countryCode: 'address.country',
        firstName: 'address.first_name',
        lastName: 'address.last_name',
        company: 'address.company_name',
        address1: 'address.address_line_1',
        address2: 'address.address_line_2',
        city: 'address.city',
        stateOrProvince: 'address.state',
        stateOrProvinceCode: 'address.state',
        postalCode: 'address.postal_code',
        phone: 'address.phone_number',
    };

    return (type, { label, name, min, max }) => {
        if (!language) {
            return;
        }

        if (type === 'required') {
            if (requiredFieldErrorTranslationIds[name]) {
                var translationKey = `${requiredFieldErrorTranslationIds[name]}_required_error`;

                if ((name === 'postalCode' || name === 'phone') && countryCode === 'US'){
                    translationKey = `${requiredFieldErrorTranslationIds[name]}_us_required_error`;
                }

                return language.translate(
                    translationKey
                );
            }

            return language.translate(`address.custom_required_error`, { label });
        }

        const field = formFields.find((f) => f.name === name);

        if ((type === 'max' || type === 'min') && field?.type === 'integer') {
            const fieldMin = field?.min;
            const fieldMax = field?.max;

            // If both min and max are present, show range message
            if (fieldMin !== undefined && fieldMax !== undefined) {
                return language.translate(`address.custom_range_error`, {
                    label,
                    min: fieldMin,
                    max: fieldMax,
                });
            }

            if (type === 'max' && fieldMax !== undefined) {
                return language.translate(`address.custom_max_number_error`, {
                    label,
                    max: fieldMax,
                });
            }

            if (type === 'min' && fieldMin !== undefined) {
                return language.translate(`address.custom_min_number_error`, {
                    label,
                    min: fieldMin,
                });
            }
        }

        if (type === 'max' && max) {
            return language.translate(`address.custom_max_error`, { label, max });
        }

        if (type === 'min' && min) {
            return language.translate(`address.custom_min_error`, { label, min });
        }

        if (type === 'invalid') {
            return language.translate(`address.invalid_characters_error`, { label });
        }
    };
}

export default memoize(function getAddressFormFieldsValidationSchema({
    formFields,
    language,
    validateMaxLength,
    countryCode,
}: AddressFormFieldsValidationSchemaOptions): ObjectSchema<FormFieldValues> {
    const schema = getFormFieldsValidationSchema({
        formFields,
        translate: getTranslateAddressError(formFields, language, countryCode),
        validateMaxLength,
    });

    // UK only: basic postcode format check (space optional, any case; the form tidies it on blur).
    if (
        !isUkCountry(countryCode?.toString()) ||
        !formFields.some(({ name }) => name === 'postalCode')
    ) {
        return schema;
    }

    const postalCodeSchema = (schema.fields.postalCode as StringSchema | undefined) ?? string();

    return schema.shape({
        postalCode: postalCodeSchema.test('uk-postcode', UK_POSTCODE_INVALID_MESSAGE, (value) =>
            isValidUkPostcode(value),
        ),
    });
});
