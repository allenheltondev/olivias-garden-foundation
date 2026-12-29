import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cancelSubscription } from '../../services/api';
import type { SubscriptionMetadata } from '../../types/user';
import { MembershipCard } from './MembershipCard';

vi.mock('../../services/api', () => ({ cancelSubscription: vi.fn() }));

const mockCancel = vi.mocked(cancelSubscription);
const refreshUser = vi.fn();

// Local noon, so the day shown never depends on the timezone.
const PERIOD_END = new Date(2027, 0, 12, 12).toISOString();

const trial: SubscriptionMetadata = {
  tier: 'pro',
  subscriptionStatus: 'trialing',
  proExpiresAt: PERIOD_END,
  cancelAtPeriodEnd: false,
};
const paid: SubscriptionMetadata = { ...trial, subscriptionStatus: 'active' };

function renderCard(subscription: SubscriptionMetadata) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MembershipCard subscription={subscription} refreshUser={refreshUser} />
    </QueryClientProvider>
  );
}

const button = (name: string) => screen.getByRole('button', { name });
const queryButton = (name: string) => screen.queryByRole('button', { name });

describe('MembershipCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCancel.mockResolvedValue({
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: PERIOD_END,
    });
  });

  afterEach(() => {
    onlineManager.setOnline(true);
  });

  it('has nothing to cancel on the free plan', () => {
    renderCard({ tier: 'free', subscriptionStatus: 'none' });

    expect(screen.getByText('Free')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('explains what happens and asks before canceling anything', async () => {
    renderCard(paid);

    await userEvent.click(button('Cancel subscription'));

    expect(
      screen.getByRole('group', { name: 'Cancel your Pro subscription?' })
    ).toHaveTextContent(
      'You keep Pro until your current billing period ends on January 12, 2027, and it will not renew.'
    );
    // The safe choice is the one a stray Enter would take.
    expect(button('Keep subscription')).toHaveFocus();
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it('changes nothing when the grower keeps the subscription', async () => {
    renderCard(paid);

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Keep subscription'));

    expect(queryButton('Confirm cancellation')).not.toBeInTheDocument();
    expect(button('Cancel subscription')).toHaveFocus();
    expect(mockCancel).not.toHaveBeenCalled();
    expect(refreshUser).not.toHaveBeenCalled();
  });

  it('schedules the cancellation once it is confirmed', async () => {
    renderCard(trial);

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Confirm cancellation'));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Cancellation scheduled. You keep Pro until your trial ends on January 12, 2027, and you will not be charged.'
    );
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(refreshUser).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('cannot be confirmed twice while the request is running', async () => {
    mockCancel.mockReturnValue(new Promise(() => undefined));
    renderCard(paid);

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Confirm cancellation'));

    expect(button('Canceling…')).toBeDisabled();
    expect(button('Keep subscription')).toBeDisabled();
  });

  it('still shows a scheduled cancellation after a reload, without offering another', () => {
    renderCard({ ...paid, cancelAtPeriodEnd: true });

    expect(screen.getByRole('status')).toHaveTextContent(
      'Cancellation scheduled. You keep Pro until your current billing period ends on January 12, 2027'
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('leaves the date out when it is not known', () => {
    renderCard({ ...paid, proExpiresAt: null, cancelAtPeriodEnd: true });

    expect(screen.getByRole('status')).toHaveTextContent(
      'You keep Pro until your current billing period ends, and it will not renew.'
    );
  });

  it('reports a failure without claiming anything was scheduled, and lets the grower retry', async () => {
    mockCancel.mockRejectedValueOnce(Object.assign(new Error('Bad Gateway'), { statusCode: 502 }));
    renderCard(paid);

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Confirm cancellation'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t confirm the cancellation. Please check your connection and try again.'
    );
    expect(screen.queryByText(/Cancellation scheduled/)).not.toBeInTheDocument();
    expect(refreshUser).not.toHaveBeenCalled();

    await userEvent.click(button('Confirm cancellation'));
    expect(await screen.findByText(/Cancellation scheduled/)).toBeInTheDocument();
  });

  it('says there is nothing to cancel when the API finds no subscription', async () => {
    mockCancel.mockRejectedValue(
      Object.assign(new Error('no_active_subscription'), { statusCode: 409 })
    );
    renderCard({ tier: 'supporter', subscriptionStatus: 'active' });

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Confirm cancellation'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'There is no active subscription on your account, so there is nothing to cancel.'
    );
  });

  it('fails right away offline instead of canceling when the connection returns', async () => {
    onlineManager.setOnline(false);
    mockCancel.mockRejectedValue(new Error('Failed to fetch'));
    renderCard(paid);

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Confirm cancellation'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    onlineManager.setOnline(true);
    await waitFor(() => expect(button('Confirm cancellation')).toBeEnabled());
    expect(mockCancel).toHaveBeenCalledTimes(1);
  });
});
