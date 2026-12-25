import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CheckoutSuccessPage } from './CheckoutSuccessPage';
import { getEntitlements, type EntitlementsResponse } from '../services/api';

vi.mock('../services/api', () => ({ getEntitlements: vi.fn() }));
const mockGet = vi.mocked(getEntitlements);

function ents(tier: string, entitlements: string[] = []): EntitlementsResponse {
  return {
    tier,
    entitlementsVersion: '1',
    entitlements,
    policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <CheckoutSuccessPage maxAttempts={3} intervalMs={10} />
    </MemoryRouter>
  );
}

describe('CheckoutSuccessPage', () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it('shows loading before the first check resolves, then success when already Pro', async () => {
    mockGet.mockResolvedValue(ents('pro', ['ai.copilot.weekly_grow_plan']));
    renderPage();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(await screen.findByText(/on the pro plan/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weekly grow plan' })).toHaveAttribute(
      'href',
      '/garden/plan/recommendations'
    );
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('shows finishing up while the webhook is pending, then Pro', async () => {
    mockGet.mockResolvedValueOnce(ents('free')).mockResolvedValue(ents('pro', ['ai.feed_insights.read']));
    renderPage();
    expect(await screen.findByText(/finishing your upgrade/i)).toBeInTheDocument();
    expect(await screen.findByText(/on the pro plan/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Feed insights' })).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('falls back to a support message when still free after retries', async () => {
    mockGet.mockResolvedValue(ents('free'));
    renderPage();
    expect(await screen.findByText(/taking longer than expected/i)).toBeInTheDocument();
    expect(screen.getByText(/contact support/i)).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('shows an error when every check fails', async () => {
    mockGet.mockRejectedValue(new Error('network'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't check your plan/i);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('still confirms the upgrade when no features are listed', async () => {
    mockGet.mockResolvedValue(ents('pro', []));
    renderPage();
    expect(await screen.findByText(/on the pro plan/i)).toBeInTheDocument();
    expect(screen.getByText(/new features are ready/i)).toBeInTheDocument();
  });
});
