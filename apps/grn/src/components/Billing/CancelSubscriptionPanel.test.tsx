import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CancelSubscriptionPanel } from './CancelSubscriptionPanel';
import { cancelSubscription } from '../../services/api';
import type { SubscriptionMetadata } from '../../types/user';

vi.mock('../../services/api', () => ({
  cancelSubscription: vi.fn(),
}));

const mockCancelSubscription = vi.mocked(cancelSubscription);

function subscription(tier: SubscriptionMetadata['tier']): SubscriptionMetadata {
  return { tier, subscriptionStatus: 'active' };
}

describe('CancelSubscriptionPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers nothing to a free-tier member', () => {
    const { container } = render(<CancelSubscriptionPanel subscription={subscription('free')} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('hides the cancel offer behind an explicit confirmation step', async () => {
    const user = userEvent.setup();
    render(<CancelSubscriptionPanel subscription={subscription('pro')} />);

    // Nothing is confirmed yet and the API has not been called.
    expect(screen.queryByRole('button', { name: 'Confirm cancellation' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel subscription' }));

    expect(screen.getByText(/Cancel your subscription\?/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm cancellation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep my plan' })).toBeInTheDocument();
    expect(mockCancelSubscription).not.toHaveBeenCalled();
  });

  it('keeps the plan when the member declines the confirmation', async () => {
    const user = userEvent.setup();
    render(<CancelSubscriptionPanel subscription={subscription('pro')} />);

    await user.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await user.click(screen.getByRole('button', { name: 'Keep my plan' }));

    expect(screen.queryByText(/Cancel your subscription\?/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel subscription' })).toBeInTheDocument();
    expect(mockCancelSubscription).not.toHaveBeenCalled();
  });

  it('schedules the cancellation after confirmation and reports the scheduled state', async () => {
    const user = userEvent.setup();
    const onCancelled = vi.fn();
    mockCancelSubscription.mockResolvedValue({
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2026-08-14T00:00:00+00:00',
    });

    render(
      <CancelSubscriptionPanel subscription={subscription('pro')} onCancelled={onCancelled} />
    );

    await user.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await user.click(screen.getByRole('button', { name: 'Confirm cancellation' }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/Cancellation scheduled/);
    });
    expect(mockCancelSubscription).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent(/stays active until/);
    expect(onCancelled).toHaveBeenCalledTimes(1);
    // The cancel offer is replaced by the scheduled state.
    expect(screen.queryByRole('button', { name: 'Cancel subscription' })).not.toBeInTheDocument();
  });

  it('shows an error state when the cancel call fails', async () => {
    const user = userEvent.setup();
    mockCancelSubscription.mockRejectedValue(new Error('no_active_subscription'));

    render(<CancelSubscriptionPanel subscription={subscription('supporter')} />);

    await user.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await user.click(screen.getByRole('button', { name: 'Confirm cancellation' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/could not cancel your subscription/i);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('no_active_subscription');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
