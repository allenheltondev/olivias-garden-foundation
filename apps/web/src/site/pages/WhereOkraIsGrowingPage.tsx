import { useEffect, useState } from 'react';
import { okraMapUrl } from '../../okra/api';
import { PageHero, Section } from '../chrome';
import { siteUrl } from '../routes';
import { ensureStructuredData, removeStructuredData } from '../seo';
import {
  buildWhereOkraIsGrowing,
  whereOkraIsGrowingJsonLdId,
  type WhereOkraIsGrowingModel,
} from '../where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../where-okra-is-growing-snapshot.mjs';

const numberFormat = new Intl.NumberFormat('en-US');

type PublicPin = {
  id: string;
  contributor_name: string | null;
  story_text: string | null;
  display_lat: number;
  display_lng: number;
  country: string | null;
  photo_urls: string[];
};

type OkraStatsResponse = {
  total_pins?: number;
  country_count?: number;
  contributor_count?: number;
  seed_packets_sent?: number;
  by_region?: Array<{ region: string; country: string; count: number }>;
};

function buildSnapshotModel(): WhereOkraIsGrowingModel {
  return buildWhereOkraIsGrowing({
    stats: whereOkraIsGrowingSnapshot.stats,
    submissions: whereOkraIsGrowingSnapshot.submissions,
    asOf: whereOkraIsGrowingSnapshot.asOf,
    siteUrl,
  });
}

/**
 * Publishes the model's JSON-LD blocks while the page is mounted, using the
 * same data-seo-id values as the prerendered HTML so the browser replaces
 * the prerendered blocks instead of duplicating them.
 */
function useWhereOkraStructuredData(model: WhereOkraIsGrowingModel) {
  useEffect(() => {
    model.jsonLd.forEach((block, index) => {
      ensureStructuredData(whereOkraIsGrowingJsonLdId(block, index), block);
    });
    return () => {
      model.jsonLd.forEach((block, index) => {
        removeStructuredData(whereOkraIsGrowingJsonLdId(block, index));
      });
    };
  }, [model]);
}

/**
 * Where okra is growing (#425) — headline numbers, a region breakdown, and
 * selected grower stories from the public Okra Project data.
 *
 * The first render comes from the build-time snapshot (the same one the
 * prerendered HTML was built from), so the numbers are never absent. The
 * page then refreshes from the live public stats and pins endpoints; a
 * failed refresh keeps the snapshot numbers. Locations only ever appear at
 * country level — the model never emits coordinates.
 */
export function WhereOkraIsGrowingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [model, setModel] = useState<WhereOkraIsGrowingModel>(buildSnapshotModel);

  useWhereOkraStructuredData(model);

  useEffect(() => {
    let active = true;

    async function refresh() {
      const [statsResponse, pinsResponse] = await Promise.all([
        fetch(okraMapUrl('/stats')),
        fetch(okraMapUrl()),
      ]);
      if (!statsResponse.ok || !pinsResponse.ok) {
        return;
      }
      const stats = (await statsResponse.json()) as OkraStatsResponse;
      const pins = (await pinsResponse.json()) as { data?: PublicPin[] };
      if (!active || !Array.isArray(pins?.data)) {
        return;
      }
      setModel(
        buildWhereOkraIsGrowing({
          stats,
          submissions: pins.data,
          asOf: new Date().toISOString().slice(0, 10),
          siteUrl,
        }),
      );
    }

    refresh().catch(() => {
      // Live numbers are best-effort; the snapshot numbers stay on screen.
    });

    return () => {
      active = false;
    };
  }, []);

  const { headline, byRegion, stories, links, asOf } = model;

  return (
    <div className="where-okra-is-growing-page">
      <PageHero
        title="Where okra is growing"
        body={`Real numbers from the Okra Project seed-sharing map, as of ${asOf}. Every garden below grows okra from seeds mailed by Olivia's Garden Foundation.`}
      />

      <Section title="By the numbers" body={`Current as of ${asOf}.`}>
        <dl className="stats-row">
          <div className="stats-row__tile">
            <dt className="stats-row__value">{numberFormat.format(headline.gardens)}</dt>
            <dd className="stats-row__label">Gardens on the map</dd>
          </div>
          <div className="stats-row__tile">
            <dt className="stats-row__value">{numberFormat.format(headline.countries)}</dt>
            <dd className="stats-row__label">Countries reached</dd>
          </div>
          <div className="stats-row__tile">
            <dt className="stats-row__value">{numberFormat.format(headline.regions)}</dt>
            <dd className="stats-row__label">Regions reached</dd>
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
      </Section>

      <Section title="Gardens by region" body="Locations are only shown at region level, never exact addresses.">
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

      {stories.length > 0 ? (
        <Section title="Grower stories" body="Shared by growers on the Okra Project map, with their permission.">
          {stories.map((story) => (
            <figure key={`${story.name}-${story.photoUrl}`}>
              <img src={story.photoUrl} alt={story.name} />
              <figcaption>
                {story.name}
                {story.regionLabel ? ` — ${story.regionLabel}` : ''}
              </figcaption>
              <p className="page-text">{story.story}</p>
            </figure>
          ))}
        </Section>
      ) : null}

      <Section title="Add your garden" body="Request free okra seeds and add your garden to the map.">
        <p className="page-text">
          <a
            href={links.map}
            onClick={(event) => {
              event.preventDefault();
              onNavigate(links.map);
            }}
          >
            See the full Okra Project map
          </a>{' '}
          and{' '}
          <a
            href={links.seedRequest}
            onClick={(event) => {
              event.preventDefault();
              onNavigate(links.seedRequest);
            }}
          >
            request free okra seeds
          </a>
          .
        </p>
      </Section>
    </div>
  );
}
