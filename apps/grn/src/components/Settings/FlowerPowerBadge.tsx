import type { BadgeCabinetEntry } from '../../types/user';

/** Highest tier first, so the first match is the one to show. */
const TIERS = [
  { badgeKey: 'flower_power_gold', label: 'Gold' },
  { badgeKey: 'flower_power_silver', label: 'Silver' },
  { badgeKey: 'flower_power_bronze', label: 'Bronze' },
] as const;

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** The grower's highest Flower Power tier and the evidence that earned it. */
export function FlowerPowerBadge({ badges }: { badges: BadgeCabinetEntry[] }) {
  const tier = TIERS.find(({ badgeKey }) => badges.some((badge) => badge.badgeKey === badgeKey));
  const award = badges.find((badge) => badge.badgeKey === tier?.badgeKey);

  return (
    <section className="grn-settings-badge" aria-labelledby="flower-power-heading">
      <h3 id="flower-power-heading">Flower Power</h3>
      {tier && award ? (
        <>
          <p>
            <strong>{tier.label}</strong> · Earned{' '}
            <time dateTime={award.earnedAt}>
              {new Date(award.earnedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
            </time>
          </p>
          {award.varietyCount ? (
            <p>
              Earned with {plural(award.varietyCount, 'flower variety', 'flower varieties')}, backed
              by {plural(award.proofCount, 'photo', 'photos')}.
            </p>
          ) : null}
          {award.varieties?.length ? <p>{award.varieties.join(', ')}</p> : null}
        </>
      ) : (
        <p>
          Not earned yet. Add journal photos to 3 different flower varieties in your garden to earn
          Bronze.
        </p>
      )}
    </section>
  );
}
