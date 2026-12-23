import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Panel, SectionHeading } from '@olivias/ui';
import { getEntitlements, type EntitlementsResponse } from '../services/api';
import { PlantLoader } from '../components/branding/PlantLoader';
import { checkoutSuccessState, unlockedFeatures } from '../billing/checkoutSuccess';

export const CHECKOUT_MAX_ATTEMPTS = 5;
export const CHECKOUT_POLL_INTERVAL_MS = 2000;

interface CheckoutSuccessPageProps {
  maxAttempts?: number;
  intervalMs?: number;
}

export function CheckoutSuccessPage({
  maxAttempts = CHECKOUT_MAX_ATTEMPTS,
  intervalMs = CHECKOUT_POLL_INTERVAL_MS,
}: CheckoutSuccessPageProps) {
  const [attempt, setAttempt] = useState(0);
  const [entitlements, setEntitlements] = useState<EntitlementsResponse | null>(null);
  const [error, setError] = useState<unknown>(null);

  const { phase, tier } = checkoutSuccessState({ attempt, maxAttempts, entitlements, error });
  const settled = phase !== 'finishing';

  useEffect(() => {
    if (settled) return;
    let cancelled = false;
    const timer = setTimeout(
      () => {
        getEntitlements()
          .then((result) => {
            if (cancelled) return;
            setEntitlements(result);
            setError(null);
          })
          .catch((err: unknown) => {
            if (cancelled) return;
            setError(err ?? new Error('Entitlement check failed'));
          })
          .finally(() => {
            if (!cancelled) setAttempt((n) => n + 1);
          });
      },
      attempt === 0 ? 0 : intervalMs
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [attempt, settled, intervalMs]);

  if (attempt === 0) {
    return (
      <div className="grn-page-status" role="status">
        <PlantLoader size="md" />
        <p>Loading…</p>
      </div>
    );
  }

  if (phase === 'finishing') {
    return (
      <Panel>
        <SectionHeading title="Finishing up" />
        <div className="grn-page-status" role="status">
          <PlantLoader size="md" />
          <p>Your payment went through. We are finishing your upgrade now.</p>
        </div>
      </Panel>
    );
  }

  if (phase === 'error') {
    return (
      <Panel>
        <SectionHeading title="We couldn't confirm your upgrade" />
        <p role="alert" className="grn-page-status__error">
          We couldn't check your plan right now. If you were charged, your upgrade will still
          apply. Try refreshing in a minute, or contact support.
        </p>
      </Panel>
    );
  }

  if (phase === 'support') {
    return (
      <Panel>
        <SectionHeading title="Your upgrade is taking longer than expected" />
        <p role="status">
          Your payment went through, but your plan has not updated yet. Please refresh in a few
          minutes. If it still shows the free plan, contact support and we will sort it out.
        </p>
        <Link to="/">Back to Today</Link>
      </Panel>
    );
  }

  const features = unlockedFeatures(entitlements?.entitlements ?? []);
  return (
    <Panel>
      <SectionHeading title={`You're on the ${tier} plan`} />
      <p role="status">Thank you! Your upgrade is confirmed.</p>
      {features.length > 0 ? (
        <>
          <h2>What you've unlocked</h2>
          <ul>
            {features.map((f) => (
              <li key={f.entitlementKey}>
                <Link to={f.href}>{f.label}</Link>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>Your new features are ready to use.</p>
      )}
      <Link to="/">Go to Today</Link>
    </Panel>
  );
}
