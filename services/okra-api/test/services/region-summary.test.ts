import { describe, expect, it } from 'vitest';
import { fuzzCoordinates } from '../../src/services/privacy-fuzzing.mjs';
import { summarizeByRegion } from '../../src/services/region-summary.mjs';

const US = 'United States of America';

describe('summarizeByRegion', () => {
  it('takes the state from the fuzzed position the public map shows, not the stored one', () => {
    // Texarkana sits on the Texas/Arkansas line. Find a city-level pin stored in
    // Texas whose public position lands in Arkansas.
    const stored = { display_lat: 33.43, display_lng: -94.06, privacy_mode: 'city', country: US };
    const id = Array.from({ length: 200 }, (_, index) => `pin-${index}`).find(
      (candidate) => fuzzCoordinates(candidate, stored.display_lat, stored.display_lng, 'city').lng > -94.03,
    )!;

    expect(summarizeByRegion([{ ...stored, id, privacy_mode: 'exact' }])[0].region).toBe('Texas');
    expect(summarizeByRegion([{ ...stored, id }])[0].region).toBe('Arkansas');
  });

  it('falls back to the country when no state matches', () => {
    const atSea = { id: 'sea', display_lat: 25, display_lng: -90, privacy_mode: 'exact', country: US };

    expect(summarizeByRegion([atSea])).toEqual([{ region: US, country: US, count: 1 }]);
  });
});
