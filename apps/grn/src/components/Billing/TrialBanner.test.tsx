import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TrialBanner } from './TrialBanner';
import type { SubscriptionMetadata } from '../../types/user';

const NOW = new Date('2026-07-14T12:00:00Z');

function daysFromNow(days: number): string {
  return new Date(NOW.getTime() + days * 86_400_000).toISOString();
}

function subscription(overrides: Partial<SubscriptionMetadata>): SubscriptionMetadata {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt: daysFromNow(10), ...overrides };
}

function renderBanner(sub: SubscriptionMetadata) {
  return render(
    <MemoryRouter>
      <TrialBanner subscription={sub} now={NOW} />
    </MemoryRouter>
  );
}

describe('TrialBanner', () => {
  it('shows the days-left copy and manage link when more than 3 days remain', () => {
    renderBanner(subscription({ proExpiresAt: daysFromNow(10) }));

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('10 days left in your Pro trial.');
    expect(banner).not.toHaveClass('grn-trial-banner--warning');
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
      'href',
      '/settings#membership'
    );
  });

  it('uses the warning treatment in the last 3 days', () => {
    renderBanner(subscription({ proExpiresAt: daysFromNow(3) }));

    const banner = screen.getByRole('alert');
    expect(banner).toHaveClass('grn-trial-banner--warning');
    expect(banner).toHaveTextContent('Your Pro trial ends soon — 3 days left.');
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toBeInTheDocument();
  });

  it('singularizes the copy for 1 day left', () => {
    renderBanner(subscription({ proExpiresAt: daysFromNow(1) }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Your Pro trial ends soon — 1 day left.'
    );
  });

  it('says the trial ended once the expiry has passed', () => {
    renderBanner(subscription({ proExpiresAt: daysFromNow(-1) }));

    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Your Pro trial has ended.');
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toBeInTheDocument();
  });

  it.each(['active', 'past_due', 'canceled', 'none'])(
    'renders nothing when the subscription is %s (not trialing)',
    (subscriptionStatus) => {
      const { container } = renderBanner(subscription({ subscriptionStatus }));

      expect(container).toBeEmptyDOMElement();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    }
  );

  it('renders nothing for a free-tier subscription', () => {
    const { container } = renderBanner(
      subscription({ tier: 'free', subscriptionStatus: 'none', proExpiresAt: null })
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when a trialing subscription has no parseable expiry', () => {
    for (const proExpiresAt of [null, 'not-a-date']) {
      const { container, unmount } = renderBanner(subscription({ proExpiresAt }));
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });
});
