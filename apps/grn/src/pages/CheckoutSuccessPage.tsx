import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { SectionHeading } from '@olivias/ui';
import { getEntitlements, type EntitlementsResponse } from '../services/api';
import { PlantLoader } from '../components/branding/PlantLoader';
import { checkoutSuccessState, unlockedFeatures } from '../billing/checkoutSuccess';

export const CHECKOUT_MAX_ATTEMPTS = 5;
export const CHECKOUT_RETRY_DELAY_MS = 2000;

const TIER_LABELS: Record<string, string> = { pro: 'Pro', supporter: 'Supporter' };

interface CheckoutSuccessPageProps {
  maxAttempts?: number;
  retryDelayMs?: number;
}

export function CheckoutSuccessPage({
  maxAttempts = CHECKOUT_MAX_ATTEMPTS,
  retryDelayMs = CHECKOUT_RETRY_DELAY_MS,
}: CheckoutSuccessPageProps) {
  const [attempt, setAttempt] = useState(0);
  const [entitlements, setEntitlements] = useState<EntitlementsResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const state = checkoutSuccessState({ attempt, maxAttempts, entitlements, error });
  const done = state.phase !== 'finishing';

  useEffect(() => {
    if (done) return undefined;
    let cancelled = false;
    const run = async () => {
      try {
        const data = await getEntitlements();
        if (cancelled) return;
        setEntitlements(data);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setError(err);
      }
      if (!cancelled) setAttempt((n) => n + 1);
    };
    timer.current = setTimeout(run, attempt === 0 ? 0 : retryDelayMs);
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [attempt, done, retryDelayMs]);

  if (attempt === 0) {
    return (
      <section className="grn-section" aria-busy="true">
        <PlantLoader />
        <p role="status">Checking your upgrade…</p>
      </section>
    );
  }

  if (state.phase === 'finishing') {
    return (
      <section className="grn-section">
        <SectionHeading
          title="Finishing up"
          body="Thanks for upgrading. We are waiting for your payment to be confirmed. This usually takes a few seconds."
        />
        <p role="status">Finishing up…</p>
      </section>
    );
  }

  if (state.phase === 'success') {
    const features = unlockedFeatures(entitlements?.entitlements ?? []);
    const tierLabel = TIER_LABELS[state.tier ?? ''] ?? state.tier;
    return (
      <section className="grn-section">
        <SectionHeading
          title={`You're now on ${tierLabel}`}
          body="Thank you for supporting the garden. Your upgrade is confirmed."
        />
        {features.length > 0 ? (
          <>
            <h2>What you unlocked</h2>
            <ul>
              {features.map((f) => (
                <li key={f.entitlementKey}>
                  <Link to={f.href}>{f.label}</Link>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>Your upgrade is active.</p>
        )}
        <p>
          <Link to="/">Back to your garden</Link>
        </p>
      </section>
    );
  }

  if (state.phase === 'support') {
    return (
      <section className="grn-section">
        <SectionHeading
          title="Your upgrade is taking longer than expected"
          body="We have not seen your payment confirmed yet. It may still arrive shortly. If your account is still on the free plan in a few minutes, please contact support and we will sort it out."
        />
        <p>
          <Link to="/">Back to your garden</Link>
        </p>
      </section>
    );
  }

  return (
    <section className="grn-section">
      <SectionHeading
        title="We couldn't check your upgrade"
        body="Something went wrong while confirming your upgrade. Your payment is safe. Please refresh this page, or contact support if it keeps happening."
      />
      <p role="alert">Unable to load your plan.</p>
    </section>
  );
}
