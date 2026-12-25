import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Panel, SectionHeading } from '@olivias/ui';
import { PlantLoader } from '../components/branding/PlantLoader';
import {
  CHECKOUT_SUCCESS_MAX_ATTEMPTS,
  CHECKOUT_SUCCESS_RETRY_DELAY_MS,
  checkoutSuccessState,
  tierLabel,
  unlockedFeatures,
} from '../billing/checkoutSuccess';
import { getEntitlements, type EntitlementsResponse } from '../services/api';

interface EntitlementPollState {
  /** Number of completed checks (success or failure). */
  attempt: number;
  snapshot: EntitlementsResponse | null;
  error: unknown;
}

const INITIAL_POLL_STATE: EntitlementPollState = { attempt: 0, snapshot: null, error: null };

/**
 * Re-reads /me/entitlements after checkout, up to CHECKOUT_SUCCESS_MAX_ATTEMPTS
 * checks, stopping on success, on exhaustion, or on unmount. `restart` clears
 * the state and starts a fresh polling run.
 */
function useCheckoutEntitlements(): { poll: EntitlementPollState; restart: () => void } {
  const queryClient = useQueryClient();
  const [poll, setPoll] = useState<EntitlementPollState>(INITIAL_POLL_STATE);
  const [runId, setRunId] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let snapshot: EntitlementsResponse | null = null;

    const runCheck = async () => {
      let error: unknown = null;
      try {
        snapshot = await getEntitlements();
      } catch (checkError) {
        // Keep any earlier snapshot; a failed check only sets `error`.
        error = checkError;
      }
      if (cancelled) return;

      attempt += 1;
      if (snapshot) {
        queryClient.setQueryData(['meEntitlements'], snapshot);
      }
      setPoll({ attempt, snapshot, error });

      const { phase } = checkoutSuccessState({
        attempt,
        maxAttempts: CHECKOUT_SUCCESS_MAX_ATTEMPTS,
        entitlements: snapshot,
        error,
      });
      if (phase === 'finishing') {
        timer = setTimeout(() => {
          void runCheck();
        }, CHECKOUT_SUCCESS_RETRY_DELAY_MS);
      }
    };

    void runCheck();

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [runId, queryClient]);

  const restart = () => {
    setPoll(INITIAL_POLL_STATE);
    setRunId((current) => current + 1);
  };

  return { poll, restart };
}

function LoadingState({ message }: { message: string }) {
  return (
    <Panel className="grn-page-status" role="status" aria-live="polite">
      <PlantLoader size="md" />
      <p>{message}</p>
    </Panel>
  );
}

export function CheckoutSuccessPage() {
  const { poll, restart } = useCheckoutEntitlements();

  const { phase, tier } = checkoutSuccessState({
    attempt: poll.attempt,
    maxAttempts: CHECKOUT_SUCCESS_MAX_ATTEMPTS,
    entitlements: poll.snapshot,
    error: poll.error,
  });

  let body: ReactNode;

  if (poll.attempt === 0) {
    body = <LoadingState message="Checking your account…" />;
  } else if (phase === 'finishing') {
    body = (
      <LoadingState message="Finishing up. Your payment went through and we're confirming your upgrade. This usually takes a few seconds." />
    );
  } else if (phase === 'success' && tier) {
    const features = unlockedFeatures(poll.snapshot?.entitlements ?? []);
    body = (
      <Panel className="space-y-4">
        <h3>You're on the {tierLabel(tier)} plan</h3>
        <p>Thanks for supporting the garden. Your upgrade is active.</p>
        {features.length > 0 ? (
          <>
            <h4>What you can use now</h4>
            <ul>
              {features.map((feature) => (
                <li key={feature.entitlementKey}>
                  <Link to={feature.href}>{feature.label}</Link>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>There are no extra features to show for this plan yet.</p>
        )}
        <p>
          <Link to="/">Back to today</Link>
        </p>
      </Panel>
    );
  } else if (phase === 'support') {
    body = (
      <Panel className="space-y-4">
        <h3>Your upgrade is still syncing</h3>
        <p>
          Your payment went through, but your account has not updated yet. Contact the
          Olivia&apos;s Garden team and mention your recent checkout, and we will sort it out.
        </p>
        <p>
          <Link to="/">Back to today</Link>
        </p>
      </Panel>
    );
  } else if (phase === 'error') {
    body = (
      <Panel className="space-y-4" role="alert">
        <h3>We couldn&apos;t check your upgrade</h3>
        <p>Something went wrong while loading your account. Try again, or come back later.</p>
        <Button type="button" variant="secondary" onClick={restart}>
          Try again
        </Button>
      </Panel>
    );
  } else {
    body = null;
  }

  return (
    <section className="grn-section">
      <SectionHeading
        title="Thanks for upgrading"
        body="Your checkout is complete."
      />
      {body}
    </section>
  );
}

export default CheckoutSuccessPage;
