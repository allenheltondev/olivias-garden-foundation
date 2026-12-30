import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Checkbox, FormFeedback, PageHeading, EmptyState } from '@olivias/ui';
import {
  addSeedRequestMapPin,
  cancelSeedRequest,
  getSeedWaitlist,
  getSeedFulfillmentSettings,
  updateSeedFulfillmentSettings,
  listSeedRequestQueue,
  markSeedRequestHandled,
  releaseSeedWaitlist,
  removeSeedRequestMapPin,
  reopenSeedRequest,
  setSeedRequestPinAddress,
  type SeedReadiness,
  type SeedRequestAddress,
  type SeedRequestQueueItem,
  type SeedRequestStatus,
} from '../api';
import type { AdminSession } from '../auth/session';
import { usePending } from '../services/pending';
import { findSeedPinLocation } from '../services/seed-pin-geocoder';
import { GrowingConditions } from './GrowingConditions';
import { PinAddressForm } from './PinAddressForm';
import { SeedTable, SeedTableRow, type SeedTableColumn } from './SeedTable';
import {
  addressNeedsAttention,
  ageOf,
  canAddToMap,
  describeAddressCheck,
  describeCurrentPin,
  describeHeardAboutUs,
  describeMethod,
  describePlannedPin,
  describeSource,
  firstName,
  flagsOf,
  formatPinAddress,
  needsAttention,
  placeOf,
  wantsMapPin,
} from './seed-request-display';

export interface SeedRequestsPageProps {
  session: AdminSession;
}

const PAGE_SIZE = 50;

const STATUS_TABS: { id: SeedRequestStatus; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'handled', label: 'Done' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'waitlisted', label: 'Waitlist' },
];

const WHEN_LABEL: Record<SeedRequestStatus, string> = {
  open: 'Age',
  handled: 'Done',
  cancelled: 'Cancelled',
  waitlisted: 'In line',
};

function columnsFor(status: SeedRequestStatus): SeedTableColumn[] {
  return [
    { key: 'name', label: 'Name' },
    { key: 'place', label: 'Place' },
    { key: 'method', label: 'Method' },
    { key: 'when', label: WHEN_LABEL[status] },
    { key: 'flags', label: 'Flags' },
  ];
}

const TAB_COPY: Record<SeedRequestStatus, { title: string; body: string; empty: string }> = {
  open: {
    title: 'Open seed requests',
    body: 'Mark a request as done once the seeds are on their way or picked up. That puts a pin on the public okra map for mailed requests that allow one, and for in-person exchanges once you set a map address. Open a row to see what its pin will show.',
    empty: 'No open seed requests right now.',
  },
  handled: {
    title: 'Done seed requests',
    body: 'Requests you’ve sent seeds for. Undo moves a request back to open, takes it out of the packets-sent count, and removes its map pin.',
    empty: 'No requests have been marked done yet.',
  },
  cancelled: {
    title: 'Cancelled seed requests',
    body: 'Requests closed without sending seeds. Reopen one to put it back in the open queue.',
    empty: 'No cancelled requests.',
  },
  waitlisted: {
    title: 'Seed request waitlist',
    body: 'Requests waiting because the optional waitlist was on. They are not committed yet, and they are served first come, first served: donations never change the order. Releasing moves requests into the open queue, oldest first, up to the one you pick. Turning the waitlist off only stops new requests joining; everyone here stays in line until released or cancelled.',
    empty: 'Nobody is on the waitlist.',
  },
};

function formatCents(cents: number): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(cents / 100);
}

/** Mailing cost kept when the request was marked done (#455). */
function describeMailingCost(request: SeedRequestQueueItem): string | null {
  if (request.fulfillmentMethod !== 'mail' || request.estimatedCostCents == null) return null;
  const estimate = `${formatCents(request.estimatedCostCents)} estimated`;
  return request.actualCostCents == null ? estimate : `${formatCents(request.actualCostCents)} actual (${estimate})`;
}

type Notice = { tone: 'success' | 'info'; message: string };

function formatAddress(request: SeedRequestQueueItem): string {
  return formatPinAddress(request.shippingAddress ?? {}) || 'Mail — address incomplete';
}

function formatDate(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleString() : '—';
}

function whenOf(request: SeedRequestQueueItem, status: SeedRequestStatus): string {
  if (status === 'open') return ageOf(request.createdAt);
  if (status === 'waitlisted') {
    const age = ageOf(request.createdAt);
    return request.waitlistPosition ? `#${request.waitlistPosition} in line · ${age}` : age;
  }
  const date = status === 'handled' ? request.handledAt : request.cancelledAt;
  return date ? new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—';
}

export function SeedRequestsPage({ session }: SeedRequestsPageProps) {
  const pending = usePending();
  const [status, setStatus] = useState<SeedRequestStatus>('open');
  const [requests, setRequests] = useState<SeedRequestQueueItem[]>([]);
  const [readiness, setReadiness] = useState<SeedReadiness>();
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadCount, setLoadCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());
  const [onlyAttention, setOnlyAttention] = useState(false);
  async function changeWaitlist(enabled: boolean) {
    setBusyId('waitlist');
    setError(null);
    try {
      const { settings } = await getSeedFulfillmentSettings(session.accessToken);
      const result = await updateSeedFulfillmentSettings(session.accessToken, {
        expected_version: settings.version,
        waitlist_enabled: enabled,
      });
      setWaitlistEnabled(result.settings.waitlistEnabled);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change the waitlist.');
    } finally {
      setBusyId(null);
    }
  }

  const [waitlistEnabled, setWaitlistEnabled] = useState<boolean | null>(null);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const copy = TAB_COPY[status];
  const columns = columnsFor(status);
  const attentionCount = requests.filter(needsAttention).length;
  const shown = onlyAttention ? requests.filter(needsAttention) : requests;

  const toggleRow = (id: string) => {
    setOpenIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
    if (editingAddressId === id) setEditingAddressId(null);
  };

  const load = useCallback(
    async (targetStatus: SeedRequestStatus, targetPage: number, isActive: () => boolean = () => true) => {
      setLoading(true);
      try {
        // The waitlist comes in release order (oldest first) with positions.
        const next = targetStatus === 'waitlisted'
          ? await getSeedWaitlist(session.accessToken).then((waitlist) => {
              if (isActive()) setWaitlistEnabled(waitlist.waitlistEnabled);
              const start = (targetPage - 1) * PAGE_SIZE;
              return { readiness: undefined, data: waitlist.data.slice(start, start + PAGE_SIZE), total: waitlist.total };
            })
          : await listSeedRequestQueue(session.accessToken, {
              status: targetStatus,
              page: targetPage,
              limit: PAGE_SIZE,
            });
        if (!isActive()) return;
        setRequests(next.data);
        setReadiness(next.readiness);
        setTotal(next.total);
        setLoadCount((n) => n + 1);
        setError(null);
      } catch (err) {
        if (!isActive()) return;
        setError(err instanceof Error ? err.message : 'Unable to load seed requests.');
      } finally {
        if (isActive()) setLoading(false);
      }
    },
    [session.accessToken],
  );

  useEffect(() => {
    let active = true;
    void load(status, page, () => active);
    return () => {
      active = false;
    };
  }, [load, status, page]);

  const switchTab = (next: SeedRequestStatus) => {
    if (next === status) return;
    setRequests([]);
    setTotal(0);
    setNotice(null);
    setError(null);
    setEditingAddressId(null);
    setOpenIds(new Set());
    setStatus(next);
    setPage(1);
  };

  /** After an item leaves this tab, refetch (stepping back a page if it emptied). */
  const refreshAfterRemoval = async () => {
    const newTotal = Math.max(0, total - 1);
    const nextPage = Math.min(page, Math.max(1, Math.ceil(newTotal / PAGE_SIZE)));
    if (nextPage !== page) {
      setPage(nextPage);
    } else {
      await load(status, nextPage);
    }
  };

  const runAction = async (
    request: SeedRequestQueueItem,
    action: () => Promise<Notice>,
    fallbackError: string,
    leavesTab = true,
  ) => {
    setBusyId(request.id);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      if (leavesTab) {
        pending.refresh(['seed-requests']);
        await refreshAfterRemoval();
      } else {
        await load(status, page);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : fallbackError);
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkDone = (request: SeedRequestQueueItem) =>
    runAction(request, async () => {
      // See seed-pin-geocoder for what is (and isn't) sent.
      const mapLocation = wantsMapPin(request) ? await findSeedPinLocation(request) : null;
      const result = await markSeedRequestHandled(session.accessToken, request.id, {
        status: 'handled',
        ...(mapLocation ? { map_location: mapLocation } : {}),
      });
      const who = firstName(request.name);
      if (result?.mapPin) {
        const where = result.mapPin.locality ? ` near ${result.mapPin.locality}` : '';
        const kind = request.pinVisibility === 'named' ? `pin for ${who}` : 'anonymous pin';
        return {
          tone: 'success',
          message: `Marked done. A "seeds sent" ${kind}${where} will show on the okra map shortly.`,
        };
      }
      if (wantsMapPin(request)) {
        return { tone: 'info', message: `Marked done, but we couldn't place a map pin for ${who}'s city.` };
      }
      return { tone: 'success', message: 'Marked done.' };
    }, 'Unable to mark request as done.');

  const handleCancel = (request: SeedRequestQueueItem) => {
    const reason = window.prompt(
      `Cancel ${firstName(request.name)}'s request without sending seeds?\n\nOptional reason (e.g. duplicate, spam, can't ship there):`,
      '',
    );
    if (reason === null) return;
    return runAction(request, async () => {
      await cancelSeedRequest(session.accessToken, request.id, reason.trim() || undefined);
      return { tone: 'success', message: `Cancelled ${firstName(request.name)}'s request. You can reopen it from the Cancelled tab.` };
    }, 'Unable to cancel request.');
  };

  const handleUndo = (request: SeedRequestQueueItem) => {
    const pinNote = request.mapPin ? ' and remove its pin from the okra map' : '';
    if (!window.confirm(`Move ${firstName(request.name)}'s request back to open? This takes it out of the seed packets sent count${pinNote}.`)) {
      return;
    }
    return runAction(request, async () => {
      const result = await reopenSeedRequest(session.accessToken, request.id);
      if (result.mapPinRemoved === null) {
        return {
          tone: 'info',
          message: 'Moved back to open, but the map pin couldn’t be removed. Use "Remove map pin" on the Open tab to try again.',
        };
      }
      return { tone: 'success', message: `Moved ${firstName(request.name)}'s request back to open.` };
    }, 'Unable to undo.');
  };

  const handleReopen = (request: SeedRequestQueueItem) =>
    runAction(request, async () => {
      const result = await reopenSeedRequest(session.accessToken, request.id);
      if (result.requestStatus === 'waitlisted') {
        return { tone: 'success', message: `Put ${firstName(request.name)}'s request back in its place on the waitlist.` };
      }
      return { tone: 'success', message: `Reopened ${firstName(request.name)}'s request.` };
    }, 'Unable to reopen request.');

  const handleRelease = async (request: SeedRequestQueueItem) => {
    const position = request.waitlistPosition ?? 1;
    const who = position === 1
      ? `${firstName(request.name)}'s request`
      : `the ${position} oldest requests, through ${firstName(request.name)}'s`;
    if (!window.confirm(`Release ${who} into the open queue? They will be sent through the usual flow.`)) return;
    setBusyId(request.id);
    setError(null);
    setNotice(null);
    try {
      const result = await releaseSeedWaitlist(session.accessToken, request.id);
      pending.refresh(['seed-requests']);
      const count = result.released.length;
      const releasedText = `Released ${count} request${count === 1 ? '' : 's'} into the open queue.`;
      setNotice(result.stoppedAt
        ? { tone: 'info', message: `${count > 0 ? `${releasedText} ` : ''}Stopped at an older request that was being changed, so nothing behind it was released. Try again to release the rest.` }
        : count > 0
          ? { tone: 'success', message: `${releasedText} ${result.remaining} still waiting.` }
          : { tone: 'info', message: 'Nothing to release: those requests already left the waitlist.' });
      setPage(1);
      await load(status, 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to release requests from the waitlist.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAddToMap = (request: SeedRequestQueueItem) =>
    runAction(request, async () => {
      const mapLocation = await findSeedPinLocation(request);
      const where = request.shippingAddress?.city ?? 'their city';
      if (!mapLocation) {
        return { tone: 'info', message: `Couldn't find ${where} on the map, so no pin was added.` };
      }
      const result = await addSeedRequestMapPin(session.accessToken, request.id, mapLocation);
      if (!result.mapPin) {
        return { tone: 'info', message: 'The request changed before the pin was added. Refresh and try again.' };
      }
      const placed = result.mapPin.locality ?? where;
      return { tone: 'success', message: `Added a "seeds sent" pin near ${placed} to the okra map.` };
    }, 'Unable to add to map.', false);

  const handleSavePinAddress = (request: SeedRequestQueueItem, address: SeedRequestAddress) =>
    runAction(request, async () => {
      // Step 1: save the address. If this throws nothing changed, and runAction shows the error.
      const saved = await setSeedRequestPinAddress(session.accessToken, request.id, address);
      setEditingAddressId(null);

      // From here the address is committed. Anything that goes wrong must say so, and
      // return a notice (not throw) so runAction reloads the row instead of leaving the
      // old address and pin on screen.
      const staleNote = saved.mapPinRemoved === null && request.mapPin
        ? ' The previous pin couldn’t be taken off the map just now; it will be removed the next time this list loads.'
        : '';
      if (request.requestStatus !== 'handled') {
        return { tone: 'success', message: 'Map address saved. The pin goes up when you mark this request as done.' };
      }

      // Step 2 (already done): place the pin now, from the saved address.
      const where = saved.pinAddress?.city ?? 'that city';
      try {
        const located = { ...request, pinAddress: saved.pinAddress, pinVisibility: 'anonymous' as const };
        const mapLocation = await findSeedPinLocation(located);
        if (!mapLocation) {
          return { tone: 'info', message: `Map address saved, but we couldn't find ${where} on the map, so no pin was added.${staleNote}` };
        }
        const result = await addSeedRequestMapPin(session.accessToken, request.id, mapLocation);
        if (!result.mapPin) {
          return { tone: 'info', message: `Map address saved, but the request changed before the pin was added. Refresh and try again.${staleNote}` };
        }
        return { tone: 'success', message: `Added an anonymous "seeds sent" pin near ${result.mapPin.locality ?? where} to the okra map.` };
      } catch (err) {
        const reason = err instanceof Error && err.message ? ` (${err.message})` : '';
        return {
          tone: 'info',
          message: `Map address saved, but placing the pin failed${reason}. Use "Add to map" to try again.${staleNote}`,
        };
      }
    }, 'Unable to save the map address.', false);

  const handleClearPinAddress = (request: SeedRequestQueueItem) => {
    if (!window.confirm(`Clear the map address for ${firstName(request.name)}${request.mapPin ? ' and remove its pin from the okra map' : ''}?`)) {
      return;
    }
    return runAction(request, async () => {
      const cleared = await setSeedRequestPinAddress(session.accessToken, request.id, null);
      setEditingAddressId(null);
      if (cleared.mapPinRemoved === null && request.mapPin) {
        return {
          tone: 'info',
          message: 'Map address cleared, but its pin couldn’t be taken off the map just now. It will be removed the next time this list loads.',
        };
      }
      return { tone: 'success', message: 'Map address cleared.' };
    }, 'Unable to clear the map address.', false);
  };

  const handleRemovePin = (request: SeedRequestQueueItem) => {
    if (!window.confirm(`Remove ${firstName(request.name)}'s "seeds sent" pin from the public okra map? The request stays as it is.`)) {
      return;
    }
    return runAction(request, async () => {
      await removeSeedRequestMapPin(session.accessToken, request.id);
      return { tone: 'success', message: 'Map pin removed.' };
    }, 'Unable to remove map pin.', false);
  };

  const renderActions = (request: SeedRequestQueueItem) => {
    const disabled = busyId !== null;
    const loadingThis = busyId === request.id;
    const setAddress = request.fulfillmentMethod === 'in_person' && status !== 'cancelled' ? (
      <Button
        variant="outline"
        onClick={() => setEditingAddressId(editingAddressId === request.id ? null : request.id)}
        disabled={disabled}
      >
        {request.pinAddress ? 'Edit map address' : 'Set map address'}
      </Button>
    ) : null;
    const removePin = request.mapPin ? (
      <Button variant="outline" onClick={() => void handleRemovePin(request)} disabled={disabled}>
        Remove map pin
      </Button>
    ) : null;

    if (status === 'open') {
      return (
        <>
          <Button onClick={() => void handleMarkDone(request)} loading={loadingThis} disabled={disabled}>
            Mark as done
          </Button>
          <Button variant="ghost" onClick={() => void handleCancel(request)} disabled={disabled}>
            Cancel request
          </Button>
          {setAddress}
          {removePin}
        </>
      );
    }
    if (status === 'waitlisted') {
      return (
        <>
          <Button onClick={() => void handleRelease(request)} loading={loadingThis} disabled={disabled}>
            {request.waitlistPosition && request.waitlistPosition > 1
              ? `Release the first ${request.waitlistPosition}`
              : 'Release'}
          </Button>
          <Button variant="ghost" onClick={() => void handleCancel(request)} disabled={disabled}>
            Cancel request
          </Button>
        </>
      );
    }
    if (status === 'handled') {
      return (
        <>
          <Button variant="outline" onClick={() => void handleUndo(request)} loading={loadingThis} disabled={disabled}>
            Undo — move back to open
          </Button>
          {canAddToMap(request) ? (
            <Button variant="outline" onClick={() => void handleAddToMap(request)} disabled={disabled}>
              Add to map
            </Button>
          ) : null}
          {setAddress}
          {removePin}
        </>
      );
    }
    return (
      <Button variant="outline" onClick={() => void handleReopen(request)} loading={loadingThis} disabled={disabled}>
        Reopen
      </Button>
    );
  };

  const renderFlags = (request: SeedRequestQueueItem) => {
    const flags = flagsOf(request);
    return flags.length > 0 ? (
      <span className="seed-badges">
        {flags.map((flag) => (
          <span key={flag.label} className={`seed-badge${flag.attention ? ' seed-badge--attention' : ''}`}>{flag.label}</span>
        ))}
      </span>
    ) : null;
  };

  const renderDetail = (request: SeedRequestQueueItem) => (
    <>
      <dl className="admin-request-card__details">
        <div>
          <dt>Email</dt>
          <dd>{request.email || 'No email provided'}</dd>
        </div>
        <div>
          <dt>Fulfillment</dt>
          <dd>{request.fulfillmentMethod === 'mail' ? 'Mail' : 'In-person exchange'}</dd>
        </div>
        <div>
          <dt>Address / visit</dt>
          <dd>
            {request.fulfillmentMethod === 'mail'
              ? formatAddress(request)
              : request.visitDetails?.approximateDate || 'No date provided'}
          </dd>
        </div>
        {request.mailingAddress && status === 'open' && (
          <div>
            <dt>Mailing address · {request.batchTier} ({request.mailingAddressSource})</dt>
            <dd>{formatAddress({ ...request, shippingAddress: request.mailingAddress })}</dd>
            {request.duplicateOf && <dd><strong>Potential duplicate · Keep {request.duplicateOf}</strong></dd>}
          </div>
        )}
        {describeAddressCheck(request) ? (
          <div>
            <dt>Address check</dt>
            <dd className={addressNeedsAttention(request) ? 'admin-request-card__warning' : undefined}>
              {describeAddressCheck(request)}
            </dd>
          </div>
        ) : null}
        {request.addressQuality ? (
          <div>
            <dt>Address audit</dt>
            <dd>{request.addressQuality.status} · {request.addressQuality.source}, {request.addressQuality.date}</dd>
          </div>
        ) : null}
        {describeSource(request) ? (
          <div>
            <dt>Came from</dt>
            <dd>{describeSource(request)}</dd>
          </div>
        ) : null}
        {describeHeardAboutUs(request) ? (
          <div>
            <dt>Heard about us</dt>
            <dd>{describeHeardAboutUs(request)}</dd>
          </div>
        ) : null}
        <GrowingConditions request={request} refreshKey={loadCount} />
        {request.visitDetails?.notes ? (
          <div>
            <dt>Visit notes</dt>
            <dd>{request.visitDetails.notes}</dd>
          </div>
        ) : null}
        {request.message ? (
          <div>
            <dt>Message</dt>
            <dd>{request.message}</dd>
          </div>
        ) : null}
        <div>
          <dt>Requested</dt>
          <dd>{formatDate(request.createdAt)}</dd>
        </div>
        {status === 'handled' || status === 'cancelled' ? (
          <div>
            <dt>{WHEN_LABEL[status]}</dt>
            <dd>{formatDate(status === 'handled' ? request.handledAt : request.cancelledAt)}</dd>
          </div>
        ) : null}
        {request.reviewNotes ? (
          <div>
            <dt>{status === 'cancelled' ? 'Reason' : 'Notes'}</dt>
            <dd>{request.reviewNotes}</dd>
          </div>
        ) : null}
        {status === 'handled' && describeMailingCost(request) ? (
          <div>
            <dt>Mailing cost</dt>
            <dd>{describeMailingCost(request)}</dd>
          </div>
        ) : null}
        {request.fulfillmentMethod === 'in_person' && request.pinAddress ? (
          <div>
            <dt>Map address (private)</dt>
            <dd>{formatPinAddress(request.pinAddress)}</dd>
          </div>
        ) : null}
        {status !== 'cancelled' && status !== 'waitlisted' ? (
          <div>
            <dt>Okra map</dt>
            <dd>
              {status === 'open' && !request.mapPin ? describePlannedPin(request) : describeCurrentPin(request)}
            </dd>
          </div>
        ) : null}
      </dl>
      <div className="admin-request-card__actions">{renderActions(request)}</div>
      {editingAddressId === request.id ? (
        <PinAddressForm
          initial={request.pinAddress ?? null}
          busy={busyId === request.id}
          onSave={(address) => void handleSavePinAddress(request, address)}
          onClear={() => void handleClearPinAddress(request)}
          onCancel={() => setEditingAddressId(null)}
        />
      ) : null}
    </>
  );

  return (
    <section className="admin-section">
      <div className="admin-section__header">
        <PageHeading title={`${copy.title} (${total})`}>
          <p>{copy.body}</p>
          {status === 'open' && readiness && Object.values(readiness.tiers).some(Boolean) && (
            <p>
              <strong>{readiness.defaultBatchSize} available for standard batches</strong>
              {' · '}{readiness.duplicates.length} potential duplicates
              <br />
              Open mail · {Object.entries(readiness.tiers).filter(([, count]) => count > 0).map(([tier, count]) => count + ' ' + tier).join(' · ')}
            </p>
          )}
        </PageHeading>
        <Button
          className="admin-refresh-action"
          variant="outline"
          size="sm"
          onClick={() => void load(status, page)}
          disabled={loading}
        >
          Refresh
        </Button>
      </div>

      <div className="admin-tabs" role="tablist" aria-label="Seed request status">
        {STATUS_TABS.map((tab) => (
          <Button
            key={tab.id}
            variant={tab.id === status ? 'primary' : 'ghost'}
            size="sm"
            role="tab"
            aria-selected={tab.id === status}
            onClick={() => switchTab(tab.id)}
          >
            {tab.label}
          </Button>
        ))}
      </div>

      {status === 'waitlisted' && waitlistEnabled !== null ? (
        <FormFeedback tone="info" className="admin-load-error">
          {waitlistEnabled
            ? 'The waitlist is on: new mailed requests join it.'
            : 'The waitlist is off: new requests go straight to the open queue.'}{' '}
          <Button disabled={busyId !== null} onClick={() => void changeWaitlist(!waitlistEnabled)}>
            Turn waitlist {waitlistEnabled ? 'off' : 'on'}
          </Button>
        </FormFeedback>
      ) : null}

      {error || notice ? (
        <div className="seed-feedback">
          {error ? <FormFeedback tone="error">{error}</FormFeedback> : null}
          {notice ? <FormFeedback tone={notice.tone}>{notice.message}</FormFeedback> : null}
        </div>
      ) : null}

      {loading && requests.length === 0 ? (
        <Card><p>Loading seed requests…</p></Card>
      ) : error && requests.length === 0 ? (
        <div><Button variant="outline" onClick={() => void load(status, page)}>Try again</Button></div>
      ) : requests.length === 0 ? (
        <EmptyState compact icon="seeds" title={copy.empty}><p>Use the status filters to review other requests.</p></EmptyState>
      ) : (
        <>
          <div className="seed-filter">
            <Checkbox
              label={`Needs attention (${attentionCount}${pageCount > 1 ? ' on this page' : ''})`}
              checked={onlyAttention}
              onChange={(event) => setOnlyAttention(event.target.checked)}
            />
            {onlyAttention && pageCount > 1 ? (
              <p>Only the {requests.length} requests on this page are checked. Other pages may have more.</p>
            ) : null}
          </div>

          {shown.length > 0 ? (
            <SeedTable label={copy.title} columns={columns} layout="requests" busy={loading}>
              {shown.map((request) => (
                <SeedTableRow
                  key={request.id}
                  columns={columns}
                  open={openIds.has(request.id)}
                  onToggle={() => toggleRow(request.id)}
                  cells={{
                    name: request.name || 'Unknown contributor',
                    place: placeOf(request) ?? '—',
                    method: describeMethod(request),
                    when: whenOf(request, status),
                    flags: renderFlags(request),
                  }}
                >
                  {() => renderDetail(request)}
                </SeedTableRow>
              ))}
            </SeedTable>
          ) : (
            <Card><p>No requests {pageCount > 1 ? 'on this page ' : ''}need attention.</p></Card>
          )}

          {pageCount > 1 ? (
            <nav className="admin-pagination" aria-label="Seed request pages">
              <Button
                variant="outline"
                size="sm"
                disabled={page === 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <span className="admin-pagination__status" aria-live="polite">
                Page {page} of {pageCount}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= pageCount || loading}
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
              >
                Next
              </Button>
            </nav>
          ) : null}
        </>
      )}
    </section>
  );
}
