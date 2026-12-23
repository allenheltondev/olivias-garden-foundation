import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CancelSubscription } from './CancelSubscription';
import { cancelSubscription } from '../../services/api';

vi.mock('../../services/api', () => ({ cancelSubscription: vi.fn() }));
const mockCancel = vi.mocked(cancelSubscription);

describe('CancelSubscription', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks for confirmation before calling the API, and keep backs out', async () => {
    const user = userEvent.setup();
    render(<CancelSubscription />);

    await user.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    expect(mockCancel).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Keep subscription' }));
    expect(mockCancel).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Cancel subscription' })).toBeInTheDocument();
  });

  it('cancels on confirm and shows the scheduled state', async () => {
    mockCancel.mockResolvedValue({
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2026-04-01T00:00:00Z',
    });
    const refreshUser = vi.fn();
    const user = userEvent.setup();
    render(<CancelSubscription refreshUser={refreshUser} />);

    await user.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await user.click(screen.getByRole('button', { name: 'Yes, cancel subscription' }));

    expect(await screen.findByRole('status')).toHaveTextContent('scheduled to end');
    expect(mockCancel).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(refreshUser).toHaveBeenCalled());
  });

  it('shows an error and allows retry when cancel fails', async () => {
    mockCancel.mockRejectedValue(new Error('boom'));
    const user = userEvent.setup();
    render(<CancelSubscription />);

    await user.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await user.click(screen.getByRole('button', { name: 'Yes, cancel subscription' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('could not cancel');
    expect(screen.getByRole('button', { name: 'Yes, cancel subscription' })).toBeEnabled();
  });
});
