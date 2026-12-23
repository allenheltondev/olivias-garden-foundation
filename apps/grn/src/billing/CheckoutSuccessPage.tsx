import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Panel, SectionHeading } from '@olivias/ui';
import { getEntitlements, type EntitlementsResponse } from '../services/api';
import { PlantLoader } from '../components/branding/PlantLoader';
import { checkoutSuccessState, unlockedFeatures } from './checkoutSuccess';

export const MAX_ATTEMPTS = 5;
export const RETRY_DELAY_MS = 2000;

export function CheckoutSuccessPage({
  maxAttempts = MAX_ATTEMPTS,
  retryDelayMs = RETRY_DELAY_MS,
}: {
  maxAttempts?: number;
  retryDelayMs?: number;
}) {
  const [attempt, setAttempt] = useState(0);
  const [entitlements, setEntitlements] = useState<EntitlementsResponse | null>(null);
  const [error, setError] = useState<boolean>(false);

  const { phase, tier } = checkoutSuccessState({
    attempt,
    maxAttempts,
    entitlements,
    error,
  });
  const settled = phase !== 'finishing';

  useEffect(() => {
    if (settled) return;
    let cancelled = false;
    const check = async () => {
      try {
        const result = await getEntitlements();
        if (cancelled) return;
        setEntitlements(result);
        setError(false);
      } catch {
        if (cancelled) return;
        setError(true);
      }
      if (!cancelled) setAttempt((n) => n + 1);
    };
    const timer = setTimeout(
      () => {
        void check();
      },
      attempt === 0 ? 0 : retryDelayMs
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [attempt, settled, retryDelayMs]);

  if (attempt === 0) {
    return (
      <section className="grn-section">
        <Panel className="grn-page-status" role="status">
          <PlantLoader size="md" />
          <p>Loading…</p>
        </Panel>
      </section>
    );
  }

  if (phase === 'finishing') {
    return (
      <section className="grn-section">
        <SectionHeading title="Finishing up" />
        <Panel className="grn-page-status" role="status">
          <PlantLoader size="md" />
          <p>Your payment went through. We are finishing setting up your upgrade.</p>
        </Panel>
      </section>
    );
  }

  if (phase === 'error') {
    return (
      <section className="grn-section">
        <SectionHeading title="We could not confirm your upgrade" />
        <Panel className="grn-page-error" role="alert">
          <p>
            We could not check your plan right now. Please refresh in a minute, or contact support
            if this keeps happening.
          </p>
        </Panel>
      </section>
    );
  }

  if (phase === 'support') {
    return (
      <section className="grn-section">
        <SectionHeading title="Your upgrade is still processing" />
        <Panel role="status">
          <p>
            Your payment may have gone through, but your plan has not updated yet. Please contact
            support and we will get it sorted out.
          </p>
        </Panel>
      </section>
    );
  }

  const features = unlockedFeatures(entitlements?.entitlements ?? []);
  return (
    <section className="grn-section">
      <SectionHeading title="Thank you for upgrading" />
      <Panel>
        <p>
          You are now on the <strong>{tier}</strong> plan.
        </p>
        {features.length === 0 ? (
          <p>Your upgrade is confirmed. Your new features will appear in the app shortly.</p>
        ) : (
          <>
            <p>Here is what you can use now:</p>
            <ul>
              {features.map((feature) => (
                <li key={feature.entitlementKey}>
                  <Link to={feature.href}>{feature.label}</Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </Panel>
    </section>
  );
}
