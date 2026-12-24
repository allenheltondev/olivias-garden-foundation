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

function subscription(overrides: Partial<SubscriptionMetadata> = {}): SubscriptionMetadata {
  return { tier: 'pro', subscriptionStatus: 'active', proExpiresAt: null, ...overrides };
}

describe('CancelSubscriptionPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers cancel for a paid tier behind an explicit confirmation step', async () => {
    render(<CancelSubscriptionPanel subscription={subscription()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));

    expect(screen.getByRole('group', { name: 'Confirm cancellation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep subscription' })).toBeInTheDocument();
    // Nothing is sent until the grower confirms.
    expect(mockCancelSubscription).not.toHaveBeenCalled();
  });

  it('keeps the subscription when the grower chooses keep', async () => {
    render(<CancelSubscriptionPanel subscription={subscription()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep subscription' }));

    expect(screen.getByRole('button', { name: 'Cancel subscription' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Confirm cancellation' })).not.toBeInTheDocument();
    expect(mockCancelSubscription).not.toHaveBeenCalled();
  });

  it('calls the API on confirm and shows the scheduled state', async () => {
    mockCancelSubscription.mockResolvedValue({
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2026-08-14T00:00:00Z',
    });
    render(<CancelSubscriptionPanel subscription={subscription()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm cancel' }));

    await waitFor(() => {
      expect(mockCancelSubscription).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByRole('status')).toHaveTextContent(/Cancellation scheduled/);
    expect(screen.queryByRole('button', { name: 'Confirm cancel' })).not.toBeInTheDocument();
  });

  it('shows the scheduled state without a date when the period end is unknown', async () => {
    mockCancelSubscription.mockResolvedValue({
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: null,
    });
    render(<CancelSubscriptionPanel subscription={subscription()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm cancel' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Cancellation scheduled. You keep access until the end of the current period.'
    );
  });

  it('shows an error state when the API rejects the cancel', async () => {
    mockCancelSubscription.mockRejectedValue(new Error('no_active_subscription'));
    render(<CancelSubscriptionPanel subscription={subscription()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm cancel' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Couldn’t schedule the cancellation/
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('lets the grower retry from the error state', async () => {
    mockCancelSubscription
      .mockRejectedValueOnce(new Error('no_active_subscription'))
      .mockResolvedValueOnce({
        status: 'cancel_scheduled',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: null,
      });
    render(<CancelSubscriptionPanel subscription={subscription()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm cancel' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm cancel' }));

    expect(await screen.findByRole('status')).toHaveTextContent(/Cancellation scheduled/);
    expect(mockCancelSubscription).toHaveBeenCalledTimes(2);
  });

  it('renders nothing for a free-tier membership', () => {
    const { container } = render(
      <CancelSubscriptionPanel subscription={subscription({ tier: 'free', subscriptionStatus: 'none' })} />
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('button', { name: 'Cancel subscription' })).not.toBeInTheDocument();
  });
});
