// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, acknowledgeContribution, listContributions, saveContribution, voidContribution, type InKindContribution } from '../api';
import { PendingContext, type PendingWork } from '../services/pending';
import { accountingRange } from './accounting-range';
import { InKindContributions } from './InKindContributions';

vi.mock('../api', async (original) => ({
  ApiError: (await original<typeof import('../api')>()).ApiError,
  acknowledgeContribution: vi.fn(), listContributions: vi.fn(), saveContribution: vi.fn(), voidContribution: vi.fn(),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.restoreAllMocks(); });
const pendingWork = { entries: {}, loading: false } as Omit<PendingWork, 'refresh'>;
const props = { token: 'admin', from: '2026-01-01', to: '2026-12-01' };
const base: InKindContribution = {
  id: 'a', receivedDate: '2026-03-01', donorName: 'Rio Farm Supply', donorEmail: 'rio@example.org', category: 'goods',
  description: 'Twenty bags of compost', valueCents: 30000, valuationBasis: 'Donor invoice', acknowledgedOn: null, voidedAt: null,
};

function fill() {
  fireEvent.change(screen.getByLabelText('Donor'), { target: { value: ' Ana ' } });
  fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'services' } });
  fireEvent.change(screen.getByLabelText('What was given'), { target: { value: 'Ten hours of bookkeeping' } });
  fireEvent.change(screen.getByLabelText(/Fair market value/), { target: { value: '450.10' } });
  fireEvent.change(screen.getByLabelText('How the value was determined'), { target: { value: 'Her usual hourly rate' } });
}

it('totals active contributions and counts $250+ donors still owed an acknowledgment', async () => {
  vi.mocked(listContributions).mockResolvedValue({ contributions: [
    base,
    { ...base, id: 'b', donorName: 'Small Gift Co', valueCents: 2000 },
    { ...base, id: 'c', donorName: 'Thanked', acknowledgedOn: '2026-03-02' },
    { ...base, id: 'd', donorName: 'Voided Donor', voidedAt: '2026-03-03T00:00:00Z', voidedBy: 'admin' },
  ] });
  render(<InKindContributions {...props} />);
  expect((await screen.findByText(/Total value/)).textContent).toBe('Total value: $620.00 · Owed an acknowledgment ($250+): 1');
  expect(screen.getByText('Acknowledged 2026-03-02')).toBeTruthy();
  expect(screen.getByText(/Excluded from totals/)).toBeTruthy();
  expect(listContributions).toHaveBeenCalledWith('admin', props.from, props.to);

  fireEvent.click(screen.getByLabelText('Only show contributions not yet acknowledged'));
  expect(screen.queryByText('Thanked')).toBeNull();
  expect(screen.queryByText('Voided Donor')).toBeNull();
  expect(screen.getByText('Small Gift Co')).toBeTruthy();
});

it('saves a contribution and reuses the same ID and details on retry', async () => {
  vi.mocked(listContributions).mockResolvedValue({ contributions: [] });
  vi.mocked(saveContribution).mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValue({ id: 'ok' });
  render(<InKindContributions {...props} />);
  await screen.findByText('No in-kind contributions in this range.');
  fill();
  fireEvent.click(screen.getByText('Save contribution'));
  await screen.findByText('Disconnected');
  expect(screen.getByText(/Save unconfirmed/)).toBeTruthy();
  expect((screen.getByLabelText('Donor') as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('Save contribution'));
  await screen.findByText('Contribution saved.');
  const [first, second] = vi.mocked(saveContribution).mock.calls;
  expect(first[1]).toMatchObject({
    receivedDate: props.to, donorName: 'Ana', donorEmail: null, category: 'services',
    description: 'Ten hours of bookkeeping', valueCents: 45010, valuationBasis: 'Her usual hourly rate',
  });
  expect(second).toEqual(first);
  // The lookup checks the original received date for the saved ID.
  expect(listContributions).toHaveBeenCalledWith('admin', props.to, props.to);
});

it('shows the saved record when a failed save actually went through', async () => {
  let savedRow: InKindContribution | undefined;
  vi.mocked(listContributions).mockImplementation(async (_, from, to) =>
    ({ contributions: from === to && savedRow ? [savedRow] : [] }));
  vi.mocked(saveContribution).mockImplementation(async (_, draft) => {
    savedRow = { ...draft };
    throw new Error('Timed out');
  });
  render(<InKindContributions {...props} />);
  await screen.findByText('No in-kind contributions in this range.');
  fill();
  fireEvent.click(screen.getByText('Save contribution'));
  expect(await screen.findByText(/Already recorded: Ten hours of bookkeeping from Ana/)).toBeTruthy();
  expect((screen.getByText('Save contribution').closest('button') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('Discard draft and start new'));
  expect((screen.getByLabelText('Donor') as HTMLInputElement).disabled).toBe(false);
});

it('marks a donor acknowledged on the chosen date and voids after confirmation', async () => {
  vi.mocked(listContributions).mockResolvedValue({ contributions: [base] });
  vi.mocked(acknowledgeContribution).mockResolvedValue({ id: 'a', acknowledgedOn: '2026-03-04' });
  vi.mocked(voidContribution).mockResolvedValue({ id: 'a', voided: true });
  const refresh = vi.fn();
  render(<PendingContext value={{ ...pendingWork, refresh }}><InKindContributions {...props} /></PendingContext>);
  fireEvent.change(await screen.findByLabelText('Acknowledgment date for Rio Farm Supply'), { target: { value: '2026-03-04' } });
  fireEvent.click(screen.getByText('Mark acknowledged'));
  await screen.findByText('Marked Rio Farm Supply acknowledged.');
  expect(acknowledgeContribution).toHaveBeenCalledWith('admin', 'a', '2026-03-04');
  expect(refresh).toHaveBeenCalledWith(['in-kind']);
  refresh.mockClear();

  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(await screen.findByText('Void contribution'));
  expect(voidContribution).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Void contribution'));
  await waitFor(() => expect(voidContribution).toHaveBeenCalledWith('admin', 'a'));
  await screen.findByText(/Contribution voided/);
  expect(refresh).toHaveBeenCalledWith(['in-kind']);
});

it('shows a service conflict and offers a retry when loading fails', async () => {
  vi.mocked(listContributions).mockRejectedValueOnce(new Error('down')).mockResolvedValue({ contributions: [base] });
  vi.mocked(acknowledgeContribution).mockRejectedValue(new Error('Contribution was already acknowledged on 2026-03-02.'));
  render(<InKindContributions {...props} />);
  fireEvent.click(await screen.findByText('Retry'));
  fireEvent.click(await screen.findByText('Mark acknowledged'));
  expect(await screen.findByText('Contribution was already acknowledged on 2026-03-02.')).toBeTruthy();
});

it('leaves the draft editable when the API rejects the details, and sends the corrected ones', async () => {
  vi.mocked(listContributions).mockResolvedValue({ contributions: [] });
  vi.mocked(saveContribution)
    .mockRejectedValueOnce(new ApiError('Enter a valid donor email or leave it blank.', 400))
    .mockResolvedValue({ id: 'ok' });
  render(<InKindContributions {...props} />);
  await screen.findByText('No in-kind contributions in this range.');
  fill();
  fireEvent.change(screen.getByLabelText(/Donor email/), { target: { value: 'donor@local' } });
  fireEvent.click(screen.getByText('Save contribution'));
  await screen.findByText('Enter a valid donor email or leave it blank.');
  const email = screen.getByLabelText(/Donor email/) as HTMLInputElement;
  expect(email.disabled).toBe(false);
  expect(screen.queryByText(/Save unconfirmed/)).toBeNull();
  expect(screen.queryByText('Discard draft and start new')).toBeNull();
  // No lookup: a refused save is not an uncertain one.
  expect(listContributions).toHaveBeenCalledTimes(1);
  fireEvent.change(email, { target: { value: 'donor@example.org' } });
  fireEvent.click(screen.getByText('Save contribution'));
  await screen.findByText('Contribution saved.');
  const [first, second] = vi.mocked(saveContribution).mock.calls;
  expect(first[1].donorEmail).toBe('donor@local');
  expect(second[1]).toEqual({ ...first[1], donorEmail: 'donor@example.org' });
});

it('only allows acknowledgment dates from the received date through today', async () => {
  const today = accountingRange(1).last;
  const shift = (days: number) => {
    const day = new Date(today);
    day.setUTCDate(day.getUTCDate() + days);
    return day.toISOString().slice(0, 10);
  };
  vi.mocked(listContributions).mockResolvedValue({ contributions: [{ ...base, receivedDate: shift(-3) }] });
  render(<InKindContributions {...props} />);
  const input = await screen.findByLabelText('Acknowledgment date for Rio Farm Supply');
  const button = () => screen.getByText('Mark acknowledged').closest('button') as HTMLButtonElement;
  for (const bad of [shift(1), shift(-4), '']) {
    fireEvent.change(input, { target: { value: bad } });
    expect(button().disabled).toBe(true);
    fireEvent.click(button());
  }
  expect(screen.getByText(`Choose a date from ${shift(-3)} to today.`)).toBeTruthy();
  expect(acknowledgeContribution).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: shift(-3) } });
  expect(button().disabled).toBe(false);
});
