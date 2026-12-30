import { useEffect, useState } from 'react';
import { Section } from '../chrome';
import snapshot from '../impact-snapshot.json';
import { stories } from '../stories.mjs';
import { webApiBase } from '../routes';
import './StatsRow.css';

type ImpactMetric = {
  id: string;
  label: string;
  value: string;
  caption: string | null;
  sortOrder: number;
};

type Tile = {
  key?: string;
  label: string;
  value: string;
  caption?: string;
};

const latestPublication = stories.map(s => s.publishedDate).sort().at(-1);
// Locations may include a town ("Carlinville, Illinois"); count only the state or province.
const locations = new Set(stories.map(s => s.location?.split(', ').at(-1)).filter(Boolean));

export function ImpactStats() {
  const [metrics, setMetrics] = useState<ImpactMetric[]>([]);

  useEffect(() => {
    let active = true;

    fetch(`${webApiBase}/impact-metrics`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { items?: ImpactMetric[] } | null) => {
        if (active && data?.items) {
          setMetrics(data.items);
        }
      })
      .catch(() => {
        // Manual metrics are best-effort; story counts still render.
      });

    return () => {
      active = false;
    };
  }, []);

  const storyTiles: Tile[] = [
    { key: 'stories', label: 'Grower stories', value: String(stories.length), caption: latestPublication },
    { key: 'states', label: 'States and provinces named in stories', value: String(locations.size), caption: latestPublication },
  ];
  const manualTiles: Tile[] = metrics.map((metric) => ({
    key: metric.id,
    label: metric.label,
    value: metric.value,
    caption: metric.caption ?? undefined,
  }));

  return (
    <>
      <Section title="Foundation-wide totals" body={`As of ${snapshot.asOf}`}>
        {snapshot.groups.map(group => (
          <div key={group.title}>
            <h3>{group.title}</h3>
            <StatsRow tiles={group.tiles} />
          </div>
        ))}
      </Section>
      {manualTiles.length > 0 && (
        <Section title="Additional program updates">
          <StatsRow tiles={manualTiles} />
        </Section>
      )}
      <Section
        title="Published grower stories"
        body="These counts cover published stories. Some growers chose to share only their first name."
      >
        <StatsRow tiles={storyTiles} />
      </Section>
    </>
  );
}

function StatsRow({ tiles }: { tiles: Tile[] }) {
  return (
    <dl className="stats-row">
      {tiles.map((tile) => (
        <div className="stats-row__tile" key={tile.key ?? tile.label}>
          <dt className="stats-row__value">{tile.value}</dt>
          <dd className="stats-row__label">
            {tile.label}
            {tile.caption ? <span className="stats-row__caption">{tile.caption}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
