import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CheckoutSuccessPage } from './CheckoutSuccessPage';
import { getEntitlements, type EntitlementsResponse } from '../services/api';
import { CHECKOUT_POLL_INTERVAL_MS, CHECKOUT_SUPPORT_EMAIL } from '../billing/checkoutSuccess';

vi.mock('../services/api', () => ({
  getEntitlements: vi.fn(),
}));

const mockGetEntitlements = vi.mocked(getEntitlements);

const FREE_KEYS = ['core.discovery', 'reminders.deterministic.schedule'];
const PRO_KEYS = [
  'ai.copilot.weekly_grow_plan',
  'ai.copilot.garden_review',
  'ai.feed_insights.read',
  'agent.tasks.automation',
  'pro.analytics.read',
];

function entitlementsFor(tier: string, keys: string[]): EntitlementsResponse {
  return {
    tier,
    entitlementsVersion: 'v1',
    entitlements: keys,
    policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
  };
}

const FREE = entitlementsFor('free', FREE_KEYS);
const PRO = entitlementsFor('pro', [...FREE_KEYS, ...PRO_KEYS]);

function renderPage() {
  return render(
    <MemoryRouter>
      <CheckoutSuccessPage />
    </MemoryRouter>
  );
}

/** Lets pending promises resolve and moves fake time forward by `ms`. */
async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('CheckoutSuccessPage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows loading until the first entitlement check finishes', async () => {
    mockGetEntitlements.mockReturnValue(new Promise(() => {}));
    renderPage();

    expect(screen.getByRole('heading', { name: 'Confirming your upgrade' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading your account');
    expect(screen.queryByRole('heading', { name: /you're on/i })).not.toBeInTheDocument();
  });

  it('confirms the upgrade and links to unlocked features when entitlements are already Pro', async () => {
    mockGetEntitlements.mockResolvedValue(PRO);
    renderPage();
    await advance();

    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weekly grow plan' })).toHaveAttribute(
      'href',
      '/garden/plan/recommendations'
    );
    expect(screen.getByRole('link', { name: 'Garden review' })).toHaveAttribute('href', '/garden');
    expect(screen.getByRole('link', { name: 'Feed insights' })).toHaveAttribute(
      'href',
      '/share/find'
    );
    expect(screen.getByRole('link', { name: 'Agent tasks' })).toHaveAttribute(
      'href',
      '/settings/api-keys'
    );
    expect(screen.getByRole('link', { name: 'Pro analytics' })).toHaveAttribute(
      'href',
      '/settings/api-keys/reference'
    );
    expect(screen.queryByText('Finishing up')).not.toBeInTheDocument();

    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
    await advance(CHECKOUT_POLL_INTERVAL_MS * 5);
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
  });

  it('shows finishing while the webhook is pending, then confirms Pro once it lands', async () => {
    mockGetEntitlements.mockResolvedValueOnce(FREE).mockResolvedValueOnce(PRO);
    renderPage();
    await advance();

    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /you're on/i })).not.toBeInTheDocument();

    await advance(CHECKOUT_POLL_INTERVAL_MS);

    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Garden review' })).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(2);
  });

  it('falls back to the support message after five checks still show free', async () => {
    mockGetEntitlements.mockResolvedValue(FREE);
    renderPage();
    await advance();
    await advance(CHECKOUT_POLL_INTERVAL_MS * 4);

    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
    expect(
      screen.getByRole('heading', { name: 'Your upgrade is taking longer than expected' })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: CHECKOUT_SUPPORT_EMAIL })).toHaveAttribute(
      'href',
      expect.stringMatching(new RegExp(`^mailto:${CHECKOUT_SUPPORT_EMAIL}`))
    );
    expect(screen.queryByRole('link', { name: 'Weekly grow plan' })).not.toBeInTheDocument();

    // Polling stops once the fallback is shown.
    await advance(CHECKOUT_POLL_INTERVAL_MS * 10);
    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
  });

  it('lets the grower check again from the support fallback', async () => {
    mockGetEntitlements.mockResolvedValue(FREE);
    renderPage();
    await advance();
    await advance(CHECKOUT_POLL_INTERVAL_MS * 4);
    expect(
      screen.getByRole('heading', { name: 'Your upgrade is taking longer than expected' })
    ).toBeInTheDocument();

    mockGetEntitlements.mockResolvedValue(PRO);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await advance();

    expect(mockGetEntitlements).toHaveBeenCalledTimes(6);
    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
  });

  it('shows the error state when every check fails, and recovers on try again', async () => {
    mockGetEntitlements.mockRejectedValue(new Error('network down'));
    renderPage();
    await advance();

    // Still retrying while attempts remain.
    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();

    await advance(CHECKOUT_POLL_INTERVAL_MS * 4);

    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
    expect(
      screen.getByRole('heading', { name: "We couldn't confirm your upgrade" })
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent("We couldn't load your account details.");

    mockGetEntitlements.mockResolvedValue(PRO);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await advance();

    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
  });

  it('keeps retrying after a failed check and confirms Pro when a later check succeeds', async () => {
    mockGetEntitlements.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(PRO);
    renderPage();
    await advance();

    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();

    await advance(CHECKOUT_POLL_INTERVAL_MS);

    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('confirms a paid tier with no unlocked features without crashing', async () => {
    mockGetEntitlements.mockResolvedValue(entitlementsFor('pro', []));
    renderPage();
    await advance();

    const confirmation = screen.getByRole('heading', { name: "You're on Pro" }).closest('section')!;
    expect(
      within(confirmation).getByText('There are no new features to show yet.')
    ).toBeInTheDocument();
    expect(within(confirmation).getByRole('link', { name: 'Back to today' })).toHaveAttribute(
      'href',
      '/'
    );
  });

  it('stops checking when the page unmounts', async () => {
    mockGetEntitlements.mockResolvedValue(FREE);
    const { unmount } = renderPage();
    await advance();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);

    unmount();
    await advance(CHECKOUT_POLL_INTERVAL_MS * 10);

    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
  });
});
