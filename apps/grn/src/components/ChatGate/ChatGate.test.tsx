import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getEntitlements, type EntitlementsResponse } from '../../services/api';
import { ChatGate } from './ChatGate';

vi.mock('../../services/api', () => ({
  getEntitlements: vi.fn(),
  createCheckoutSession: vi.fn(),
}));

const mockGetEntitlements = vi.mocked(getEntitlements);

function snapshot(tier: string, entitlements: string[]): EntitlementsResponse {
  return {
    tier,
    entitlementsVersion: 'v1',
    entitlements,
    policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
  };
}

function renderGate() {
  const client = new QueryClient();
  // The component asks for one retry; do it at once.
  client.setDefaultOptions({ queries: { retryDelay: 0 } });
  render(
    <QueryClientProvider client={client}>
      <ChatGate>
        <button type="button">Open garden guide</button>
      </ChatGate>
    </QueryClientProvider>
  );
}

const entryPoint = () => screen.queryByRole('button', { name: 'Open garden guide' });
const upgradeHeading = () => screen.queryByRole('heading', { name: /part of pro/i });

describe('ChatGate', () => {
  beforeEach(() => {
    mockGetEntitlements.mockReset();
  });

  it('shows the chat entry point to a Pro grower', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('pro', ['ai.assistant.chat']));
    renderGate();

    expect(await screen.findByRole('button', { name: 'Open garden guide' })).toBeInTheDocument();
    expect(upgradeHeading()).not.toBeInTheDocument();
  });

  it.each(['free', 'supporter'])('shows the upgrade card instead to a %s grower', async (tier) => {
    mockGetEntitlements.mockResolvedValue(snapshot(tier, ['core.discovery']));
    renderGate();

    expect(await screen.findByRole('heading', { name: /part of pro/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeInTheDocument();
    expect(entryPoint()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('shows neither while the plan is being checked', () => {
    mockGetEntitlements.mockReturnValue(new Promise(() => {}));
    renderGate();

    expect(screen.getByRole('status')).toHaveTextContent('Checking your plan');
    expect(entryPoint()).not.toBeInTheDocument();
    expect(upgradeHeading()).not.toBeInTheDocument();
  });

  it('keeps the chat closed when the lookup fails, and can try again', async () => {
    mockGetEntitlements.mockRejectedValue(new Error('offline'));
    renderGate();

    expect(await screen.findByRole('heading', { name: /part of pro/i })).toBeInTheDocument();
    expect(entryPoint()).not.toBeInTheDocument();

    mockGetEntitlements.mockResolvedValue(snapshot('pro', ['ai.assistant.chat']));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Open garden guide' })).toBeInTheDocument();
  });
});
