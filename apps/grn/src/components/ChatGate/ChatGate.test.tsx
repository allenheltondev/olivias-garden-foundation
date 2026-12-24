import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatGate } from './ChatGate';
import { chatGateState, CHAT_ENTITLEMENT_KEY } from './chat-gate.mjs';

// The upgrade button starts a Stripe checkout through the API; stub it so the
// component test never touches the network.
vi.mock('../../services/api', () => ({
  createCheckoutSession: vi.fn(async () => ({
    checkoutUrl: 'https://checkout.example.org/session',
    checkoutSessionId: 'cs_test_1',
  })),
}));

describe('chatGateState', () => {
  it('shows the chat when entitlements include ai.assistant.chat', () => {
    expect(chatGateState({ tier: 'pro', entitlements: ['core.discovery', CHAT_ENTITLEMENT_KEY] })).toEqual({
      showChat: true,
      showUpgradeCard: false,
      tier: 'pro',
    });
  });

  it('shows the upgrade card for free and supporter tiers without the key', () => {
    for (const tier of ['free', 'supporter']) {
      const state = chatGateState({ tier, entitlements: ['core.discovery'] });
      expect(state.showChat).toBe(false);
      expect(state.showUpgradeCard).toBe(true);
    }
  });

  it('fails closed on missing or malformed input', () => {
    for (const input of [
      undefined,
      {},
      { tier: 'pro' },
      { tier: 'pro', entitlements: undefined },
      { tier: 'pro', entitlements: null },
      { tier: 'pro', entitlements: 'ai.assistant.chat' },
      { tier: 'pro', entitlements: 42 },
      { tier: 'pro', entitlements: [] },
    ]) {
      const state = chatGateState(input as Parameters<typeof chatGateState>[0]);
      expect(state.showChat).toBe(false);
      expect(state.showUpgradeCard).toBe(true);
    }
  });
});

describe('ChatGate', () => {
  const chatEntry = <button type="button">Open the garden guide</button>;

  it('renders the chat entry point for a Pro grower', () => {
    render(
      <ChatGate tier="pro" entitlements={['core.discovery', CHAT_ENTITLEMENT_KEY]}>
        {chatEntry}
      </ChatGate>
    );
    expect(screen.getByRole('button', { name: 'Open the garden guide' })).toBeInTheDocument();
    expect(screen.queryByTestId('chat-upgrade-card')).not.toBeInTheDocument();
  });

  it('renders the upgrade card instead of the chat for a free grower', () => {
    render(
      <ChatGate tier="free" entitlements={['core.discovery']}>
        {chatEntry}
      </ChatGate>
    );
    expect(screen.queryByRole('button', { name: 'Open the garden guide' })).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-upgrade-card')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ask the garden guide' })).toBeInTheDocument();
    expect(screen.getByText(/Pro feature/i)).toBeInTheDocument();
    expect(screen.getByText(/upgrade\.pro/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeInTheDocument();
  });

  it('renders the upgrade card for a supporter grower', () => {
    render(
      <ChatGate tier="supporter" entitlements={['core.discovery']}>
        {chatEntry}
      </ChatGate>
    );
    expect(screen.getByTestId('chat-upgrade-card')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open the garden guide' })).not.toBeInTheDocument();
  });

  it('fails closed when entitlements are missing or malformed', () => {
    for (const props of [
      {},
      { tier: 'pro' },
      { tier: 'pro', entitlements: undefined },
      { tier: 'pro', entitlements: null as unknown as string[] },
      { tier: 'pro', entitlements: 'ai.assistant.chat' as unknown as string[] },
    ]) {
      const { unmount } = render(<ChatGate {...props}>{chatEntry}</ChatGate>);
      expect(screen.getByTestId('chat-upgrade-card')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open the garden guide' })).not.toBeInTheDocument();
      unmount();
    }
  });

  it('starts the Pro upgrade checkout from the card', async () => {
    const user = userEvent.setup();
    const { createCheckoutSession } = await import('../../services/api');
    render(
      <ChatGate tier="free" entitlements={['core.discovery']}>
        {chatEntry}
      </ChatGate>
    );
    await user.click(screen.getByRole('button', { name: 'Upgrade to Pro' }));
    expect(createCheckoutSession).toHaveBeenCalledWith({
      successUrl: `${window.location.origin}/?upgrade=success`,
      cancelUrl: `${window.location.origin}/?upgrade=cancelled`,
    });
  });
});
