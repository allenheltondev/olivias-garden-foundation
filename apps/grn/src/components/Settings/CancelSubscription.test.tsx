import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError, cancelSubscription, type CancelSubscriptionResponse } from '../../services/api';
import type { SubscriptionMetadata } from '../../types/user';
import { CancelSubscription } from './CancelSubscription';

vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  cancelSubscription: vi.fn(),
}));

const mockCancelSubscription = vi.mocked(cancelSubscription);

const TRIAL_ENDS = '2027-01-15T12:00:00Z';
const PERIOD_ENDS = '2027-02-20T12:00:00Z';

const trial: SubscriptionMetadata = {
  tier: 'pro',
  subscriptionStatus: 'trialing',
  proExpiresAt: TRIAL_ENDS,
  cancelAtPeriodEnd: false,
};

const scheduled: CancelSubscriptionResponse = {
  status: 'cancel_scheduled',
  cancelAtPeriodEnd: true,
  currentPeriodEnd: PERIOD_ENDS,
};

function longDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

function renderCancel(subscription: SubscriptionMetadata = trial) {
  const refreshUser = vi.fn();
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <CancelSubscription subscription={subscription} planName="Pro" refreshUser={refreshUser} />
    </QueryClientProvider>
  );
  return { ...view, refreshUser };
}

const button = (name: string) => screen.getByRole('button', { name });

describe('CancelSubscription', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCancelSubscription.mockResolvedValue(scheduled);
  });

  it('asks first, saying how long the plan lasts, and cancels nothing yet', async () => {
    renderCancel();

    await userEvent.click(button('Cancel subscription'));

    const confirmation = screen.getByRole('group', { name: 'Cancel your Pro subscription?' });
    expect(confirmation).toHaveTextContent(`You keep Pro until ${longDate(TRIAL_ENDS)}.`);
    expect(button('Confirm cancellation')).toBeEnabled();
    // The safe choice gets focus, so a stray Enter does not cancel anything.
    expect(button('Keep subscription')).toHaveFocus();
    expect(mockCancelSubscription).not.toHaveBeenCalled();
  });

  it('keeps the subscription when the grower backs out', async () => {
    renderCancel();

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Keep subscription'));

    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(button('Cancel subscription')).toHaveFocus();
    expect(mockCancelSubscription).not.toHaveBeenCalled();
  });

  it('cancels once confirmed and says when the plan ends', async () => {
    const { refreshUser } = renderCancel();

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Confirm cancellation'));

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Cancellation scheduled.');
    expect(status).toHaveTextContent(`You keep Pro until ${longDate(PERIOD_ENDS)}`);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(mockCancelSubscription).toHaveBeenCalledTimes(1);
    expect(refreshUser).toHaveBeenCalledTimes(1);
  });

  it('cannot be submitted twice', async () => {
    mockCancelSubscription.mockReturnValue(new Promise(() => undefined));
    renderCancel();

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Confirm cancellation'));

    expect(await screen.findByRole('button', { name: 'Cancelling…' })).toBeDisabled();
    expect(button('Keep subscription')).toBeDisabled();
  });

  it('admits when it does not know the outcome, and lets the grower try again', async () => {
    mockCancelSubscription.mockRejectedValueOnce(new ApiError('Request timeout'));
    const { refreshUser } = renderCancel();

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Confirm cancellation'));

    expect(await screen.findByRole('alert')).toHaveTextContent(/your plan may still renew/i);
    expect(refreshUser).not.toHaveBeenCalled();

    await userEvent.click(button('Confirm cancellation'));
    expect(await screen.findByRole('status')).toHaveTextContent('Cancellation scheduled.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('explains in plain words when there is nothing to cancel', async () => {
    mockCancelSubscription.mockRejectedValue(new ApiError('no_active_subscription', 409));
    renderCancel();

    await userEvent.click(button('Cancel subscription'));
    await userEvent.click(button('Confirm cancellation'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This account has no active subscription to cancel.');
    expect(alert).not.toHaveTextContent('no_active_subscription');
  });

  it('fails at once while offline instead of cancelling later unseen', async () => {
    onlineManager.setOnline(false);
    mockCancelSubscription.mockRejectedValue(new ApiError('Failed to fetch'));

    try {
      renderCancel();
      await userEvent.click(button('Cancel subscription'));
      await userEvent.click(button('Confirm cancellation'));
      expect(await screen.findByRole('alert')).toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('remembers a cancellation from an earlier visit', () => {
    renderCancel({ ...trial, cancelAtPeriodEnd: true });

    expect(screen.getByRole('status')).toHaveTextContent(
      `You keep Pro until ${longDate(TRIAL_ENDS)}, and it will not renew.`
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([null, undefined, 'not a date'])(
    'does not invent an end date when there is none (%s)',
    async (proExpiresAt) => {
      renderCancel({ ...trial, proExpiresAt });

      await userEvent.click(button('Cancel subscription'));

      expect(screen.getByRole('group')).toHaveTextContent(
        'You keep Pro until the end of the current period.'
      );
    }
  );

  it('shows nothing on the free plan', () => {
    const { container } = renderCancel({ tier: 'free', subscriptionStatus: 'canceled' });

    expect(container).toBeEmptyDOMElement();
  });
});
