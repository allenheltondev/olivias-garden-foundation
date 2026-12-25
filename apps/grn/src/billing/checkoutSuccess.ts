import type { EntitlementsResponse } from '../services/api';

/** Route Stripe returns the grower to after a successful checkout. */
export const CHECKOUT_SUCCESS_PATH = '/billing/success';

/** The webhook that grants Pro can land a few seconds after checkout completes. */
export const CHECKOUT_SUCCESS_MAX_ATTEMPTS = 5;
export const CHECKOUT_SUCCESS_POLL_INTERVAL_MS = 2000;

export type CheckoutSuccessPhase = 'finishing' | 'success' | 'support' | 'error';

export interface CheckoutSuccessState {
  phase: CheckoutSuccessPhase;
  /** Tier from the last entitlements snapshot, or null when there is none. */
  tier: string | null;
}

export interface CheckoutSuccessInput {
  /** Completed entitlement checks so far. */
  attempt: number;
  maxAttempts: number;
  /** Last successful entitlements response, if any check has succeeded. */
  entitlements: Pick<EntitlementsResponse, 'tier'> | null | undefined;
  /**
   * Whether the latest check failed. Accepted for the seam's contract but not
   * needed: only a snapshot decides the phase, so a failed check keeps polling
   * until retries run out.
   */
  error?: unknown;
}

const PAID_TIERS: ReadonlySet<string> = new Set(['supporter', 'pro']);

export function isPaidTier(tier: string | null | undefined): boolean {
  return tier !== null && tier !== undefined && PAID_TIERS.has(tier);
}

export function checkoutSuccessState({
  attempt,
  maxAttempts,
  entitlements,
}: CheckoutSuccessInput): CheckoutSuccessState {
  const exhausted = attempt >= maxAttempts;

  if (entitlements) {
    if (isPaidTier(entitlements.tier)) {
      return { phase: 'success', tier: entitlements.tier };
    }
    return { phase: exhausted ? 'support' : 'finishing', tier: entitlements.tier };
  }

  return { phase: exhausted ? 'error' : 'finishing', tier: null };
}

const TIER_LABELS: Readonly<Record<string, string>> = {
  supporter: 'Supporter',
  pro: 'Pro',
};

export function tierLabel(tier: string): string {
  return TIER_LABELS[tier] ?? tier;
}

export interface UnlockedFeature {
  entitlementKey: string;
  label: string;
  href: string;
}

/**
 * Pro features in display order. Each links to an existing route that shows
 * the feature. Agent tasks and Pro analytics have no dedicated page yet, so
 * they link to Settings.
 */
const PRO_FEATURES: readonly UnlockedFeature[] = [
  {
    entitlementKey: 'ai.copilot.weekly_grow_plan',
    label: 'Weekly grow plan',
    href: '/garden/plan/recommendations',
  },
  { entitlementKey: 'ai.copilot.garden_review', label: 'Garden review', href: '/garden' },
  { entitlementKey: 'ai.feed_insights.read', label: 'Feed insights', href: '/share/find' },
  { entitlementKey: 'agent.tasks.automation', label: 'Agent tasks', href: '/settings' },
  { entitlementKey: 'pro.analytics.read', label: 'Pro analytics', href: '/settings' },
];

export function unlockedFeatures(entitlements: readonly string[]): UnlockedFeature[] {
  const granted = new Set(entitlements);
  return PRO_FEATURES.filter((feature) => granted.has(feature.entitlementKey)).map(
    (feature) => ({ ...feature })
  );
}
