import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BillingSuccessPage } from './BillingSuccessPage';
import { getEntitlements, type EntitlementsResponse } from '../services/api';

vi.mock('../services/api', () => ({
  getEntitlements: vi.fn(),
}));

vi.mock('../utils/logging', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    authEvent: vi.fn(),
  }),
}));

const mockGetEntitlements = vi.mocked(getEntitlements);

const FREE_SNAPSHOT: EntitlementsResponse = {
  tier: 'free',
  entitlementsVersion: 'v1',
  entitlements: ['core.discovery', 'reminders.deterministic.schedule'],
  policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
};

const PRO_SNAPSHOT: EntitlementsResponse = {
  tier: 'pro',
  entitlementsVersion: 'v1',
  entitlements: [
    'core.discovery',
    'reminders.deterministic.schedule',
    'ai.copilot.weekly_grow_plan',
    'ai.copilot.garden_review',
    'ai.feed_insights.read',
    'agent.tasks.automation',
    'pro.analytics.read',
  ],
  policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
};

function renderPage() {
  return render(
    <MemoryRouter>
      <BillingSuccessPage />
    </MemoryRouter>
  );
}

/**
 * testing-library's async queries (findBy*, waitFor) only auto-advance fake
 * timers when they detect Jest's global, so under vitest they would hang.
 * Every await below therefore goes through act(), which flushes the pending
 * promise and any scheduled poll timer deterministically.
 */
async function flush() {
  await act(async () => {});
}

async function advancePoll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
}

describe('BillingSuccessPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a loading state before the first check settles', async () => {
    mockGetEntitlements.mockReturnValue(new Promise(() => {}));
    renderPage();

    expect(screen.getByText('Checking your membership…')).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
    await flush();
  });

  it('confirms the upgrade immediately when entitlements are already Pro', async () => {
    mockGetEntitlements.mockResolvedValue(PRO_SNAPSHOT);
    renderPage();
    await flush();

    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(screen.getByText(/Pro membership is now active/)).toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'Weekly grow plan' })).toHaveAttribute(
      'href',
      '/garden/plan/recommendations'
    );
    expect(screen.getByRole('link', { name: 'Garden review' })).toHaveAttribute(
      'href',
      '/garden'
    );
    expect(screen.getByRole('link', { name: 'Feed insights' })).toHaveAttribute(
      'href',
      '/share/find'
    );
    expect(screen.getByRole('link', { name: 'Agent tasks' })).toHaveAttribute(
      'href',
      '/today/reminders'
    );
    expect(screen.getByRole('link', { name: 'Pro analytics' })).toHaveAttribute('href', '/');

    // No further polling once the paid tier is visible.
    await advancePoll();
    await advancePoll();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
  });

  it('shows finishing up while the webhook is pending, then confirms when Pro lands', async () => {
    mockGetEntitlements
      .mockResolvedValueOnce(FREE_SNAPSHOT)
      .mockResolvedValueOnce(FREE_SNAPSHOT)
      .mockResolvedValueOnce(PRO_SNAPSHOT);
    renderPage();
    await flush();

    // First check: still free, retries remain.
    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();
    expect(screen.getByText(/payment went through/)).toBeInTheDocument();

    // Second check: still free.
    await advancePoll();
    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();

    // Third check: the webhook landed and the tier is Pro.
    await advancePoll();
    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weekly grow plan' })).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(3);
  });

  it('falls back to a support message when still free after every retry', async () => {
    mockGetEntitlements.mockResolvedValue(FREE_SNAPSHOT);
    renderPage();
    await flush();

    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();

    // Advance through the remaining checks, ~2s apart.
    for (let check = 2; check <= 4; check += 1) {
      await advancePoll();
      expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();
    }
    await advancePoll();

    expect(
      screen.getByRole('heading', { name: "We're still confirming your upgrade" })
    ).toBeInTheDocument();
    expect(screen.getByText(/still shows the Free tier/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'allen@oliviasgarden.org' })).toHaveAttribute(
      'href',
      'mailto:allen@oliviasgarden.org'
    );
    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);

    // Exhausted: no further polling.
    await advancePoll();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
  });

  it('shows an explicit error state when every check fails', async () => {
    mockGetEntitlements.mockRejectedValue(new Error('network down'));
    renderPage();
    await flush();

    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();

    for (let check = 2; check <= 5; check += 1) {
      await advancePoll();
    }

    expect(
      screen.getByRole('heading', { name: "We couldn't confirm your upgrade" })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
  });

  it('recovers to the success state when a later check succeeds after errors', async () => {
    mockGetEntitlements
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(PRO_SNAPSHOT);
    renderPage();
    await flush();

    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();

    await advancePoll();
    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(2);
  });

  it('still confirms the upgrade when a paid tier has no known feature links', async () => {
    mockGetEntitlements.mockResolvedValue({
      ...PRO_SNAPSHOT,
      entitlements: ['core.discovery'],
    });
    renderPage();
    await flush();

    expect(screen.getByRole('heading', { name: "You're on Pro" })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Weekly grow plan' })).not.toBeInTheDocument();
    expect(screen.getByText(/Everything in your plan is ready to use/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'dashboard' })).toHaveAttribute('href', '/');
  });

  it('stops polling when the page unmounts mid-wait', async () => {
    mockGetEntitlements.mockResolvedValue(FREE_SNAPSHOT);
    const { unmount } = renderPage();
    await flush();

    expect(screen.getByRole('heading', { name: 'Finishing up' })).toBeInTheDocument();
    unmount();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
  });
});
