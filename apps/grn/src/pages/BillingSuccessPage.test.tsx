import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BillingSuccessPage } from './BillingSuccessPage';
import { getEntitlements, type EntitlementsResponse } from '../services/api';

vi.mock('../services/api', () => ({
  getEntitlements: vi.fn(),
}));

const mockGetEntitlements = vi.mocked(getEntitlements);

// Short poll interval so tests run in real time without fake timers.
const TEST_POLL_INTERVAL_MS = 10;

function entitlementsResponse(tier: string, entitlements: string[] = []): EntitlementsResponse {
  return {
    tier,
    entitlementsVersion: 'v1',
    entitlements,
    policy: {
      aiIsProOnly: true,
      freeRemindersDeterministicOnly: true,
    },
  };
}

const PRO_ENTITLEMENTS = [
  'core.discovery',
  'core.listings.write',
  'core.requests.write',
  'core.claims.write',
  'core.derived_feed.read',
  'reminders.deterministic.schedule',
  'reminders.deterministic.manage',
  'ai.copilot.weekly_grow_plan',
  'ai.copilot.garden_review',
  'ai.feed_insights.read',
  'agent.tasks.automation',
  'pro.analytics.read',
];

const FREE_ENTITLEMENTS = [
  'core.discovery',
  'core.listings.write',
  'core.requests.write',
  'core.claims.write',
  'core.derived_feed.read',
  'reminders.deterministic.schedule',
  'reminders.deterministic.manage',
];

function renderPage() {
  return render(
    <MemoryRouter>
      <BillingSuccessPage pollIntervalMs={TEST_POLL_INTERVAL_MS} />
    </MemoryRouter>
  );
}

describe('BillingSuccessPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a loading state before the first check completes', () => {
    mockGetEntitlements.mockReturnValue(new Promise(() => undefined));
    renderPage();

    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });

  it('confirms the upgrade immediately when entitlements are already Pro', async () => {
    mockGetEntitlements.mockResolvedValue(entitlementsResponse('pro', PRO_ENTITLEMENTS));
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Welcome to Pro' })).toBeInTheDocument();
    expect(screen.getByText(/Your upgrade is confirmed/)).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
  });

  it('confirms the upgrade when entitlements are already Supporter', async () => {
    mockGetEntitlements.mockResolvedValue(entitlementsResponse('supporter', PRO_ENTITLEMENTS));
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'Welcome to Supporter' })
    ).toBeInTheDocument();
  });

  it('shows unlocked feature links on a paid tier', async () => {
    mockGetEntitlements.mockResolvedValue(entitlementsResponse('pro', PRO_ENTITLEMENTS));
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Welcome to Pro' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weekly grow plan' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Garden review' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Feed insights' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Agent tasks' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pro analytics' })).toBeInTheDocument();
  });

  it('still confirms the upgrade when a paid tier has no known feature links', async () => {
    mockGetEntitlements.mockResolvedValue(entitlementsResponse('pro', ['core.discovery']));
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Welcome to Pro' })).toBeInTheDocument();
    expect(
      screen.getByText(/Your new features will appear here shortly/)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to your dashboard' })).toBeInTheDocument();
  });

  it('shows finishing-up while the webhook is pending, then confirms when Pro lands', async () => {
    mockGetEntitlements
      .mockResolvedValueOnce(entitlementsResponse('free', FREE_ENTITLEMENTS))
      .mockResolvedValueOnce(entitlementsResponse('pro', PRO_ENTITLEMENTS));

    renderPage();

    // First check: still free, so finishing-up is shown.
    expect(await screen.findByText(/Finishing up/)).toBeInTheDocument();

    // The second check (after the poll interval) returns Pro.
    expect(
      await screen.findByRole('heading', { name: 'Welcome to Pro' }, { timeout: 3000 })
    ).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(2);
  });

  it('falls back to a support message when still free after all retries', async () => {
    mockGetEntitlements.mockResolvedValue(entitlementsResponse('free', FREE_ENTITLEMENTS));
    renderPage();

    // First check: finishing-up.
    expect(await screen.findByText(/Finishing up/)).toBeInTheDocument();

    // After all 5 checks (each ~10ms apart), the support fallback appears.
    expect(
      await screen.findByRole(
        'heading',
        { name: "We're still processing your upgrade" },
        { timeout: 3000 }
      )
    ).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
  });

  it('shows an error state when checks fail and retries are exhausted', async () => {
    mockGetEntitlements.mockRejectedValue(new Error('Network error'));
    renderPage();

    // First check fails: still finishing (retries remain).
    expect(await screen.findByText(/Finishing up/)).toBeInTheDocument();

    // After all 5 checks fail, the error state appears.
    expect(
      await screen.findByRole(
        'heading',
        { name: "We couldn't confirm your upgrade" },
        { timeout: 3000 }
      )
    ).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
  });

  it('keeps finishing after a transient error, then confirms when a later check succeeds', async () => {
    mockGetEntitlements
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(entitlementsResponse('pro', PRO_ENTITLEMENTS));
    renderPage();

    // First check fails: finishing.
    expect(await screen.findByText(/Finishing up/)).toBeInTheDocument();

    // Second check succeeds with Pro.
    expect(
      await screen.findByRole('heading', { name: 'Welcome to Pro' }, { timeout: 3000 })
    ).toBeInTheDocument();
  });

  it('stops polling once the upgrade is confirmed', async () => {
    mockGetEntitlements
      .mockResolvedValueOnce(entitlementsResponse('free', FREE_ENTITLEMENTS))
      .mockResolvedValueOnce(entitlementsResponse('pro', PRO_ENTITLEMENTS));
    renderPage();

    expect(await screen.findByText(/Finishing up/)).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { name: 'Welcome to Pro' }, { timeout: 3000 })
    ).toBeInTheDocument();

    // Wait a bit longer than a poll interval; no further checks should fire.
    await new Promise((resolve) => setTimeout(resolve, TEST_POLL_INTERVAL_MS * 3));
    expect(mockGetEntitlements).toHaveBeenCalledTimes(2);
  });
});
