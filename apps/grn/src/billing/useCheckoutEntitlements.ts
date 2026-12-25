import { useCallback, useEffect, useState } from 'react';
import { getEntitlements, type EntitlementsResponse } from '../services/api';
import { createLogger } from '../utils/logging';
import {
  CHECKOUT_MAX_ATTEMPTS,
  CHECKOUT_POLL_INTERVAL_MS,
  checkoutSuccessState,
} from './checkoutSuccess';

const logger = createLogger('checkout-success');

export interface CheckoutEntitlementsPoll {
  /** Completed entitlement checks. Zero means the first check has not finished. */
  attempt: number;
  entitlements: EntitlementsResponse | null;
  error: unknown;
  /** Starts a fresh round of checks from the loading state. */
  restart: () => void;
}

const INITIAL_POLL = { attempt: 0, entitlements: null, error: null };

/**
 * Re-checks /me/entitlements after checkout until the tier shows as paid, the
 * retries run out, or the component unmounts. A failed check keeps the loop
 * going while attempts remain, and the latest good snapshot is kept.
 */
export function useCheckoutEntitlements(): CheckoutEntitlementsPoll {
  const [runId, setRunId] = useState(0);
  const [poll, setPoll] = useState<Omit<CheckoutEntitlementsPoll, 'restart'>>(INITIAL_POLL);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let snapshot: EntitlementsResponse | null = null;

    const check = async () => {
      let result: EntitlementsResponse | null = null;
      let failure: unknown = null;
      try {
        result = await getEntitlements();
      } catch (err) {
        failure = err;
      }
      if (cancelled) return;

      attempt += 1;
      if (result) snapshot = result;
      if (failure) {
        logger.warn(`Entitlement check ${attempt} failed after checkout`);
      }

      setPoll({ attempt, entitlements: snapshot, error: failure });

      const { phase } = checkoutSuccessState({
        attempt,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: snapshot,
        error: failure,
      });
      if (phase === 'finishing') {
        timer = setTimeout(check, CHECKOUT_POLL_INTERVAL_MS);
      }
    };

    void check();

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [runId]);

  const restart = useCallback(() => {
    setPoll(INITIAL_POLL);
    setRunId((current) => current + 1);
  }, []);

  return { ...poll, restart };
}
