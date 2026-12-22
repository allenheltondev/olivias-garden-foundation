import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { BadgeCabinetEntry } from '../../types/user';
import { FlowerPowerBadge } from './FlowerPowerBadge';

function award(badgeKey: string, varietyCount: number, varieties: string[]): BadgeCabinetEntry {
  return {
    badgeKey,
    earnedAt: '2026-06-15T12:00:00+00:00',
    proofCount: varietyCount + 1,
    varietyCount,
    varieties,
  };
}

describe('FlowerPowerBadge', () => {
  it('shows only the highest earned tier with its evidence, whatever the cabinet order', () => {
    const { container } = render(
      <FlowerPowerBadge
        badges={[
          award('flower_power_silver', 8, ['Cosmos', 'Zinnia']),
          award('flower_power_bronze', 3, ['Daisy']),
        ]}
      />
    );

    expect(screen.getByText('Silver')).toBeInTheDocument();
    expect(screen.queryByText('Bronze')).not.toBeInTheDocument();
    expect(container).toHaveTextContent('Earned with 8 flower varieties, backed by 9 photos.');
    expect(container).toHaveTextContent('Cosmos, Zinnia');
    expect(container).not.toHaveTextContent('Daisy');
  });

  it('prefers gold over the lower tiers', () => {
    render(
      <FlowerPowerBadge
        badges={[
          award('flower_power_bronze', 16, []),
          award('flower_power_silver', 16, []),
          award('flower_power_gold', 16, []),
        ]}
      />
    );

    expect(screen.getByText('Gold')).toBeInTheDocument();
    expect(screen.queryByText('Silver')).not.toBeInTheDocument();
  });

  it('explains how to earn bronze when no tier is held', () => {
    render(<FlowerPowerBadge badges={[{ badgeKey: 'first_share', earnedAt: '2026-01-01T00:00:00Z', proofCount: 0 }]} />);

    expect(screen.getByText(/Not earned yet/)).toBeInTheDocument();
  });
});
