import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { burstIds, reviewSeedRequests } from '../src/mcp/seed-review.mjs';

const at = (minute) => new Date(Date.UTC(2026, 11, 6, 15, minute)).toISOString();

function req(id, overrides = {}) {
  return {
    id,
    name: `Person ${id}`,
    email: `${id}@example.org`,
    fulfillmentMethod: 'mail',
    shippingAddress: { line1: `${id} Garden Ln`, city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' },
    createdAt: at(0),
    addressCheck: { status: 'verified', issues: [] },
    source: null,
    heardAboutUs: null,
    ...overrides
  };
}

describe('reviewSeedRequests', () => {
  it('flags nothing in a varied, verified batch', () => {
    const out = reviewSeedRequests([req('a', { createdAt: at(0) }), req('b', { createdAt: at(30) })]);
    assert.equal(out.flaggedCount, 0);
    assert.equal(out.addressCheck.verified, 2);
  });

  it('groups the same email, street address and IP', () => {
    const out = reviewSeedRequests([
      req('a', { email: 'Same@example.org', createdAt: at(0) }),
      req('b', { email: 'same@example.org', createdAt: at(20) }),
      req('c', { shippingAddress: { line1: '9 Elm St.', postalCode: '78701-1111', city: 'Austin', region: 'TX', country: 'US' }, source: { ipHash: 'h1' }, createdAt: at(40) }),
      req('d', { shippingAddress: { line1: '9 elm st', postalCode: '78701', city: 'Austin', region: 'TX', country: 'US' }, source: { ipHash: 'h1' }, createdAt: at(59) })
    ]);
    assert.deepEqual(out.duplicates.email.map((g) => g.ids), [['a', 'b']]);
    assert.deepEqual(out.duplicates.address.map((g) => g.ids), [['c', 'd']]);
    assert.deepEqual(out.duplicates.ip.map((g) => g.ids), [['c', 'd']]);
    assert.deepEqual(out.flagged.find((f) => f.id === 'c').reasons, ['same_address (2)', 'same_ip (2)']);
  });

  it('flags failed address checks and disposable emails, and counts unchecked ones', () => {
    const out = reviewSeedRequests([
      req('a', { addressCheck: { status: 'not_found', issues: [] }, createdAt: at(0) }),
      req('b', { addressCheck: { status: 'mismatch', issues: ['postal_code'] }, createdAt: at(20) }),
      req('c', { addressCheck: null, email: 'x@mailinator.com', createdAt: at(40) }),
      req('d', { fulfillmentMethod: 'in_person', shippingAddress: null, addressCheck: null, createdAt: at(59) })
    ]);
    assert.deepEqual(out.addressCheck, { verified: 0, uncertain: 0, mismatch: 1, street_not_found: 0, not_found: 1, unchecked: 1, not_mailed: 1 });
    const reasons = Object.fromEntries(out.flagged.map((f) => [f.id, f.reasons]));
    assert.deepEqual(reasons, { a: ['address_not_found'], b: ['address_mismatch (postal_code)'], c: ['disposable_email'] });
  });

  it('flags uncertain matches only when weak or incomplete', () => {
    const out = reviewSeedRequests([
      req('a', { addressCheck: { status: 'uncertain', issues: ['interpolated'] }, createdAt: at(0) }),
      req('b', { addressCheck: { status: 'uncertain', issues: ['interpolated', 'low_score'] }, createdAt: at(30) }),
      req('c', { addressCheck: { status: 'uncertain', issues: ['street_partial'] }, createdAt: at(59) })
    ]);
    assert.equal(out.addressCheck.uncertain, 3);
    assert.deepEqual(out.flagged.map((f) => [f.id, f.reasons]), [
      ['b', ['address_uncertain (low_score)']],
      ['c', ['address_uncertain (street_partial)']]
    ]);
  });

  it('flags busy networks and summarizes sources', () => {
    const src = (n) => ({ ipHash: `h${n}`, ipNetwork: '198.51.100.0/24', referrer: 'https://www.google.com/', utmSource: n === 1 ? 'chatgpt.com' : undefined, landingPage: '/okra' });
    const out = reviewSeedRequests([1, 2, 3].map((n) => req(`r${n}`, { source: src(n), createdAt: at(n * 15), heardAboutUs: 'search' })));
    assert.deepEqual(out.busyNetworks.map((b) => b.count), [3]);
    assert.deepEqual(out.sources.referrers, [{ value: 'google.com', count: 3 }]);
    assert.deepEqual(out.sources.utmSources, [{ value: 'chatgpt.com', count: 1 }]);
    assert.deepEqual(out.sources.heardAboutUs, [{ value: 'search', count: 3 }]);
    assert.equal(out.byHourUtc[15].count, 3);
  });
});

describe('burstIds', () => {
  it('marks runs of three within five minutes, not spread-out requests', () => {
    const rows = [req('a', { createdAt: at(0) }), req('b', { createdAt: at(2) }), req('c', { createdAt: at(4) }), req('d', { createdAt: at(30) })];
    assert.deepEqual([...burstIds(rows)].sort(), ['a', 'b', 'c']);
    assert.equal(burstIds([rows[0], rows[1], rows[3]]).size, 0);
  });
});
