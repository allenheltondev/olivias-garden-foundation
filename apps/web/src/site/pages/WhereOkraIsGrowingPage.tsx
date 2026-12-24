import { useEffect, useState, type MouseEvent } from 'react';
import { okraMapUrl } from '../../okra/api';
import { PageHero, Section } from '../chrome';
import { siteUrl } from '../routes';
import { ensureStructuredData } from '../seo';
import {
  buildWhereOkraIsGrowing,
  WHERE_OKRA_IS_GROWING_PATH,
  type WhereOkraIsGrowingModel,
} from '../where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../where-okra-is-growing-snapshot.mjs';

type Navigate = (path: string) => void;

const numberFormat = new Intl.NumberFormat('en-US');

function buildSnapshotModel(): WhereOkraIsGrowingModel {
  return buildWhereOkraIsGrowing({
    stats: whereOkraIsGrowingSnapshot.stats,
    submissions: whereOkraIsGrowingSnapshot.submissions,
    asOf: whereOkraIsGrowingSnapshot.asOf,
    siteUrl,
  });
}

function InternalLink({
  href,
  onNavigate,
  children,
}: {
  href: string;
  onNavigate: Navigate;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
        onNavigate(href);
      }}
    >
      {children}
    </a>
  );
}

/**
 * WhereOkraIsGrowingPage — /okra/where-okra-is-growing.
 *
 * First render comes from the build-time snapshot (so prerendered HTML and
 * the initial client render agree). After mount the page refreshes against
 * the live public stats and pins endpoints and rebuilds the model; a failed
 * refresh keeps the snapshot numbers.
 */
export function WhereOkraIsGrowingPage({ onNavigate }: { onNavigate: Navigate }) {
  const [model, setModel] = useState<WhereOkraIsGrowingModel>(buildSnapshotModel);

  // Publish the model's JSON-LD (BreadcrumbList, plus Dataset when present).
  useEffect(() => {
    model.jsonLd.forEach((block, index) => {
      const id = typeof block['@type'] === 'string' ? block['@type'] : `block-${index}`;
      ensureStructuredData(`where-okra-is-growing-${id}`, block as Record<string, unknown>);
    });
  }, [model]);

  // Refresh against the live public endpoints; keep the snapshot on failure.
  useEffect(() => {
    let active = true;

    async function refresh() {
      try {
        const [statsResponse, pinsResponse] = await Promise.all([
          fetch(okraMapUrl('/stats')),
          fetch(okraMapUrl('')),
        ]);
        if (!statsResponse.ok || !pinsResponse.ok) return;
        const stats = await statsResponse.json();
        const pins = await pinsResponse.json();
        if (!active) return;
        const submissions = Array.isArray(pins?.data) ? pins.data : [];
        setModel(
          buildWhereOkraIsGrowing({
            stats,
            submissions,
            asOf: new Date().toISOString().slice(0, 10),
            siteUrl,
          }),
        );
      } catch {
        // Live refresh is best-effort; the snapshot numbers stay on screen.
      }
    }

    refresh();
    return () => {
      active = false;
    };
  }, []);

  const { headline, byRegion, stories, links, asOf, title } = model;

  return (
    <>
      <PageHero
        title={title}
        body={`Real numbers from the Okra Project seed-sharing map, as of ${asOf}.`}
        actions={
          <>
            <InternalLink href={links.map} onNavigate={onNavigate}>
              See the full map
            </InternalLink>{' '}
            <InternalLink href={links.seedRequest} onNavigate={onNavigate}>
              Request free seeds
            </InternalLink>
          </>
        }
      />

      <Section id="headline" title="The Okra Project in numbers">
        <dl className="stats-row">
          <div className="stats-row__tile">
            <dt className="stats-row__value">{numberFormat.format(headline.gardens)}</dt>
            <dd className="stats-row__label">Gardens on the map</dd>
          </div>
          <div className="stats-row__tile">
            <dt className="stats-row__value">{numberFormat.format(headline.countries)}</dt>
            <dd className="stats-row__label">Countries and provinces</dd>
          </div>
          <div className="stats-row__tile">
            <dt className="stats-row__value">{numberFormat.format(headline.regions)}</dt>
            <dd className="stats-row__label">Regions represented</dd>
          </div>
          <div className="stats-row__tile">
            <dt className="stats-row__value">{numberFormat.format(headline.seedPacketsMailed)}</dt>
            <dd className="stats-row__label">Seed packets mailed</dd>
          </div>
          <div className="stats-row__tile">
            <dt className="stats-row__value">{numberFormat.format(headline.photosShared)}</dt>
            <dd className="stats-row__label">Photos shared</dd>
          </div>
        </dl>
        <p className="page-text">Numbers as of {asOf}.</p>
      </Section>

      {byRegion.length > 0 ? (
        <Section id="by-region" title="Gardens by region">
          <div className="okra-guide__table-wrap">
            <table className="okra-guide__table">
              <thead>
                <tr>
                  <th scope="col">Region</th>
                  <th scope="col">Country</th>
                  <th scope="col">Gardens</th>
                </tr>
              </thead>
              <tbody>
                {byRegion.map((row) => (
                  <tr key={`${row.region}-${row.country ?? ''}`}>
                    <td>{row.region}</td>
                    <td>{row.country ?? ''}</td>
                    <td>{numberFormat.format(row.count)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}

      {stories.length > 0 ? (
        <Section id="stories" title="Grower stories">
          {stories.map((story) => (
            <figure key={`${story.name}-${story.photoUrl}`}>
              <img src={story.photoUrl} alt={`Okra growing at ${story.name}'s garden`} />
              <figcaption>
                <strong>{story.name}</strong>
                {story.regionLabel ? ` — ${story.regionLabel}` : ''}
                <br />
                {story.story}
              </figcaption>
            </figure>
          ))}
        </Section>
      ) : null}

      <Section id="add-your-garden" title="Add your garden">
        <p className="page-text">
          See every pin on the{' '}
          <InternalLink href={links.map} onNavigate={onNavigate}>
            Okra Project map
          </InternalLink>
          , or{' '}
          <InternalLink href={links.seedRequest} onNavigate={onNavigate}>
            request free okra seeds
          </InternalLink>{' '}
          and add your own garden.
        </p>
      </Section>
    </>
  );
}

export { WHERE_OKRA_IS_GROWING_PATH };
