import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, PageHeading, Panel } from '@olivias/ui';
import { PlantLoader } from '../components/branding/PlantLoader';
import { getEntitlements } from '../services/api';
import type { EntitlementsResponse } from '../services/api';
import { checkoutSuccessState, unlockedFeatures } from '../billing/checkoutSuccess';
import { createLogger } from '../utils/logging';

const logger = createLogger('billing-success');

/** Polling budget for the post-checkout entitlement checks. */
export const CHECKOUT_MAX_ATTEMPTS = 5;
export const CHECKOUT_POLL_INTERVAL_MS = 2000;

// Same contact address the foundation site publishes for account and
// billing questions (apps/web/src/site/organization.ts).
const SUPPORT_EMAIL = 'allen@oliviasgarden.org';

function tierLabel(tier: string): string {
  if (tier === 'pro') return 'Pro';
  if (tier === 'supporter') return 'Supporter';
  return tier;
}

/**
 * Landing page for the checkout success URL. The checkout webhook updates the
 * grower's tier asynchronously, so the page re-checks `/me/entitlements` a few
 * times before falling back to a support message.
 */
export function BillingSuccessPage() {
  const [attempt, setAttempt] = useState(0);
  const [entitlements, setEntitlements] = useState<EntitlementsResponse | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const state = checkoutSuccessState({
      attempt,
      maxAttempts: CHECKOUT_MAX_ATTEMPTS,
      entitlements,
      error,
    });
    // Stop polling on a terminal phase or once every attempt has completed.
    if (state.phase !== 'finishing' || attempt >= CHECKOUT_MAX_ATTEMPTS) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        getEntitlements()
          .then((snapshot) => {
            if (cancelled) return;
            setEntitlements(snapshot);
            setError(null);
          })
          .catch((checkError: unknown) => {
            if (cancelled) return;
            logger.error(
              `Entitlement check failed on the checkout success page: ${
                checkError instanceof Error ? checkError.message : String(checkError)
              }`
            );
            setError(checkError);
          })
          .finally(() => {
            if (!cancelled) setAttempt((value) => value + 1);
          });
      },
      // The first check runs immediately; later checks wait for the webhook.
      attempt === 0 ? 0 : CHECKOUT_POLL_INTERVAL_MS
    );

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [attempt, entitlements, error]);

  const state = checkoutSuccessState({
    attempt,
    maxAttempts: CHECKOUT_MAX_ATTEMPTS,
    entitlements,
    error,
  });

  const retry = () => {
    setAttempt(0);
    setEntitlements(null);
    setError(null);
  };

  return (
    <section className="grn-section">
      <PageHeading title="Upgrade status">
        <p>We're confirming your checkout and what your new plan unlocks.</p>
      </PageHeading>
      {attempt === 0 ? (
        <Panel className="grn-page-status">
          <PlantLoader size="md" />
          <p>Loading…</p>
        </Panel>
      ) : state.phase === 'success' && entitlements ? (
        <SuccessConfirmation entitlements={entitlements} tier={state.tier ?? entitlements.tier} />
      ) : state.phase === 'finishing' ? (
        <Panel className="grn-page-status">
          <PlantLoader size="md" />
          <h2>Finishing up your upgrade…</h2>
          <p>
            Your payment went through. We're checking that your new plan is active — this usually
            takes just a few seconds.
          </p>
        </Panel>
      ) : state.phase === 'support' ? (
        <Panel>
          <h2>We couldn't confirm your upgrade yet</h2>
          <p>
            Your plan may still be processing. If you were charged and nothing has changed after a
            few minutes, email{' '}
            <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> and we'll take a look.
          </p>
          <p>
            <Link to="/">Back to your garden</Link>
          </p>
        </Panel>
      ) : (
        <Panel>
          <h2>Something went wrong</h2>
          <p>We couldn't check your upgrade status. Check your connection and try again.</p>
          <p>
            <Button onClick={retry}>Try again</Button>
          </p>
          <p>
            <Link to="/">Back to your garden</Link>
          </p>
        </Panel>
      )}
    </section>
  );
}

function SuccessConfirmation({
  entitlements,
  tier,
}: {
  entitlements: EntitlementsResponse;
  tier: string;
}) {
  const features = unlockedFeatures(entitlements.entitlements);

  return (
    <Panel>
      <h2>You're on the {tierLabel(tier)} plan</h2>
      <p>Your upgrade is confirmed and your new features are ready to use.</p>
      {features.length > 0 ? (
        <ul>
          {features.map((feature) => (
            <li key={feature.entitlementKey}>
              <Link to={feature.href}>{feature.label}</Link>
            </li>
          ))}
        </ul>
      ) : (
        <p>Your plan includes every Pro feature, wherever you are in the garden app.</p>
      )}
      <p>
        <Link to="/">Back to your garden</Link>
      </p>
    </Panel>
  );
}

export default BillingSuccessPage;
