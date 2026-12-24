import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatGate } from './ChatGate';

const chat = <button type="button">Open chat</button>;

describe('ChatGate', () => {
  it('shows the chat entry point to a Pro grower', () => {
    render(<ChatGate tier="pro" entitlements={['ai.assistant.chat']}>{chat}</ChatGate>);
    expect(screen.getByRole('button', { name: 'Open chat' })).toBeInTheDocument();
    expect(screen.queryByText(/Pro feature/i)).not.toBeInTheDocument();
  });

  it.each([
    ['free', ['core.discovery']],
    ['supporter', ['core.discovery']],
  ])('shows the upgrade card instead of chat for a %s grower', async (tier, entitlements) => {
    const onUpgrade = vi.fn();
    render(<ChatGate tier={tier} entitlements={entitlements} onUpgrade={onUpgrade}>{chat}</ChatGate>);
    expect(screen.queryByRole('button', { name: 'Open chat' })).not.toBeInTheDocument();
    expect(screen.getByText(/Pro feature/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Upgrade to Pro' }));
    expect(onUpgrade).toHaveBeenCalled();
  });

  it('shows the upgrade card when entitlements are unknown', () => {
    render(<ChatGate>{chat}</ChatGate>);
    expect(screen.queryByRole('button', { name: 'Open chat' })).not.toBeInTheDocument();
    expect(screen.getByText(/Pro feature/i)).toBeInTheDocument();
  });
});
