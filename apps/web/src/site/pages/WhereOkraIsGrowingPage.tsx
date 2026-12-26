import { useEffect, useLayoutEffect, useState, type MouseEvent } from 'react';
import { okraMapUrl } from '../../okra/api';
import { PageHero, Section } from '../chrome';
import { formatGuideDate } from '../okra-guides/guide-core.mjs';
import { siteUrl } from '../routes';
import { ensureStructuredData, removeStructuredData } from '../seo';
import {
  buildWhereOkraIsGrowing,
  HEADLINE_LABELS,
  readLivePayload,
  whereOkraJsonLdBlocks,
} from '../where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../where-okra-is-growing-snapshot.mjs';
import '../../okra/buttons.css';
import './WhereOkraIsGrowingPage.css';

const numberFormat = new Intl.NumberFormat('en-US');
const snapshotModel = buildWhereOkraIsGrowing({ ...whereOkraIsGrowingSnapshot, siteUrl });

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Request failed with ${response.status}`);
  }
  return response.json();
}

/** First render comes from the build-time snapshot, then live data replaces it.
 * If either request fails the snapshot stays. */
function useWhereOkraModel() {
  const [model, setModel] = useState(snapshotModel);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      getJson(okraMapUrl('/stats'), controller.signal),
      getJson(okraMapUrl(), controller.signal),
    ])
      .then(([stats, pins]) => {
        const live = readLivePayload(stats, pins);
        if (live && !controller.signal.aborted) {
          setModel(buildWhereOkraIsGrowing({ ...live, asOf: new Date().toISOString().slice(0, 10), siteUrl }));
        }
      })
      .catch(() => {
        // Live numbers are best-effort; the dated snapshot stays on screen.
      });
    return () => controller.abort();
  }, []);

  return model;
}

export function WhereOkraIsGrowingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const model = useWhereOkraModel();
  const largest = model.byRegion[0]?.count ?? 0;

  useLayoutEffect(() => {
    const blocks = whereOkraJsonLdBlocks(model.jsonLd);
    blocks.forEach(({ id, data }) => ensureStructuredData(id, data));
    return () => blocks.forEach(({ id }) => removeStructuredData(id));
  }, [model]);

  const link = (path: string) => ({
    href: path,
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      onNavigate(path);
    },
  });

  return (
    <div className="where-okra">
      <PageHero
        title={model.title}
        body="Gardens growing from Olivia's okra seeds, counted from the Okra Project map."
      />

      <section className="page-section" aria-label="Okra Project numbers">
        <dl className="where-okra__numbers">
          {HEADLINE_LABELS.map(([key, label]) => (
            <div className="where-okra__number" key={key}>
              <dt>{label}</dt>
              <dd>{numberFormat.format(model.headline[key])}</dd>
            </div>
          ))}
        </dl>
        <p className="where-okra__as-of">
          As of <time dateTime={model.asOf}>{formatGuideDate(model.asOf)}</time>
        </p>
      </section>

      <Section
        title="Gardens by state or region"
        body="Gardens are grouped by state or country, never anything finer. We don't publish a grower's address."
      >
        {model.byRegion.length > 0 ? (
          <div className="where-okra__table-wrap">
            <table className="where-okra__table">
              <thead>
                <tr>
                  <th scope="col">State or region</th>
                  <th scope="col">Country</th>
                  <th scope="col">Gardens</th>
                </tr>
              </thead>
              <tbody>
                {model.byRegion.map((row) => (
                  <tr key={JSON.stringify([row.region, row.country])}>
                    <th scope="row">{row.region}</th>
                    <td>{row.country}</td>
                    <td>
                      <span className="where-okra__count">{numberFormat.format(row.count)}</span>
                      <span
                        className="where-okra__bar"
                        style={{ width: `${(row.count / largest) * 6}rem` }}
                        aria-hidden="true"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="page-text">No regional counts to show yet. The map has the latest pins.</p>
        )}
      </Section>

      {model.stories.length > 0 ? (
        <Section title="From growers">
          <ul className="where-okra__stories">
            {model.stories.map((story, index) => (
              <li key={index} className="where-okra__story">
                <img src={story.photoUrl} alt={`Okra garden shared by ${story.name}`} loading="lazy" />
                <h3>{story.name}</h3>
                {story.regionLabel ? <p className="where-okra__story-region">{story.regionLabel}</p> : null}
                <p className="where-okra__story-text">{story.story}</p>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Add your garden" body="Request free seeds, grow them, then send a photo and add your pin.">
        <div className="where-okra__actions">
          <a className="ok-btn ok-btn--primary ok-btn--lg" {...link(model.links.seedRequest)}>
            Request free seeds
          </a>
          <a className="ok-btn ok-btn--ghost ok-btn--lg" {...link(model.links.map)}>
            See the full map
          </a>
        </div>
      </Section>
    </div>
  );
}
