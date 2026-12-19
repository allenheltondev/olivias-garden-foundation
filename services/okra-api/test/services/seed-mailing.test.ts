import { describe, expect, it } from 'vitest';
import { mailingFields, flagDuplicates, readiness } from '../../src/services/seed-mailing.mjs';

const address = { country: 'US', line1: ' 12  North Main Street ', line2: 'Apartment 4', city: ' Austin ', region: 'Texas', postalCode: '78701-4321' };
const match = '12 N Main St, Austin, TX 78701-1234, United States';
function row(n: number, status?: string, country = 'US', matchedAddress = match, fields = {}) {
  const item = {
    id: String(n), createdAt: String(n).padStart(5, '0'), fulfillmentMethod: 'mail',
    shippingAddress: { ...address, country, ...fields },
    addressCheck: status ? { status, matchedAddress } : null,
  };
  return { ...item, ...mailingFields(item) };
}

describe('open mail projection', () => {
  it('backfills repeatedly without changing the submission and only accepts verifier extensions', () => {
    const original = row(1, 'verified', 'US', '');
    expect(row(1, 'verified').mailingAddress.postalCode).toBe('78701-1234');
    expect(row(1, 'mismatch', 'US', '10 Elm Rd Suite 5, Dallas, Texas 75201, USA').mailingAddress)
      .toMatchObject({ line1: '10 Elm Rd', line2: 'Suite 5', city: 'Dallas', region: 'TX' });
    expect(original.mailingAddress).toEqual({ ...address, line1: '12 North Main Street', city: 'Austin', region: 'TX', postalCode: '78701' });
    expect({ ...original, ...mailingFields(original) }).toEqual(original);
    expect(original.shippingAddress).toEqual(address);
    expect(mailingFields({ ...original, addressCheck: { status: 'verified', matchedPostalCode: '787011111' } }).mailingAddress.postalCode).toBe('78701-1111');
    expect(row(2, 'uncertain')).toMatchObject({ mailingAddressSource: 'matched', mailingAddress: { line1: '12 N Main St', line2: 'Apartment 4', postalCode: '78701-1234' } });
    expect(row(3, undefined, 'CA', '', { region: 'Québec', postalCode: 'g1a0a2' }).mailingAddress).toMatchObject({ region: 'QC', postalCode: 'G1A 0A2' });
  });

  it.each([
    [undefined, 'unchecked'], ['verified', 'ready'], ['mismatch', 'corrected'], ['uncertain', 'corrected'],
    ['street_not_found', 'risky'], ['not_found', 'risky'],
  ])('classifies %s with international precedence', (status, tier) => {
    expect(row(1, status).batchTier).toBe(tier);
    expect(row(1, status, 'CA').batchTier).toBe('international');
    if (tier === 'corrected') expect(row(1, status, 'US', '').batchTier).toBe('risky');
  });

  it('flags later household members across unit variants, and recomputes after removal', () => {
    const rows = [row(4, undefined, 'US', '', { line2: 'Apt 5' }), row(3, 'verified', 'US', '', { line2: 'Ste. #4' }),
      row(2, undefined, 'US', '', { line1: '12 N. Main St Apt 4', line2: '', region: 'tx' }), row(1, 'verified')];
    const report = readiness(flagDuplicates(rows));
    expect(report.duplicates).toEqual([{ id: '3', keeperId: '1' }, { id: '2', keeperId: '1' }]);
    expect(readiness(flagDuplicates(rows))).toEqual(report);
    expect(readiness(flagDuplicates(rows.slice(0, 3))).duplicates).toEqual([{ id: '3', keeperId: '2' }]);
  });

  it('reproduces Dec 19 totals assuming all 245 Canadian rows were verified', () => {
    const distribution = { verified: 2792, mismatch: 450, street_not_found: 623, uncertain: 324, not_found: 13, unchecked: 394 };
    let n = 0;
    const rows = Object.entries(distribution).flatMap(([status, count]) => Array.from({ length: count }, () => {
      n++;
      const ca = n <= 245;
      return row(n, status === 'unchecked' ? undefined : status, ca ? 'CA' : 'US', n + ' Main St, Austin, TX 78701, USA',
        { line1: n + ' Main Street', region: ca ? 'ON' : n <= 1288 ? 'Texas' : 'TX', postalCode: ca ? 'M5V 3A8' : '78701' });
    }));
    expect(rows).toHaveLength(4596);
    expect(readiness(flagDuplicates(rows))).toMatchObject({
      tiers: { ready: 2547, corrected: 774, risky: 636, unchecked: 394, international: 245 },
      defaultBatchSize: 3321, duplicates: [],
    });
  });
});

it('uses verified NCOA shipping details and parses labels only for legacy checks', () => {
  const submitted = row(1, 'mismatch');
  expect(mailingFields({ ...submitted, addressCheck: null, addressQuality: { status: 'verified', source: 'NCOA' } }))
    .toMatchObject({ batchTier: 'ready', mailingAddressSource: 'submitted' });
  expect(mailingFields({ ...submitted, addressCheck: { ...submitted.addressCheck, matchedComponents: null } }))
    .toMatchObject({ batchTier: 'risky', mailingAddressSource: 'submitted' });
});
