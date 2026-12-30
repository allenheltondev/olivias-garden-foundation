import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  countPendingDonorBees,
  getAdminStats,
  listApiAccessRequests,
  listBulkMailBatches,
  listContributions,
  listOfflineDonations,
  listStoreOrders,
  type BulkMailBatch,
} from '../api';
import { getPartnerReport } from '../partners-api';
import { accountingRange } from '../pages/accounting-range';

export type PendingId =
  | 'seed-requests'
  | 'mail-batches'
  | 'okra-photos'
  | 'donor-bees'
  | 'store-orders'
  | 'in-kind'
  | 'offline-donations'
  | 'partner-follow-ups'
  | 'api-requests';

export type PendingEntry =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'ready'; count: number; detail?: string };

export type PendingEntries = Record<PendingId, PendingEntry>;

export interface PendingWork {
  entries: PendingEntries;
  /** True while anything is being fetched, including a refresh over existing counts. */
  loading: boolean;
  /**
   * Fetch the counts again. Pass the queues an action just changed to skip the
   * others. Existing counts stay up until the new ones arrive.
   */
  refresh: (ids?: PendingId[]) => void;
}

type Loaded = Partial<Record<PendingId, { count: number | null | undefined; detail?: string }>>;

interface Source {
  ids: PendingId[];
  load: (token: string) => Promise<Loaded>;
}

/** Donors need a written acknowledgment for contributions of $250 or more. */
const ACKNOWLEDGMENT_THRESHOLD_CENTS = 25000;

const BATCH_STAGE: Partial<Record<BulkMailBatch['status'], string>> = {
  preparing: 'being prepared',
  closing: 'being closed',
  ready: 'ready to mail',
  sending: 'being marked sent',
};

function batchDetail(batches: BulkMailBatch[]): string {
  return batches
    .map((batch) => [batch.label, BATCH_STAGE[batch.status] ?? 'cancelled, returning requests to the queue'].filter(Boolean).join(': '))
    .join(' · ');
}

// One entry per request, so one service being down only loses its own queues.
const SOURCES: Source[] = [
  {
    ids: ['seed-requests', 'okra-photos'],
    load: async (token) => {
      const stats = await getAdminStats(token);
      const tiers = Object.entries(stats.seedMailTiers ?? {}).filter(([, count]) => count > 0);
      return {
        'seed-requests': {
          count: stats.openSeedRequestCount,
          detail: tiers.length ? `Mail: ${tiers.map(([tier, count]) => `${count} ${tier}`).join(' · ')}` : undefined,
        },
        'okra-photos': { count: stats.pendingOkraCount },
      };
    },
  },
  {
    ids: ['mail-batches'],
    load: async (token) => {
      const active = (await listBulkMailBatches(token))
        .filter((batch) => batch.status in BATCH_STAGE || (batch.releaseRemaining ?? 0) > 0);
      return { 'mail-batches': { count: active.length, detail: batchDetail(active) } };
    },
  },
  {
    ids: ['donor-bees'],
    load: async (token) => ({ 'donor-bees': { count: await countPendingDonorBees(token) } }),
  },
  {
    ids: ['store-orders'],
    load: async (token) => ({
      'store-orders': {
        count: (await listStoreOrders(token, { status: 'paid', fulfillmentStatus: 'unfulfilled' })).total,
      },
    }),
  },
  {
    ids: ['in-kind'],
    load: async (token) => {
      // Since January 1 of last year, so last year's gifts stay visible through
      // tax season. The same rule as the assistant's "what's pending".
      const { last } = accountingRange(1);
      const { contributions } = await listContributions(token, `${Number(last.slice(0, 4)) - 1}-01-01`, last);
      return {
        'in-kind': {
          count: contributions.filter((row) =>
            !row.voidedAt && !row.acknowledgedOn && row.valueCents >= ACKNOWLEDGMENT_THRESHOLD_CENTS).length,
        },
      };
    },
  },
  {
    ids: ['offline-donations'],
    load: async (token) => {
      // The assistant's rule for cash and cheque gifts: the same window and
      // threshold as in-kind, and only named donors, since an anonymous donor
      // cannot be sent a letter.
      const { last } = accountingRange(1);
      const { donations } = await listOfflineDonations(token, `${Number(last.slice(0, 4)) - 1}-01-01`, last);
      return {
        'offline-donations': {
          count: donations.filter((row) =>
            !row.voidedAt && !row.acknowledgedOn && Boolean(row.donorName)
            && row.amountCents >= ACKNOWLEDGMENT_THRESHOLD_CENTS).length,
        },
      };
    },
  },
  {
    ids: ['partner-follow-ups'],
    load: async (token) => {
      const { followUpsOverdue: overdue, followUpsDueThisWeek: dueThisWeek } = await getPartnerReport(token);
      return {
        'partner-follow-ups': {
          count: overdue + dueThisWeek,
          detail: [overdue && `${overdue} overdue`, dueThisWeek && `${dueThisWeek} due this week`].filter(Boolean).join(' · '),
        },
      };
    },
  },
  {
    ids: ['api-requests'],
    load: async (token) => ({ 'api-requests': { count: (await listApiAccessRequests(token, 'pending')).total } }),
  },
];

const NOT_LOADED = Object.fromEntries(
  SOURCES.flatMap((source) => source.ids).map((id) => [id, { status: 'loading' }])
) as PendingEntries;

/**
 * Loads the waiting-work counts once, then only on `refresh`. Call it once, in
 * App; everything else reads the result with `usePending`.
 */
export function usePendingLoader(token: string): PendingWork {
  const [entries, setEntries] = useState<PendingEntries>(NOT_LOADED);
  const [inFlight, setInFlight] = useState(0);
  // The newest request per source, so an older answer never replaces it.
  const latest = useRef(new Map<Source, number>());

  const refresh = useCallback((ids?: PendingId[]) => {
    for (const source of SOURCES) {
      if (ids && !source.ids.some((id) => ids.includes(id))) continue;
      const attempt = (latest.current.get(source) ?? 0) + 1;
      latest.current.set(source, attempt);
      setInFlight((n) => n + 1);
      const settle = (loaded: Loaded) => {
        setInFlight((n) => n - 1);
        if (latest.current.get(source) !== attempt) return;
        setEntries((current) => ({
          ...current,
          ...Object.fromEntries(source.ids.map((id): [PendingId, PendingEntry] => {
            const value = loaded[id];
            return [id, typeof value?.count === 'number'
              ? { status: 'ready', count: value.count, detail: value.detail || undefined }
              : { status: 'unavailable' }];
          })),
        }));
      };
      source.load(token).then(settle, () => settle({}));
    }
  }, [token]);

  useEffect(() => { refresh(); }, [refresh]);

  const loading = inFlight > 0;
  return useMemo(() => ({ entries, loading, refresh }), [entries, loading, refresh]);
}

export const PendingContext = createContext<PendingWork>({ entries: NOT_LOADED, loading: false, refresh: () => {} });

export function usePending(): PendingWork {
  return useContext(PendingContext);
}

/** Total waiting across some queues. Queues that are loading or unavailable count as nothing. */
export function countWaiting(entries: PendingEntries, ids: PendingId[]): number {
  return ids.reduce((sum, id) => {
    const entry = entries[id];
    return sum + (entry.status === 'ready' ? entry.count : 0);
  }, 0);
}
