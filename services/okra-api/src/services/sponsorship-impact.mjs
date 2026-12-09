/**
 * Seed program sponsorship impact estimates (#456).
 *
 * "How many packets could this sponsorship help mail?" is answered from the
 * one shared fulfillment cost (#455: seed-fulfillment-settings, so a cost
 * change in the admin app changes the estimate with no deploy) after taking
 * off estimated card processing fees. Both choices lean conservative:
 *
 * - The fee is rounded up to the next cent, and always applied at Stripe's
 *   standard US card rate (2.9% + 30¢), the same rate the pay-it-forward
 *   report uses for gifts whose actual fee is unknown.
 * - Packets are rounded down to a whole packet.
 *
 * The result is an estimate of mailing capacity, not a promise: it is not a
 * count of people or families helped (one person may request once or more),
 * not an accounting figure, and gifts are not restricted to the seed program.
 * With no packet cost set (zero), nothing is estimated at all.
 */

import { costPerPacketCents } from './seed-fulfillment-settings.mjs';

/** Stripe's standard US card pricing, as a conservative stand-in for the actual fee. */
export const SPONSORSHIP_FEE_ASSUMPTION = Object.freeze({ percent: 2.9, fixedCents: 30 });

/** Preset sponsorship amounts in cents. Presented in this order; none is preselected. */
export const SPONSORSHIP_PRESET_CENTS = Object.freeze([10_000, 25_000, 50_000, 100_000, 250_000]);

/** The largest amount an estimate is computed for (matches checkout's practical range). */
export const MAX_ESTIMATE_AMOUNT_CENTS = 100_000_000;

/** Fee in whole cents, rounded up so the estimate never overstates what is left. */
export function conservativeFeeCents(amountCents) {
  if (!(amountCents > 0)) return 0;
  return Math.ceil((amountCents * SPONSORSHIP_FEE_ASSUMPTION.percent) / 100) + SPONSORSHIP_FEE_ASSUMPTION.fixedCents;
}

/**
 * Estimated packets one sponsorship of `amountCents` could help mail under
 * `settings`. `estimatedPackets` is null when the packet cost is unset or
 * zero, so callers show no number instead of a made-up one.
 */
export function estimateSponsoredPackets(amountCents, settings) {
  const perPacket = costPerPacketCents(settings);
  const feeCents = conservativeFeeCents(amountCents);
  const netCents = Math.max(0, amountCents - feeCents);
  const estimatedPackets = perPacket > 0 ? Math.floor(netCents / perPacket) : null;
  return { amountCents, estimatedFeeCents: feeCents, netCents, estimatedPackets };
}

/** The public impact payload: every preset, plus `custom` for an extra amount. */
export function buildSponsorshipImpact(settings, customAmountCents = null) {
  const perPacket = costPerPacketCents(settings);
  return {
    basis: 'estimate',
    // False when no packet cost is set: clients then show no packet numbers.
    available: perPacket > 0,
    costPerPacketCents: perPacket > 0 ? perPacket : null,
    feeAssumption: { ...SPONSORSHIP_FEE_ASSUMPTION, rounding: 'fee rounded up, packets rounded down' },
    presets: SPONSORSHIP_PRESET_CENTS.map((amount) => estimateSponsoredPackets(amount, settings)),
    ...(customAmountCents === null ? {} : { custom: estimateSponsoredPackets(customAmountCents, settings) }),
    settingsVersion: settings.version,
    note: 'An estimate of how many seed packets this could help mail, not a count of people or families helped.'
  };
}
