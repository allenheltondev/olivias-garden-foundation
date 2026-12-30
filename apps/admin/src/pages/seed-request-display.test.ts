import { ageOf, flagsOf, needsAttention, placeOf } from './seed-request-display';
import { describe, expect, it } from 'vitest';
import type { SeedRequestQueueItem } from '../api';
import {
  addressNeedsAttention,
  canAddToMap,
  describeAddressCheck,
  describeCurrentPin,
  describeHeardAboutUs,
  describePlannedPin,
  describeSource,
  firstName,
  formatPinAddress,
  pinAddressOf,
  wantsMapPin,
} from './seed-request-display';

function makeRequest(overrides: Partial<SeedRequestQueueItem> = {}): SeedRequestQueueItem {
  return {
    id: 'req-1',
    name: 'Jane Gardener',
    email: 'jane@example.com',
    fulfillmentMethod: 'mail',
    shippingAddress: { line1: '1 Okra Ln', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' },
    visitDetails: null,
    message: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    requestStatus: 'handled',
    showOnMap: true,
    pinVisibility: 'named',
    ...overrides,
  };
}

describe('firstName', () => {
  it('uses the first word, with a friendly fallback', () => {
    expect(firstName('Jane Gardener')).toBe('Jane');
    expect(firstName(null)).toBe('this grower');
    expect(firstName('  ')).toBe('this grower');
  });
});

describe('describePlannedPin', () => {
  it('previews first name and city only', () => {
    const text = describePlannedPin(makeRequest({ requestStatus: 'open' }));
    expect(text).toBe('Will show as Jane in Austin, TX. No street address or last name.');
    expect(text).not.toContain('Okra Ln');
    expect(text).not.toContain('Gardener');
  });

  it('previews an anonymous pin when the requester did not opt in to their name', () => {
    expect(describePlannedPin(makeRequest({ requestStatus: 'open', showOnMap: false, pinVisibility: 'anonymous' }))).toBe(
      'Will show as an anonymous pin in Austin, TX. No street address or last name.',
    );
  });

  it('explains in-person requests get no pin', () => {
    expect(describePlannedPin(makeRequest({ fulfillmentMethod: 'in_person', shippingAddress: null }))).toBe(
      'No map pin. Set a map address to add this exchange to the map.',
    );
  });
});

describe('describeCurrentPin', () => {
  it('distinguishes on-map, not-on-map, and unknown', () => {
    expect(describeCurrentPin(makeRequest({ mapPin: { locality: 'Austin, TX', country: 'US' } }))).toBe(
      'On the map as Jane in Austin, TX.',
    );
    expect(describeCurrentPin(makeRequest({ mapPin: null }))).toBe('Not on the map.');
    expect(describeCurrentPin(makeRequest({ mapPin: undefined }))).toBe('Couldn’t check the map pin right now.');
  });
});

describe('wantsMapPin', () => {
  it('follows the API verdict for mailed requests', () => {
    expect(wantsMapPin(makeRequest())).toBe(true);
    expect(wantsMapPin(makeRequest({ showOnMap: false, pinVisibility: 'anonymous' }))).toBe(true);
    expect(wantsMapPin(makeRequest({ showOnMap: false, pinVisibility: 'none' }))).toBe(false);
    expect(wantsMapPin(makeRequest({ pinVisibility: undefined }))).toBe(false);
    expect(wantsMapPin(makeRequest({ fulfillmentMethod: 'in_person' }))).toBe(false);
    expect(wantsMapPin(makeRequest({ shippingAddress: null }))).toBe(false);
  });

  it('describes anonymous and declined requests', () => {
    expect(describeCurrentPin(makeRequest({ pinVisibility: 'anonymous', mapPin: { locality: 'Austin, TX', country: 'US' } }))).toBe(
      'On the map as an anonymous pin in Austin, TX.',
    );
    expect(describeCurrentPin(makeRequest({ pinVisibility: 'anonymous', mapPin: null }))).toBe('Not on the map.');
    expect(describePlannedPin(makeRequest({ requestStatus: 'open', pinVisibility: 'none' }))).toBe(
      'No map pin \u2014 they were told they wouldn\u2019t get one.',
    );
  });
});

describe('canAddToMap', () => {
  it('offers Add to map only for done requests allowed a pin and known to have none', () => {
    expect(canAddToMap(makeRequest({ mapPin: null }))).toBe(true);
    expect(canAddToMap(makeRequest({ mapPin: null, pinVisibility: 'anonymous' }))).toBe(true);
    expect(canAddToMap(makeRequest({ mapPin: null, pinVisibility: 'none' }))).toBe(false);
    expect(canAddToMap(makeRequest({ mapPin: { locality: 'Austin, TX', country: 'US' } }))).toBe(false);
    expect(canAddToMap(makeRequest({ mapPin: undefined }))).toBe(false);
    expect(canAddToMap(makeRequest({ mapPin: null, requestStatus: 'open' }))).toBe(false);
    expect(canAddToMap(makeRequest({ mapPin: null, fulfillmentMethod: 'in_person', shippingAddress: null }))).toBe(false);
  });
});

describe('in-person map address', () => {
  const inPerson = (overrides: Partial<SeedRequestQueueItem> = {}) =>
    makeRequest({
      fulfillmentMethod: 'in_person',
      shippingAddress: null,
      showOnMap: false,
      pinVisibility: 'none',
      requestStatus: 'open',
      ...overrides,
    });

  it('has no pin until a map address is set, and says how to get one', () => {
    const request = inPerson();
    expect(wantsMapPin(request)).toBe(false);
    expect(describePlannedPin(request)).toContain('Set a map address');
  });

  it('plans an anonymous pin at the saved city, without the street or name', () => {
    const request = inPerson({
      pinVisibility: 'anonymous',
      pinAddress: { line1: '12 Oak St', city: 'Austin', region: 'TX', country: 'US' },
    });
    expect(pinAddressOf(request)).toMatchObject({ city: 'Austin' });
    expect(wantsMapPin(request)).toBe(true);
    const text = describePlannedPin(request);
    expect(text).toBe('Will show as an anonymous pin in Austin, TX. No street address or last name.');
    expect(text).not.toContain('Oak St');
    expect(text).not.toContain('Jane');
  });

  it('offers "Add to map" for a done in-person request with an address and no pin', () => {
    const request = inPerson({
      requestStatus: 'handled',
      pinVisibility: 'anonymous',
      pinAddress: { city: 'Austin', country: 'US' },
      mapPin: null,
    });
    expect(canAddToMap(request)).toBe(true);
    expect(canAddToMap({ ...request, pinAddress: null, pinVisibility: 'none' })).toBe(false);
  });

  it('ignores a map address on a mailed request', () => {
    expect(pinAddressOf(makeRequest({ pinAddress: { city: 'Elsewhere', country: 'US' } }))).toMatchObject({ city: 'Austin' });
  });

  it('formats an address on one line', () => {
    expect(formatPinAddress({ line1: '12 Oak St', line2: 'Apt 2', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' }))
      .toBe('12 Oak St, Apt 2 · Austin TX 78701 · US');
  });
});

describe('describeAddressCheck', () => {
  type Check = NonNullable<SeedRequestQueueItem['addressCheck']>;
  const check = (status: Check['status'], issues: Check['issues'] = [], matchedAddress?: string) =>
    makeRequest({ addressCheck: { status, issues, matchedAddress, checkedAt: '2026-12-06T00:00:00.000Z' } });

  it('does not apply to in-person requests', () => {
    expect(describeAddressCheck(makeRequest({ fulfillmentMethod: 'in_person', shippingAddress: null }))).toBeNull();
  });

  it('says when a mailed request has not been checked', () => {
    expect(describeAddressCheck(makeRequest({ addressCheck: null }))).toBe('Not checked yet.');
    expect(addressNeedsAttention(makeRequest({ addressCheck: null }))).toBe(false);
  });

  it('only calls an exact match a known address', () => {
    expect(describeAddressCheck(check('verified'))).toBe('Matches a known address: same house number and street.');
    expect(addressNeedsAttention(check('verified'))).toBe(false);
  });

  it('names what disagreed in a mismatch', () => {
    expect(describeAddressCheck(check('mismatch', ['house_number'], '1 Okra Ln, Austin, TX 78701'))).toBe(
      'Found a nearby address, but the house number doesn\u2019t match what they entered. Closest match: 1 Okra Ln, Austin, TX 78701.'
    );
    expect(describeAddressCheck(check('mismatch', ['street_name', 'postal_code', 'city']))).toBe(
      'Found a nearby address, but the street and postal code don\u2019t match what they entered.'
    );
    expect(addressNeedsAttention(check('mismatch', ['house_number']))).toBe(true);
  });

  it('explains an uncertain match and highlights only weak or incomplete ones', () => {
    expect(describeAddressCheck(check('uncertain', ['interpolated']))).toBe(
      'Probably real, but not confirmed: the house number\u2019s place on the street was estimated.'
    );
    expect(addressNeedsAttention(check('uncertain', ['interpolated']))).toBe(false);
    expect(addressNeedsAttention(check('uncertain', ['low_score']))).toBe(true);
    expect(addressNeedsAttention(check('uncertain', ['interpolated', 'unconfirmed']))).toBe(true);
    expect(describeAddressCheck(check('uncertain', ['street_partial']))).toBe(
      'Probably real, but not confirmed: the street name only partly matches.'
    );
    expect(addressNeedsAttention(check('uncertain', ['street_partial']))).toBe(true);
  });

  it('describes addresses that could not be found', () => {
    expect(describeAddressCheck(check('not_found'))).toBe('Couldn\u2019t find this address.');
    expect(addressNeedsAttention(check('not_found'))).toBe(true);
    expect(addressNeedsAttention(check('street_not_found', ['not_address_level']))).toBe(true);
  });

  it('describes USPS delivery point results', () => {
    expect(describeAddressCheck(check('uncertain', ['unit_missing']))).toBe(
      'Probably real, but not confirmed: the apartment or unit number is missing.'
    );
    expect(addressNeedsAttention(check('uncertain', ['vacant']))).toBe(true);
    expect(addressNeedsAttention(check('uncertain', ['no_stat']))).toBe(true);
    expect(describeAddressCheck(check('not_found', ['undeliverable'], '1 MAIN ST, AUSTIN, TX 78701-1234'))).toBe(
      'USPS knows this address but can\u2019t deliver to it. Closest match: 1 MAIN ST, AUSTIN, TX 78701-1234.'
    );
  });
});

describe('describeSource', () => {
  it('is null when nothing was recorded', () => {
    expect(describeSource(makeRequest({ source: null }))).toBeNull();
  });

  it('summarises referrer, tags, landing page and IP country', () => {
    expect(
      describeSource(makeRequest({
        source: { referrer: 'https://www.google.com/search', utmSource: 'chatgpt.com', landingPage: '/okra/free-okra-seeds', ipCountry: 'US' },
      }))
    ).toBe('From google.com \u00b7 tagged chatgpt.com \u00b7 landed on /okra/free-okra-seeds \u00b7 IP in US');
    expect(describeSource(makeRequest({ source: { landingPage: '/okra' } }))).toBe(
      'No referring site (typed in, a bookmark or an app) \u00b7 landed on /okra'
    );
  });
});

describe('describeHeardAboutUs', () => {
  it('labels known answers', () => {
    expect(describeHeardAboutUs(makeRequest({ heardAboutUs: 'search' }))).toBe('Search');
    expect(describeHeardAboutUs(makeRequest({ heardAboutUs: null }))).toBeNull();
  });
});

describe('table cells', () => {
  const mail = (overrides: object = {}) => ({
    id: 'r', fulfillmentMethod: 'mail', requestStatus: 'open', mapPin: null,
    shippingAddress: { line1: '1 Oak St', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' },
    ...overrides,
  }) as unknown as Parameters<typeof flagsOf>[0];
  const labels = (overrides: object) => flagsOf(mail(overrides)).map((flag) => flag.label);
  const mismatch = { status: 'mismatch', issues: ['postal_code'], checkedAt: '' };

  it('names the country only outside the US', () => {
    expect(placeOf(mail())).toBe('Austin, TX');
    expect(placeOf(mail({ shippingAddress: { city: 'Toronto', region: 'ON', country: 'CA' } }))).toBe('Toronto, ON, CA');
    expect(placeOf(mail({ fulfillmentMethod: 'in_person', shippingAddress: null }))).toBeNull();
  });

  it('counts whole days', () => {
    const now = Date.parse('2026-12-30T12:00:00Z');
    expect(ageOf('2026-12-30T01:00:00Z', now)).toBe('today');
    expect(ageOf('2026-12-18T11:00:00Z', now)).toBe('12 d');
    expect(ageOf(null, now)).toBe('—');
  });

  it('lets a later address audit override the first check', () => {
    expect(labels({ addressCheck: mismatch })).toEqual(['Check address']);
    expect(labels({ addressCheck: mismatch, addressQuality: { status: 'verified' } })).toEqual([]);
    expect(labels({ addressCheck: mismatch, addressQuality: { status: 'bad' } })).toEqual(['Address audit: bad']);
  });

  it('flags a missing address and a leftover pin while the request is waiting', () => {
    expect(labels({ shippingAddress: null, mapPin: { locality: null, country: 'US' } })).toEqual(['Address incomplete', 'Pin still on map']);
    expect(labels({ shippingAddress: null, requestStatus: 'handled', mapPin: { locality: null, country: 'US' } })).toEqual([]);
    expect(needsAttention(mail({ bulkMailBatchId: 'b' }))).toBe(false);
  });
});
