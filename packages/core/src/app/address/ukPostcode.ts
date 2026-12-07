// UK (GB) postcode helpers used by the address form.
// formatUkPostcode('wa32px') === 'WA3 2PX'. Only tidies when the value looks like a UK postcode,
// so anything unexpected is left as the shopper typed it (upper-cased and trimmed).

const UK_POSTCODE_COMPACT_REGEXP = /^(GIR0AA|[A-Z]{1,2}[0-9][A-Z0-9]?[0-9][A-Z]{2})$/;

export const UK_POSTCODE_REGEXP = /^(GIR 0AA|[A-Z]{1,2}[0-9][A-Z0-9]? [0-9][A-Z]{2})$/;

export const UK_POSTCODE_INVALID_MESSAGE = 'Please enter a valid UK postcode, for example WA3 2PX';

export function isUkCountry(countryCode?: string): boolean {
    return (countryCode || '').toUpperCase() === 'GB';
}

export function formatUkPostcode(value?: string | null): string {
    if (!value) {
        return '';
    }

    const upper = value.toUpperCase().trim();
    const compact = upper.replace(/\s+/g, '');

    if (!UK_POSTCODE_COMPACT_REGEXP.test(compact)) {
        return upper.replace(/\s+/g, ' ');
    }

    return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
}

export function isValidUkPostcode(value?: string | null): boolean {
    if (!value || !value.trim()) {
        // Empty is handled by the "required" rule, not here.
        return true;
    }

    return UK_POSTCODE_REGEXP.test(formatUkPostcode(value));
}
