import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatGate } from './ChatGate';
import { chatGateState } from './chat-gate.mjs';

describe('chatGateState', () => {
  it('shows the chat when entitlements include ai.assistant.chat', () => {
    expect(chatGateState({ tier: 'pro', entitlements: ['core.discovery', 'ai.assistant.chat'] })).toEqual({
      showChat: true,
      showUpgradeCard: false
    });
  });

  it('shows the upgrade card for free and supporter tiers without the key', () => {
    for (const tier of ['free', 'supporter']) {
      expect(chatGateState({ tier, entitlements: ['core.discovery'] })).toEqual({
        showChat: false,
        showUpgradeCard: true
      });
    }
  });

  it('fails closed on missing or malformed input', () => {
    for (const input of [
      undefined,
      {},
      { tier: 'pro' },
      { entitlements: undefined },
      { entitlements: 'ai.assistant.chat' },
      { entitlements: null },
      { tier: 'pro', entitlements: [] }
    ]) {
      expect(chatGateState(input as never)).toEqual({ showChat: false, showUpgradeCard: true });
    }
  });
});

describe('ChatGate', () => {
  it('renders the chat entry point for a pro grower with the entitlement', () => {
    render(
      <ChatGate tier="pro" entitlements={['core.discovery', 'ai.assistant.chat']}>
        <button type="button">Open garden guide chat</button>
      </ChatGate>
    );
    expect(screen.getByRole('button', { name: 'Open garden guide chat' })).toBeInTheDocument();
    expect(screen.queryByTestId('chat-upgrade-card')).not.toBeInTheDocument();
  });

  it('renders the upgrade card instead of the chat for a free grower', () => {
    render(
      <ChatGate tier="free" entitlements={['core.discovery']}>
        <button type="button">Open garden guide chat</button>
      </ChatGate>
    );
    expect(screen.queryByRole('button', { name: 'Open garden guide chat' })).not.toBeInTheDocument();
    const card = screen.getByTestId('chat-upgrade-card');
    expect(card).toBeInTheDocument();
    expect(card).toHaveTextContent(/Pro/);
    expect(card).toHaveTextContent(/upgrade\.pro/);
  });

  it('renders the upgrade card for a supporter grower without the entitlement', () => {
    render(
      <ChatGate tier="supporter" entitlements={['core.discovery']}>
        <button type="button">Open garden guide chat</button>
      </ChatGate>
    );
    expect(screen.getByTestId('chat-upgrade-card')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open garden guide chat' })).not.toBeInTheDocument();
  });

  it('fails closed, showing the upgrade card, when entitlements are missing or malformed', () => {
    for (const props of [
      {},
      { tier: 'pro' },
      { entitlements: undefined },
      { tier: 'pro', entitlements: 'ai.assistant.chat' as unknown as string[] }
    ]) {
      const { unmount } = render(
        <ChatGate {...props}>
          <button type="button">Open garden guide chat</button>
        </ChatGate>
      );
      expect(screen.getByTestId('chat-upgrade-card')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open garden guide chat' })).not.toBeInTheDocument();
      unmount();
    }
  });

  it('calls onUpgrade when the grower taps the upgrade button', async () => {
    const onUpgrade = vi.fn();
    render(<ChatGate tier="free" entitlements={['core.discovery']} onUpgrade={onUpgrade} />);
    await userEvent.click(screen.getByRole('button', { name: 'Upgrade to Pro' }));
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });
});
