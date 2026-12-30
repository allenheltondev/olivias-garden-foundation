// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SeedRequestQueueItem } from '../api';

const api = vi.hoisted(() => ({
  addSeedRequestMapPin: vi.fn(),
  cancelSeedRequest: vi.fn(),
  getSeedWaitlist: vi.fn(),
  getSeedFulfillmentSettings: vi.fn(),
  updateSeedFulfillmentSettings: vi.fn(),
  listSeedRequestQueue: vi.fn(),
  markSeedRequestHandled: vi.fn(),
  releaseSeedWaitlist: vi.fn(),
  removeSeedRequestMapPin: vi.fn(),
  reopenSeedRequest: vi.fn(),
  setSeedRequestPinAddress: vi.fn(),
}));
const geocoder = vi.hoisted(() => ({ findSeedPinLocation: vi.fn() }));
const planting = vi.hoisted(() => ({ lookupHardinessZone: vi.fn() }));

const pending = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock('../api', () => api);
vi.mock('../services/pending', () => ({ usePending: () => pending }));
vi.mock('../services/seed-pin-geocoder', () => geocoder);
vi.mock('../services/planting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/planting')>()),
  lookupHardinessZone: planting.lookupHardinessZone,
}));

import { SeedRequestsPage } from './SeedRequestsPage';

const session = { accessToken: 'token', email: 'admin@example.com', displayName: 'Admin', isAdmin: true };

function doneInPerson(overrides: Partial<SeedRequestQueueItem> = {}): SeedRequestQueueItem {
  return {
    id: 'req-1',
    name: 'Sam Visitor',
    email: 'sam@example.com',
    fulfillmentMethod: 'in_person',
    shippingAddress: null,
    pinAddress: { city: 'Austin', region: 'TX', country: 'US' },
    visitDetails: null,
    message: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    requestStatus: 'handled',
    handledAt: '2026-10-02T00:00:00.000Z',
    pinVisibility: 'anonymous',
    mapPin: { locality: 'Austin, TX', country: 'US' },
    ...overrides,
  };
}

/** Opens a request's row; everything beyond the table columns is inside. */
async function openRow(name = 'Sam Visitor') {
  const row = await screen.findByRole('button', { name });
  fireEvent.click(row);
  return row;
}

function mailedRequest(overrides: Partial<SeedRequestQueueItem> = {}): SeedRequestQueueItem {
  return doneInPerson({
    fulfillmentMethod: 'mail',
    pinAddress: null,
    mapPin: null,
    shippingAddress: { line1: '1 Oak St', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' },
    requestStatus: 'open',
    handledAt: null,
    ...overrides,
  });
}

const page = (data: SeedRequestQueueItem[], total = data.length) => ({ data, total, page: 1, limit: 50 });

async function saveNewAddress() {
  render(<SeedRequestsPage session={session} />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Done' }));
  await waitFor(() => expect(api.listSeedRequestQueue).toHaveBeenLastCalledWith('token', expect.objectContaining({ status: 'handled' })));
  await openRow();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit map address' }));
  const form = await screen.findByRole('form', { name: 'Map address' });
  fireEvent.change(form.querySelector('input[id*="city"]')!, { target: { value: 'Dallas' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save map address' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.listSeedRequestQueue.mockResolvedValue({ data: [doneInPerson()], total: 1, page: 1, limit: 10 });
  geocoder.findSeedPinLocation.mockResolvedValue({ lat: 32.78, lng: -96.8, precision: 'city' });
});

afterEach(cleanup);

describe('saving an in-person map address', () => {
  it('reloads the row and says the address was saved when placing the pin fails', async () => {
    api.setSeedRequestPinAddress.mockResolvedValue({
      id: 'req-1',
      pinAddress: { city: 'Dallas', region: 'TX', country: 'US' },
      mapPinRemoved: true,
    });
    api.addSeedRequestMapPin.mockRejectedValue(new Error('Could not write the map pin'));

    const loadsBefore = api.listSeedRequestQueue.mock.calls.length;
    await saveNewAddress();

    expect(await screen.findByText(/Map address saved, but placing the pin failed/)).toBeTruthy();
    expect(screen.getByText(/Could not write the map pin/)).toBeTruthy();
    expect(screen.getByText(/Use "Add to map" to try again/)).toBeTruthy();
    // The committed change is reloaded, not left stale on screen.
    await waitFor(() => expect(api.listSeedRequestQueue.mock.calls.length).toBeGreaterThan(loadsBefore + 1));
  });

  it('warns when the old pin could not be taken off the map', async () => {
    api.setSeedRequestPinAddress.mockResolvedValue({
      id: 'req-1',
      pinAddress: { city: 'Dallas', region: 'TX', country: 'US' },
      mapPinRemoved: null,
    });
    api.addSeedRequestMapPin.mockResolvedValue({ id: 'req-1', mapPin: null });

    await saveNewAddress();

    expect(await screen.findByText(/previous pin couldn’t be taken off the map/)).toBeTruthy();
  });

  it('reports a failed save as an error and does not try to place a pin', async () => {
    api.setSeedRequestPinAddress.mockRejectedValue(new Error('Seed request changed or is missing'));

    await saveNewAddress();

    expect(await screen.findByText(/Seed request changed or is missing/)).toBeTruthy();
    expect(api.addSeedRequestMapPin).not.toHaveBeenCalled();
  });
});

describe('growing conditions', () => {
  it('looks nothing up until a row is opened', async () => {
    api.listSeedRequestQueue.mockResolvedValue(page([
      mailedRequest({ id: 'a', name: 'Ana' }),
      mailedRequest({ id: 'b', name: 'Ben', shippingAddress: { line1: '2 Elm St', city: 'Waco', region: 'TX', postalCode: '76701', country: 'US' } }),
    ]));
    planting.lookupHardinessZone.mockResolvedValue('8b');

    render(<SeedRequestsPage session={session} />);
    await screen.findByRole('button', { name: 'Ana' });
    expect(planting.lookupHardinessZone).not.toHaveBeenCalled();

    await openRow('Ben');
    expect(await screen.findByText('8b')).toBeTruthy();
    expect(planting.lookupHardinessZone.mock.calls).toEqual([['76701']]);
  });

  it('shows the hardiness zone and okra growing window for a mailed US request', async () => {
    api.listSeedRequestQueue.mockResolvedValue(page([mailedRequest()]));
    planting.lookupHardinessZone.mockResolvedValue('8b');

    render(<SeedRequestsPage session={session} />);
    await openRow();

    expect(await screen.findByText('Hardiness zone')).toBeTruthy();
    expect(screen.getByText('8b')).toBeTruthy();
    expect(screen.getByText('Growing window')).toBeTruthy();
    expect(screen.getByText(/early April to early June/)).toBeTruthy();
    expect(planting.lookupHardinessZone).toHaveBeenCalledWith('78701');
  });

  it('shows nothing, and does not look anything up, for in-person or non-US requests', async () => {
    api.listSeedRequestQueue.mockResolvedValue({
      data: [
        doneInPerson({ id: 'a', requestStatus: 'open' }),
        mailedRequest({ id: 'b', name: 'Toni', shippingAddress: { city: 'Toronto', postalCode: 'M5V 2T6', country: 'CA' } }),
      ],
      total: 2,
      page: 1,
      limit: 10,
    });

    render(<SeedRequestsPage session={session} />);

    await openRow();
    await openRow('Toni');
    expect(screen.getAllByText('Fulfillment')).toHaveLength(2);
    expect(screen.queryByText('Hardiness zone')).toBeNull();
    expect(planting.lookupHardinessZone).not.toHaveBeenCalled();
  });

  it('retries a failed zone lookup when the list is refreshed', async () => {
    api.listSeedRequestQueue.mockResolvedValue(page([mailedRequest()]));
    planting.lookupHardinessZone.mockResolvedValueOnce(null).mockResolvedValue('8b');

    render(<SeedRequestsPage session={session} />);
    await openRow();

    await waitFor(() => expect(planting.lookupHardinessZone).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Hardiness zone')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByText('Hardiness zone')).toBeTruthy();
    expect(screen.getByText(/early April to early June/)).toBeTruthy();
    expect(planting.lookupHardinessZone).toHaveBeenCalledTimes(2);
  });

  it('omits the rows when the zone lookup fails', async () => {
    api.listSeedRequestQueue.mockResolvedValue(page([mailedRequest()]));
    planting.lookupHardinessZone.mockResolvedValue(null);

    render(<SeedRequestsPage session={session} />);
    await openRow();

    await screen.findByText('Fulfillment');
    await waitFor(() => expect(planting.lookupHardinessZone).toHaveBeenCalled());
    expect(screen.queryByText('Hardiness zone')).toBeNull();
  });
});

describe('reviewing an open request', () => {
  it('shows the address check, where it came from and how they heard about us', async () => {
    api.listSeedRequestQueue.mockResolvedValue({
      data: [{
        ...doneInPerson(),
        fulfillmentMethod: 'mail',
        shippingAddress: { line1: '1 Okra Ln', city: 'Austin', region: 'TX', postalCode: '10001', country: 'US' },
        pinAddress: null,
        requestStatus: 'open',
        handledAt: null,
        mapPin: null,
        heardAboutUs: 'search',
        addressCheck: { status: 'mismatch', issues: ['postal_code'], checkedAt: '2026-12-06T00:00:00.000Z' },
        source: { referrer: 'https://chatgpt.com/', landingPage: '/okra/free-okra-seeds' },
      }],
      total: 1,
      page: 1,
      limit: 10,
    });
    planting.lookupHardinessZone.mockResolvedValue(null);

    render(<SeedRequestsPage session={session} />);
    await openRow();

    const check = await screen.findByText(/the postal code doesn.t match what they entered/);
    expect(check.className).toContain('admin-request-card__warning');
    expect(screen.getByText('From chatgpt.com · landed on /okra/free-okra-seeds')).toBeTruthy();
    expect(screen.getByText('Search')).toBeTruthy();
  });
});

describe('the waitlist tab (#455)', () => {
  function waitlisted(n: number): SeedRequestQueueItem {
    return {
      ...doneInPerson(),
      id: `wl-${n}`,
      name: `Person ${n}`,
      fulfillmentMethod: 'mail',
      shippingAddress: { line1: '1 Main St', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' },
      pinAddress: null,
      requestStatus: 'waitlisted',
      handledAt: null,
      mapPin: null,
      createdAt: `2026-12-0${n}T00:00:00.000Z`,
      waitlistPosition: n,
    };
  }

  it('changes only the waitlist switch from Seed Requests', async () => {
    api.getSeedWaitlist.mockResolvedValue({ waitlistEnabled: true, total: 0, data: [] });
    api.getSeedFulfillmentSettings.mockResolvedValue({ settings: { version: 7 } });
    api.updateSeedFulfillmentSettings.mockResolvedValue({ settings: { waitlistEnabled: false } });
    render(<SeedRequestsPage session={session} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Waitlist' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn waitlist off' }));
    expect(await screen.findByRole('button', { name: 'Turn waitlist on' })).toBeTruthy();
    expect(api.updateSeedFulfillmentSettings).toHaveBeenCalledWith(session.accessToken, {
      expected_version: 7, waitlist_enabled: false,
    });
  });

  it('lists the waitlist in release order and releases through the chosen request', async () => {
    api.getSeedWaitlist.mockResolvedValue({ waitlistEnabled: false, total: 2, data: [waitlisted(1), waitlisted(2)] });
    api.releaseSeedWaitlist.mockResolvedValue({ released: [{ id: 'wl-1' }, { id: 'wl-2' }], skipped: [], throughWasWaitlisted: true, complete: true, stoppedAt: null, remaining: 0 });
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<SeedRequestsPage session={session} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Waitlist' }));
    expect(await screen.findByText(/#1 in line/)).toBeTruthy();
    expect(screen.getByText(/#2 in line/)).toBeTruthy();
    expect(screen.getByText(/The waitlist is off: new requests go straight to the open queue/)).toBeTruthy();
    await openRow('Person 2');
    expect(screen.queryByRole('button', { name: 'Mark as done' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Release the first 2' }));
    await waitFor(() => expect(api.releaseSeedWaitlist).toHaveBeenCalledWith('token', 'wl-2'));
    expect(await screen.findByText(/Released 2 requests into the open queue. 0 still waiting./)).toBeTruthy();
    expect(pending.refresh).toHaveBeenCalledWith(['seed-requests']);
  });

  it('says when a release stopped at an older request, without claiming the rest were released', async () => {
    api.getSeedWaitlist.mockResolvedValue({ waitlistEnabled: true, total: 3, data: [waitlisted(1), waitlisted(2), waitlisted(3)] });
    api.releaseSeedWaitlist.mockResolvedValue({ released: [{ id: 'wl-1' }], skipped: [], throughWasWaitlisted: true, complete: false, stoppedAt: 'wl-2', remaining: 2 });
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<SeedRequestsPage session={session} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Waitlist' }));
    await openRow('Person 3');
    fireEvent.click(await screen.findByRole('button', { name: 'Release the first 3' }));

    expect(await screen.findByText(/Released 1 request into the open queue. Stopped at an older request that was being changed/)).toBeTruthy();
    expect(screen.queryByText(/still waiting/)).toBeNull();
  });
});

it('shows queue-wide mail counts, both addresses and the older keeper', async () => {
  api.listSeedRequestQueue.mockResolvedValue({
    data: [doneInPerson({
      requestStatus: 'open', fulfillmentMethod: 'mail', pinAddress: null, mapPin: null,
      shippingAddress: { line1: '1 Main Street' }, mailingAddress: { line1: '1 Main St' },
      mailingAddressSource: 'matched', batchTier: 'corrected', duplicateOf: 'older-id',
    })],
    readiness: { tiers: { corrected: 12, risky: 0 }, defaultBatchSize: 11, duplicates: [{ id: 'req-1', keeperId: 'older-id' }] },
    total: 12, page: 1, limit: 1,
  });
  render(<SeedRequestsPage session={session} />);
  expect(await screen.findByText(/11 available for standard batches/)).toBeTruthy();
  expect(screen.getByText(/12 corrected/)).toBeTruthy();
  expect(screen.queryByText(/0 risky/)).toBeNull();
  await openRow();
  expect(screen.getByText('1 Main Street')).toBeTruthy();
  expect(screen.getByText('1 Main St')).toBeTruthy();
  expect(screen.getByText(/Keep older-id/)).toBeTruthy();
});

describe('the table', () => {
  it('summarises each request in a row and opens the rest in place', async () => {
    api.listSeedRequestQueue.mockResolvedValue(page([mailedRequest({
      batchTier: 'risky',
      createdAt: new Date(Date.now() - 12 * 86_400_000).toISOString(),
      addressCheck: { status: 'not_found', issues: [], checkedAt: '2026-12-06T00:00:00.000Z' },
      duplicateOf: 'older',
      bulkMailBatchId: 'batch-1',
    })]));
    render(<SeedRequestsPage session={session} />);

    const toggle = await screen.findByRole('button', { name: 'Sam Visitor' });
    const row = toggle.closest('tr')!;
    expect([...row.children].map((cell) => cell.textContent)).toEqual([
      'Sam Visitor', 'Austin, TX', 'Mail · risky', '12 d', 'Check addressPossible duplicateIn a mailing batch',
    ]);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('sam@example.com')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('sam@example.com')).toBeTruthy();
    expect(screen.getByText('1 Oak St · Austin TX 78701 · US')).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.queryByText('sam@example.com')).toBeNull();
  });

  it('shows only flagged rows, and says when that covers just the loaded page', async () => {
    api.listSeedRequestQueue.mockResolvedValue(page([
      mailedRequest({ id: 'a', name: 'Fine Person' }),
      mailedRequest({ id: 'b', name: 'Flagged Person', duplicateOf: 'a' }),
      // Set aside for a mailing is information, not a problem.
      mailedRequest({ id: 'c', name: 'Batched Person', bulkMailBatchId: 'batch-1' }),
    ], 120));
    render(<SeedRequestsPage session={session} />);

    const filter = await screen.findByRole('checkbox', { name: 'Needs attention (1 on this page)' });
    expect(screen.queryByText(/Other pages may have more/)).toBeNull();
    fireEvent.click(filter);
    expect(screen.queryByRole('button', { name: 'Fine Person' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Batched Person' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Flagged Person' })).toBeTruthy();
    expect(screen.getByText('Only the 3 requests on this page are checked. Other pages may have more.')).toBeTruthy();
    // Still able to move on to the next page.
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.listSeedRequestQueue).toHaveBeenLastCalledWith('token', { status: 'open', page: 2, limit: 50 }));
  });

  it('says so when nothing needs attention', async () => {
    api.listSeedRequestQueue.mockResolvedValue(page([mailedRequest()]));
    render(<SeedRequestsPage session={session} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Needs attention (0)' }));
    expect(screen.getByText('No requests need attention.')).toBeTruthy();
  });

  it('offers a retry when the list fails to load', async () => {
    api.listSeedRequestQueue.mockRejectedValueOnce(new Error('Service down')).mockResolvedValue(page([mailedRequest()]));
    render(<SeedRequestsPage session={session} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Service down');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Sam Visitor' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('row actions', () => {
  beforeEach(() => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    planting.lookupHardinessZone.mockResolvedValue(null);
  });

  async function openTab(tab: string, request: SeedRequestQueueItem) {
    api.listSeedRequestQueue.mockImplementation(async (_token: string, { status }: { status: string }) =>
      page(status === request.requestStatus ? [request] : []));
    render(<SeedRequestsPage session={session} />);
    if (tab !== 'Open') fireEvent.click(await screen.findByRole('tab', { name: tab }));
    await openRow();
  }
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  it('marks a request done with its map pin', async () => {
    api.markSeedRequestHandled.mockResolvedValue({ mapPin: { locality: 'Austin, TX', country: 'US' } });
    await openTab('Open', mailedRequest());
    click('Mark as done');
    expect(await screen.findByText(/"seeds sent" anonymous pin near Austin, TX/)).toBeTruthy();
    expect(api.markSeedRequestHandled).toHaveBeenCalledWith('token', 'req-1', {
      status: 'handled', map_location: { lat: 32.78, lng: -96.8, precision: 'city' },
    });
    expect(pending.refresh).toHaveBeenCalledWith(['seed-requests']);
  });

  it('cancels with the reason given', async () => {
    vi.spyOn(window, 'prompt').mockReturnValue('  spam ');
    await openTab('Open', mailedRequest());
    click('Cancel request');
    expect(await screen.findByText(/Cancelled Sam's request/)).toBeTruthy();
    expect(api.cancelSeedRequest).toHaveBeenCalledWith('token', 'req-1', 'spam');
    expect(pending.refresh).toHaveBeenCalledWith(['seed-requests']);
  });

  it('undoes a done request', async () => {
    api.reopenSeedRequest.mockResolvedValue({ requestStatus: 'open', mapPinRemoved: true });
    await openTab('Done', doneInPerson());
    click('Undo — move back to open');
    expect(await screen.findByText(/Moved Sam's request back to open/)).toBeTruthy();
    expect(pending.refresh).toHaveBeenCalledWith(['seed-requests']);
  });

  it('reopens a cancelled request', async () => {
    api.reopenSeedRequest.mockResolvedValue({ requestStatus: 'open' });
    await openTab('Cancelled', mailedRequest({ requestStatus: 'cancelled', cancelledAt: '2026-10-03T00:00:00.000Z', reviewNotes: 'Asked twice' }));
    expect(screen.getByText('Asked twice')).toBeTruthy();
    click('Reopen');
    expect(await screen.findByText(/Reopened Sam's request/)).toBeTruthy();
  });

  it('adds a missing pin to the map without touching the open count', async () => {
    api.addSeedRequestMapPin.mockResolvedValue({ mapPin: { locality: 'Austin, TX', country: 'US' } });
    await openTab('Done', mailedRequest({ requestStatus: 'handled', handledAt: '2026-10-02T00:00:00.000Z' }));
    click('Add to map');
    expect(await screen.findByText(/Added a "seeds sent" pin near Austin, TX/)).toBeTruthy();
    expect(pending.refresh).not.toHaveBeenCalled();
  });

  it('removes a pin, and clears a private pin address', async () => {
    api.setSeedRequestPinAddress.mockResolvedValue({ pinAddress: null, mapPinRemoved: true });
    await openTab('Done', doneInPerson());
    click('Remove map pin');
    expect(await screen.findByText('Map pin removed.')).toBeTruthy();
    expect(api.removeSeedRequestMapPin).toHaveBeenCalledWith('token', 'req-1');

    click('Edit map address');
    click('Clear address');
    expect(await screen.findByText('Map address cleared.')).toBeTruthy();
    expect(api.setSeedRequestPinAddress).toHaveBeenCalledWith('token', 'req-1', null);
  });
});
