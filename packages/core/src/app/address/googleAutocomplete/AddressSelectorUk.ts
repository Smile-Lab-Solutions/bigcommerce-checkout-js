import { formatUkPostcode, UK_POSTCODE_REGEXP } from '../ukPostcode';

import AddressSelector from './AddressSelector';

export default class AddressSelectorUK extends AddressSelector {
    getState(): string {
        return '';
    }

    getStreet2(): string {
        return this._get('locality', 'long_name');
    }

    // instasmile: fill the postcode from Google only when it is a full UK postcode
    // (for example "SW1A 2AA"). Partial or missing postcodes (street-level results) stay empty
    // so the shopper types them, as upstream does for every UK address.
    getPostCode(): string {
        const postcode = formatUkPostcode(this._get('postal_code', 'long_name'));

        return UK_POSTCODE_REGEXP.test(postcode) ? postcode : '';
    }
}
