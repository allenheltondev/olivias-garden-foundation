import type { EntitlementsResponse } from '../services/api';

/**
 * Pure state machine for the post-checkout success page. The page polls
 * `/me/entitlements` while the checkout webhook catches up; this module turns
 * each completed check into a display phase so the page stays a thin renderer.
 */

export type CheckoutSuccessPhase = 'finishing' | 'success' | 'support' | 'error';

export interface CheckoutSuccessStateInput {
  /** Completed entitlement checks so far (a check counts whether it succeeded or failed). */
  attempt: number;
  maxAttempts: number;
  /** Latest successful `/me/entitlements` snapshot, null when no check has succeeded yet. */
  entitlements: EntitlementsResponse | null;
  /** Error from the most recent failed check, null after a success or before any check. */
  error: unknown | null;
}

export interface CheckoutSuccessState {
  phase: CheckoutSuccessPhase;
  tier: string | null;
}

const PAID_TIERS: readonly string[] = ['supporter', 'pro'];

export function checkoutSuccessState({
  attempt,
  maxAttempts,
  entitlements,
  error,
}: CheckoutSuccessStateInput): CheckoutSuccessState {
  const tier = entitlements?.tier ?? null;

  if (tier !== null && PAID_TIERS.includes(tier)) {
    return { phase: 'success', tier };
  }

  const retriesRemain = attempt < maxAttempts;

  if (entitlements) {
    // The latest snapshot is still the free tier: keep checking while retries
    // remain, then fall back to the support message.
    return { phase: retriesRemain ? 'finishing' : 'support', tier };
  }

  if (!retriesRemain) {
    // Exhausted with no snapshot at all. A failed check is the only way the
    // page gets here; without one, stay in finishing rather than claiming
    // something broke.
    return { phase: error ? 'error' : 'finishing', tier: null };
  }

  // No snapshot yet: the first check is still running or the last one failed.
  // Either way, finishing while retries remain.
  return { phase: 'finishing', tier: null };
}

export interface UnlockedFeature {
  entitlementKey: string;
  label: string;
  href: string;
}

const UNLOCKED_FEATURE_LINKS: Readonly<Record<string, { label: string; href: string }>> = {
  'ai.copilot.weekly_grow_plan': {
    label: 'Weekly grow plan',
    href: '/garden/plan/recommendations',
  },
  'ai.copilot.garden_review': {
    label: 'Garden review',
    href: '/garden',
  },
  'ai.feed_insights.read': {
    label: 'Feed insights',
    href: '/share/find',
  },
  'agent.tasks.automation': {
    label: 'Agent tasks',
    href: '/today/reminders',
  },
  'pro.analytics.read': {
    label: 'Pro analytics',
    href: '/',
  },
};

/**
 * Maps entitlement keys to links for the features they unlock. Only the Pro
 * keys with a known home in the app produce links; free or unknown keys are
 * skipped so the success page never links to something still locked.
 */
export function unlockedFeatures(entitlements: string[]): UnlockedFeature[] {
  const features: UnlockedFeature[] = [];
  for (const key of entitlements) {
    const link = UNLOCKED_FEATURE_LINKS[key];
    if (link) {
      features.push({ entitlementKey: key, label: link.label, href: link.href });
    }
  }
  return features;
}
