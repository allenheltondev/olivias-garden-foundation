import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SubscriptionMetadata } from '../../types/user';
import { TrialBanner } from './TrialBanner';

const NOW = new Date('2027-01-10T12:00:00Z');

function renderBanner(subscription: SubscriptionMetadata | null) {
  return render(
    <MemoryRouter>
      <TrialBanner subscription={subscription} now={NOW} />
    </MemoryRouter>
  );
}

function trialEnding(proExpiresAt: string): SubscriptionMetadata {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

describe('TrialBanner', () => {
  it('counts down quietly while more than 3 days are left', () => {
    renderBanner(trialEnding('2027-01-14T12:00:00Z'));

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('4 days left in your Pro trial.');
    expect(banner).not.toHaveClass('grn-today-notice--warning');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['2027-01-13T12:00:00Z', '3 days left in your Pro trial.'],
    ['2027-01-10T18:00:00Z', '1 day left in your Pro trial.'],
  ])('warns in the last 3 days (%s)', (proExpiresAt, message) => {
    renderBanner(trialEnding(proExpiresAt));

    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent(message);
    expect(banner).toHaveClass('grn-today-notice--warning');
  });

  it('says so once the trial is over', () => {
    renderBanner(trialEnding('2027-01-10T11:00:00Z'));

    expect(screen.getByRole('alert')).toHaveTextContent('Your Pro trial has ended.');
  });

  it('links to where the subscription is managed', () => {
    renderBanner(trialEnding('2027-01-24T12:00:00Z'));

    expect(screen.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
      'href',
      '/settings#membership'
    );
  });

  it.each<SubscriptionMetadata | null>([
    { tier: 'free', subscriptionStatus: 'none' },
    { tier: 'pro', subscriptionStatus: 'active', proExpiresAt: '2027-01-12T12:00:00Z' },
    null,
  ])('renders nothing when the grower is not on a trial (%o)', (subscription) => {
    const { container } = renderBanner(subscription);

    expect(container).toBeEmptyDOMElement();
  });
});
