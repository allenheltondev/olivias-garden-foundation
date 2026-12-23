import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TrialBanner } from './TrialBanner';

const now = new Date('2026-06-01T12:00:00Z');
const renderBanner = (subscription: Parameters<typeof TrialBanner>[0]['subscription']) =>
  render(
    <MemoryRouter>
      <TrialBanner subscription={subscription} now={now} />
    </MemoryRouter>
  );

describe('TrialBanner', () => {
  it('shows a calm countdown with more than 3 days left', () => {
    renderBanner({ tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt: '2026-06-08T12:00:00Z' });
    expect(screen.getByRole('status')).toHaveTextContent('Your Pro trial ends in 7 days.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute('href', '/settings#membership');
  });

  it('switches to a warning in the last 3 days', () => {
    renderBanner({ tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt: '2026-06-03T12:00:00Z' });
    expect(screen.getByRole('alert')).toHaveTextContent('Your Pro trial ends in 2 days.');
    expect(screen.getByRole('alert')).toHaveClass('grn-today-notice--warning');
  });

  it('renders nothing when not trialing', () => {
    const { container } = renderBanner({ tier: 'pro', subscriptionStatus: 'active', proExpiresAt: '2026-06-03T12:00:00Z' });
    expect(container).toBeEmptyDOMElement();
  });
});
