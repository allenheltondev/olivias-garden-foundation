import { lazy, Suspense, useEffect, useLayoutEffect, useState, type MouseEvent } from 'react';
import type { AuthSession } from '../../auth/session';
import { createOkraHeaders, okraMapUrl } from '../../okra/api';
import { PageHero } from '../chrome';
import { siteUrl } from '../routes';
import { ensureStructuredData, removeStructuredData } from '../seo';
import {
  buildWhereOkraIsGrowing,
  formatRegionLabel,
  whereOkraHeadlineItems,
  whereOkraJsonLdId,
  type WhereOkraModel,
} from '../where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../where-okra-is-growing-snapshot.mjs';
import '../../okra/buttons.css';
import './WhereOkraIsGrowingPage.css';

const SeedRequestModal = lazy(async () => {
  const module = await import('../../okra/components/SeedRequestModal');
  return { default: module.SeedRequestModal };
});

const numberFormat = new Intl.NumberFormat('en-US');

async function fetchJson(url: string, signal: AbortSignal) {
  const response = await fetch(url, { headers: createOkraHeaders(), signal });
  if (!response.ok) {
    throw new Error(`GET ${url} returned ${response.status}`);
  }
  return response.json();
}

/** The snapshot model first, then live numbers once both requests succeed. */
function useWhereOkraModel() {
  const [model, setModel] = useState<WhereOkraModel>(() =>
    buildWhereOkraIsGrowing({ ...whereOkraIsGrowingSnapshot, siteUrl }));

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetchJson(okraMapUrl('/stats'), controller.signal),
      fetchJson(okraMapUrl(), controller.signal),
    ])
      .then(([stats, pins]) => {
        if (controller.signal.aborted || typeof stats?.total_pins !== 'number' || !Array.isArray(pins?.data)) {
          return;
        }
        setModel(buildWhereOkraIsGrowing({
          stats,
          submissions: pins.data,
          asOf: new Date().toISOString().slice(0, 10),
          siteUrl,
        }));
      })
      .catch(() => {
        // Live numbers are best-effort; the dated snapshot stays on screen.
      });
    return () => controller.abort();
  }, []);

  return model;
}

export function WhereOkraIsGrowingPage({
  onNavigate,
  authEnabled,
  authSession,
  onLogin,
  onSignup,
}: {
  onNavigate: (path: string) => void;
  authEnabled: boolean;
  authSession: AuthSession | null;
  onLogin: () => void;
  onSignup: () => void;
}) {
  const model = useWhereOkraModel();
  const [seedModalOpen, setSeedModalOpen] = useState(false);
  const [seedModalRequested, setSeedModalRequested] = useState(false);
  const largestCount = model.byRegion[0]?.count ?? 0;

  useLayoutEffect(() => {
    model.jsonLd.forEach((data) => ensureStructuredData(whereOkraJsonLdId(data), data));
    return () => model.jsonLd.forEach((data) => removeStructuredData(whereOkraJsonLdId(data)));
  }, [model]);

  return (
    <div className="where-okra">
      <PageHero
        title={model.title}
        body="Gardens on the Okra Project map, grown from seeds shared in Olivia's memory."
      />

      <section className="page-section" aria-label="Okra Project numbers">
        <dl className="where-okra__numbers">
          {whereOkraHeadlineItems(model.headline).map((item) => (
            <div key={item.key} className="where-okra__number">
              <dt>{item.label}</dt>
              <dd>{numberFormat.format(item.value)}</dd>
            </div>
          ))}
        </dl>
        <p className="page-text">
          Numbers as of <time dateTime={model.asOf}>{model.asOf}</time>.
        </p>
      </section>

      <section className="page-section" aria-labelledby="where-okra-regions-heading">
        <h2 id="where-okra-regions-heading">Gardens by state or region</h2>
        {model.byRegion.length > 0 ? (
          <table className="where-okra__table">
            <thead>
              <tr>
                <th scope="col">State or region</th>
                <th scope="col">Gardens</th>
              </tr>
            </thead>
            <tbody>
              {model.byRegion.map((row) => (
                <tr key={JSON.stringify([row.region, row.country])}>
                  <th scope="row">{formatRegionLabel(row)}</th>
                  <td>
                    <span className="where-okra__count">{numberFormat.format(row.count)}</span>
                    <span className="where-okra__bar" aria-hidden="true">
                      <span style={{ width: `${(row.count / largestCount) * 100}%` }} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="page-text">There&apos;s no regional breakdown to show yet.</p>
        )}
      </section>

      {model.stories.length > 0 ? (
        <section className="page-section" aria-labelledby="where-okra-stories-heading">
          <h2 id="where-okra-stories-heading">From growers</h2>
          <ul className="where-okra__stories">
            {model.stories.map((story, index) => (
              <li key={`${index}-${story.photoUrl}`}>
                <figure className="where-okra__story">
                  <img src={story.photoUrl} alt={`Okra garden shared by ${story.name}`} loading="lazy" />
                  <blockquote>{story.story}</blockquote>
                  <figcaption>
                    {story.name}
                    {story.regionLabel ? `, ${story.regionLabel}` : ''}
                  </figcaption>
                </figure>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="page-section" aria-labelledby="where-okra-join-heading">
        <h2 id="where-okra-join-heading">Put your garden on the map</h2>
        <p className="page-text">
          We mail free okra seeds. Grow them, take a photo, and add your pin.
        </p>
        <div className="where-okra__actions">
          <a
            className="ok-btn ok-btn--primary ok-btn--lg"
            href={model.links.seedRequest}
            onClick={(event: MouseEvent) => {
              event.preventDefault();
              setSeedModalRequested(true);
              setSeedModalOpen(true);
            }}
          >
            Request free seeds
          </a>
          <a
            className="ok-btn ok-btn--ghost ok-btn--lg"
            href={model.links.map}
            onClick={(event: MouseEvent) => {
              event.preventDefault();
              onNavigate(model.links.map);
            }}
          >
            Explore the map and add your pin
          </a>
        </div>
      </section>

      {seedModalRequested ? (
        <Suspense fallback={null}>
          <SeedRequestModal
            open={seedModalOpen}
            onClose={() => setSeedModalOpen(false)}
            authEnabled={authEnabled}
            authSession={authSession}
            onLogin={onLogin}
            onSignup={onSignup}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
