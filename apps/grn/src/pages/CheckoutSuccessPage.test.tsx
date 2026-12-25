import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { CheckoutSuccessPage } from './CheckoutSuccessPage';
import { getEntitlements, type EntitlementsResponse } from '../services/api';

vi.mock('../services/api', () => ({
  getEntitlements: vi.fn(),
}));

const mockGetEntitlements = vi.mocked(getEntitlements);

const PRO_KEYS = [
  'ai.copilot.weekly_grow_plan',
  'ai.copilot.garden_review',
  'ai.feed_insights.read',
  'agent.tasks.automation',
  'pro.analytics.read',
];

function snapshot(tier: string, entitlements: string[] = []): EntitlementsResponse {
  return {
    tier,
    entitlementsVersion: 'v1',
    entitlements,
    policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
  };
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/billing/success']}>
        <CheckoutSuccessPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

// The page polls about every 2 seconds, so these tests use the real timers and
// allow enough time for the full retry schedule.
const LONG_TEST_TIMEOUT_MS = 20_000;

describe('CheckoutSuccessPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the upgrade and unlocked feature links when entitlements are already Pro', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('pro', PRO_KEYS));

    renderPage();

    expect(await screen.findByRole('heading', { name: "You're on the Pro plan" })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weekly grow plan' })).toHaveAttribute(
      'href',
      '/garden/plan/recommendations'
    );
    expect(screen.getByRole('link', { name: 'Garden review' })).toHaveAttribute('href', '/garden');
    expect(screen.getByRole('link', { name: 'Feed insights' })).toHaveAttribute(
      'href',
      '/garden/plan/recommendations'
    );
    expect(screen.getByRole('link', { name: 'Agent tasks' })).toHaveAttribute('href', '/settings/api-keys');
    expect(screen.getByRole('link', { name: 'Pro analytics' })).toHaveAttribute('href', '/');
    expect(screen.queryByText('Finishing up.', { exact: false })).not.toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
  });

  it('shows finishing up while the webhook is pending, then Pro once it lands', async () => {
    mockGetEntitlements
      .mockResolvedValueOnce(snapshot('free'))
      .mockResolvedValueOnce(snapshot('pro', PRO_KEYS));

    renderPage();

    expect(await screen.findByText(/Finishing up\./)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: "You're on the Pro plan" }, { timeout: 6000 })).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(2);
  }, LONG_TEST_TIMEOUT_MS);

  it('falls back to the support message when still free after all retries', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('free'));

    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'Your upgrade is still syncing' }, { timeout: 12000 })
    ).toBeInTheDocument();
    expect(screen.getByText(/Your payment went through/)).toBeInTheDocument();
    expect(screen.queryByText(/Finishing up\./)).not.toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
  }, LONG_TEST_TIMEOUT_MS);

  it('shows the loading state before the first check completes', () => {
    mockGetEntitlements.mockReturnValue(new Promise(() => {}));

    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('Checking your account…');
  });

  it('shows an explicit error with a retry that recovers the upgrade', async () => {
    mockGetEntitlements.mockRejectedValueOnce(new Error('network down')).mockRejectedValue(new Error('network down'));

    renderPage();

    expect(await screen.findByRole('heading', { name: "We couldn't check your upgrade" }, { timeout: 12000 })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');

    mockGetEntitlements.mockReset();
    mockGetEntitlements.mockResolvedValue(snapshot('pro', PRO_KEYS));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('heading', { name: "You're on the Pro plan" })).toBeInTheDocument();
  }, LONG_TEST_TIMEOUT_MS);

  it('keeps finishing up when a check fails but retries remain', async () => {
    mockGetEntitlements
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValueOnce(snapshot('pro', PRO_KEYS));

    renderPage();

    expect(await screen.findByText(/Finishing up\./)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: "You're on the Pro plan" }, { timeout: 6000 })).toBeInTheDocument();
  }, LONG_TEST_TIMEOUT_MS);

  it('confirms a paid upgrade with no feature links instead of a blank page', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('supporter', ['core.discovery']));

    renderPage();

    expect(await screen.findByRole('heading', { name: "You're on the Supporter plan" })).toBeInTheDocument();
    expect(screen.getByText('There are no extra features to show for this plan yet.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Weekly grow plan' })).not.toBeInTheDocument();
  });

  it('stops polling when the page unmounts', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('free'));

    const { unmount } = renderPage();

    await waitFor(() => expect(mockGetEntitlements).toHaveBeenCalledTimes(1));
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
  });
});
