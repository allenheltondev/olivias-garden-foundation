export type CheckoutSuccessPhase = 'finishing' | 'success' | 'support' | 'error';

export interface CheckoutEntitlementsSnapshot {
  tier: string;
  entitlements?: string[];
}

export interface CheckoutSuccessInput {
  /** Number of completed entitlement checks. */
  attempt: number;
  maxAttempts: number;
  /** Latest successful snapshot from /me/entitlements, if any. */
  entitlements?: CheckoutEntitlementsSnapshot | null;
  /** Error from the latest check, if it failed. */
  error?: unknown;
}

export interface CheckoutSuccessState {
  phase: CheckoutSuccessPhase;
  tier: string | null;
}

const PAID_TIERS = new Set(['supporter', 'pro']);

export function isPaidTier(tier: string | null | undefined): boolean {
  return tier != null && PAID_TIERS.has(tier);
}

export function checkoutSuccessState({
  attempt,
  maxAttempts,
  entitlements,
  error,
}: CheckoutSuccessInput): CheckoutSuccessState {
  const tier = entitlements?.tier ?? null;
  if (isPaidTier(tier)) {
    return { phase: 'success', tier };
  }
  const exhausted = attempt >= maxAttempts;
  if (entitlements) {
    return { phase: exhausted ? 'support' : 'finishing', tier };
  }
  if (error && exhausted) {
    return { phase: 'error', tier: null };
  }
  return { phase: 'finishing', tier: null };
}

export interface UnlockedFeature {
  entitlementKey: string;
  label: string;
  href: string;
}

const FEATURE_LINKS: UnlockedFeature[] = [
  {
    entitlementKey: 'ai.copilot.weekly_grow_plan',
    label: 'Weekly grow plan',
    href: '/garden/plan/recommendations',
  },
  {
    entitlementKey: 'ai.copilot.garden_review',
    label: 'Garden review',
    href: '/garden/plan/recommendations',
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
    href: '/',
  },
];

export function unlockedFeatures(entitlements: string[]): UnlockedFeature[] {
  const owned = new Set(entitlements);
  return FEATURE_LINKS.filter((f) => owned.has(f.entitlementKey)).map((f) => ({ ...f }));
}
