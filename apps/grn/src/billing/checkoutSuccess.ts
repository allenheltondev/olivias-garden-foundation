import type { EntitlementsResponse } from '../services/api';

/** Tiers that count as a completed upgrade on the checkout success page. */
export const PAID_TIERS: readonly string[] = ['supporter', 'pro'];

/** How many entitlement checks the success page makes before it gives up. */
export const CHECKOUT_MAX_ATTEMPTS = 5;

/** Wait between entitlement checks while the subscription webhook catches up. */
export const CHECKOUT_POLL_INTERVAL_MS = 2000;

/** Where growers go when the upgrade has not reached their account. */
export const CHECKOUT_SUPPORT_EMAIL = 'allen@oliviasgarden.org';

export type CheckoutSuccessPhase = 'finishing' | 'success' | 'support' | 'error';

export interface CheckoutSuccessInput {
  /** Number of completed entitlement checks so far. */
  attempt: number;
  maxAttempts: number;
  /** Latest entitlements snapshot we received, if any check has succeeded. */
  entitlements: Pick<EntitlementsResponse, 'tier' | 'entitlements'> | null | undefined;
  /** Failure from the latest check. Retries continue while attempts remain. */
  error?: unknown;
}

export interface CheckoutSuccessState {
  phase: CheckoutSuccessPhase;
  tier: string | null;
}

/**
 * Decides what the checkout success page shows after a number of entitlement
 * checks. Paid tiers succeed immediately. Otherwise we keep waiting while
 * retries remain, then fall back to support (we have a snapshot that is still
 * free) or error (no snapshot at all because every check failed).
 */
export function checkoutSuccessState({
  attempt,
  maxAttempts,
  entitlements,
}: CheckoutSuccessInput): CheckoutSuccessState {
  const tier = entitlements?.tier ?? null;

  if (tier !== null && PAID_TIERS.includes(tier)) {
    return { phase: 'success', tier };
  }

  if (attempt < maxAttempts) {
    return { phase: 'finishing', tier };
  }

  if (entitlements) {
    return { phase: 'support', tier };
  }

  return { phase: 'error', tier: null };
}

export interface UnlockedFeature {
  entitlementKey: string;
  label: string;
  href: string;
}

/** Pro entitlements in the order growers meet them, each with an existing app route. */
const PRO_FEATURES: readonly UnlockedFeature[] = [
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
    href: '/share/find',
  },
  {
    entitlementKey: 'agent.tasks.automation',
    label: 'Agent tasks',
    href: '/settings/api-keys',
  },
  {
    entitlementKey: 'pro.analytics.read',
    label: 'Pro analytics',
    href: '/settings/api-keys/reference',
  },
];

/** Features unlocked by the given entitlement keys. Free and unknown keys are ignored. */
export function unlockedFeatures(entitlements: readonly string[]): UnlockedFeature[] {
  const granted = new Set(entitlements);
  return PRO_FEATURES.filter((feature) => granted.has(feature.entitlementKey)).map((feature) => ({
    ...feature,
  }));
}

const TIER_LABELS: Record<string, string> = {
  supporter: 'Supporter',
  pro: 'Pro',
};

/** Human name for a tier label, falling back to the raw label for anything unexpected. */
export function tierLabel(tier: string): string {
  return TIER_LABELS[tier] ?? tier;
}
