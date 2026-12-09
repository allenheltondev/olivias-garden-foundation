// Seed program sponsorships (#456): amounts, validation and the impact
// estimate. The estimate is computed by okra-api from the one shared packet
// cost admins configure, so it changes with that cost and never lives here.
import { okraMapUrl } from '../okra/api';
import { STANDARD_MINIMUM_CENTS, parseDollarAmount } from './checkout';

/** Preset sponsorship amounts in cents. None is preselected. */
export const SPONSORSHIP_PRESETS = [10_000, 25_000, 50_000, 100_000, 250_000] as const;

/** Custom amounts use the same checkout minimum as any one-time gift. */
export const SPONSORSHIP_MINIMUM_CENTS = STANDARD_MINIMUM_CENTS;

export const SPONSORSHIP_ORGANIZATION_NAME_MAX = 120;

export type SponsorshipEstimate = {
  amountCents: number;
  /** Whole packets, rounded down; null when no packet cost is set. */
  estimatedPackets: number | null;
};

export type SponsorshipImpact = {
  available: boolean;
  presets: SponsorshipEstimate[];
  custom?: SponsorshipEstimate;
};

export function formatDollars(cents: number): string {
  return cents % 100 === 0
    ? `$${(cents / 100).toLocaleString('en-US')}`
    : `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Whole cents for a custom amount, or null when it isn't a valid checkout amount. */
export function parseSponsorshipAmount(value: string): number | null {
  const cents = parseDollarAmount(value);
  return Number.isInteger(cents) && cents >= SPONSORSHIP_MINIMUM_CENTS ? cents : null;
}

/**
 * Words for an estimate, always labelled as one. Null means say nothing: no
 * packet cost is set, or the amount is too small to cover one packet. A count
 * of packets, never of people or families.
 */
export function describeEstimate(estimate: SponsorshipEstimate | null | undefined): string | null {
  const packets = estimate?.estimatedPackets;
  if (typeof packets !== 'number' || !Number.isFinite(packets) || packets < 1) return null;
  return `Estimated: about ${packets.toLocaleString('en-US')} seed ${packets === 1 ? 'packet' : 'packets'}`;
}

function isEstimate(value: unknown): value is SponsorshipEstimate {
  const estimate = value as SponsorshipEstimate | null;
  return typeof estimate === 'object' && estimate !== null
    && Number.isInteger(estimate.amountCents)
    && (estimate.estimatedPackets === null || Number.isInteger(estimate.estimatedPackets));
}

export async function fetchSponsorshipImpact(
  { amountCents, signal }: { amountCents?: number; signal?: AbortSignal } = {},
): Promise<SponsorshipImpact> {
  const query = amountCents === undefined ? '' : `?amountCents=${encodeURIComponent(String(amountCents))}`;
  const response = await fetch(`${okraMapUrl('/sponsorship/impact')}${query}`, { signal });
  if (!response.ok) throw new Error(`Impact estimate unavailable (${response.status})`);
  const body = await response.json() as { available?: unknown; presets?: unknown; custom?: unknown };
  return {
    available: body.available === true,
    presets: Array.isArray(body.presets) ? body.presets.filter(isEstimate) : [],
    custom: isEstimate(body.custom) ? body.custom : undefined,
  };
}
