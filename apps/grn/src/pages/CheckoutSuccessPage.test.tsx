import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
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

async function advance(steps: number) {
  for (let i = 0; i < steps; i += 1) {
    await act(async () => vi.advanceTimersByTimeAsync(2000));
  }
}

async function renderPage() {
  const view = render(
    <MemoryRouter>
      <CheckoutSuccessPage maxAttempts={3} retryDelayMs={2000} />
    </MemoryRouter>
  );
  await act(async () => vi.advanceTimersByTimeAsync(0));
  return view;
}

describe('CheckoutSuccessPage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockGet.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('shows loading before the first check resolves', async () => {
    mockGet.mockReturnValue(new Promise(() => {}));
    await renderPage();
    expect(screen.getByText('Checking your upgrade…')).toBeInTheDocument();
  });

  it('confirms immediately when already Pro and links features', async () => {
    mockGet.mockResolvedValue(ents('pro', ['ai.copilot.weekly_grow_plan', 'pro.analytics.read']));
    await renderPage();
    expect(screen.getByText(/now on Pro/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weekly grow plan' })).toHaveAttribute('href', '/garden/plan/recommendations');
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('confirms a paid tier with no unlocked features (empty state)', async () => {
    mockGet.mockResolvedValue(ents('pro', []));
    await renderPage();
    expect(screen.getByText(/now on Pro/)).toBeInTheDocument();
    expect(screen.getByText('Your upgrade is active.')).toBeInTheDocument();
  });

  it('shows finishing up then Pro once the webhook lands', async () => {
    mockGet.mockResolvedValueOnce(ents('free')).mockResolvedValue(ents('pro', ['pro.analytics.read']));
    await renderPage();
    expect(screen.getByText('Finishing up…')).toBeInTheDocument();
    await advance(1);
    expect(screen.getByText(/now on Pro/)).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('falls back to support when still free after retries', async () => {
    mockGet.mockResolvedValue(ents('free'));
    await renderPage();
    await advance(3);
    expect(screen.getByText(/taking longer than expected/)).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('shows an error when every check fails', async () => {
    mockGet.mockRejectedValue(new Error('boom'));
    await renderPage();
    await advance(3);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(3);
  });
});
