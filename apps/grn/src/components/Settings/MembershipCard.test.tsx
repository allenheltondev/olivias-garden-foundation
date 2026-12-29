import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { formatBillingDate } from '../../billing/formatBillingDate';
import { ApiError, cancelSubscription } from '../../services/api';
import type { SubscriptionMetadata } from '../../types/user';
import { MembershipCard } from './MembershipCard';

vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  cancelSubscription: vi.fn(),
}));

const mockCancel = vi.mocked(cancelSubscription);

const trial: SubscriptionMetadata = {
  tier: 'pro',
  subscriptionStatus: 'trialing',
  proExpiresAt: '2026-08-04T12:00:00Z',
  cancelAtPeriodEnd: false,
};

function renderCard(subscription: SubscriptionMetadata = trial, path = '/settings') {
  const refreshUser = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <MembershipCard subscription={subscription} refreshUser={refreshUser} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { refreshUser };
}

const cancelButton = () => screen.queryByRole('button', { name: 'Cancel subscription' });
const confirmButton = () => screen.getByRole('button', { name: 'Confirm cancellation' });
const keepButton = () => screen.getByRole('button', { name: 'Keep subscription' });

async function askToCancel() {
  await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
}

describe('MembershipCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCancel.mockResolvedValue({
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2026-08-09T12:00:00Z',
    });
  });

  it('has nothing to cancel on the free plan', () => {
    renderCard({ tier: 'free', subscriptionStatus: 'none', proExpiresAt: null });

    expect(screen.getByText('Free')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('explains what cancelling does and waits for confirmation', async () => {
    renderCard();
    await askToCancel();

    const confirmation = screen.getByRole('group', { name: 'Cancel your Pro subscription?' });
    expect(confirmation).toHaveTextContent(
      `You keep Pro until ${formatBillingDate(trial.proExpiresAt)}. After that your account moves to the Free plan.`
    );
    expect(within(confirmation).getAllByRole('button')).toHaveLength(2);
    expect(keepButton()).toHaveFocus();
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it('changes nothing when the grower keeps the subscription', async () => {
    const { refreshUser } = renderCard();
    await askToCancel();
    await userEvent.click(keepButton());

    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(cancelButton()).toHaveFocus();
    expect(mockCancel).not.toHaveBeenCalled();
    expect(refreshUser).not.toHaveBeenCalled();
  });

  it('schedules the cancellation once confirmed', async () => {
    const { refreshUser } = renderCard();
    await askToCancel();
    await userEvent.click(confirmButton());

    // The end date comes from the API, which has it from Stripe.
    expect(await screen.findByRole('status')).toHaveTextContent(
      `Cancellation scheduled. You keep Pro until ${formatBillingDate('2026-08-09T12:00:00Z')}.`
    );
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(refreshUser).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(document.getElementById('membership')).toHaveFocus();
  });

  it('cannot be submitted twice or dismissed while the request is running', async () => {
    mockCancel.mockReturnValue(new Promise(() => undefined));
    renderCard();
    await askToCancel();
    await userEvent.click(confirmButton());

    const pending = await screen.findByRole('button', { name: 'Canceling…' });
    expect(pending).toBeDisabled();
    expect(keepButton()).toBeDisabled();
    await userEvent.click(pending);
    expect(mockCancel).toHaveBeenCalledTimes(1);
  });

  it('reports a failure and lets the grower try again', async () => {
    mockCancel.mockRejectedValueOnce(new ApiError('cancellation_failed', 502));
    const { refreshUser } = renderCard();
    await askToCancel();
    await userEvent.click(confirmButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not confirm the cancellation. Please try again.'
    );
    expect(refreshUser).not.toHaveBeenCalled();

    await userEvent.click(confirmButton());
    expect(await screen.findByRole('status')).toHaveTextContent(/^Cancellation scheduled/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('explains when there is no subscription behind the plan', async () => {
    mockCancel.mockRejectedValue(new ApiError('no_active_subscription', 409));
    renderCard();
    await askToCancel();
    await userEvent.click(confirmButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('We could not find an active subscription on this account.');
    expect(alert).not.toHaveTextContent('no_active_subscription');

    // Backing out clears the error, so asking again starts clean.
    await userEvent.click(keepButton());
    await askToCancel();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a cancellation that was scheduled earlier', () => {
    renderCard({ ...trial, cancelAtPeriodEnd: true });

    expect(screen.getByRole('status')).toHaveTextContent(
      `Cancellation scheduled. You keep Pro until ${formatBillingDate(trial.proExpiresAt)}.`
    );
    expect(cancelButton()).not.toBeInTheDocument();
  });

  it('does not invent an end date', () => {
    renderCard({ ...trial, proExpiresAt: null, cancelAtPeriodEnd: true });

    expect(screen.getByRole('status')).toHaveTextContent(
      'You keep Pro until the end of your current billing period.'
    );
  });

  it('brings the card into view for a link that points at it', async () => {
    renderCard(trial, '/settings#membership');

    await waitFor(() => expect(document.getElementById('membership')).toHaveFocus());
  });
});
