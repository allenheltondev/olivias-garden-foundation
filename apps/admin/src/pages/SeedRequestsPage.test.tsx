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

vi.mock('../api', () => api);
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

async function saveNewAddress() {
  render(<SeedRequestsPage session={session} />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Done' }));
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
  const mailed = (overrides: Partial<SeedRequestQueueItem> = {}) =>
    doneInPerson({
      fulfillmentMethod: 'mail',
      pinAddress: null,
      shippingAddress: { line1: '1 Oak St', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' },
      requestStatus: 'open',
      ...overrides,
    });

  it('shows the hardiness zone and okra growing window for a mailed US request', async () => {
    api.listSeedRequestQueue.mockResolvedValue({ data: [mailed()], total: 1, page: 1, limit: 10 });
    planting.lookupHardinessZone.mockResolvedValue('8b');

    render(<SeedRequestsPage session={session} />);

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
        mailed({ id: 'b', shippingAddress: { city: 'Toronto', postalCode: 'M5V 2T6', country: 'CA' } }),
      ],
      total: 2,
      page: 1,
      limit: 10,
    });

    render(<SeedRequestsPage session={session} />);

    await screen.findAllByText('Fulfillment');
    expect(screen.queryByText('Hardiness zone')).toBeNull();
    expect(planting.lookupHardinessZone).not.toHaveBeenCalled();
  });

  it('retries a failed zone lookup when the list is refreshed', async () => {
    api.listSeedRequestQueue.mockResolvedValue({ data: [mailed()], total: 1, page: 1, limit: 10 });
    planting.lookupHardinessZone.mockResolvedValueOnce(null).mockResolvedValue('8b');

    render(<SeedRequestsPage session={session} />);

    await waitFor(() => expect(planting.lookupHardinessZone).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Hardiness zone')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByText('Hardiness zone')).toBeTruthy();
    expect(screen.getByText(/early April to early June/)).toBeTruthy();
    expect(planting.lookupHardinessZone).toHaveBeenCalledTimes(2);
  });

  it('omits the rows when the zone lookup fails', async () => {
    api.listSeedRequestQueue.mockResolvedValue({ data: [mailed()], total: 1, page: 1, limit: 10 });
    planting.lookupHardinessZone.mockResolvedValue(null);

    render(<SeedRequestsPage session={session} />);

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
    expect(screen.queryByRole('button', { name: 'Mark as done' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Release the first 2' }));
    await waitFor(() => expect(api.releaseSeedWaitlist).toHaveBeenCalledWith('token', 'wl-2'));
    expect(await screen.findByText(/Released 2 requests into the open queue. 0 still waiting./)).toBeTruthy();
  });

  it('says when a release stopped at an older request, without claiming the rest were released', async () => {
    api.getSeedWaitlist.mockResolvedValue({ waitlistEnabled: true, total: 3, data: [waitlisted(1), waitlisted(2), waitlisted(3)] });
    api.releaseSeedWaitlist.mockResolvedValue({ released: [{ id: 'wl-1' }], skipped: [], throughWasWaitlisted: true, complete: false, stoppedAt: 'wl-2', remaining: 2 });
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<SeedRequestsPage session={session} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Waitlist' }));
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
  expect(screen.getByText('1 Main Street')).toBeTruthy();
  expect(screen.getByText('1 Main St')).toBeTruthy();
  expect(screen.getByText(/Keep older-id/)).toBeTruthy();
});
