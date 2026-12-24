import { useEffect, useLayoutEffect, useState, type MouseEvent } from 'react';
import { okraMapUrl } from '../../okra/api';
import { PageHero, Section } from '../chrome';
import { siteUrl } from '../routes';
import { ensureStructuredData, removeStructuredData } from '../seo';
import {
  buildWhereOkraIsGrowing,
  whereOkraJsonLdBlocks,
  type OkraStatsInput,
  type OkraSubmissionInput,
  type WhereOkraModel,
} from '../where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../where-okra-is-growing-snapshot.mjs';

type Navigate = (path: string) => void;

const numberFormat = new Intl.NumberFormat('en-US');

function formatCount(value: number): string {
  return numberFormat.format(value);
}

/** Build the page model from the build-time snapshot (first render). */
function buildSnapshotModel(): WhereOkraModel {
  return buildWhereOkraIsGrowing({
    stats: whereOkraIsGrowingSnapshot.stats,
    submissions: whereOkraIsGrowingSnapshot.submissions,
    asOf: whereOkraIsGrowingSnapshot.asOf,
    siteUrl,
  });
}

/**
 * Page-specific JSON-LD (BreadcrumbList, Dataset). The prerendered HTML
 * carries the same blocks under the same data-seo-ids; this keeps them
 * correct after client-side navigation and removes them when leaving.
 */
function useWhereOkraStructuredData(model: WhereOkraModel) {
  useLayoutEffect(() => {
    const blocks = whereOkraJsonLdBlocks(model);
    blocks.forEach(({ id, data }) => ensureStructuredData(id, data));
    return () => blocks.forEach(({ id }) => removeStructuredData(id));
  }, [model]);
}

/**
 * Where okra is growing (#425): headline Okra Project numbers, a region
 * breakdown, and selected grower stories, built from the build-time snapshot
 * so the first render (and the prerendered HTML) carries real numbers, then
 * refreshed in the browser from the live public stats and pins endpoints. A
 * failed refresh keeps the snapshot numbers.
 *
 * Privacy: the model never emits coordinates or anything finer than country
 * for location; stories only appear when the submission is approved (or
 * status-less, as the public pins endpoint returns) and carries a name,
 * story, and photo.
 */
export function WhereOkraIsGrowingPage({ onNavigate }: { onNavigate?: Navigate }) {
  const [model, setModel] = useState<WhereOkraModel>(buildSnapshotModel);

  useWhereOkraStructuredData(model);

  useEffect(() => {
    let active = true;

    const statsPromise = fetch(okraMapUrl('/stats'))
      .then((response) => (response.ok ? response.json() : null))
      .then((data: OkraStatsInput | null) => {
        if (!data || typeof data !== 'object') throw new Error('bad stats payload');
        return data;
      });

    const pinsPromise = fetch(okraMapUrl(''))
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { data?: OkraSubmissionInput[] } | null) => {
        if (!body || !Array.isArray(body.data)) throw new Error('bad pins payload');
        return body.data;
      });

    Promise.all([statsPromise, pinsPromise])
      .then(([stats, submissions]) => {
        if (!active) return;
        setModel(
          buildWhereOkraIsGrowing({
            stats,
            submissions,
            asOf: new Date().toISOString().slice(0, 10),
            siteUrl,
          }),
        );
      })
      .catch(() => {
        // Live numbers are best-effort; the snapshot numbers stay on screen.
      });

    return () => {
      active = false;
    };
  }, []);

  const followLink = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!onNavigate || !href.startsWith('/') || href.startsWith('//')) return;
    event.preventDefault();
    onNavigate(href);
  };

  const { headline, byRegion, stories, links, asOf } = model;

  return (
    <article className="where-okra">
      <PageHero
        title={model.title}
        body={
          <p>
            Real numbers from the Okra Project, the free okra seed-sharing program
            from Olivia&apos;s Garden Foundation. Numbers are as of {asOf} and update as
            the project grows.
          </p>
        }
      />

      <Section id="headline" title="The project in numbers">
        <dl className="where-okra__headline">
          <div>
            <dt>Gardens on the map</dt>
            <dd>{formatCount(headline.gardens)}</dd>
          </div>
          <div>
            <dt>Countries represented</dt>
            <dd>{formatCount(headline.countries)}</dd>
          </div>
          <div>
            <dt>Regions represented</dt>
            <dd>{formatCount(headline.regions)}</dd>
          </div>
          <div>
            <dt>Seed packets mailed</dt>
            <dd>{formatCount(headline.seedPacketsMailed)}</dd>
          </div>
          <div>
            <dt>Photos shared</dt>
            <dd>{formatCount(headline.photosShared)}</dd>
          </div>
        </dl>
      </Section>

      <Section id="by-region" title="Gardens by region">
        <table className="where-okra__table">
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
                <td>{formatCount(row.count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      {stories.length > 0 ? (
        <Section id="stories" title="Grower stories">
          <ul className="where-okra__stories">
            {stories.map((story) => (
              <li key={`${story.name}-${story.photoUrl}`}>
                <figure>
                  <img src={story.photoUrl} alt={story.name} loading="lazy" />
                  <figcaption>
                    {story.name}
                    {story.regionLabel ? ` — ${story.regionLabel}` : ''}
                  </figcaption>
                  <p>{story.story}</p>
                </figure>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section id="add-your-garden" title="Add your garden">
        <p>
          <a href={links.map} onClick={followLink(links.map)}>
            See the full interactive Okra Project map
          </a>
          , or{' '}
          <a href={links.seedRequest} onClick={followLink(links.seedRequest)}>
            request free okra seeds
          </a>{' '}
          and add your own pin. Grower locations are only ever published at the
          level each grower&apos;s privacy settings allow.
        </p>
      </Section>
    </article>
  );
}
