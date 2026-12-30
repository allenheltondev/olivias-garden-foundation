// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listDonorBees, setDonorBeeStatus, type DonorBee } from '../api';
import { PendingContext } from '../services/pending';
import { DonorBeesPage } from './DonorBeesPage';

vi.mock('../api', () => ({ listDonorBees: vi.fn(), setDonorBeeStatus: vi.fn() }));

const session = { accessToken: 'token', email: 'admin@example.com', displayName: 'Admin', isAdmin: true };
const refresh = vi.fn();
const bee: DonorBee = { id: 'b1', name: 'Grace Hopper', status: 'pending', firstPaidAt: '2026-11-02T12:00:00Z', cutAt: null };
const page = (data: DonorBee[]) => ({ data, total: data.length, page: 1, limit: 100 });

const open = () => render(
  <PendingContext value={{ entries: {} as never, loading: false, refresh }}>
    <DonorBeesPage session={session} />
  </PendingContext>
);

afterEach(cleanup);
beforeEach(() => vi.resetAllMocks());

describe('DonorBeesPage', () => {
  it('lists pending signs and marks one cut', async () => {
    vi.mocked(listDonorBees).mockResolvedValueOnce(page([bee])).mockResolvedValue(page([]));
    vi.mocked(setDonorBeeStatus).mockResolvedValue({ ...bee, status: 'cut' });
    open();
    expect(await screen.findByRole('rowheader', { name: 'Grace Hopper' })).toBeTruthy();
    expect(listDonorBees).toHaveBeenCalledWith('token', 'pending', 1, 100);
    fireEvent.click(screen.getByRole('button', { name: 'Mark cut: Grace Hopper' }));
    expect(await screen.findByText('Marked Grace Hopper as cut.')).toBeTruthy();
    expect(setDonorBeeStatus).toHaveBeenCalledWith('token', 'b1', 'cut');
    expect(refresh).toHaveBeenCalledWith(['donor-bees']);
    expect(await screen.findByRole('heading', { name: 'No signs waiting to be cut' })).toBeTruthy();
  });

  it('moves a cut sign back to pending', async () => {
    const cut: DonorBee = { ...bee, status: 'cut', cutAt: '2026-12-01T12:00:00Z' };
    vi.mocked(listDonorBees).mockImplementation(async (_token, status) => page(status === 'cut' ? [cut] : []));
    vi.mocked(setDonorBeeStatus).mockResolvedValue(bee);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Cut' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to pending: Grace Hopper' }));
    expect(await screen.findByText('Moved Grace Hopper back to pending.')).toBeTruthy();
    expect(setDonorBeeStatus).toHaveBeenCalledWith('token', 'b1', 'pending');
  });

  it('offers a retry when loading fails, and keeps the row when saving fails', async () => {
    vi.mocked(listDonorBees).mockRejectedValueOnce(new Error('Service is down')).mockResolvedValue(page([bee]));
    vi.mocked(setDonorBeeStatus).mockRejectedValue(new Error('No eligible donor bee found'));
    open();
    expect((await screen.findByRole('alert')).textContent).toContain('Service is down');
    expect(screen.queryByText('No signs waiting to be cut')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mark cut: Grace Hopper' }));
    expect((await screen.findByRole('alert')).textContent).toBe('No eligible donor bee found');
    expect(screen.getByRole('rowheader', { name: 'Grace Hopper' })).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });
});
