import { formatUkPostcode, isUkCountry, isValidUkPostcode } from './ukPostcode';

describe('formatUkPostcode()', () => {
    it.each([
        ['wa32px', 'WA3 2PX'],
        ['WA3 2PX', 'WA3 2PX'],
        [' wa3  2px ', 'WA3 2PX'],
        ['m11ae', 'M1 1AE'],
        ['b338th', 'B33 8TH'],
        ['cr26xh', 'CR2 6XH'],
        ['dn551pt', 'DN55 1PT'],
        ['w1a0ax', 'W1A 0AX'],
        ['ec1a1bb', 'EC1A 1BB'],
        ['gir0aa', 'GIR 0AA'],
    ])('formats %s as %s', (input, expected) => {
        expect(formatUkPostcode(input)).toBe(expected);
    });

    it('leaves values that are not UK postcodes alone apart from case and spacing', () => {
        expect(formatUkPostcode('90210')).toBe('90210');
        expect(formatUkPostcode('abc  def')).toBe('ABC DEF');
        expect(formatUkPostcode('')).toBe('');
        expect(formatUkPostcode(undefined)).toBe('');
    });
});

describe('isValidUkPostcode()', () => {
    it('accepts valid UK postcodes in any case or spacing', () => {
        ['wa32px', 'WA3 2PX', 'm1 1ae', 'EC1A1BB', 'gir 0aa', 'BF1 3AA'].forEach((code) =>
            expect(isValidUkPostcode(code)).toBe(true),
        );
    });

    it('rejects values that are not UK postcodes', () => {
        ['90210', 'WA3', 'WA3 2P', '12345 ABC', 'WA32PXX', 'W@3 2PX'].forEach((code) =>
            expect(isValidUkPostcode(code)).toBe(false),
        );
    });

    it('treats empty as valid so the required rule owns that message', () => {
        expect(isValidUkPostcode('')).toBe(true);
        expect(isValidUkPostcode('   ')).toBe(true);
    });
});

describe('isUkCountry()', () => {
    it('is true only for GB', () => {
        expect(isUkCountry('GB')).toBe(true);
        expect(isUkCountry('gb')).toBe(true);
        expect(isUkCountry('US')).toBe(false);
        expect(isUkCountry(undefined)).toBe(false);
    });
});
