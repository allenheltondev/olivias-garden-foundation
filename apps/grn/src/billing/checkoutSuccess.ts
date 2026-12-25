/**
 * Pure decision logic for the post-checkout success page. Kept free of React
 * and network code so the polling outcome can be tested directly.
 */

export const CHECKOUT_SUCCESS_MAX_ATTEMPTS = 5;
export const CHECKOUT_SUCCESS_RETRY_DELAY_MS = 2000;

export type CheckoutSuccessPhase = 'finishing' | 'success' | 'support' | 'error';

export interface CheckoutSuccessInput {
  /** Number of entitlement checks that have completed (success or failure). */
  attempt: number;
  maxAttempts: number;
  /** Latest successful entitlements snapshot, if any check has succeeded. */
  entitlements: { tier: string } | null | undefined;
  /** Failure from the most recent check, if it failed. */
  error?: unknown;
}

export interface CheckoutSuccessState {
  phase: CheckoutSuccessPhase;
  /** Tier from the snapshot, or null when there is no snapshot. */
  tier: string | null;
}

export interface UnlockedFeature {
  entitlementKey: string;
  label: string;
  href: string;
}

const PAID_TIERS: readonly string[] = ['supporter', 'pro'];

const TIER_LABELS: Record<string, string> = {
  supporter: 'Supporter',
  pro: 'Pro',
};

/** Pro entitlement keys mapped to the existing app route that uses them. */
const PRO_FEATURE_LINKS: readonly UnlockedFeature[] = [
  {
    entitlementKey: 'ai.copilot.weekly_grow_plan',
    label: 'Weekly grow plan',
    href: '/garden/plan/recommendations',
  },
  {
    entitlementKey: 'ai.copilot.garden_review',
    label: 'Garden review',
    href: '/garden',
  },
  {
    entitlementKey: 'ai.feed_insights.read',
    label: 'Feed insights',
    href: '/garden/plan/recommendations',
  },
  {
    entitlementKey: 'agent.tasks.automation',
    label: 'Agent tasks',
    href: '/settings/api-keys',
  },
  {
    entitlementKey: 'pro.analytics.read',
    label: 'Pro analytics',
    href: '/',
  },
];

export function isPaidTier(tier: string | null | undefined): boolean {
  return typeof tier === 'string' && PAID_TIERS.includes(tier);
}

export function tierLabel(tier: string): string {
  return TIER_LABELS[tier] ?? tier;
}

export function checkoutSuccessState({
  attempt,
  maxAttempts,
  entitlements,
}: CheckoutSuccessInput): CheckoutSuccessState {
  const tier = entitlements?.tier ?? null;

  if (isPaidTier(tier)) {
    return { phase: 'success', tier };
  }

  const retriesRemain = attempt < maxAttempts;

  if (tier !== null) {
    // The grower is still on a non-paid tier. The webhook may not have landed
    // yet, so keep checking until retries run out, then fall back to support.
    return { phase: retriesRemain ? 'finishing' : 'support', tier };
  }

  // No successful snapshot yet. Failed checks keep the page in "finishing"
  // while retries remain; exhausting them without a snapshot is an error.
  return { phase: retriesRemain ? 'finishing' : 'error', tier: null };
}

/**
 * Returns the feature links for Pro entitlements the grower holds. Keys that
 * are not Pro features (including free-tier keys) produce no links. Output
 * follows the order of PRO_FEATURE_LINKS, not the order of the input.
 */
export function unlockedFeatures(entitlements: string[]): UnlockedFeature[] {
  const held = new Set(entitlements);
  return PRO_FEATURE_LINKS.filter((feature) => held.has(feature.entitlementKey)).map(
    (feature) => ({ ...feature })
  );
}
