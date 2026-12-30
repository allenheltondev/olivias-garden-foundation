import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RANGE_OPTIONS, namedRange, type RangeId } from './accounting-range';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function formatMoney(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? '—' : usd.format(cents / 100);
}

export function formatPercent(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${(value * 100).toFixed(1)}%`;
}

/** "Dec 5, 2026" for a YYYY-MM-DD calendar date, whatever the browser's time zone. */
export function formatDate(date: string): string {
  return new Date(date).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
}

/** The date range shared by the Money tabs, kept in `?range=`. */
export function useMoneyRange() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('range');
  const rangeId: RangeId = RANGE_OPTIONS.find((option) => option.id === requested)?.id ?? 'this-year';
  // Fixed until the selection changes, so reports are not refetched on every render.
  const range = useMemo(() => namedRange(rangeId), [rangeId]);
  const setRangeId = useCallback((id: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set('range', id);
      return next;
    }, { replace: true });
  }, [setParams]);
  return { ...range, rangeId, setRangeId };
}

/**
 * Loads one report. `load` must be memoized: a new function loads again, and an
 * answer to an older one is ignored.
 */
export function useReport<T>(load: () => Promise<T>) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ load: () => Promise<T>; attempt: number; data?: T; error?: string }>();

  useEffect(() => {
    let active = true;
    load().then(
      (data) => { if (active) setResult({ load, attempt, data }); },
      (err: unknown) => {
        if (active) setResult({ load, attempt, error: err instanceof Error ? err.message : 'Something went wrong.' });
      }
    );
    return () => { active = false; };
  }, [load, attempt]);

  const current = result?.load === load && result.attempt === attempt ? result : undefined;
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { data: current?.data, error: current?.error, isLoading: !current, retry };
}
