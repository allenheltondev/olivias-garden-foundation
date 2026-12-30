import { useState, useEffect, useRef } from 'react';
import guide from '../texas-garden.json';
import crops from '../first-garden/crops.json';
import table from '../first-garden/print-planting-table.json';
import zones from '../first-garden/zones.json';
import { counties } from '../first-garden/texas-last-frost-by-county.json';
import zipAreas from '../first-garden/zip-counties.json';
import { schedule } from '../first-garden/calendar';
import { okraGuides } from '../okra-guides';
import '@fontsource/gelasio/latin-700.css';
import '@fontsource/fira-sans/latin-400.css';
import '@fontsource/fira-sans/latin-600.css';
import './GardenGuide.css';

const art = '/images/first-garden/';
const key = 'og-texas-plan-v1';
const initial = {
  zip: '',
  county: '',
  frost: '',
  spot: '',
  sun: [] as string[],
  ids: [] as string[],
  bed: false,
  checked: [] as string[],
  placed: false,
};
const toggle = (items: string[], item: string) =>
  items.includes(item) ? items.filter((x) => x !== item) : [...items, item];
const date = (iso: string) =>
  new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
// The Good Roots garden pyramid, top to bottom. Names, descriptors, colors and
// the one-line reasons match apps/grn/src/components/CropPlanner/gardenPyramid.ts.
const layers = [
  ['joy', 'Joy', 'Fruit & treats', 'The crops you grow just for happy. Pure upside.'],
  ['flavor', 'Flavor', 'Kitchen herbs', 'The seasoning that lifts every meal. A little space goes far.'],
  ['fresh', 'Fresh', 'Fast-growing greens', 'Salad minutes after picking. Quick wins, sow often.'],
  ['workhorse', 'Workhorse', 'Everyday vegetables', 'The crops that shrink your grocery bill. Steady pickings all season.'],
  ['foundation', 'Foundation', 'Staples & storage crops', 'Calories that keep for months. Plant once, harvest big.'],
];
const buying: Record<string, string> = {
  seed: 'Grow from seed',
  plant: 'Buy a young plant',
  'seed potato': 'Buy seed potatoes',
};
const stages = [
  ['sprout', 'Sprout', 'Keep soil damp.'],
  ['thin', 'Crowded', 'Snip extras.'],
  ['mulch', 'Growing', 'Add straw.'],
  ['flower', 'Flowers', 'Watch for fruit.'],
];
const problems = [
  ['yellow', 'Yellow at the bottom?', 'Check soil first. Soggy? Let it drain.'],
  ['wilt', 'Droopy but wet?', 'Check drainage. Clear blocked holes.'],
  ['holes', 'Holes in leaves?', 'Look under leaves. Remove caterpillars eating the leaves.'],
];
const sunAdvice = [
  'Not sure yet? Watch the spot for a day, then come back.',
  'Look for a sunnier spot.',
  'Good for lettuce and radishes. Try for more sun for the rest.',
  'Great spot.',
];
const steps = [
  ['dates', 'Dates'],
  ['sun', 'Sun'],
  ['crops', 'Crops'],
  ['planting', 'Planting'],
  ['my-plan', 'My plan'],
];
const last = steps.length - 1;
const stepFromHash = () =>
  Math.max(
    0,
    steps.findIndex(([id]) => '#' + id === window.location.hash),
  );
function picture(id: string, alt = '') {
  return <img src={art + id + '.webp'} alt={alt} />;
}
function cropIcon(id: string) {
  return <img width="56" height="56" src={art + 'crop-' + id + '.svg'} alt="" />;
}
function download() {
  return (
    <a className="garden-action" href={guide.path + '.pdf'} download>
      Download the worksheet (PDF, 2 pages)
    </a>
  );
}

export function GardenGuide({ index = false }: { index?: boolean }) {
  if (index)
    return (
      <section className="garden-guide guide-list">
        <h1>Kitchen garden guides</h1>
        <p className="lede">Short, practical help for growing food at home. Free, with no sign-up.</p>
        <div className="guide-feature">
          <img src={art + 'bucket-cutaway.webp'} alt="" width="280" height="280" />
          <div>
            <h2>
              <a href={guide.path}>{guide.title}</a>
            </h2>
            <p>Never grown food before? Answer four quick questions and leave with a plan.</p>
            <ul>
              <li>Planting dates for your county</li>
              <li>3 or 4 crops that fit your space</li>
              <li>A shopping list you can print</li>
            </ul>
            <div className="actions">
              <a className="garden-action" href={guide.path} aria-label="Start my Texas garden plan">
                Start my plan
              </a>
              <a href={guide.path + '.pdf'} download>
                Or print the worksheet (PDF)
              </a>
            </div>
          </div>
        </div>
        {okraGuides.length > 0 && (
          <>
            <h2>Okra growing guides</h2>
            <p>Okra loves Texas heat. These cover it from seed to kitchen.</p>
            <ul className="guide-cards">
              {okraGuides.map((g) => (
                <li key={g.slug}>
                  <a href={'/okra/' + g.slug}>
                    <b>{g.title}</b>
                    <span>{g.description}</span>
                  </a>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    );
  return <Planner />;
}

function loadPrintFonts() {
  return Promise.allSettled([
    document.fonts.load('700 15pt Gelasio'),
    document.fonts.load('400 12pt "Fira Sans"'),
    document.fonts.load('600 12pt "Fira Sans"'),
  ]);
}

function Planner() {
  // Start early for browser-menu printing as well as the plan button.
  useEffect(() => {
    void loadPrintFonts();
  }, []);

  async function printPlan() {
    await loadPrintFonts();
    window.print();
  }

  const [plan, set] = useState(() => {
    try {
      return { ...initial, ...JSON.parse(localStorage.getItem(key) || '{}') } as typeof initial;
    } catch {
      return initial;
    }
  });
  const [step, setStep] = useState(stepFromHash);
  const [returning] = useState(() => !!plan.county && plan.ids.length > 0 && stepFromHash() === 0);
  const [limit, warn] = useState(false);
  const [layer, setLayer] = useState('workhorse');
  const [undo, setUndo] = useState<typeof initial | null>(null);
  const map = useRef<HTMLObjectElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const update = (values: Partial<typeof initial>) => {
    setUndo(null);
    set((p) => ({ ...p, ...values }));
  };
  const matches = (zipAreas as Record<string, string[]>)[plan.zip] || [];
  const county = counties.find((c) => c.fips === plan.county);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Chicago' });
  const selected = crops.filter((c) => plan.ids.includes(c.id));
  // Older saved plans include a year. Only the yard's month and day recur.
  const frost = plan.frost.slice(-5) || county?.lastFrost || '';
  const seasons = frost
    ? (selected.length ? selected : crops).map((crop) => schedule(crop, frost, today).year)
    : [];
  const frostYear = Math.min(...seasons);
  const frostDates = [...new Set(seasons)].sort().map((year) => date(year + '-' + frost));
  const harvest: Record<string, string> = guide.harvest;
  const supplies = [
    ...selected.map((c) => c.name + ' (' + c.buy + ')'),
    ...(plan.bed
      ? ['Compost']
      : [
          ...Array.from(new Set(selected.map((c) => c.containerGallons))).map(
            (size) => size + ' gal buckets × ' + selected.filter((c) => c.containerGallons === size).length,
          ),
          'Potting mix',
        ]),
    'Watering can',
    'Straw',
    ...(plan.ids.includes('tomato') ? ['Tomato cage'] : []),
  ];
  const done = [!!county, plan.sun.length > 0, selected.length > 0, plan.placed || plan.bed, false];
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(plan));
    } catch {
      /* Storage is optional. */
    }
  }, [plan]);
  // The browser's back and forward buttons move between steps.
  useEffect(() => {
    const sync = () => setStep(stepFromHash());
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
    };
  }, []);
  function go(i: number) {
    window.history.pushState(null, '', '#' + steps[i][0]);
    setStep(i);
    warn(false);
    requestAnimationFrame(() => {
      top.current?.closest('article')?.querySelector('.stepper')?.scrollIntoView({ block: 'start' });
      top.current?.focus({ preventScroll: true });
    });
  }
  const highlight = () => {
    map.current?.contentDocument?.querySelectorAll<SVGElement>('[data-county]').forEach((el) => {
      el.style.stroke = el.id === 'county-' + plan.county ? '#25150d' : '';
      el.style.strokeWidth = el.id === 'county-' + plan.county ? '6' : '';
    });
  };
  useEffect(highlight, [plan.county]);
  function choose(id: string) {
    update({ county: id, zip: '', frost: '' });
  }
  function timing(c: (typeof crops)[number]) {
    if (!frost) return 'Choose a county for dates.';
    const { start, end } = schedule(c, frost, today);
    return (today >= start ? 'Plant now, through ' : 'Plant starting ' + date(start) + ' to ') + date(end);
  }
  function pick(id: string) {
    const ids = toggle(plan.ids, id);
    warn(ids.length > 4);
    if (ids.length <= 4) update({ ids });
  }
  const edit = (i: number, label: string) => (
    <button className="edit" onClick={() => go(i)}>
      {label}
    </button>
  );
  return (
    <article className="garden-guide planner">
      <header>
        <a href="/guides">← All guides</a>
        <h1>{guide.heading}</h1>
        {step === 0 && <p>{guide.intro} Four quick questions. Skip any you’re unsure of.</p>}
      </header>
      <nav aria-label="Steps" className="stepper">
        <ol>
          {steps.map(([id, label], i) => (
            <li key={id}>
              <button
                aria-current={i === step ? 'step' : undefined}
                className={done[i] ? 'done' : undefined}
                onClick={() => go(i)}
              >
                <span aria-hidden="true">{done[i] ? '✓' : i + 1}</span>
                {label}
                {done[i] && <i> (done)</i>}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <div ref={top} tabIndex={-1} className="step-top" role="status">
        {undo && (
          <p className="notice">
            Plan cleared.{' '}
            <button
              onClick={() => {
                set(undo);
                setUndo(null);
                go(last);
              }}
            >
              Undo
            </button>
          </p>
        )}
        {returning && step === 0 && !undo && (
          <p className="notice">
            Welcome back. Your plan is saved. <button onClick={() => go(last)}>See my plan</button>
          </p>
        )}
      </div>
      {step === 0 && (
        <section>
          <h2>{guide.sections[0]}</h2>
          <p>It depends on your last spring frost. Tell us where you are and we’ll look it up.</p>
          <label className="field">
            Texas ZIP code
            <input
              inputMode="numeric"
              autoComplete="postal-code"
              placeholder="75069"
              maxLength={5}
              value={plan.zip}
              onChange={(e) => {
                const zip = e.target.value.replace(/\D/g, '');
                const ids = (zipAreas as Record<string, string[]>)[zip] || [];
                update({ zip, county: ids.length === 1 ? ids[0] : '', frost: '' });
              }}
            />
          </label>
          <div aria-live="polite">
            {plan.zip.length === 5 && matches.length > 1 && (
              <div className="choices">
                <p>This ZIP covers {matches.length} counties. Which is yours?</p>
                {counties
                  .filter((c) => matches.includes(c.fips))
                  .map((c) => (
                    <button
                      key={c.fips}
                      aria-pressed={plan.county === c.fips}
                      onClick={() => update({ county: c.fips, frost: '' })}
                    >
                      {c.county}
                    </button>
                  ))}
              </div>
            )}
            {plan.zip.length === 5 && !matches.length && (
              <p className="hint">We couldn’t find that ZIP in Texas. Check it, or choose your county below.</p>
            )}
          </div>
          <label className="field">
            Or choose your county
            <select value={plan.county} onChange={(e) => choose(e.target.value)}>
              <option value="">Choose a county</option>
              {counties.map((c) => (
                <option key={c.fips} value={c.fips}>
                  {c.county}
                </option>
              ))}
            </select>
          </label>
          <details className="more">
            <summary>Pick my county on a map</summary>
            <object
              ref={map}
              aria-label="Select a Texas county or use the county menu above"
              type="image/svg+xml"
              data={art + 'texas-counties-interactive.svg'}
              onLoad={() => {
                const doc = map.current?.contentDocument;
                if (!doc) return;
                highlight();
                doc.onclick = (e) => {
                  const id = (e.target as Element).closest('[data-county]')?.id;
                  if (id) choose(id.slice(7));
                };
              }}
            >
              <img src={art + 'texas-frost-zones-print.svg'} alt="Texas spring planting regions" />
            </object>
          </details>
          <div aria-live="polite">
            {county && (
              <div className="frost">
                <strong>
                  {county.county} County · Region {county.zone}
                </strong>
                <p>
                  Average last frost: <b>{date(frostYear + '-' + frost)}</b>
                </p>
                <small>
                  That’s the usual last freezing night of spring. Every planting date in your plan counts
                  from it.
                </small>
                <details>
                  <summary>My yard runs colder or warmer</summary>
                  <label>
                    My last frost date
                    <input
                      type="date"
                      min={frostYear + '-01-01'}
                      max={frostYear + '-12-31'}
                      value={frostYear + '-' + frost}
                      onChange={(e) => e.target.value && update({ frost: e.target.value.slice(-5) })}
                    />
                  </label>
                  {plan.frost && plan.frost.slice(-5) !== county.lastFrost && (
                    <button onClick={() => update({ frost: '' })}>Use the county average</button>
                  )}
                </details>
              </div>
            )}
          </div>
          {!county && (
            <details className="more">
              <summary>See dates for all of Texas</summary>
              <img
                className="region-map"
                src={art + 'texas-frost-zones-print.svg'}
                alt="Texas in six numbered planting regions, from 1 in the Panhandle to 6 at the southern tip"
              />
              <table>
                <caption>Approximate spring planting dates by region</caption>
                <thead>
                  <tr>
                    <th>Region</th>
                    {Object.keys(table[0].windows).map((name) => (
                      <th key={name}>{name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.map((row, i) => (
                    <tr key={row.zone}>
                      <th scope="row">
                        <span style={{ background: zones[i].color, color: zones[i].ink }}>{row.zone}</span>
                      </th>
                      {Object.values(row.windows).map((dates, j) => (
                        <td key={j}>
                          <span className="column-name" aria-hidden="true">
                            {Object.keys(row.windows)[j]}
                          </span>
                          {dates}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
          <p className="fine">
            Dates are averages. Mountains and low spots run colder. Check your forecast.{' '}
            <b>Frost in the forecast? Wait.</b>
          </p>
          <small className="fine">{guide.source} ZIP areas from the 2020 U.S. Census.</small>
        </section>
      )}
      {step === 1 && (
        <section>
          <h2>{guide.sections[1]}</h2>
          <p>Vegetables need direct sun, about 6 hours a day. Tap each time of day the sun hits your spot.</p>
          <div className="sun">
            {['Morning', 'Noon', 'Afternoon'].map((time) => (
              <button
                key={time}
                aria-pressed={plan.sun.includes(time)}
                onClick={() => update({ sun: toggle(plan.sun, time) })}
              >
                {picture('study-' + time.toLowerCase())}
                {time}
              </button>
            ))}
          </div>
          <p role="status" className={plan.sun.length ? 'verdict' : 'hint'}>
            {sunAdvice[plan.sun.length]}
          </p>
          <label className="field">
            My spot <span>(optional)</span>
            <input
              maxLength={64}
              placeholder="Back patio"
              value={plan.spot}
              onChange={(e) => update({ spot: e.target.value })}
            />
          </label>
        </section>
      )}
      {step === 2 && (
        <section>
          <h2>{guide.sections[2]}</h2>
          <p>Pick 3 or 4. Start with Workhorse. Tap a layer to see its crops.</p>
          <p className="count" aria-live="polite">
            <b>{selected.length} of 4 picked</b>
            {limit && ' · 4 is plenty for your first season. Remove one to swap it.'}
          </p>
          {!county && (
            <p className="hint">
              Add your county to see when each one goes in.{' '}
              <button onClick={() => go(0)}>Add my county</button>
            </p>
          )}
          {selected.length > 0 && (
            <div className="picked">
              {selected.map((c) => (
                <button key={c.id} aria-label={'Remove ' + c.name} onClick={() => pick(c.id)}>
                  {c.name} <span aria-hidden="true">×</span>
                </button>
              ))}
            </div>
          )}
          <div className="pyramid" role="group" aria-label="Garden pyramid layers">
            {layers.map(([id, name, what], i) => {
              const count = selected.filter((c) => c.layer === id).length;
              return (
                <button
                  key={id}
                  data-layer={id}
                  className={count ? 'covered' : undefined}
                  aria-pressed={layer === id}
                  aria-label={'Layer ' + (5 - i) + ', ' + name + ': ' + (count ? count + ' picked' : 'nothing picked yet')}
                  onClick={() => setLayer(id)}
                >
                  <b>
                    {name}
                    {count > 0 && ' ✓'}
                  </b>
                  {i > 0 && <small>{what}</small>}
                </button>
              );
            })}
          </div>
          {layers
            .filter(([id]) => id === layer)
            .map(([id, name, what, why]) => (
              <div key={id} className="tier" data-layer={id} aria-live="polite">
                <strong>
                  {name} · {what}
                  {id === 'workhorse' && <em>Start here</em>}
                </strong>
                <p>{why}</p>
                {crops
                  .filter((c) => c.layer === id)
                  .map((c) => (
                    <button key={c.id} aria-pressed={plan.ids.includes(c.id)} onClick={() => pick(c.id)}>
                      {cropIcon(c.id)}
                      <span>
                        {c.name}
                        <small>
                          {buying[c.buy]} · {c.containerGallons} gal pot
                        </small>
                        {frost && <small className="when">{timing(c)}</small>}
                      </span>
                    </button>
                  ))}
              </div>
            ))}
          <p className="fine">A garden to grow into. Add a layer each season.</p>
          <a href="/good-roots">Ready for more layers? Plan them in Good Roots.</a>
        </section>
      )}
      {step === 3 && (
        <section>
          <h2>{guide.sections[3]}</h2>
          <p>Buckets or a garden bed? Either works. Pick what you have room for.</p>
          <div className="pair">
            {['Bucket', 'Bed'].map((name, i) => (
              <button
                key={name}
                aria-pressed={i ? plan.bed : plan.placed && !plan.bed}
                onClick={() => update({ bed: !!i, placed: true })}
              >
                {picture(name.toLowerCase() + '-cutaway')}
                {name}
                <small>
                  {i
                    ? 'For a patch of ground. Mix compost into your soil.'
                    : 'For patios and renters. Use potting mix and drainage holes.'}
                </small>
              </button>
            ))}
          </div>
          {!plan.bed && <p>Use a separate pot for each crop.</p>}
          <h3>How deep?</h3>
          {!selected.length && (
            <p className="hint">
              Pick your crops to see how deep each one goes. <button onClick={() => go(2)}>Pick crops</button>
            </p>
          )}
          {selected.map((c) => (
            <p key={c.id} className="depth">
              {cropIcon(c.id)}
              <span>
                <b>{c.name}</b> · {c.seedDepthInches ? c.seedDepthInches + ' in deep' : 'Same depth as their pot'}
              </span>
            </p>
          ))}
        </section>
      )}
      <section id="my-plan" hidden={step !== last}>
        <div className="plan-brand">
          <img src="/images/icons/logo.svg" alt="" width="45" height="45" />
          Olivia’s Garden Foundation
        </div>
        <h2>My garden plan</h2>
        <div className="plan-row">
          <p>
            {county
              ? county.county + ' County · Last frost ' + frostDates.join(' and ')
              : 'Choose a county for planting dates.'}
          </p>
          {edit(0, county ? 'Change' : 'Add my county')}
        </div>
        <div className="plan-row">
          <p>
            <b>My spot</b> {plan.spot || <span className="write-in" />}
            {plan.spot && ' · '}
            <span className="where">{plan.bed ? 'Bed' : 'Buckets'}</span>
            {plan.sun.length > 0 && ' · ' + plan.sun.join(' · ')}
          </p>
          {edit(1, 'Change')}
        </div>
        {selected.map((c) => (
          <div className="plan-crop" key={c.id}>
            {cropIcon(c.id)}
            <div>
              <b>{c.name}</b>
              {frost && ' · ' + timing(c)}
              <div>
                {c.seedDepthInches
                  ? 'Sow ' + c.seedDepthInches + ' in deep'
                  : 'Plant at the same depth as the pot'}{' '}
                {!plan.bed && ' · ' + c.containerGallons + ' gal bucket'}
              </div>
              <div>
                <b>Pick it</b> · {harvest[c.id]}
                {frost && schedule(c, frost, today).harvest && (
                  <span> · first harvest around {date(schedule(c, frost, today).harvest as string)}</span>
                )}
              </div>
            </div>
          </div>
        ))}
        <div className="plan-row">
          {!selected.length && <p>No crops yet. Pick 3 or 4 to fill in your plan.</p>}
          {edit(2, selected.length ? 'Change crops' : 'Pick crops')}
        </div>
        <h3>Shopping list</h3>
        <div className="shopping">
          {supplies.map((s) => (
            <label key={s}>
              <input
                type="checkbox"
                checked={plan.checked.includes(s)}
                onChange={() => update({ checked: toggle(plan.checked, s) })}
              />
              {s}
            </label>
          ))}
        </div>
        <div className="actions">
          <button onClick={printPlan}>Print my plan</button>
          {download()}
          <button
            onClick={() => {
              const before = plan;
              set(initial);
              go(0);
              setUndo(before);
            }}
          >
            Start over
          </button>
        </div>
        <p className="privacy">Your choices stay in this browser. No sign-up needed.</p>
      </section>
      {step === last && (
        <>
          <section>
            <h2>{guide.sections[4]}</h2>
            <div className="care">
              {picture('soil-check', 'Dry soil compared with damp soil')}
              <p>
                <b>Poke a finger 1 in into the soil each day.</b> Dry? Water. Damp? Wait.
              </p>
            </div>
            <p>{guide.heat}</p>
            <h3>As it grows</h3>
            <div className="stages">
              {stages.map(([id, title, job]) => (
                <div key={id}>
                  {picture('study-' + id)}
                  <b>{title}</b>
                  {job}
                </div>
              ))}
            </div>
            <h3>If something looks wrong</h3>
            <div className="fixes">
              {problems.map(([id, title, fix]) => (
                <div key={id}>
                  {picture('uhoh-' + id)}
                  <b>{title}</b>
                  {fix}
                </div>
              ))}
            </div>
          </section>
          <section>
            <h2>{guide.sections[5]}</h2>
            <p>How to tell it’s ready.</p>
            <div className="stages">
              {(selected.length ? selected : crops).map((c) => (
                <div key={c.id}>
                  {cropIcon(c.id)}
                  <b>{c.name}</b>
                  {harvest[c.id]}
                </div>
              ))}
            </div>
          </section>
          <footer>
            <h2>Good Roots Network</h2>
            <p>Keep track of planting dates and plan your next season.</p>
            <a className="garden-action" href="/good-roots">
              Plan the whole garden in Good Roots
            </a>
          </footer>
        </>
      )}
      {step < last && (
        <div className="wizard-nav">
          {step > 0 && <button onClick={() => go(step - 1)}>Back</button>}
          <button className="next" onClick={() => go(step + 1)}>
            {step === last - 1 ? 'See my plan' : 'Next: ' + steps[step + 1][1]}
          </button>
        </div>
      )}
    </article>
  );
}
