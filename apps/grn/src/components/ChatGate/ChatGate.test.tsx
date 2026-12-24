import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatGate } from './ChatGate';
import { chatGateState } from './chat-gate.mjs';

describe('chatGateState', () => {
  it('shows chat only with the chat entitlement', () => {
    expect(chatGateState({ tier: 'pro', entitlements: ['ai.assistant.chat'] })).toEqual({ showChat: true, showUpgradeCard: false });
    expect(chatGateState({ tier: 'free', entitlements: ['core.discovery'] }).showUpgradeCard).toBe(true);
  });
  it('fails closed on missing or malformed input', () => {
    expect(chatGateState().showChat).toBe(false);
    expect(chatGateState({ entitlements: 'ai.assistant.chat' as unknown as string[] }).showChat).toBe(false);
  });
});

describe('ChatGate', () => {
  it('renders the chat for Pro growers', () => {
    render(<ChatGate tier="pro" entitlements={['ai.assistant.chat']}><button>Open chat</button></ChatGate>);
    expect(screen.getByRole('button', { name: 'Open chat' })).toBeInTheDocument();
    expect(screen.queryByText(/Pro feature/)).not.toBeInTheDocument();
  });
  it('renders the upgrade card instead of the chat for free growers', async () => {
    const onUpgrade = vi.fn();
    render(<ChatGate tier="free" entitlements={['core.discovery']} onUpgrade={onUpgrade}><button>Open chat</button></ChatGate>);
    expect(screen.queryByRole('button', { name: 'Open chat' })).not.toBeInTheDocument();
    expect(screen.getByText(/Pro feature/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Upgrade to Pro' }));
    expect(onUpgrade).toHaveBeenCalled();
  });
});
