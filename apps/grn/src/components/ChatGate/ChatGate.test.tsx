import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatGate } from './ChatGate';
import { CHAT_ENTITLEMENT_KEY, chatGateState } from './chat-gate.mjs';

vi.mock('../../services/api', () => ({
  createCheckoutSession: vi.fn().mockResolvedValue({ checkoutUrl: 'https://checkout.example.org/session', checkoutSessionId: 'cs-1' }),
}));

describe('chatGateState', () => {
  it('shows the chat when entitlements include ai.assistant.chat', () => {
    expect(chatGateState({ tier: 'pro', entitlements: ['core.discovery', CHAT_ENTITLEMENT_KEY] })).toEqual({
      showChat: true,
      showUpgradeCard: false,
      tier: 'pro',
    });
  });

  it('shows the upgrade card for a free grower', () => {
    expect(chatGateState({ tier: 'free', entitlements: ['core.discovery'] })).toEqual({
      showChat: false,
      showUpgradeCard: true,
      tier: 'free',
    });
  });

  it('shows the upgrade card for a supporter-tier grower without the key', () => {
    expect(chatGateState({ tier: 'supporter', entitlements: ['core.discovery'] })).toEqual({
      showChat: false,
      showUpgradeCard: true,
      tier: 'supporter',
    });
  });

  it('fails closed on missing input', () => {
    expect(chatGateState()).toEqual({ showChat: false, showUpgradeCard: true, tier: undefined });
    expect(chatGateState({})).toEqual({ showChat: false, showUpgradeCard: true, tier: undefined });
  });

  it('fails closed on malformed entitlements', () => {
    expect(chatGateState({ tier: 'pro', entitlements: 'not-an-array' as unknown as string[] })).toEqual({
      showChat: false,
      showUpgradeCard: true,
      tier: 'pro',
    });
    expect(chatGateState({ tier: 'pro', entitlements: null as unknown as string[] })).toEqual({
      showChat: false,
      showUpgradeCard: true,
      tier: 'pro',
    });
  });
});

describe('ChatGate', () => {
  it('renders the chat entry point for a pro grower', () => {
    render(
      <ChatGate tier="pro" entitlements={['core.discovery', CHAT_ENTITLEMENT_KEY]}>
        <button type="button">Open garden guide</button>
      </ChatGate>
    );

    expect(screen.getByRole('button', { name: 'Open garden guide' })).toBeInTheDocument();
    expect(screen.queryByTestId('chat-upgrade-card')).not.toBeInTheDocument();
  });

  it('renders the upgrade card instead of the chat for a free grower', () => {
    render(
      <ChatGate tier="free" entitlements={['core.discovery']}>
        <button type="button">Open garden guide</button>
      </ChatGate>
    );

    expect(screen.queryByRole('button', { name: 'Open garden guide' })).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-upgrade-card')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Pro feature/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeInTheDocument();
  });

  it('renders the upgrade card when entitlements are missing (fail closed)', () => {
    render(
      <ChatGate>
        <button type="button">Open garden guide</button>
      </ChatGate>
    );

    expect(screen.queryByRole('button', { name: 'Open garden guide' })).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-upgrade-card')).toBeInTheDocument();
  });

  it('starts the Pro upgrade checkout from the card', async () => {
    const { createCheckoutSession } = await import('../../services/api');
    render(<ChatGate tier="free" entitlements={['core.discovery']} />);

    await userEvent.click(screen.getByRole('button', { name: 'Upgrade to Pro' }));

    expect(createCheckoutSession).toHaveBeenCalledWith({
      successUrl: `${window.location.origin}/?upgrade=success`,
      cancelUrl: `${window.location.origin}/?upgrade=cancelled`,
    });
  });
});
