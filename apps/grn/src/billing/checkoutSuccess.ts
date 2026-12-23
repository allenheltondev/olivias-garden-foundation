import type { EntitlementsResponse } from '../services/api';

export type CheckoutSuccessPhase = 'finishing' | 'success' | 'support' | 'error';

export interface CheckoutSuccessInput {
  /** Number of completed entitlement checks. */
  attempt: number;
  maxAttempts: number;
  entitlements: Pick<EntitlementsResponse, 'tier'> | null | undefined;
  error: unknown;
}

export interface CheckoutSuccessState {
  phase: CheckoutSuccessPhase;
  tier: string | null;
}

export interface UnlockedFeature {
  entitlementKey: string;
  label: string;
  href: string;
}

const PAID_TIERS = new Set(['supporter', 'pro']);

export function checkoutSuccessState({
  attempt,
  maxAttempts,
  entitlements,
  error,
}: CheckoutSuccessInput): CheckoutSuccessState {
  const tier = entitlements?.tier ?? null;
  if (tier && PAID_TIERS.has(tier)) {
    return { phase: 'success', tier };
  }
  const exhausted = attempt >= maxAttempts;
  if (!exhausted) {
    return { phase: 'finishing', tier };
  }
  if (entitlements) {
    return { phase: 'support', tier };
  }
  return { phase: error ? 'error' : 'support', tier };
}

const FEATURES: Record<string, Omit<UnlockedFeature, 'entitlementKey'>> = {
  'ai.copilot.weekly_grow_plan': {
    label: 'Weekly grow plan',
    href: '/garden/plan/recommendations',
  },
  'ai.copilot.garden_review': { label: 'Garden review', href: '/garden' },
  'ai.feed_insights.read': { label: 'Feed insights', href: '/share/find' },
  'agent.tasks.automation': {
    label: 'Agent tasks',
    href: '/settings/api-keys',
  },
  'pro.analytics.read': { label: 'Pro analytics', href: '/' },
};

export function unlockedFeatures(entitlements: string[]): UnlockedFeature[] {
  return entitlements.flatMap((entitlementKey) => {
    const feature = FEATURES[entitlementKey];
    return feature ? [{ entitlementKey, ...feature }] : [];
  });
}
