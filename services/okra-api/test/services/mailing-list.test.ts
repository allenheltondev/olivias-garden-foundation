import { describe, expect, it } from 'vitest';
import { isDomesticMail, mailingListCsv, mailingRow, splitName, splitZip, uspsState } from '../../src/services/mailing-list.mjs';

describe('mailing list formatting', () => {
  it('turns state names and codes into USPS codes, including DC, territories and military', () => {
    expect(['Texas', 'tx', 'T.X.', 'district of columbia', 'Puerto Rico', 'AE', 'New  York'].map(uspsState))
      .toEqual(['TX', 'TX', 'TX', 'DC', 'PR', 'AE', 'NY']);
    expect(uspsState('Ontario')).toBeNull();
    expect(uspsState('ZZ')).toBeNull();
  });

  it('splits ZIP and ZIP+4 and keeps leading zeros', () => {
    expect(splitZip('02108')).toEqual({ zip5: '02108', zip4: '' });
    expect(splitZip('02108-0001')).toEqual({ zip5: '02108', zip4: '0001' });
    expect(splitZip('021080001')).toEqual({ zip5: '02108', zip4: '0001' });
    expect(splitZip('K1A 0B1')).toBeNull();
    expect(splitZip('1234')).toBeNull();
  });

  it('splits names on a best-effort basis', () => {
    expect(splitName('Cher')).toEqual({ firstName: 'Cher', lastName: '' });
    expect(splitName('Mary Ann Smith')).toEqual({ firstName: 'Mary', lastName: 'Smith' });
    expect(splitName('John Smith, Jr.')).toEqual({ firstName: 'John', lastName: 'Smith Jr.' });
    expect(splitName('  ')).toEqual({ firstName: '', lastName: '' });
  });

  it('flags rows the shop will need to fix, keeping what was entered', () => {
    const { row, issues } = mailingRow({ id: 'r1', name: 'A B', shippingAddress: { line1: '1 Main', city: 'X', region: 'Nowhere', postalCode: '7870' } }, 1);
    expect(row).toMatchObject({ state: 'Nowhere', zip5: '7870', zip4: '' });
    expect(issues).toEqual(['state not recognised: "Nowhere"', 'ZIP not a US ZIP: "7870"']);
  });

  it('writes RFC 4180 CSV and never lets a line break into a cell', () => {
    const csv = mailingListCsv([{ sequence: 1, recordId: 'r1', fullName: 'A\nB', address1: 'x' }]);
    expect(csv.split('\r\n')).toHaveLength(3);
    expect(csv).toContain(',A B,');
  });

  it('only US mailed requests go in a bulk mailing', () => {
    expect(isDomesticMail({ fulfillmentMethod: 'mail', shippingAddress: { country: 'US' } })).toBe(true);
    expect(isDomesticMail({ fulfillmentMethod: 'mail', shippingAddress: { country: 'CA' } })).toBe(false);
    expect(isDomesticMail({ fulfillmentMethod: 'in_person', shippingAddress: null })).toBe(false);
  });
});
