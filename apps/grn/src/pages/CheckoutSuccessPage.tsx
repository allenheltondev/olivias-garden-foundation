import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Panel, SectionHeading } from '@olivias/ui';
import { getEntitlements, type EntitlementsResponse } from '../services/api';
import { PlantLoader } from '../components/branding/PlantLoader';
import {
  CHECKOUT_SUCCESS_MAX_ATTEMPTS,
  CHECKOUT_SUCCESS_POLL_INTERVAL_MS,
  checkoutSuccessState,
  tierLabel,
  unlockedFeatures,
} from '../billing/checkoutSuccess';
import { createLogger } from '../utils/logging';
import './CheckoutSuccessPage.css';

const logger = createLogger('checkout-success');

interface CheckState {
  /** Completed entitlement checks. Zero means the first check has not finished yet. */
  attempt: number;
  entitlements: EntitlementsResponse | null;
}

const INITIAL_STATE: CheckState = { attempt: 0, entitlements: null };

/**
 * Landing page for Stripe's success_url. Checkout can finish before the
 * webhook grants Pro, so this polls /me/entitlements a few times and then
 * shows the upgrade or a support fallback.
 */
export function CheckoutSuccessPage() {
  const queryClient = useQueryClient();
  const [state, setState] = useState<CheckState>(INITIAL_STATE);
  // Bumping this restarts polling from the first check.
  const [runId, setRunId] = useState(0);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let latest: EntitlementsResponse | null = null;

    const runCheck = async () => {
      try {
        latest = await getEntitlements();
        queryClient.setQueryData(['meEntitlements'], latest);
      } catch (error) {
        logger.warn('Entitlement check failed after checkout', {
          check: attempt + 1,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (!active) return;

      attempt += 1;
      setState({ attempt, entitlements: latest });

      const next = checkoutSuccessState({
        attempt,
        maxAttempts: CHECKOUT_SUCCESS_MAX_ATTEMPTS,
        entitlements: latest,
      });
      if (next.phase === 'finishing') {
        timer = setTimeout(() => void runCheck(), CHECKOUT_SUCCESS_POLL_INTERVAL_MS);
      }
    };

    void runCheck();

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [queryClient, runId]);

  const restartChecks = () => {
    setState(INITIAL_STATE);
    setRunId((id) => id + 1);
  };

  if (state.attempt === 0) {
    return (
      <section className="grn-section">
        <SectionHeading title="Checking your upgrade" />
        <Panel className="grn-page-status" role="status" aria-live="polite">
          <PlantLoader size="md" />
          <p>Checking your account…</p>
        </Panel>
      </section>
    );
  }

  const view = checkoutSuccessState({
    attempt: state.attempt,
    maxAttempts: CHECKOUT_SUCCESS_MAX_ATTEMPTS,
    entitlements: state.entitlements,
  });

  if (view.phase === 'finishing') {
    return (
      <section className="grn-section">
        <SectionHeading
          title="Finishing up"
          body="Your upgrade is almost ready. We're confirming your Pro access, which usually takes a few seconds."
        />
        <Panel className="grn-page-status" role="status" aria-live="polite">
          <PlantLoader size="md" />
          <p>Still confirming…</p>
        </Panel>
      </section>
    );
  }

  if (view.phase === 'success' && view.tier) {
    const features = unlockedFeatures(state.entitlements?.entitlements ?? []);

    return (
      <section className="grn-section">
        <SectionHeading
          title={`You're on ${tierLabel(view.tier)}`}
          body="Thanks for supporting the garden. Your upgrade is confirmed."
        />
        <Panel className="grn-checkout-panel">
          <h3 className="grn-checkout-panel__title">Unlocked for you</h3>
          {features.length > 0 ? (
            <ul className="grn-checkout-features">
              {features.map((feature) => (
                <li key={feature.entitlementKey}>
                  <Link to={feature.href}>{feature.label}</Link>
                </li>
              ))}
            </ul>
          ) : (
            <p>Nothing new to show yet. Your plan is active and ready to use.</p>
          )}
        </Panel>
        <div className="grn-checkout-actions">
          <Link to="/">Back to Today</Link>
        </div>
      </section>
    );
  }

  if (view.phase === 'support') {
    return (
      <section className="grn-section">
        <SectionHeading
          title="Your upgrade is taking longer than expected"
          body="Checkout finished, but Pro isn't showing on your account yet. Check again in a minute. If it still doesn't show, contact support and we'll sort it out."
        />
        <div className="grn-checkout-actions">
          <Button onClick={restartChecks}>Check again</Button>
          <Link to="/">Back to Today</Link>
        </div>
      </section>
    );
  }

  return (
    <section className="grn-section">
      <SectionHeading title="We couldn't confirm your upgrade" />
      <Panel className="grn-page-error" role="alert">
        <p>We couldn't reach your account just now. Try again in a moment.</p>
        <div className="grn-checkout-actions">
          <Button onClick={restartChecks}>Try again</Button>
          <Link to="/">Back to Today</Link>
        </div>
      </Panel>
    </section>
  );
}
