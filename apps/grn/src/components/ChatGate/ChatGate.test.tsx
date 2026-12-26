import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatGate } from './ChatGate';
import { chatGateState } from './chat-gate.mjs';
import { createCheckoutSession, getEntitlements } from '../../services/api';

vi.mock('../../services/api', () => ({
  createCheckoutSession: vi.fn(),
  getEntitlements: vi.fn(),
}));

const mockCreateCheckoutSession = vi.mocked(createCheckoutSession);
const mockGetEntitlements = vi.mocked(getEntitlements);

function snapshot(tier: string, entitlements: string[]) {
  return {
    tier,
    entitlementsVersion: 'v1',
    entitlements,
    policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
  };
}

function renderGate() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ChatGate>
        <button type="button">Open garden guide</button>
      </ChatGate>
    </QueryClientProvider>
  );
}

const chatEntry = () => screen.queryByRole('button', { name: 'Open garden guide' });
const upgradeButton = () => screen.queryByRole('button', { name: 'Upgrade to Pro' });

describe('chatGateState', () => {
  it('shows the chat only with the chat entitlement', () => {
    expect(chatGateState(snapshot('pro', ['ai.assistant.chat']))).toEqual({
      showChat: true,
      showUpgradeCard: false,
    });
  });

  it.each([
    undefined,
    {},
    { tier: 'pro' },
    { tier: 'free', entitlements: ['core.discovery'] },
    { tier: 'supporter', entitlements: [] },
    { entitlements: 'ai.assistant.chat' as unknown as string[] },
  ])('shows the upgrade card for %j', (input) => {
    expect(chatGateState(input)).toEqual({ showChat: false, showUpgradeCard: true });
  });
});

describe('ChatGate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a Pro grower the chat', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('pro', ['ai.assistant.chat']));
    renderGate();

    expect(await screen.findByRole('button', { name: 'Open garden guide' })).toBeInTheDocument();
    expect(upgradeButton()).not.toBeInTheDocument();
  });

  it.each(['free', 'supporter'])('shows a %s grower the upgrade card instead', async (tier) => {
    mockGetEntitlements.mockResolvedValue(snapshot(tier, ['core.discovery']));
    renderGate();

    expect(await screen.findByText(/garden guide is a Pro feature/)).toBeInTheDocument();
    expect(chatEntry()).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows neither while the plan is loading', () => {
    mockGetEntitlements.mockReturnValue(new Promise(() => {}));
    renderGate();

    expect(screen.getByRole('status')).toHaveTextContent('Checking your plan');
    expect(chatEntry()).not.toBeInTheDocument();
    expect(upgradeButton()).not.toBeInTheDocument();
  });

  it('keeps the chat closed when the lookup fails, and lets the grower retry', async () => {
    mockGetEntitlements.mockRejectedValue(new Error('offline'));
    renderGate();

    expect(await screen.findByRole('alert')).toHaveTextContent("couldn't check your plan");
    expect(upgradeButton()).toBeInTheDocument();
    expect(chatEntry()).not.toBeInTheDocument();

    mockGetEntitlements.mockResolvedValue(snapshot('pro', ['ai.assistant.chat']));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Open garden guide' })).toBeInTheDocument();
  });

  it('starts checkout from the card and says so when it fails', async () => {
    mockGetEntitlements.mockResolvedValue(snapshot('free', []));
    mockCreateCheckoutSession.mockRejectedValue(new Error('nope'));
    renderGate();

    await userEvent.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));

    expect(mockCreateCheckoutSession).toHaveBeenCalledOnce();
    expect(await screen.findByRole('alert')).toHaveTextContent("couldn't open checkout");
  });
});
