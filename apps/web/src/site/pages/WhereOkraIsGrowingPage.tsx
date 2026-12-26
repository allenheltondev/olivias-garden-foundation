import { useEffect, useLayoutEffect, useState, type MouseEvent } from 'react';
import { okraMapUrl } from '../../okra/api';
import { PageHero, Section } from '../chrome';
import { siteUrl } from '../routes';
import { ensureStructuredData, removeStructuredData } from '../seo';
import {
  buildWhereOkraIsGrowing,
  formatCount,
  headlineItems,
  REGION_NOTE,
  whereOkraJsonLdBlocks,
  WHERE_OKRA_IS_GROWING_INTRO,
  type WhereOkraStats,
  type WhereOkraSubmission,
} from '../where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../where-okra-is-growing-snapshot.mjs';
import '../../okra/buttons.css';
import '../components/StatsRow.css';
import './WhereOkraIsGrowingPage.css';

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }
  return response.json() as Promise<T>;
}

/** The build-time snapshot, replaced by live numbers once both requests succeed. */
function useWhereOkraModel() {
  const [model, setModel] = useState(() => buildWhereOkraIsGrowing({ ...whereOkraIsGrowingSnapshot, siteUrl }));

  useEffect(() => {
    let active = true;
    Promise.all([
      fetchJson<WhereOkraStats>(okraMapUrl('/stats')),
      fetchJson<{ data: WhereOkraSubmission[] }>(okraMapUrl()),
    ])
      .then(([stats, pins]) => {
        if (!active || typeof stats?.total_pins !== 'number' || !Array.isArray(pins?.data)) return;
        const asOf = new Date().toISOString().slice(0, 10);
        setModel(buildWhereOkraIsGrowing({ stats, submissions: pins.data, asOf, siteUrl }));
      })
      .catch(() => {
        // Keep the snapshot; it says what date it is from.
      });
    return () => {
      active = false;
    };
  }, []);

  return model;
}

export function WhereOkraIsGrowingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const model = useWhereOkraModel();

  useLayoutEffect(() => {
    const blocks = whereOkraJsonLdBlocks(model);
    blocks.forEach(({ id, data }) => ensureStructuredData(id, data));
    return () => blocks.forEach(({ id }) => removeStructuredData(id));
  }, [model]);

  const linkProps = (path: string) => ({
    href: path,
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      onNavigate(path);
    },
  });
  const largest = model.byRegion[0]?.count ?? 0;

  return (
    <>
      <PageHero title={model.title} body={WHERE_OKRA_IS_GROWING_INTRO} />

      <section className="page-section" aria-label="Okra Project totals">
        <dl className="stats-row">
          {headlineItems(model.headline).map((item) => (
            <div className="stats-row__tile" key={item.label}>
              <dt className="stats-row__value">{formatCount(item.value)}</dt>
              <dd className="stats-row__label">{item.label}</dd>
            </div>
          ))}
        </dl>
        <p className="page-text">
          Numbers as of <time dateTime={model.asOf}>{model.asOf}</time>.
        </p>
      </section>

      <Section title="Gardens by region" body={REGION_NOTE}>
        <div className="where-okra__table-wrap">
          <table className="where-okra__table">
            <thead>
              <tr>
                <th scope="col">Region</th>
                <th scope="col">Country</th>
                <th scope="col">Gardens</th>
              </tr>
            </thead>
            <tbody>
              {model.byRegion.map((row) => (
                <tr key={`${row.region}|${row.country}`}>
                  <th scope="row">{row.region}</th>
                  <td>{row.country}</td>
                  <td>
                    <span className="where-okra__count">{formatCount(row.count)}</span>
                    {/* The number carries the value; the bar only helps compare. */}
                    <span className="where-okra__bar" aria-hidden="true">
                      <span style={{ width: `${(row.count / largest) * 100}%` }} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {model.byRegion.length === 0 ? <p className="page-text">No regions to show yet.</p> : null}
      </Section>

      {model.stories.length > 0 ? (
        <Section title="From our growers">
          <ul className="where-okra__stories">
            {model.stories.map((story, index) => (
              <li key={`${story.photoUrl}-${index}`}>
                <figure className="where-okra__story">
                  <img src={story.photoUrl} alt={`Okra garden shared by ${story.name}`} loading="lazy" />
                  <blockquote>{story.story}</blockquote>
                  <figcaption>{story.regionLabel ? `${story.name}, ${story.regionLabel}` : story.name}</figcaption>
                </figure>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Put your garden on the map" body="Grow Olivia's okra, then add your pin.">
        <div className="where-okra__actions">
          <a className="ok-btn ok-btn--primary ok-btn--lg" {...linkProps(model.links.seedRequest)}>
            Request free seeds
          </a>
          <a className="ok-btn ok-btn--ghost ok-btn--lg" {...linkProps(model.links.map)}>
            See the full map and add your pin
          </a>
        </div>
      </Section>
    </>
  );
}
