import { type FormField } from '@bigcommerce/checkout-sdk';
import { type ValidationError } from 'yup';

import { getLanguageService } from '@bigcommerce/checkout/locale';

import { getShippingAddress } from '../shipping/shipping-addresses.mock';

import { getFormFields } from './formField.mock';
import getAddressFormFieldsValidationSchema from './getAddressFormFieldsValidationSchema';

describe('getAddressFormFieldsValidationSchema', () => {
    const countryField: FormField = {
        custom: false,
        default: '',
        fieldType: 'dropdown',
        id: 'field_21',
        label: 'Country',
        name: 'countryCode',
        options: { items: [{ value: 'US', label: 'United States' }] },
        required: true,
        type: 'array',
    };

    it('shows country required error when country is not one of the available countries', async () => {
        const schema = getAddressFormFieldsValidationSchema({
            formFields: [...getFormFields(), countryField],
            language: getLanguageService(),
        });

        const errors = await schema
            .validate({
                ...getShippingAddress(),
                countryCode: 'AU',
            })
            .catch((error: ValidationError) => error.message);

        expect(errors).toBe('Country is required');
    });
});

describe('getAddressFormFieldsValidationSchema() UK postcode', () => {
    const ukFields = [
        {
            custom: false,
            default: '',
            id: 'field_13',
            label: 'Postcode',
            name: 'postalCode',
            required: true,
        },
        {
            custom: false,
            default: '',
            id: 'field_11',
            label: 'Country',
            name: 'countryCode',
            required: true,
        },
    ] as FormField[];

    const schemaFor = (countryCode: string) =>
        getAddressFormFieldsValidationSchema({ formFields: ukFields, countryCode });

    it('accepts a UK postcode without a space for GB', async () => {
        await expect(
            schemaFor('GB').isValid({ postalCode: 'wa32px', countryCode: 'GB' }),
        ).resolves.toBe(true);
    });

    it('rejects a malformed postcode for GB', async () => {
        await expect(
            schemaFor('GB').isValid({ postalCode: '90210', countryCode: 'GB' }),
        ).resolves.toBe(false);
    });

    it('still requires the postcode for GB', async () => {
        await expect(schemaFor('GB').isValid({ postalCode: '', countryCode: 'GB' })).resolves.toBe(
            false,
        );
    });

    it('does not apply the UK rule to other countries', async () => {
        await expect(
            schemaFor('US').isValid({ postalCode: '90210', countryCode: 'US' }),
        ).resolves.toBe(true);
    });
});
