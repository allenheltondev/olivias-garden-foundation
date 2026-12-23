/**
 * Pure seam for the post-checkout success page (/billing/success).
 *
 * Stripe redirects the grower here as soon as checkout completes, but the
 * `checkout.session.completed` webhook that flips their tier can land a
 * few seconds later. These helpers turn "what do we know right now" into
 * an explicit phase so the page never shows a blank or guessed state.
 */

export type CheckoutSuccessPhase = 'finishing' | 'success' | 'support' | 'error';

/** The subset of `/me/entitlements` the seam needs. */
export interface EntitlementsSnapshot {
  tier: string;
  entitlements: string[];
}

export interface CheckoutSuccessInput {
  /** Completed checks so far (a check counts once it settled, ok or error). */
  attempt: number;
  maxAttempts: number;
  /** Latest successful entitlements snapshot, if any check has succeeded. */
  entitlements: EntitlementsSnapshot | null;
  /** Error from the latest failed check, if the last check threw. */
  error: unknown;
}

export interface CheckoutSuccessState {
  phase: CheckoutSuccessPhase;
  /** Tier from the latest snapshot; null while no check has succeeded. */
  tier: string | null;
}

/** Tiers that mean the upgrade went through. */
const PAID_TIERS: ReadonlySet<string> = new Set(['supporter', 'pro']);

export function isPaidTier(tier: string): boolean {
  return PAID_TIERS.has(tier);
}

export function checkoutSuccessState({
  attempt,
  maxAttempts,
  entitlements,
  // Part of the seam's input contract: callers pass the latest check failure
  // so the page can log it. The phase itself follows the snapshot and the
  // attempt count — errors only surface once retries are exhausted with no
  // snapshot at all.
  error,
}: CheckoutSuccessInput): CheckoutSuccessState {
  void error;
  const tier = entitlements?.tier ?? null;
  const retriesRemaining = attempt < maxAttempts;

  if (tier !== null && isPaidTier(tier)) {
    return { phase: 'success', tier };
  }

  if (entitlements !== null) {
    // The snapshot says free (or an unrecognized tier): keep polling while
    // retries remain, then fall back to a support message.
    return { phase: retriesRemaining ? 'finishing' : 'support', tier };
  }

  // No snapshot yet: the checks so far have errored (or none has settled).
  // Errors keep the finishing-up state while retries remain and only become
  // an explicit error once the attempts are exhausted.
  if (retriesRemaining) {
    return { phase: 'finishing', tier: null };
  }
  return { phase: 'error', tier: null };
}

export interface UnlockedFeature {
  entitlementKey: string;
  label: string;
  href: string;
}

const UNLOCKED_FEATURES: ReadonlyArray<UnlockedFeature> = [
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
    href: '/today/reminders',
  },
  {
    entitlementKey: 'pro.analytics.read',
    label: 'Pro analytics',
    href: '/',
  },
];

/**
 * Maps entitlement keys to the features they unlock, with links to the
 * existing app routes that surface each feature. Unknown and free-tier
 * keys produce no entries.
 */
export function unlockedFeatures(entitlements: string[]): UnlockedFeature[] {
  const granted = new Set(entitlements);
  return UNLOCKED_FEATURES.filter((feature) => granted.has(feature.entitlementKey));
}
