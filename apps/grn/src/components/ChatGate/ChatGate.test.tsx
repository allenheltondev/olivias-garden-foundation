import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChatGate } from './ChatGate';
import { chatGateState } from './chat-gate.mjs';

const chat = <button type="button">Start chat</button>;

describe('chatGateState', () => {
  it('shows chat only with the entitlement', () => {
    expect(chatGateState({ tier: 'pro', entitlements: ['ai.assistant.chat'] })).toEqual({ showChat: true, showUpgradeCard: false });
    expect(chatGateState({ tier: 'free', entitlements: ['core.discovery'] }).showUpgradeCard).toBe(true);
    expect(chatGateState().showUpgradeCard).toBe(true);
    expect(chatGateState({ entitlements: 'ai.assistant.chat' as unknown as string[] }).showChat).toBe(false);
  });
});

describe('ChatGate', () => {
  it('shows the chat to Pro growers', () => {
    render(<ChatGate tier="pro" entitlements={['ai.assistant.chat']}>{chat}</ChatGate>);
    expect(screen.getByRole('button', { name: 'Start chat' })).toBeInTheDocument();
    expect(screen.queryByText(/Upgrade to Pro/)).not.toBeInTheDocument();
  });

  it.each(['free', 'supporter'])('shows the upgrade card to %s growers', (tier) => {
    render(<ChatGate tier={tier} entitlements={['core.discovery']}>{chat}</ChatGate>);
    expect(screen.getByText(/Upgrade to Pro/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start chat' })).not.toBeInTheDocument();
  });

  it('fails closed without entitlements', () => {
    render(<ChatGate>{chat}</ChatGate>);
    expect(screen.queryByRole('button', { name: 'Start chat' })).not.toBeInTheDocument();
  });
});
