import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CheckoutSuccessPage } from './CheckoutSuccessPage';
import { getEntitlements, type EntitlementsResponse } from '../services/api';

vi.mock('../services/api', () => ({ getEntitlements: vi.fn() }));
const mockGet = vi.mocked(getEntitlements);

function snap(tier: string, entitlements: string[] = []): EntitlementsResponse {
  return {
    tier,
    entitlementsVersion: 'v1',
    entitlements,
    policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <CheckoutSuccessPage maxAttempts={3} retryDelayMs={10} />
    </MemoryRouter>
  );
}

describe('CheckoutSuccessPage', () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it('shows loading before the first check resolves, then success when already Pro', async () => {
    mockGet.mockResolvedValue(snap('pro', ['ai.copilot.weekly_grow_plan']));
    renderPage();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(await screen.findByText('Thank you for upgrading')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weekly grow plan' })).toHaveAttribute(
      'href',
      '/garden/plan/recommendations'
    );
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('shows finishing up while webhook is pending, then Pro', async () => {
    mockGet
      .mockResolvedValueOnce(snap('free'))
      .mockResolvedValue(snap('pro', ['ai.feed_insights.read']));
    renderPage();
    expect(await screen.findByText('Finishing up')).toBeInTheDocument();
    expect(await screen.findByText('Thank you for upgrading')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Feed insights' })).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('shows the support fallback when still free after retries', async () => {
    mockGet.mockResolvedValue(snap('free'));
    renderPage();
    expect(await screen.findByText('Your upgrade is still processing')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('shows an error when every check fails', async () => {
    mockGet.mockRejectedValue(new Error('boom'));
    renderPage();
    expect(await screen.findByText('We could not confirm your upgrade')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('keeps finishing up after a failed check and recovers when Pro lands', async () => {
    mockGet.mockRejectedValueOnce(new Error('blip')).mockResolvedValue(snap('supporter', []));
    renderPage();
    expect(await screen.findByText('Finishing up')).toBeInTheDocument();
    expect(await screen.findByText('Thank you for upgrading')).toBeInTheDocument();
    expect(screen.getByText('supporter')).toBeInTheDocument();
  });

  it('stops polling after unmount', async () => {
    mockGet.mockResolvedValue(snap('free'));
    const { unmount } = renderPage();
    expect(await screen.findByText('Finishing up')).toBeInTheDocument();
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('confirms the upgrade with an empty unlocked list', async () => {
    mockGet.mockResolvedValue(snap('pro', []));
    renderPage();
    expect(await screen.findByText('Thank you for upgrading')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText(/upgrade is confirmed/)).toBeInTheDocument();
  });
});
