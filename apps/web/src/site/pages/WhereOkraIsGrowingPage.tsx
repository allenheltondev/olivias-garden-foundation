import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { okraMapUrl } from '../../okra/api';
import { PageHero } from '../chrome';
import { siteUrl } from '../routes';
import { ensureStructuredData } from '../seo';
import {
  buildWhereOkraIsGrowing,
  type WhereOkraStats,
  type WhereOkraSubmission,
} from '../where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../where-okra-is-growing-snapshot.mjs';
import '../../okra/buttons.css';

type Navigate = (path: string) => void;

interface PageData {
  asOf: string;
  stats: WhereOkraStats;
  submissions: WhereOkraSubmission[];
}

const number = (value: number) => value.toLocaleString('en-US');

async function fetchLiveData(signal: AbortSignal): Promise<PageData> {
  const [statsRes, pinsRes] = await Promise.all([
    fetch(okraMapUrl('/stats'), { signal }),
    fetch(okraMapUrl(), { signal }),
  ]);
  if (!statsRes.ok || !pinsRes.ok) {
    throw new Error('Failed to load live Okra Project numbers');
  }
  const stats = (await statsRes.json()) as WhereOkraStats;
  const pins = await pinsRes.json();
  return {
    asOf: new Date().toISOString().slice(0, 10),
    stats,
    submissions: Array.isArray(pins?.data) ? (pins.data as WhereOkraSubmission[]) : [],
  };
}

export function WhereOkraIsGrowingPage({ onNavigate }: { onNavigate?: Navigate }) {
  // First render uses the build-time snapshot so it matches the prerendered HTML.
  const [data, setData] = useState<PageData>(whereOkraIsGrowingSnapshot);

  useEffect(() => {
    const controller = new AbortController();
    fetchLiveData(controller.signal)
      .then(setData)
      .catch(() => {
        /* Keep the snapshot numbers when the live refresh fails. */
      });
    return () => controller.abort();
  }, []);

  const model = useMemo(
    () => buildWhereOkraIsGrowing({ ...data, siteUrl }),
    [data],
  );

  useEffect(() => {
    model.jsonLd.forEach((block) => {
      ensureStructuredData(`where-okra-is-growing-${String(block['@type']).toLowerCase()}`, block);
    });
  }, [model]);

  const link = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (onNavigate) {
      event.preventDefault();
      onNavigate(href);
    }
  };
  const { headline } = model;
  const stats: [string, number][] = [
    ['Gardens on the map', headline.gardens],
    ['Countries', headline.countries],
    ['Regions', headline.regions],
    ['Seed packets distributed', headline.seedPacketsDistributed],
    ['Photos shared', headline.photosShared],
  ];

  return (
    <main className="okra-guide">
      <PageHero
        title={model.title}
        body={`Real numbers from the Okra Project, a seed-sharing network started in memory of Olivia. As of ${model.asOf}.`}
      />
      <section aria-labelledby="where-okra-numbers">
        <h2 id="where-okra-numbers">The numbers</h2>
        <dl>
          {stats.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{number(value)}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section aria-labelledby="where-okra-regions">
        <h2 id="where-okra-regions">Gardens by region</h2>
        {model.byRegion.length === 0 ? (
          <p>Regional counts will appear here as more gardens join the map.</p>
        ) : (
          <div className="okra-guide__table-wrap">
            <table className="okra-guide__table">
              <thead>
                <tr><th scope="col">Region</th><th scope="col">Gardens</th></tr>
              </thead>
              <tbody>
                {model.byRegion.map((row) => (
                  <tr key={`${row.country}|${row.region}`}>
                    <th scope="row">{row.region}</th>
                    <td>{number(row.count)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {model.stories.length > 0 ? (
        <section aria-labelledby="where-okra-stories">
          <h2 id="where-okra-stories">Grower stories</h2>
          {model.stories.map((story) => (
            <figure key={`${story.name}|${story.photoUrl}`}>
              <img src={story.photoUrl} alt={`Okra grown by ${story.name}`} loading="lazy" />
              <figcaption>
                <strong>{story.name}</strong>
                {story.regionLabel ? ` (${story.regionLabel})` : ''}: {story.story}
              </figcaption>
            </figure>
          ))}
        </section>
      ) : null}
      <p>
        <a className="okra-btn okra-btn--primary" href={model.links.map} onClick={link(model.links.map)}>
          See the full map and add your pin
        </a>{' '}
        <a className="okra-btn" href={model.links.seedRequest} onClick={link(model.links.seedRequest)}>
          Request free okra seeds
        </a>
      </p>
    </main>
  );
}
