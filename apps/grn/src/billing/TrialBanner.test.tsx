import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TrialBanner } from './TrialBanner';

const now = new Date('2026-06-01T12:00:00Z');

function renderBanner(subscription: Parameters<typeof TrialBanner>[0]['subscription']) {
  return render(
    <MemoryRouter>
      <TrialBanner subscription={subscription} now={now} />
    </MemoryRouter>
  );
}

describe('TrialBanner', () => {
  it('shows days left as a status when more than 3 days remain', () => {
    renderBanner({ tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt: '2026-06-08T12:00:00Z' });
    expect(screen.getByRole('status')).toHaveTextContent('7 days left in your free trial.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
      'href',
      '/settings#membership'
    );
  });

  it('uses the warning style and alert role in the last 3 days', () => {
    renderBanner({ tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt: '2026-06-02T18:00:00Z' });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('2 days left');
    expect(alert).toHaveClass('grn-today-notice--warning');
  });

  it('uses singular copy for one day', () => {
    renderBanner({ tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt: '2026-06-01T18:00:00Z' });
    expect(screen.getByRole('alert')).toHaveTextContent('1 day left');
  });

  it('renders nothing when not trialing', () => {
    renderBanner({ tier: 'pro', subscriptionStatus: 'active', proExpiresAt: '2026-06-08T12:00:00Z' });
    expect(screen.queryByTestId('trial-banner')).not.toBeInTheDocument();
  });
});
