import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cancelSubscription } from '../../services/api';
import { CancelSubscriptionPanel } from './CancelSubscriptionPanel';

vi.mock('../../services/api', () => ({
  cancelSubscription: vi.fn(),
}));

const cancelMock = vi.mocked(cancelSubscription);

describe('CancelSubscriptionPanel', () => {
  beforeEach(() => {
    cancelMock.mockReset();
  });

  it('renders nothing for the free tier', () => {
    const { container } = render(<CancelSubscriptionPanel tier="free" />);

    expect(container).toBeEmptyDOMElement();
  });

  it('offers cancel behind an explicit confirmation step for paid tiers', async () => {
    const user = userEvent.setup();
    render(<CancelSubscriptionPanel tier="pro" />);

    expect(screen.queryByRole('button', { name: 'Confirm cancel' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel membership' }));

    expect(screen.getByRole('button', { name: 'Confirm cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep membership' })).toBeInTheDocument();
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it('keeps the membership without calling the API when the grower declines', async () => {
    const user = userEvent.setup();
    render(<CancelSubscriptionPanel tier="supporter" />);

    await user.click(screen.getByRole('button', { name: 'Cancel membership' }));
    await user.click(screen.getByRole('button', { name: 'Keep membership' }));

    expect(screen.getByRole('button', { name: 'Cancel membership' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm cancel' })).not.toBeInTheDocument();
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it('schedules the cancellation and shows the period end after confirming', async () => {
    const user = userEvent.setup();
    cancelMock.mockResolvedValue({
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2026-02-01T00:00:00Z',
    });
    render(<CancelSubscriptionPanel tier="pro" />);

    await user.click(screen.getByRole('button', { name: 'Cancel membership' }));
    await user.click(screen.getByRole('button', { name: 'Confirm cancel' }));

    const status = await screen.findByRole('status');
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(status).toHaveTextContent('Cancellation scheduled');
    expect(status).toHaveTextContent('February 1, 2026');
    expect(screen.queryByRole('button', { name: 'Confirm cancel' })).not.toBeInTheDocument();
  });

  it('shows an error alert and a way back when the API call fails', async () => {
    const user = userEvent.setup();
    cancelMock.mockRejectedValue(new Error('no_active_subscription'));
    render(<CancelSubscriptionPanel tier="pro" />);

    await user.click(screen.getByRole('button', { name: 'Cancel membership' }));
    await user.click(screen.getByRole('button', { name: 'Confirm cancel' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('no_active_subscription');

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('button', { name: 'Confirm cancel' })).toBeInTheDocument();
  });
});
