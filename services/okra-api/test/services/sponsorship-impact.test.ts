import { describe, it, expect } from 'vitest';
import {
  SPONSORSHIP_PRESET_CENTS,
  buildSponsorshipImpact,
  conservativeFeeCents,
  estimateSponsoredPackets,
} from '../../src/services/sponsorship-impact.mjs';
import { DEFAULT_SETTINGS } from '../../src/services/seed-fulfillment-settings.mjs';

const settings = (overrides: Record<string, unknown> = {}) => ({ ...DEFAULT_SETTINGS, ...overrides });

describe('sponsorship impact estimates', () => {
  it('offers the five presets in order', () => {
    expect(SPONSORSHIP_PRESET_CENTS).toEqual([10_000, 25_000, 50_000, 100_000, 250_000]);
  });

  it('rounds the fee up and packets down', () => {
    // 2.9% of $100.00 = $2.90, + 30¢ = $3.20.
    expect(conservativeFeeCents(10_000)).toBe(320);
    // 2.9% of 1,001 = 29.029 -> 30, + 30.
    expect(conservativeFeeCents(1_001)).toBe(60);
    expect(conservativeFeeCents(0)).toBe(0);
    // (10,000 - 320) / 89 = 108.76 -> 108 packets.
    expect(estimateSponsoredPackets(10_000, settings())).toEqual({
      amountCents: 10_000, estimatedFeeCents: 320, netCents: 9_680, estimatedPackets: 108,
    });
  });

  it('never estimates more than the net amount could mail', () => {
    for (const amount of [100, 500, 10_000, 25_000, 99_999, 250_000]) {
      const { estimatedPackets, netCents } = estimateSponsoredPackets(amount, settings());
      expect(estimatedPackets! * 89).toBeLessThanOrEqual(netCents);
      expect((estimatedPackets! + 1) * 89).toBeGreaterThan(netCents);
    }
  });

  it('updates when the shared packet cost changes', () => {
    const cheap = estimateSponsoredPackets(25_000, settings({ postageCents: 50, packagingCents: 0 }));
    const dear = estimateSponsoredPackets(25_000, settings({ postageCents: 100, packagingCents: 20 }));
    expect(cheap.estimatedPackets).toBe(Math.floor((25_000 - conservativeFeeCents(25_000)) / 50));
    expect(dear.estimatedPackets).toBe(Math.floor((25_000 - conservativeFeeCents(25_000)) / 120));
    expect(cheap.estimatedPackets).toBeGreaterThan(dear.estimatedPackets!);
  });

  it('estimates nothing, rather than infinity, when the packet cost is zero', () => {
    const zero = settings({ postageCents: 0, packagingCents: 0 });
    expect(estimateSponsoredPackets(25_000, zero).estimatedPackets).toBeNull();
    const impact = buildSponsorshipImpact(zero);
    expect(impact).toMatchObject({ available: false, costPerPacketCents: null });
    expect(impact.presets.every((preset: any) => preset.estimatedPackets === null)).toBe(true);
  });

  it('returns a labelled public payload with every preset and an optional custom amount', () => {
    const impact = buildSponsorshipImpact(settings(), 12_345);
    expect(impact).toMatchObject({
      basis: 'estimate',
      available: true,
      costPerPacketCents: 89,
      feeAssumption: { percent: 2.9, fixedCents: 30 },
    });
    expect(impact.presets.map((preset: any) => preset.amountCents)).toEqual(SPONSORSHIP_PRESET_CENTS);
    expect(impact.custom).toMatchObject({ amountCents: 12_345 });
    expect(impact.note).toMatch(/not a count of people or families/);
    expect(buildSponsorshipImpact(settings())).not.toHaveProperty('custom');
  });
});
