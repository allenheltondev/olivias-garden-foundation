import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatGate } from './ChatGate';
import { chatGateState } from './chat-gate.mjs';

const createCheckoutSession = vi.hoisted(() => vi.fn());

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return { ...actual, createCheckoutSession };
});

const chat = <button type="button">Open the garden guide</button>;
const chatButton = () => screen.queryByRole('button', { name: /open the garden guide/i });
const upgradeHeading = () => screen.queryByRole('heading', { name: /pro feature/i });

describe('chatGateState', () => {
  it('shows chat only when the entitlements name it', () => {
    expect(chatGateState({ tier: 'pro', entitlements: ['ai.assistant.chat'] })).toEqual({
      showChat: true,
      showUpgradeCard: false,
    });
    expect(chatGateState({ tier: 'pro', entitlements: [] }).showChat).toBe(false);
  });

  it('fails closed on missing or malformed input', () => {
    const locked = { showChat: false, showUpgradeCard: true };
    expect(chatGateState()).toEqual(locked);
    expect(chatGateState({ tier: 'pro' })).toEqual(locked);
    expect(chatGateState({ entitlements: 'ai.assistant.chat' as unknown as string[] })).toEqual(locked);
  });
});

describe('ChatGate', () => {
  beforeEach(() => {
    createCheckoutSession.mockReset();
  });

  it('shows the chat entry point to a Pro grower', () => {
    render(
      <ChatGate tier="pro" entitlements={['ai.assistant.chat']}>
        {chat}
      </ChatGate>
    );
    expect(chatButton()).toBeInTheDocument();
    expect(upgradeHeading()).not.toBeInTheDocument();
  });

  it.each(['free', 'supporter'])('shows a %s grower the upgrade card instead', (tier) => {
    render(
      <ChatGate tier={tier} entitlements={['core.discovery']}>
        {chat}
      </ChatGate>
    );
    expect(upgradeHeading()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeInTheDocument();
    expect(chatButton()).not.toBeInTheDocument();
  });

  it('shows the upgrade card when there are no entitlements', () => {
    render(<ChatGate>{chat}</ChatGate>);
    expect(upgradeHeading()).toBeInTheDocument();
    expect(chatButton()).not.toBeInTheDocument();
  });

  it('shows neither while entitlements are loading', () => {
    render(<ChatGate isLoading>{chat}</ChatGate>);
    expect(screen.getByRole('status')).toHaveTextContent(/checking your plan/i);
    expect(upgradeHeading()).not.toBeInTheDocument();
    expect(chatButton()).not.toBeInTheDocument();
  });

  it('says so when checkout cannot be opened', async () => {
    createCheckoutSession.mockRejectedValue(new Error('offline'));
    render(<ChatGate tier="free">{chat}</ChatGate>);
    await userEvent.click(screen.getByRole('button', { name: /upgrade to pro/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/checkout could not be opened/i);
    expect(createCheckoutSession).toHaveBeenCalledTimes(1);
  });
});
