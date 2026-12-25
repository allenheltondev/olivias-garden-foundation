import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { CheckoutSuccessPage } from './CheckoutSuccessPage';
import { getEntitlements, type EntitlementsResponse } from '../services/api';
import { CHECKOUT_SUCCESS_MAX_ATTEMPTS, CHECKOUT_SUCCESS_POLL_INTERVAL_MS } from '../billing/checkoutSuccess';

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
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <CheckoutSuccessPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { ...view, queryClient };
}

/** Lets the pending entitlement call settle and moves the poll timer forward. */
async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('CheckoutSuccessPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a loading state until the first entitlement check finishes', () => {
    mockGetEntitlements.mockReturnValue(new Promise(() => undefined));

    renderPage();

    expect(screen.getByRole('heading', { name: 'Checking your upgrade' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Checking your account…');
  });

  it('confirms straight away when the grower is already on Pro', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('pro', PRO_KEYS));

    const { queryClient } = renderPage();
    await advance();

    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Finishing up')).not.toBeInTheDocument();
    expect(queryClient.getQueryData(['meEntitlements'])).toEqual(snapshot('pro', PRO_KEYS));
  });

  it('links each unlocked Pro feature to its page', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('pro', PRO_KEYS));

    renderPage();
    await advance();

    expect(screen.getByRole('link', { name: 'Weekly grow plan' })).toHaveAttribute(
      'href',
      '/garden/plan/recommendations'
    );
    expect(screen.getByRole('link', { name: 'Garden review' })).toHaveAttribute('href', '/garden');
    expect(screen.getByRole('link', { name: 'Feed insights' })).toHaveAttribute(
      'href',
      '/share/find'
    );
    expect(screen.getByRole('link', { name: 'Agent tasks' })).toHaveAttribute('href', '/settings');
    expect(screen.getByRole('link', { name: 'Pro analytics' })).toHaveAttribute(
      'href',
      '/settings'
    );
  });

  it('still confirms a paid tier with an empty unlocked list', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('pro', []));

    renderPage();
    await advance();

    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(
      screen.getByText('Nothing new to show yet. Your plan is active and ready to use.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('says it is finishing up while the webhook is pending, then confirms Pro', async () => {
    mockGetEntitlements
      .mockResolvedValueOnce(snapshot('free'))
      .mockResolvedValueOnce(snapshot('pro', PRO_KEYS));

    renderPage();
    await advance();

    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);

    await advance(CHECKOUT_SUCCESS_POLL_INTERVAL_MS);

    expect(mockGetEntitlements).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();

    await advance(CHECKOUT_SUCCESS_POLL_INTERVAL_MS * 10);
    expect(mockGetEntitlements).toHaveBeenCalledTimes(2);
  });

  it('falls back to a support message after the last free check', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('free'));

    renderPage();
    await advance();
    for (let check = 2; check <= CHECKOUT_SUCCESS_MAX_ATTEMPTS; check += 1) {
      expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();
      await advance(CHECKOUT_SUCCESS_POLL_INTERVAL_MS);
    }

    expect(mockGetEntitlements).toHaveBeenCalledTimes(CHECKOUT_SUCCESS_MAX_ATTEMPTS);
    expect(
      screen.getByRole('heading', { name: 'Your upgrade is taking longer than expected' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();

    await advance(CHECKOUT_SUCCESS_POLL_INTERVAL_MS * 10);
    expect(mockGetEntitlements).toHaveBeenCalledTimes(CHECKOUT_SUCCESS_MAX_ATTEMPTS);
  });

  it('restarts the checks from the support fallback', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('free'));

    renderPage();
    for (let check = 1; check <= CHECKOUT_SUCCESS_MAX_ATTEMPTS; check += 1) {
      await advance(check === 1 ? 0 : CHECKOUT_SUCCESS_POLL_INTERVAL_MS);
    }
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();

    mockGetEntitlements.mockResolvedValue(snapshot('pro', PRO_KEYS));
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await advance();

    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(CHECKOUT_SUCCESS_MAX_ATTEMPTS + 1);
  });

  it('keeps polling through failed checks and recovers when one succeeds', async () => {
    mockGetEntitlements
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(snapshot('pro', PRO_KEYS));

    renderPage();
    await advance();

    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await advance(CHECKOUT_SUCCESS_POLL_INTERVAL_MS);
    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
  });

  it('shows an error state with retry when every check fails', async () => {
    mockGetEntitlements.mockRejectedValue(new Error('network down'));

    renderPage();
    await advance();
    for (let check = 2; check <= CHECKOUT_SUCCESS_MAX_ATTEMPTS; check += 1) {
      await advance(CHECKOUT_SUCCESS_POLL_INTERVAL_MS);
    }

    expect(mockGetEntitlements).toHaveBeenCalledTimes(CHECKOUT_SUCCESS_MAX_ATTEMPTS);
    expect(screen.getByRole('heading', { name: "We couldn't confirm your upgrade" })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      "We couldn't reach your account just now. Try again in a moment."
    );
    expect(
      screen.queryByRole('heading', { name: 'Your upgrade is taking longer than expected' })
    ).not.toBeInTheDocument();

    mockGetEntitlements.mockResolvedValue(snapshot('supporter', []));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await advance();

    expect(screen.getByRole('heading', { name: "You're on Supporter" })).toBeInTheDocument();
  });

  it('stops polling when the page unmounts', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('free'));

    const { unmount } = renderPage();
    await advance();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);

    unmount();
    await advance(CHECKOUT_SUCCESS_POLL_INTERVAL_MS * 10);

    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
  });
});
