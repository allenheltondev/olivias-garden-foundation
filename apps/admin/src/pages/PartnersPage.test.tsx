// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import type { AdminSession } from '../auth/session';
import type * as PartnersApi from '../partners-api';
import { createPartner, exportPartners, getPartner, getPartnerReport, listPartners, savePartnerPart, setPartnerStatus, updatePartner } from '../partners-api';
import { findCityLocation } from '../services/seed-pin-geocoder';
import { PartnerDetailPage } from './PartnerDetailPage';
import { PartnersPage } from './PartnersPage';

vi.mock('../partners-api', async (original) => ({
  ...(await original<typeof PartnersApi>()),
  listPartners: vi.fn(), getPartnerReport: vi.fn(), exportPartners: vi.fn(), getPartner: vi.fn(),
  createPartner: vi.fn(), updatePartner: vi.fn(), setPartnerStatus: vi.fn(), savePartnerPart: vi.fn(),
}));
vi.mock('../services/seed-pin-geocoder', () => ({ findCityLocation: vi.fn() }));

const session = { accessToken: 'token' } as AdminSession;
const summary: PartnersApi.PartnerSummary = {
  id: 'p1', orgName: 'Example Test Garden', contactName: 'Test Person', contactEmail: 'person@example.org',
  primaryType: 'community_garden', tags: ['satellite_grower'], status: 'contacted', source: 'outbound', websiteUrl: null,
  city: 'Testville', region: 'TX', followUpOn: '2020-01-02', followUpOwner: 'Tester', followUpOverdue: true,
  lastContactedOn: '2019-12-20', onPartnersPage: false, onMap: false,
};
const partner: PartnersApi.Partner = {
  ...summary, contactPhone: null, socialUrls: [], sourceDetail: null, notes: 'Keep this private', replySummary: null,
  mailingAddress: { line1: '1 Example Street', line2: null, city: 'Testville', region: 'TX', postalCode: '00000', country: 'US' },
  gardenLocation: null, ourCommitments: null, theirCommitments: null,
  sign: { offeredOn: null, sentOn: null, postedOn: null, photoUrl: null, photoPermission: false }, listing: {},
  publicProfile: {
    partnersPage: false, map: false, showBeforeListed: false, name: null, city: null, region: null, country: null, blurb: null,
    websiteUrl: null, mapPrecision: null, lat: null, lng: null, grantedOn: null, grantedBy: null,
  },
  outreach: [{ id: 'o1', occurredOn: '2019-12-20', channel: 'email', direction: 'outbound', summary: 'Introduced the seed project', nextStep: null }],
  statusHistory: [{ from: 'prospect', to: 'contacted', note: 'First email', channel: 'admin', changedAt: '2019-12-20T12:00:00Z' }],
  packs: [], commitments: [],
};
const report = {
  total: 1, packsSent: 4, signsPosted: 2, listingsVerifiedBothWays: 1, activeSatelliteGrowers: 3, followUpsOverdue: 1,
  followUpsDueThisWeek: 5, byStatus: { contacted: 1 }, byType: { community_garden: 1 },
} as PartnersApi.PartnerReport;

const open = (path: string) => render(<MemoryRouter initialEntries={[path]}><Navigator /><Routes>
  <Route path="/community/partners" element={<PartnersPage session={session} />} />
  <Route path="/community/partners/:id" element={<PartnerDetailPage session={session} />} />
</Routes></MemoryRouter>);
/** Browser history and links outside the page, without waiting for it. */
let go: ReturnType<typeof useNavigate>;
function Navigator() {
  go = useNavigate();
  return null;
}
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const lastQuery = () => vi.mocked(listPartners).mock.lastCall![1].toString();

beforeEach(() => {
  vi.mocked(listPartners).mockResolvedValue({ partners: [summary, { ...summary, id: 'p2', orgName: 'Later Test School', followUpOn: '2090-01-01', followUpOverdue: false }], total: 2 });
  vi.mocked(getPartnerReport).mockResolvedValue(report);
  vi.mocked(getPartner).mockResolvedValue({ partner });
  for (const fn of [createPartner, updatePartner, setPartnerStatus]) vi.mocked(fn).mockResolvedValue({ partner });
  vi.mocked(savePartnerPart).mockResolvedValue({ partner });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('PartnersPage', () => {
  it('does not pull someone back when a slow add finishes after they left', async () => {
    let finish!: (value: PartnersApi.PartnerResult) => void;
    vi.mocked(createPartner).mockReturnValue(new Promise((done) => { finish = done; }));
    open('/community/partners');
    fireEvent.click(await screen.findByRole('button', { name: 'Add partner' }));
    fireEvent.submit(screen.getByRole('form', { name: 'Add a partner' }));
    await waitFor(() => expect(createPartner).toHaveBeenCalled());
    act(() => { void go('/community/partners/p2'); });
    await screen.findByRole('heading', { name: 'Example Test Garden' });
    await act(async () => finish({ partner }));
    expect(getPartner).not.toHaveBeenCalledWith('token', 'p1');
  });

  it('highlights only overdue follow-ups and shows the report', async () => {
    open('/community/partners');
    const row = (await screen.findByText('Example Test Garden')).closest('li')!;
    expect(row.className).toContain('is-overdue');
    expect(row.textContent).toContain('Overdue: Jan 2, 2020 (Tester)');
    expect(row.textContent).toContain('Outbound · Community garden');
    expect(screen.getByText('Later Test School').closest('li')!.className).not.toContain('is-overdue');
    const followUps = await screen.findByRole('navigation', { name: 'Follow-ups' });
    expect(followUps.textContent).toBe('1 Overdue5 Due this week');
    expect(within(followUps).getByRole('link', { name: '5 Due this week' }).getAttribute('href')).toBe('/community/partners?followUp=this_week');
    fireEvent.click(screen.getByText('Report'));
    const totals = screen.getByRole('region', { name: 'Partner report' });
    expect(totals.textContent).toContain('Packs sent4');
    expect(totals.textContent).toContain('Active satellite growers3');
    fireEvent.click(within(totals).getByRole('link', { name: 'Community garden 1' }));
    await waitFor(() => expect(lastQuery()).toContain('type=community_garden'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(lastQuery()).toBe('limit=50'));
    await screen.findByText('2 partners');
  });

  it('sends every filter, the search and the sort', async () => {
    open('/community/partners?offset=50');
    await screen.findByText('Example Test Garden');
    type('Type', 'school');
    type('Status', 'listed');
    type('Inbound or outbound', 'inbound');
    type('Follow-up', 'overdue');
    type('Sort by', 'name');
    type('Search', ' testville ');
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(Object.fromEntries(new URLSearchParams(lastQuery()))).toEqual({
      type: 'school', status: 'listed', source: 'inbound', followUp: 'overdue', sort: 'name', search: 'testville', limit: '50',
    }));
    await screen.findByText('Example Test Garden');
  });

  it('tells apart no partners, no matches and a failure', async () => {
    vi.mocked(listPartners).mockResolvedValue({ partners: [], total: 0 });
    open('/community/partners');
    await screen.findByText('No partners yet. Add the first one.');
    vi.mocked(listPartners).mockRejectedValueOnce(new Error('down'));
    type('Type', 'school');
    await screen.findByText(/Unable to load partners/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('No partners match these filters.');
  });

  it('exports what is filtered and says when it fails', async () => {
    vi.mocked(exportPartners).mockRejectedValue(new Error('Too many partners'));
    open('/community/partners?type=school&offset=50');
    await screen.findByText('Example Test Garden');
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await screen.findByText('Too many partners');
    expect(vi.mocked(exportPartners).mock.lastCall![1].toString()).toBe('type=school');
  });

  it('warns about a duplicate, then saves it on request with the same id', async () => {
    vi.mocked(createPartner).mockRejectedValueOnce(new ApiError('Possible duplicate of Example Test Garden (same email, id 00000000-0000-4000-8000-000000000001). Nothing was saved.', 409));
    open('/community/partners');
    fireEvent.click(await screen.findByRole('button', { name: 'Add partner' }));
    const form = screen.getByRole('form', { name: 'Add a partner' });
    fireEvent.change(within(form).getByLabelText('Organization *'), { target: { value: 'Example Test Garden' } });
    for (const label of ['Type *', /^Inbound or outbound/]) expect(within(form).getByLabelText(label)).toHaveProperty('value', '');
    fireEvent.change(within(form).getByLabelText('Type *'), { target: { value: 'satellite_grower' } });
    fireEvent.change(within(form).getByLabelText(/^Inbound or outbound/), { target: { value: 'outbound' } });
    fireEvent.change(within(form).getByLabelText(/^Mailing: city/), { target: { value: 'Testville' } });
    fireEvent.submit(form);
    await within(form).findByText('Possible duplicate of Example Test Garden (same email). Nothing was saved yet.');
    fireEvent.change(within(form).getByLabelText('Contact name'), { target: { value: 'Second Person' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save it anyway' }));
    await screen.findByRole('heading', { name: 'Example Test Garden' });
    const [first, second] = vi.mocked(createPartner).mock.calls.map(([, body]) => body as Record<string, unknown>);
    expect(first).toMatchObject({ orgName: 'Example Test Garden', primaryType: 'satellite_grower', source: 'outbound', mailingAddress: { city: 'Testville', line1: null } });
    expect(first).not.toHaveProperty('gardenLocation');
    expect(second).toEqual({ ...first, contactName: 'Second Person', allowDuplicate: true });
  });
});

/** A promise to settle by hand. */
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('PartnerDetailPage', () => {
  const form = (name: string) => screen.findByRole('form', { name });
  const openForm = async (name: string) => {
    fireEvent.click(await screen.findByRole('button', { name }));
    return form(name);
  };

  it('sends only the details that changed', async () => {
    open('/community/partners/p1');
    const details = await form('Details');
    fireEvent.change(within(details).getByLabelText('Contact name'), { target: { value: 'New Person' } });
    fireEvent.change(within(details).getByLabelText(/^Mailing: city/), { target: { value: 'Newtown' } });
    fireEvent.submit(details);
    await screen.findByText('Saved');
    expect(updatePartner).toHaveBeenCalledWith('token', 'p1', {
      contactName: 'New Person', mailingAddress: { ...partner.mailingAddress, city: 'Newtown' },
    });
  });

  it('logs outreach, and a retry after a failure keeps the same id', async () => {
    vi.mocked(savePartnerPart).mockRejectedValueOnce(new Error('Timed out'));
    open('/community/partners/p1');
    const log = await openForm('Log outreach');
    fireEvent.change(within(log).getByLabelText('Direction *'), { target: { value: 'outbound' } });
    fireEvent.change(within(log).getByLabelText('Summary *'), { target: { value: 'They said yes' } });
    fireEvent.change(within(log).getByLabelText(/^Set follow-up/), { target: { value: '2030-02-03' } });
    fireEvent.submit(log);
    await within(log).findByText('Timed out');
    expect(within(log).getByLabelText('Summary *')).toHaveProperty('value', 'They said yes');
    fireEvent.submit(log);
    await screen.findByText('Saved');
    const [first, second] = vi.mocked(savePartnerPart).mock.calls;
    expect(first[2]).toMatch(/^outreach\/[0-9a-f-]{36}$/);
    expect(second).toEqual(first);
    expect(first[3]).toMatchObject({ summary: 'They said yes', channel: 'email', direction: 'outbound', followUpOn: '2030-02-03', followUpOwner: 'Tester' });
    expect(within(await openForm('Log outreach')).getByLabelText('Summary *')).toHaveProperty('value', '');
  });

  it('shows outreach and status changes in one timeline, and an overdue follow-up', async () => {
    open('/community/partners/p1');
    const timeline = await screen.findByRole('list', { name: 'Timeline' });
    expect(timeline.textContent).toContain('Introduced the seed project');
    expect(timeline.textContent).toContain('Status: Prospect to Contacted');
    expect(screen.getByText('Follow-up is overdue: Jan 2, 2020 (Tester)')).toBeTruthy();
  });

  it('changes the status with a note', async () => {
    open('/community/partners/p1');
    const status = await openForm('Change status');
    fireEvent.change(within(status).getByLabelText('Status *'), { target: { value: 'replied' } });
    fireEvent.change(within(status).getByLabelText('Note'), { target: { value: 'Wrote back' } });
    fireEvent.submit(status);
    await screen.findByText('Saved');
    expect(setPartnerStatus).toHaveBeenCalledWith('token', 'p1', { status: 'replied', note: 'Wrote back' });
  });

  it('records a pack with its seeds', async () => {
    open('/community/partners/p1');
    const pack = await openForm('Record a seed pack');
    fireEvent.click(within(pack).getByRole('button', { name: 'Add another seed' }));
    const seed = within(within(pack).getByRole('group', { name: 'Seed 2' }));
    fireEvent.change(seed.getByLabelText('Crop *'), { target: { value: 'Lettuce' } });
    fireEvent.change(seed.getByLabelText('Seed from'), { target: { value: 'donated' } });
    fireEvent.change(within(pack).getByLabelText(/cards included/), { target: { value: 'Safety card\nPlanting card' } });
    fireEvent.submit(pack);
    await screen.findByText('Saved');
    expect(vi.mocked(savePartnerPart).mock.lastCall![3]).toMatchObject({
      cards: ['Safety card', 'Planting card'],
      contents: [{ crop: 'Okra', source: 'harvested' }, { crop: 'Lettuce', variety: null, quantity: 1, source: 'donated' }],
    });
  });

  it('looks up a city pin from the public city only, and stops if it is not found', async () => {
    vi.mocked(findCityLocation).mockResolvedValueOnce(null).mockResolvedValueOnce({ lat: 30.1, lng: -97.2 });
    open('/community/partners/p1');
    const profile = await form('Public profile');
    fireEvent.click(within(profile).getByLabelText('They agreed to be on the okra map'));
    fireEvent.click(within(profile).getByLabelText('They approved exactly the public text above'));
    fireEvent.change(within(profile).getByLabelText('Public city'), { target: { value: 'Testville' } });
    fireEvent.submit(profile);
    await within(profile).findByText(/Could not find that city/);
    expect(savePartnerPart).not.toHaveBeenCalled();
    fireEvent.submit(profile);
    await screen.findByText('Saved');
    expect(findCityLocation).toHaveBeenLastCalledWith({ city: 'Testville', region: null, country: null });
    expect(vi.mocked(savePartnerPart).mock.lastCall!.slice(2)).toEqual(['public', expect.objectContaining({
      map: true, partnersPage: false, mapPrecision: 'city', mapLocation: { lat: 30.1, lng: -97.2 }, exactTextApproved: true,
    })]);
  });

  it('asks for coordinates only for an exact pin', async () => {
    open('/community/partners/p1');
    const profile = within(await form('Public profile'));
    expect(profile.queryByLabelText(/Pin location/)).toBeNull();
    fireEvent.click(profile.getByLabelText('They agreed to be on the okra map'));
    expect(profile.queryByLabelText(/Latitude/)).toBeNull();
    fireEvent.change(profile.getByLabelText(/Pin location/), { target: { value: 'exact' } });
    expect(profile.getByLabelText(/Latitude/)).toHaveProperty('required', true);
    expect(profile.getByLabelText('They approved showing the exact garden location')).toBeTruthy();
  });

  it('offers no public profile to a for-profit resource sharer', async () => {
    vi.mocked(getPartner).mockResolvedValue({ partner: { ...partner, tags: ['for_profit_resource_sharer'] } });
    open('/community/partners/p1');
    await screen.findByText(/never shown as partners/);
    expect(screen.queryByRole('form', { name: 'Public profile' })).toBeNull();
  });

  it('never shows a slow save for one partner on another', async () => {
    const slow = later<PartnersApi.PartnerResult>();
    vi.mocked(setPartnerStatus).mockReturnValue(slow.promise);
    vi.mocked(getPartner).mockImplementation(async (_token, id) => ({ partner: { ...partner, id, orgName: id === 'p1' ? 'Partner A' : 'Partner B' } }));
    open('/community/partners/p1');
    fireEvent.submit(await openForm('Change status'));
    await waitFor(() => expect(setPartnerStatus).toHaveBeenCalled());
    act(() => { void go('/community/partners/p2'); });
    await screen.findByRole('heading', { name: 'Partner B' });
    await act(async () => slow.resolve({ partner: { ...partner, orgName: 'Partner A' } }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Partner B');
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('runs saves in order, so an older answer cannot replace a newer one', async () => {
    const slow = later<PartnersApi.PartnerResult>();
    vi.mocked(setPartnerStatus).mockReturnValue(slow.promise);
    const replied = { ...partner, status: 'replied' as const };
    vi.mocked(updatePartner).mockResolvedValue({ partner: { ...replied, contactName: 'New Person' } });
    open('/community/partners/p1');
    fireEvent.submit(await openForm('Change status'));
    const details = await form('Details');
    fireEvent.change(within(details).getByLabelText('Contact name'), { target: { value: 'New Person' } });
    fireEvent.submit(details);
    await act(async () => {});
    expect(updatePartner).not.toHaveBeenCalled();
    await act(async () => slow.resolve({ partner: replied }));
    await screen.findByText('New Person');
    expect(updatePartner).toHaveBeenCalledTimes(1);
  });

  it('still saves after an earlier save fails', async () => {
    vi.mocked(setPartnerStatus).mockRejectedValue(new Error('Timed out'));
    open('/community/partners/p1');
    fireEvent.submit(await openForm('Change status'));
    await screen.findByText('Timed out');
    fireEvent.submit(await form('Garden sign'));
    await screen.findByText('Saved');
  });

  it('says when a partner does not exist', async () => {
    vi.mocked(getPartner).mockRejectedValue(new ApiError('Partner not found', 404));
    open('/community/partners/nope');
    await screen.findByText(/This partner was not found/);
  });
});
