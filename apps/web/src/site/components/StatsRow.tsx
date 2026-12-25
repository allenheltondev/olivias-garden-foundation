import { useEffect, useState } from 'react';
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
  key: string;
  label: string;
  value: string;
  caption?: string;
};

const latestPublication = stories.map(s => s.publishedDate).sort().at(-1);
const locations = new Set(stories.map(s => s.location).filter(Boolean));

export function StatsRow({ className }: { className?: string }) {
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
        // Manual metrics are best-effort; live tiles still render.
      });

    return () => {
      active = false;
    };
  }, []);

  const storyTiles: Tile[] = [
    { key: 'stories', label: 'Grower stories', value: String(stories.length), caption: latestPublication },
    { key: 'states', label: 'States named in stories', value: String(locations.size), caption: latestPublication },
  ];
  const manualTiles: Tile[] = metrics.map((metric) => ({
    key: metric.id,
    label: metric.label,
    value: metric.value,
    caption: metric.caption ?? undefined,
  }));

  const tiles = [...storyTiles, ...manualTiles];

  return (
    <dl className={['stats-row', className].filter(Boolean).join(' ')}>
      {tiles.map((tile) => (
        <div className="stats-row__tile" key={tile.key}>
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
