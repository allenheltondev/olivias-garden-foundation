import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TrialBanner } from './TrialBanner';
import type { TrialBannerSubscription } from '../../billing/trialStatus';

const NOW = new Date('2026-07-14T12:00:00Z');

function daysFromNow(days: number): string {
  return new Date(NOW.getTime() + days * 86_400_000).toISOString();
}

function trialing(proExpiresAt?: string | null): TrialBannerSubscription {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

function renderBanner(subscription: TrialBannerSubscription | null | undefined) {
  return render(
    <MemoryRouter>
      <TrialBanner subscription={subscription} now={NOW} />
    </MemoryRouter>
  );
}

describe('TrialBanner', () => {
  it('shows the days left without a warning when more than 3 days remain', () => {
    renderBanner(trialing(daysFromNow(10)));

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('Your Pro trial ends in 10 days.');
    expect(banner.className).not.toContain('grn-trial-banner--warning');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const link = screen.getByRole('link', { name: 'Manage subscription' });
    expect(link).toHaveAttribute('href', '/settings#membership');
  });

  it('does not warn at exactly 4 days left', () => {
    renderBanner(trialing(daysFromNow(4)));

    expect(screen.getByRole('status')).toHaveTextContent('Your Pro trial ends in 4 days.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('switches to the warning style and alert role in the last 3 days', () => {
    renderBanner(trialing(daysFromNow(3)));

    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Your Pro trial ends in 3 days.');
    expect(banner.className).toContain('grn-trial-banner--warning');
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toBeInTheDocument();
  });

  it('warns with singular copy when 1 day remains', () => {
    renderBanner(trialing(daysFromNow(1)));

    expect(screen.getByRole('alert')).toHaveTextContent('Your Pro trial ends in 1 day.');
  });

  it('renders nothing when the subscription is not trialing', () => {
    const { container } = renderBanner({
      tier: 'pro',
      subscriptionStatus: 'active',
      proExpiresAt: daysFromNow(10),
    });

    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when the trialing expiry is missing or unparseable', () => {
    for (const proExpiresAt of [null, undefined, '', 'not-a-date']) {
      const { container, unmount } = renderBanner(trialing(proExpiresAt));
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('renders nothing when there is no subscription', () => {
    const { container } = renderBanner(null);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows an ended-trial warning once the expiry has passed', () => {
    renderBanner(trialing(daysFromNow(-1)));

    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Your Pro trial has ended.');
    expect(banner.className).toContain('grn-trial-banner--warning');
  });
});
