import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BillingSuccessPage } from './BillingSuccessPage';
import { getEntitlements } from '../services/api';
import type { EntitlementsResponse } from '../services/api';

vi.mock('../services/api', () => ({
  getEntitlements: vi.fn(),
}));

const mockGetEntitlements = vi.mocked(getEntitlements);

function snapshot(tier: string, entitlements: string[] = []): EntitlementsResponse {
  return {
    tier,
    entitlementsVersion: 'v1',
    entitlements,
    policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
  };
}

const FREE_SNAPSHOT = snapshot('free', ['core.discovery']);
const PRO_SNAPSHOT = snapshot('pro', [
  'core.discovery',
  'ai.copilot.weekly_grow_plan',
  'ai.copilot.garden_review',
  'ai.feed_insights.read',
  'agent.tasks.automation',
  'pro.analytics.read',
]);

function renderPage() {
  return render(
    <MemoryRouter>
      <BillingSuccessPage />
    </MemoryRouter>
  );
}

/** Fires the next scheduled entitlement check and flushes its state updates. */
async function runNextCheck() {
  await act(async () => {
    await vi.advanceTimersToNextTimerAsync();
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

  it('shows the loading state before the first check completes', async () => {
    mockGetEntitlements.mockReturnValue(new Promise(() => undefined));
    renderPage();

    expect(screen.getByText('Loading…')).toBeInTheDocument();

    await runNextCheck();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });

  it('confirms the upgrade on the first check when entitlements are already Pro', async () => {
    mockGetEntitlements.mockResolvedValue(PRO_SNAPSHOT);
    renderPage();

    await runNextCheck();

    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: "You're on the Pro plan" })).toBeInTheDocument();

    const expectedLinks: Array<[string, string]> = [
      ['Weekly grow plan', '/garden/plan/recommendations'],
      ['Garden review', '/garden'],
      ['Feed insights', '/share/find'],
      ['Agent tasks', '/today/reminders'],
      ['Pro analytics', '/'],
    ];
    for (const [label, href] of expectedLinks) {
      expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href);
    }

    // Polling stopped once the tier was confirmed.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mockGetEntitlements).toHaveBeenCalledTimes(1);
  });

  it('shows finishing up while the webhook is pending, then confirms when Pro lands', async () => {
    mockGetEntitlements
      .mockResolvedValueOnce(FREE_SNAPSHOT)
      .mockResolvedValueOnce(FREE_SNAPSHOT)
      .mockResolvedValueOnce(PRO_SNAPSHOT);
    renderPage();

    await runNextCheck();
    expect(
      screen.getByRole('heading', { name: /finishing up your upgrade/i })
    ).toBeInTheDocument();

    await runNextCheck();
    expect(
      screen.getByRole('heading', { name: /finishing up your upgrade/i })
    ).toBeInTheDocument();

    await runNextCheck();
    expect(screen.getByRole('heading', { name: "You're on the Pro plan" })).toBeInTheDocument();
    expect(mockGetEntitlements).toHaveBeenCalledTimes(3);
  });

  it('falls back to the support message when the tier is still free after every retry', async () => {
    mockGetEntitlements.mockResolvedValue(FREE_SNAPSHOT);
    renderPage();

    for (let check = 0; check < 5; check += 1) {
      await runNextCheck();
    }

    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
    expect(
      screen.getByRole('heading', { name: /couldn't confirm your upgrade yet/i })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'allen@oliviasgarden.org' })).toHaveAttribute(
      'href',
      'mailto:allen@oliviasgarden.org'
    );

    // No further checks once the fallback is shown.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
  });

  it('shows the error state when every check fails without a snapshot', async () => {
    mockGetEntitlements.mockRejectedValue(new Error('network down'));
    renderPage();

    for (let check = 0; check < 5; check += 1) {
      await runNextCheck();
    }

    expect(mockGetEntitlements).toHaveBeenCalledTimes(5);
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('restarts the checks from the error state when retry is clicked', async () => {
    mockGetEntitlements.mockRejectedValue(new Error('network down'));
    renderPage();

    for (let check = 0; check < 5; check += 1) {
      await runNextCheck();
    }
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();

    mockGetEntitlements.mockResolvedValue(PRO_SNAPSHOT);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(screen.getByText('Loading…')).toBeInTheDocument();
    await runNextCheck();
    expect(screen.getByRole('heading', { name: "You're on the Pro plan" })).toBeInTheDocument();
  });

  it('still confirms the upgrade when a paid tier has no linkable features', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('pro', ['core.discovery']));
    renderPage();

    await runNextCheck();

    expect(screen.getByRole('heading', { name: "You're on the Pro plan" })).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.getByText(/every Pro feature/i)).toBeInTheDocument();
  });

  it('names the supporter tier as a paid plan', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('supporter', ['core.discovery']));
    renderPage();

    await runNextCheck();

    expect(
      screen.getByRole('heading', { name: "You're on the Supporter plan" })
    ).toBeInTheDocument();
  });
});
