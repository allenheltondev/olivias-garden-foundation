import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Panel, SectionHeading } from '@olivias/ui';
import { getEntitlements, type EntitlementsResponse } from '../services/api';
import { createLogger } from '../utils/logging';
import {
  checkoutSuccessState,
  isPaidTier,
  unlockedFeatures,
} from '../billing/checkoutSuccess';
import { PlantLoader } from '../components/branding/PlantLoader';

const logger = createLogger('billing-success');

/** Checks are ~2s apart so the checkout webhook has time to land. */
const MAX_ATTEMPTS = 5;
const POLL_INTERVAL_MS = 2000;

const SUPPORT_EMAIL = 'allen@oliviasgarden.org';

const TIER_LABELS: Record<string, string> = {
  free: 'Free',
  supporter: 'Supporter',
  pro: 'Pro',
};

/**
 * Post-checkout landing page (/billing/success). Checkout redirects here
 * before the `checkout.session.completed` webhook necessarily lands, so the
 * page polls `/me/entitlements` a few times: straight to the confirmation
 * when the tier already shows, "finishing up" while it catches up, and a
 * support fallback (or an explicit error) when checks run out.
 */
export function BillingSuccessPage() {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<EntitlementsResponse | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        timer = window.setTimeout(resolve, ms);
      });

    const poll = async () => {
      for (let check = 1; check <= MAX_ATTEMPTS; check += 1) {
        try {
          const result = await getEntitlements();
          if (cancelled) return;
          setSnapshot(result);
          setError(null);
          setAttempt(check);
          if (isPaidTier(result.tier)) return;
        } catch (cause) {
          if (cancelled) return;
          logger.warn('Entitlements check failed on the billing success page', {
            attempt: check,
            error: cause instanceof Error ? cause.message : String(cause),
          });
          setError(cause);
          setAttempt(check);
        }
        if (check < MAX_ATTEMPTS) {
          await sleep(POLL_INTERVAL_MS);
          if (cancelled) return;
        }
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  const state = checkoutSuccessState({
    attempt,
    maxAttempts: MAX_ATTEMPTS,
    entitlements: snapshot,
    error,
  });

  // Before the first check settles there is nothing to confirm yet.
  const isInitialLoading = attempt === 0 && snapshot === null && error === null;

  const tierLabel = state.tier ? TIER_LABELS[state.tier] ?? state.tier : null;
  const features = snapshot ? unlockedFeatures(snapshot.entitlements) : [];

  return (
    <section className="grn-section">
      <SectionHeading
        title="Upgrade status"
        body="We're confirming your Good Roots Network membership after checkout."
      />

      {isInitialLoading ? (
        <Panel className="grn-page-status">
          <PlantLoader size="md" />
          <p>Checking your membership…</p>
        </Panel>
      ) : state.phase === 'success' ? (
        <Panel>
          <h2>You&apos;re on {tierLabel}</h2>
          <p>
            Your upgrade went through. {tierLabel} membership is now active on your
            account.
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
            <p>
              Everything in your plan is ready to use. Head to your{' '}
              <Link to="/">dashboard</Link> to get growing.
            </p>
          )}
        </Panel>
      ) : state.phase === 'finishing' ? (
        <Panel className="grn-page-status">
          <PlantLoader size="md" />
          <h2>Finishing up</h2>
          <p>
            Your payment went through. This can take a few seconds while your new
            membership rolls out — we&apos;ll confirm it here automatically.
          </p>
        </Panel>
      ) : state.phase === 'support' ? (
        <Panel>
          <h2>We&apos;re still confirming your upgrade</h2>
          <p>
            Your account still shows the {tierLabel} tier and hasn&apos;t picked up the
            new membership yet. This usually updates within a few minutes. If it
            doesn&apos;t, email{' '}
            <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> and we&apos;ll
            sort it out.
          </p>
          <p>
            <Link to="/">Back to your dashboard</Link>
          </p>
        </Panel>
      ) : (
        <Panel className="grn-page-error">
          <h2>We couldn&apos;t confirm your upgrade</h2>
          <p>
            Something interrupted the membership check. Your payment was still
            received — reload this page, or email{' '}
            <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> if it keeps
            happening.
          </p>
          <div className="grn-page-error__actions">
            <button type="button" onClick={() => window.location.reload()}>
              Reload
            </button>
            <Link to="/">Back to your dashboard</Link>
          </div>
        </Panel>
      )}
    </section>
  );
}

export default BillingSuccessPage;
