export type CheckoutSuccessPhase = 'finishing' | 'success' | 'support' | 'error';

export interface CheckoutSuccessInput {
  /** Number of completed entitlement checks. */
  attempt: number;
  maxAttempts: number;
  /** Latest entitlements snapshot, if any check has succeeded. */
  entitlements: { tier: string } | null | undefined;
  error?: unknown;
}

export interface CheckoutSuccessState {
  phase: CheckoutSuccessPhase;
  tier: string | null;
}

export const PAID_TIERS = ['supporter', 'pro'];

export function checkoutSuccessState({
  attempt,
  maxAttempts,
  entitlements,
  error,
}: CheckoutSuccessInput): CheckoutSuccessState {
  const tier = entitlements?.tier ?? null;
  if (tier && PAID_TIERS.includes(tier)) return { phase: 'success', tier };
  const exhausted = attempt >= maxAttempts;
  if (!exhausted) return { phase: 'finishing', tier };
  if (entitlements) return { phase: 'support', tier };
  return error ? { phase: 'error', tier } : { phase: 'support', tier };
}

export interface UnlockedFeature {
  entitlementKey: string;
  label: string;
  href: string;
}

const FEATURES: UnlockedFeature[] = [
  { entitlementKey: 'ai.copilot.weekly_grow_plan', label: 'Weekly grow plan', href: '/garden/plan/recommendations' },
  { entitlementKey: 'ai.copilot.garden_review', label: 'Garden review', href: '/garden/plan' },
  { entitlementKey: 'ai.feed_insights.read', label: 'Feed insights', href: '/share/find' },
  { entitlementKey: 'agent.tasks.automation', label: 'Agent tasks', href: '/settings/api-keys' },
  { entitlementKey: 'pro.analytics.read', label: 'Pro analytics', href: '/' },
];

export function unlockedFeatures(entitlements: string[]): UnlockedFeature[] {
  const owned = new Set(entitlements ?? []);
  return FEATURES.filter((f) => owned.has(f.entitlementKey)).map((f) => ({ ...f }));
}
