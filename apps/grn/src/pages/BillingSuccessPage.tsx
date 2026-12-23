import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, Panel, SectionHeading } from '@olivias/ui';
import { getEntitlements, type EntitlementsResponse } from '../services/api';
import { PlantLoader } from '../components/branding/PlantLoader';
import {
  checkoutSuccessState,
  unlockedFeatures,
  type CheckoutSuccessPhase,
} from '../billing/checkoutSuccess';
import { createLogger } from '../utils/logging';

const logger = createLogger('billing');

const MAX_ATTEMPTS = 5;
const DEFAULT_POLL_INTERVAL_MS = 2000;

const tierLabels: Record<string, string> = {
  free: 'Free',
  supporter: 'Supporter',
  pro: 'Pro',
};

export interface BillingSuccessPageProps {
  /** Delay between entitlement checks. Defaults to ~2s; injectable for tests. */
  pollIntervalMs?: number;
}

export function BillingSuccessPage({ pollIntervalMs = DEFAULT_POLL_INTERVAL_MS }: BillingSuccessPageProps) {
  const [attempt, setAttempt] = useState(0);
  const [entitlements, setEntitlements] = useState<EntitlementsResponse | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [isChecking, setIsChecking] = useState(true);

  // Single polling loop on mount. Each completed check updates React state
  // for rendering and decides (via the pure seam) whether to schedule the
  // next check. Stops on success, support fallback, error, exhaustion,
  // or unmount.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let currentAttempt = 0;
    let currentEntitlements: EntitlementsResponse | null = null;
    let currentError: Error | null = null;

    async function check() {
      if (cancelled) return;
      setIsChecking(true);
      try {
        const snapshot = await getEntitlements();
        if (cancelled) return;
        currentEntitlements = snapshot;
        currentError = null;
        setEntitlements(snapshot);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        currentError = err instanceof Error ? err : new Error(String(err));
        setError(currentError);
        logger.error(`Failed to check entitlements after checkout: ${err}`);
      } finally {
        if (!cancelled) {
          currentAttempt += 1;
          setAttempt(currentAttempt);
          setIsChecking(false);
          const next = checkoutSuccessState({
            attempt: currentAttempt,
            maxAttempts: MAX_ATTEMPTS,
            entitlements: currentEntitlements,
            error: currentError,
          });
          if (next.phase === 'finishing' && currentAttempt < MAX_ATTEMPTS) {
            timer = setTimeout(check, pollIntervalMs);
          }
        }
      }
    }

    check();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [pollIntervalMs]);

  const state = checkoutSuccessState({ attempt, maxAttempts: MAX_ATTEMPTS, entitlements, error });
  const phase: CheckoutSuccessPhase = state.phase;
  const features = entitlements ? unlockedFeatures(entitlements.entitlements) : [];
  const tierLabel = tierLabels[state.tier] ?? state.tier;
  const isInitialLoading = attempt === 0 && isChecking;

  return (
    <section className="grn-section">
      <SectionHeading
        title="Checkout success"
        body="Confirming your upgrade and what it unlocks."
      />

      {isInitialLoading ? (
        <Panel className="grn-page-status">
          <PlantLoader size="md" />
          <p>Loading…</p>
        </Panel>
      ) : null}

      {phase === 'finishing' && !isInitialLoading ? (
        <Panel className="grn-page-status">
          <PlantLoader size="md" />
          <p>Finishing up… We&apos;re confirming your upgrade. This usually takes just a moment.</p>
        </Panel>
      ) : null}

      {phase === 'success' ? (
        <Card padding="6">
          <h2>Welcome to {tierLabel}</h2>
          <p>
            Your upgrade is confirmed. Your account now has the <strong>{tierLabel}</strong> tier.
          </p>
          {features.length > 0 ? (
            <div>
              <h3>What&apos;s unlocked</h3>
              <ul>
                {features.map((feature) => (
                  <li key={feature.entitlementKey}>
                    <Link to={feature.href}>{feature.label}</Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p>Your new features will appear here shortly.</p>
          )}
          <div>
            <Link to="/">Go to your dashboard</Link>
          </div>
        </Card>
      ) : null}

      {phase === 'support' ? (
        <Panel className="grn-page-error">
          <h2>We&apos;re still processing your upgrade</h2>
          <p>
            Your payment went through, but your account hasn&apos;t updated yet. This can take a
            few minutes. If it doesn&apos;t update soon, please contact support and we&apos;ll help
            you right away.
          </p>
          <div className="grn-page-error__actions">
            <Link to="/settings">Go to settings</Link>
          </div>
        </Panel>
      ) : null}

      {phase === 'error' ? (
        <Panel className="grn-page-error">
          <h2>We couldn&apos;t confirm your upgrade</h2>
          <p>
            Something went wrong while checking your account. Your payment may still have gone
            through. Please refresh the page or contact support if the problem continues.
          </p>
          <div className="grn-page-error__actions">
            <Link to="/settings">Go to settings</Link>
          </div>
        </Panel>
      ) : null}
    </section>
  );
}

export default BillingSuccessPage;
