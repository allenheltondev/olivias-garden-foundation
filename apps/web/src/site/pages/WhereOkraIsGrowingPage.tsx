import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { okraMapUrl } from '../../okra/api';
import { PageHero } from '../chrome';
import { siteUrl } from '../routes';
import { ensureStructuredData, removeStructuredData } from '../seo';
import {
  buildWhereOkraIsGrowing,
  type WhereOkraStats,
  type WhereOkraSubmission,
} from '../where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../where-okra-is-growing-snapshot.mjs';

interface LiveData {
  asOf: string;
  stats: WhereOkraStats;
  submissions: WhereOkraSubmission[];
}

const snapshotData: LiveData = whereOkraIsGrowingSnapshot;

async function fetchLiveData(signal: AbortSignal): Promise<LiveData> {
  const [statsResponse, pinsResponse] = await Promise.all([
    fetch(okraMapUrl('/stats'), { signal }),
    fetch(okraMapUrl(''), { signal }),
  ]);
  if (!statsResponse.ok || !pinsResponse.ok) {
    throw new Error('Okra Project data request failed');
  }
  const stats = (await statsResponse.json()) as WhereOkraStats;
  const pins = (await pinsResponse.json()) as { data?: WhereOkraSubmission[] };
  if (typeof stats?.total_pins !== 'number' || !Array.isArray(pins?.data)) {
    throw new Error('Unexpected Okra Project data shape');
  }
  return { asOf: new Date().toISOString().slice(0, 10), stats, submissions: pins.data };
}

export function WhereOkraIsGrowingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  // First render uses the build-time snapshot; a failed refresh keeps it.
  const [data, setData] = useState<LiveData>(snapshotData);

  useEffect(() => {
    const controller = new AbortController();
    fetchLiveData(controller.signal)
      .then(setData)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const model = useMemo(
    () => buildWhereOkraIsGrowing({ ...data, siteUrl }),
    [data],
  );

  useEffect(() => {
    const ids = model.jsonLd.map((block, index) => `where-okra-is-growing-${String(block['@type']).toLowerCase()}-${index}`);
    model.jsonLd.forEach((block, index) => ensureStructuredData(ids[index], block));
    return () => ids.forEach(removeStructuredData);
  }, [model]);

  const go = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    onNavigate(href);
  };

  const { headline } = model;
  const numbers = [
    { label: 'Gardens on the map', value: headline.gardens },
    { label: 'Countries', value: headline.countries },
    { label: 'Seed packets mailed', value: headline.seedPacketsMailed },
    { label: 'Photos shared', value: headline.photosShared },
  ];

  return (
    <div className="where-okra-page">
      <PageHero
        title="Where okra is growing"
        body="Real numbers from the Okra Project, where Olivia's Garden Foundation mails free okra seeds and growers add their gardens to a shared map."
      />
      <main>
        <section aria-labelledby="where-okra-numbers">
          <h2 id="where-okra-numbers">The Okra Project in numbers</h2>
          <dl>
            {numbers.map((item) => (
              <div key={item.label}>
                <dt>{item.label}</dt>
                <dd>{item.value.toLocaleString('en-US')}</dd>
              </div>
            ))}
          </dl>
          <p>As of {model.asOf}.</p>
        </section>

        <section aria-labelledby="where-okra-regions">
          <h2 id="where-okra-regions">Gardens by region</h2>
          {model.byRegion.length === 0 ? (
            <p>Region counts will appear here as more gardens are added.</p>
          ) : (
            <table>
              <thead>
                <tr><th scope="col">Region</th><th scope="col">Gardens</th></tr>
              </thead>
              <tbody>
                {model.byRegion.map((row) => (
                  <tr key={`${row.region}|${row.country ?? ''}`}>
                    <th scope="row">{row.region}</th>
                    <td>{row.count.toLocaleString('en-US')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {model.stories.length > 0 && (
          <section aria-labelledby="where-okra-stories">
            <h2 id="where-okra-stories">Grower stories</h2>
            <ul>
              {model.stories.map((story) => (
                <li key={`${story.name}|${story.photoUrl}`}>
                  <img src={story.photoUrl} alt={`Okra garden shared by ${story.name}`} loading="lazy" width={320} />
                  <p>
                    <strong>{story.name}</strong>
                    {story.regionLabel ? ` (${story.regionLabel})` : ''}
                  </p>
                  <p>{story.story}</p>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="where-okra-join">
          <h2 id="where-okra-join">Join in</h2>
          <p>
            <a href={model.links.map} onClick={go(model.links.map)}>Explore the full map</a>
            {' or '}
            <a href={model.links.seedRequest} onClick={go(model.links.seedRequest)}>request free okra seeds</a>
            {' and add your garden.'}
          </p>
        </section>
      </main>
    </div>
  );
}
