import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SubscriptionMetadata } from '../../types/user';
import { TrialBanner } from './TrialBanner';

function renderBanner(subscription?: SubscriptionMetadata | null) {
  return render(
    <MemoryRouter>
      <TrialBanner subscription={subscription} />
    </MemoryRouter>
  );
}

/** A moment in January 2027, in local time so the day shown never depends on the timezone. */
function january(day: number, hour = 12): string {
  return new Date(2027, 0, day, hour).toISOString();
}

function trialEnding(proExpiresAt: string): SubscriptionMetadata {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

describe('TrialBanner', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(january(5)) });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts down calmly while more than three days are left', () => {
    renderBanner(trialEnding(january(9)));

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('4 days left in your Pro trial. It ends on January 9, 2027.');
    expect(banner).not.toHaveClass('grn-today-notice--warning');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
      'href',
      '/settings#membership'
    );
  });

  it.each([
    [january(8), '3 days left in your Pro trial. It ends on January 8, 2027.'],
    [january(5, 18), '1 day left in your Pro trial. It ends on January 5, 2027.'],
  ])('warns in the last three days (%s)', (proExpiresAt, copy) => {
    renderBanner(trialEnding(proExpiresAt));

    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent(copy);
    expect(banner).toHaveClass('grn-today-notice--warning');
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toBeInTheDocument();
  });

  it('says so once the trial is over', () => {
    renderBanner(trialEnding(january(4)));

    expect(screen.getByRole('alert')).toHaveTextContent('Your Pro trial ended on January 4, 2027.');
  });

  it.each<[string, SubscriptionMetadata | null | undefined]>([
    ['on the free plan', { tier: 'free', subscriptionStatus: 'none', proExpiresAt: null }],
    [
      'on a paid plan that renews this week',
      { tier: 'pro', subscriptionStatus: 'active', proExpiresAt: january(7) },
    ],
    ['in a trial with no end date', { tier: 'pro', subscriptionStatus: 'trialing' }],
    ['whose profile did not load', undefined],
  ])('shows nothing to a grower %s', (_who, subscription) => {
    const { container } = renderBanner(subscription);

    expect(container).toBeEmptyDOMElement();
  });
});
