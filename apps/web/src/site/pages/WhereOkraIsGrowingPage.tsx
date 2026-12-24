import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { PageHero } from '../chrome';
import { okraMapUrl } from '../../okra/api';
import { siteUrl } from '../routes';
import { ensureStructuredData, removeStructuredData } from '../seo';
import { buildWhereOkraIsGrowing } from '../where-okra-is-growing.mjs';
import type { OkraStatsInput, OkraSubmissionInput } from '../where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../where-okra-is-growing-snapshot.mjs';
import '../../okra/buttons.css';

type Navigate = (path: string) => void;

interface LiveData {
  stats: OkraStatsInput;
  submissions: OkraSubmissionInput[];
  asOf: string;
}

const JSON_LD_ID_PREFIX = 'where-okra-is-growing';

function InternalLink({ href, onNavigate, className, children }: {
  href: string;
  onNavigate: Navigate;
  className?: string;
  children: string;
}) {
  return (
    <a
      href={href}
      className={className}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
        onNavigate(href);
      }}
    >
      {children}
    </a>
  );
}

export function WhereOkraIsGrowingPage({ onNavigate }: { onNavigate: Navigate }) {
  // First render uses the build-time snapshot so it matches the prerendered HTML.
  const [data, setData] = useState<LiveData>(whereOkraIsGrowingSnapshot);

  const model = useMemo(
    () => buildWhereOkraIsGrowing({ stats: data.stats, submissions: data.submissions, asOf: data.asOf, siteUrl }),
    [data],
  );

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const load = async (url: string) => {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`Request failed: ${response.status}`);
      return response.json();
    };

    Promise.all([load(okraMapUrl('/stats')), load(okraMapUrl())])
      .then(([stats, pins]) => {
        if (!active || !stats || typeof stats.total_pins !== 'number') return;
        setData({
          stats,
          submissions: Array.isArray(pins?.data) ? pins.data : [],
          asOf: new Date().toISOString().slice(0, 10),
        });
      })
      // A failed refresh keeps the snapshot numbers.
      .catch(() => undefined);

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    const ids = model.jsonLd.map((block, index) => `${JSON_LD_ID_PREFIX}-${String(block['@type']).toLowerCase()}-${index}`);
    model.jsonLd.forEach((block, index) => ensureStructuredData(ids[index], block));
    return () => ids.forEach(removeStructuredData);
  }, [model]);

  const { headline } = model;
  const stats: [string, number][] = [
    ['Gardens on the map', headline.gardens],
    ['Countries', headline.countries],
    ['States and regions', headline.regions],
    ['Seed packets mailed', headline.seedPacketsMailed],
    ['Photos shared', headline.photosShared],
  ];

  return (
    <article className="okra-guide">
      <PageHero
        title={model.title}
        titleClassName="okra-guide__title"
        body={`Real numbers from the Okra Project, as of ${model.asOf}.`}
        actions={(
          <InternalLink href={model.links.seedRequest} onNavigate={onNavigate} className="ok-btn ok-btn--primary ok-btn--lg">
            Request free seeds
          </InternalLink>
        )}
      />
      <div className="okra-guide__layout">
        <section aria-labelledby="woig-numbers" className="okra-guide__section">
          <h2 id="woig-numbers" className="okra-guide__heading">The numbers</h2>
          <dl>
            {stats.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd><strong>{value.toLocaleString('en-US')}</strong></dd>
              </div>
            ))}
          </dl>
        </section>

        <section aria-labelledby="woig-regions" className="okra-guide__section">
          <h2 id="woig-regions" className="okra-guide__heading">By state or region</h2>
          {model.byRegion.length === 0 ? (
            <p>Regional counts will appear here as more growers join.</p>
          ) : (
            <table>
              <thead>
                <tr><th scope="col">Region</th><th scope="col">Country</th><th scope="col">Count</th></tr>
              </thead>
              <tbody>
                {model.byRegion.map((row) => (
                  <tr key={`${row.region}-${row.country}`}>
                    <th scope="row">{row.region}</th>
                    <td>{row.country}</td>
                    <td>{row.count.toLocaleString('en-US')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {model.stories.length > 0 && (
          <section aria-labelledby="woig-stories" className="okra-guide__section">
            <h2 id="woig-stories" className="okra-guide__heading">Grower stories</h2>
            <ul>
              {model.stories.map((story, index) => (
                <li key={`${story.name}-${index}`}>
                  <img src={story.photoUrl} alt={`Okra grown by ${story.name}`} loading="lazy" width={320} />
                  <h3>{story.name}{story.regionLabel ? ` (${story.regionLabel})` : ''}</h3>
                  <p>{story.story}</p>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p>
          <InternalLink href={model.links.map} onNavigate={onNavigate}>See the full interactive map</InternalLink>
          {' or '}
          <InternalLink href={model.links.seedRequest} onNavigate={onNavigate}>request seeds and add your pin</InternalLink>.
        </p>
      </div>
    </article>
  );
}
