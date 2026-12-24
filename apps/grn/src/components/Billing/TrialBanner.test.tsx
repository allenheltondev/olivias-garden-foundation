import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SubscriptionMetadata } from '../../types/user';
import { TrialBanner } from './TrialBanner';

const NOW = new Date('2026-01-15T12:00:00Z');

function renderBanner(subscription: SubscriptionMetadata | null | undefined) {
  return render(
    <MemoryRouter>
      <TrialBanner subscription={subscription} now={NOW} />
    </MemoryRouter>
  );
}

function trialing(proExpiresAt: string): SubscriptionMetadata {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

describe('TrialBanner', () => {
  it('shows the days left without the warning style when more than 3 days remain', () => {
    const { container } = renderBanner(trialing('2026-01-25T12:00:00Z'));

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('Your Pro trial ends in 10 days.');
    expect(banner.className).toBe('grn-trial-banner');
    expect(container.querySelector('.grn-trial-banner--warning')).toBeNull();
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
      'href',
      '/settings#membership'
    );
  });

  it('switches to the warning style and alert role in the last 3 days', () => {
    renderBanner(trialing('2026-01-18T12:00:00Z'));

    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Your Pro trial ends in 3 days.');
    expect(banner.className).toContain('grn-trial-banner--warning');
  });

  it('uses singular copy for 1 day left', () => {
    renderBanner(trialing('2026-01-15T18:00:00Z'));

    expect(screen.getByRole('alert')).toHaveTextContent('Your Pro trial ends in 1 day.');
  });

  it('renders nothing when the subscription is not trialing', () => {
    const { container } = renderBanner({
      tier: 'pro',
      subscriptionStatus: 'active',
      proExpiresAt: '2026-01-25T12:00:00Z',
    });

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders nothing for a free subscription', () => {
    const { container } = renderBanner({ tier: 'free', subscriptionStatus: 'none' });

    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when a trialing subscription has no usable expiry', () => {
    const { container } = renderBanner({ tier: 'pro', subscriptionStatus: 'trialing' });

    expect(container).toBeEmptyDOMElement();
  });

  it('keeps showing the banner with expired copy once the trial has passed', () => {
    renderBanner(trialing('2026-01-14T12:00:00Z'));

    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Your Pro trial has ended.');
    expect(banner.className).toContain('grn-trial-banner--warning');
  });
});
