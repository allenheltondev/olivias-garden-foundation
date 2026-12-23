import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TrialBanner } from './TrialBanner';

const now = new Date('2026-03-01T12:00:00Z');
const inDays = (d: number) => new Date(now.getTime() + d * 86_400_000).toISOString();

function renderBanner(subscription: Parameters<typeof TrialBanner>[0]['subscription']) {
  return render(
    <MemoryRouter>
      <TrialBanner subscription={subscription} now={now} />
    </MemoryRouter>
  );
}

describe('TrialBanner', () => {
  it('shows days left with a status role when more than 3 days remain', () => {
    renderBanner({ tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt: inDays(10) });
    expect(screen.getByRole('status')).toHaveTextContent('10 days left in your free trial.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
      'href',
      '/settings#membership'
    );
  });

  it('uses the warning style and alert role in the last 3 days', () => {
    renderBanner({ tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt: inDays(2) });
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('2 days left in your free trial.');
    expect(banner).toHaveClass('grn-today-notice--warning');
  });

  it('renders nothing when not trialing', () => {
    const { container } = renderBanner({
      tier: 'pro',
      subscriptionStatus: 'active',
      proExpiresAt: inDays(2),
    });
    expect(container).toBeEmptyDOMElement();
  });
});
