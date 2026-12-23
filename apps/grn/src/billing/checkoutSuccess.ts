import type { EntitlementsResponse } from '../services/api';

/**
 * Pure seam for the post-checkout success page.
 *
 * `checkoutSuccessState` decides what the page should show given the
 * number of completed entitlement checks, the latest snapshot (or lack
 * of one), and the latest error. `unlockedFeatures` maps entitlement
 * keys to the app routes that expose the corresponding Pro features.
 */

export type CheckoutSuccessPhase = 'finishing' | 'success' | 'support' | 'error';

export interface CheckoutSuccessInput {
  /** Number of completed entitlement checks. */
  attempt: number;
  /** Maximum number of checks the page will perform. */
  maxAttempts: number;
  /** Latest entitlements snapshot, or null when no check has succeeded. */
  entitlements: EntitlementsResponse | null;
  /** Latest check error, or null when the last check succeeded. */
  error: Error | null;
}

export interface CheckoutSuccessState {
  phase: CheckoutSuccessPhase;
  tier: string;
}

const PAID_TIERS = new Set(['supporter', 'pro']);

export function checkoutSuccessState({
  attempt,
  maxAttempts,
  entitlements,
}: CheckoutSuccessInput): CheckoutSuccessState {
  if (entitlements) {
    const tier = entitlements.tier;
    if (PAID_TIERS.has(tier)) {
      return { phase: 'success', tier };
    }
    // Still on the free tier: keep polling while attempts remain,
    // otherwise fall back to a support message.
    if (attempt < maxAttempts) {
      return { phase: 'finishing', tier };
    }
    return { phase: 'support', tier };
  }

  // No snapshot yet. Whether the last check errored or has not completed,
  // the page keeps "finishing" while retries remain; an exhausted check
  // with no snapshot at all is an error.
  if (attempt < maxAttempts) {
    return { phase: 'finishing', tier: 'free' };
  }
  return { phase: 'error', tier: 'free' };
}

export interface UnlockedFeature {
  entitlementKey: string;
  label: string;
  href: string;
}

// Pro entitlement keys from config/entitlements/v1.tiers.json mapped to
// the app routes that expose each feature. Unknown or free-tier keys
// produce no feature link.
const FEATURE_LINKS: Readonly<Record<string, { label: string; href: string }>> = {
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
    href: '/garden/plan/recommendations',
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

export function unlockedFeatures(entitlements: string[]): UnlockedFeature[] {
  const features: UnlockedFeature[] = [];
  for (const key of entitlements) {
    const link = FEATURE_LINKS[key];
    if (link) {
      features.push({ entitlementKey: key, label: link.label, href: link.href });
    }
  }
  return features;
}
