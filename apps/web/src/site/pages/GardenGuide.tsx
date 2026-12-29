import { useState, useEffect, useRef } from 'react';
import guide from '../texas-garden.json';
import crops from '../first-garden/crops.json';
import table from '../first-garden/print-planting-table.json';
import zones from '../first-garden/zones.json';
import { counties } from '../first-garden/texas-last-frost-by-county.json';
import zipAreas from '../first-garden/zip-counties.json';
import { schedule } from '../first-garden/calendar';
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
  days: [] as string[],
  planted: '',
  picked: '',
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
const layers = [
  ['joy', 'Joy'],
  ['flavor', 'Flavor'],
  ['fresh', 'Fresh'],
  ['workhorse', 'Workhorse · Start here'],
  ['foundation', 'Foundation'],
];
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
function picture(id: string, alt = '') {
  return <img loading="lazy" src={art + id + '.webp'} alt={alt} />;
}
function cropIcon(id: string) {
  return <img width="56" height="56" src={art + 'crop-' + id + '.svg'} alt="" />;
}
function heading(i: number) {
  return (
    <h2>
      <span>{i}</span>
      {guide.sections[i - 1]}
    </h2>
  );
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
      <section className="garden-guide">
        <h1>Kitchen garden guides</h1>
        <img
          className="garden-landscape"
          src="/images/responsive/home/sunset-garden-768.avif"
          alt="Raised garden beds at sunset"
        />
        <h2>
          <a href={guide.path}>{guide.title}</a>
        </h2>
        <p>{guide.description}</p>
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
  const [week, setWeek] = useState(0);
  const [limit, warn] = useState(false);
  const map = useRef<HTMLObjectElement>(null);
  const update = (values: Partial<typeof initial>) => set((p) => ({ ...p, ...values }));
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
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(plan));
    } catch {
      /* Storage is optional. */
    }
  }, [plan]);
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
  return (
    <article className="garden-guide planner">
      <header>
        <a href="/guides">Kitchen garden guides</a>
        <h1>My first Texas garden</h1>
        <p>{guide.intro}</p>
        {download()} <a href="#my-plan">My garden plan ↓</a>
      </header>
      <section>
        {heading(1)}
        <div className="locations">
          <label>
            Texas ZIP code
            <input
              inputMode="numeric"
              autoComplete="off"
              maxLength={5}
              value={plan.zip}
              onChange={(e) => {
                const zip = e.target.value.replace(/\D/g, '');
                const ids = (zipAreas as Record<string, string[]>)[zip] || [];
                update({ zip, county: ids.length === 1 ? ids[0] : '', frost: '' });
              }}
            />
          </label>
          <label>
            Texas county
            <select
              value={plan.county}
              onChange={(e) => {
                const id = e.target.value;
                if (matches.includes(id)) update({ county: id, frost: '' });
                else choose(id);
              }}
            >
              <option value="">Choose a county</option>
              {matches.length > 1 && (
                <optgroup label="Counties in this ZIP">
                  {counties
                    .filter((c) => matches.includes(c.fips))
                    .map((c) => (
                      <option key={c.fips} value={c.fips}>
                        {c.county}
                      </option>
                    ))}
                </optgroup>
              )}
              <optgroup label="Texas counties">
                {counties
                  .filter((c) => matches.length <= 1 || !matches.includes(c.fips))
                  .map((c) => (
                    <option key={c.fips} value={c.fips}>
                      {c.county}
                    </option>
                  ))}
              </optgroup>
            </select>
          </label>
        </div>
        <div aria-live="polite">
          {plan.zip.length === 5 && !county && (
            <p>
              {matches.length
                ? 'This ZIP covers multiple counties. Choose yours above.'
                : 'ZIP not found. Choose your Texas county instead.'}
            </p>
          )}
          {county && (
            <div className="frost">
              <strong>
                {county.county} County · Region {county.zone}
              </strong>
              <p>Average last frost: {date(frostYear + '-' + county.lastFrost)}</p>
              <label>
                Know your yard runs colder? Change it.
                <input
                  type="date"
                  min={frostYear + '-01-01'}
                  max={frostYear + '-12-31'}
                  value={frostYear + '-' + frost}
                  onChange={(e) => update({ frost: e.target.value.slice(-5) })}
                />
              </label>
              <small>The month and day apply to each planting season.</small>
            </div>
          )}
        </div>
        <div className="regional">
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
          <div>
            {county ? (
              <div className="county-dates">
                <h3>{county.county} County planting dates</h3>
                {(selected.length ? selected : crops).map((crop) => (
                  <p key={crop.id}>
                    <b>{crop.name}</b> · {timing(crop)}
                  </p>
                ))}
              </div>
            ) : (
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
            )}
            <p>
              Dates are averages. Mountains and low spots run colder. Check your forecast.{' '}
              <b>Frost in the forecast? Wait.</b>
            </p>
            <small>{guide.source} ZIP areas from the 2020 U.S. Census.</small>
          </div>
        </div>
      </section>
      <section>
        {heading(2)}
        <p>Check for direct sun. Aim for 6+ hours a day.</p>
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
        <p role="status">
          {
            [
              'Look for a sunnier spot.',
              'Look for a sunnier spot.',
              'Good for lettuce and radishes. Try for more sun for the rest.',
              'Great spot.',
            ][plan.sun.length]
          }
        </p>
        <label>
          My spot
          <input maxLength={64} value={plan.spot} onChange={(e) => update({ spot: e.target.value })} />
        </label>
      </section>
      <section>
        {heading(3)}
        <p>Pick 3 or 4. Start with Workhorse.</p>
        {layers.map(([id, name]) => (
          <div key={id} className={'tier ' + id}>
            <strong>{name}</strong>
            {crops
              .filter((c) => c.layer === id)
              .map((c) => (
                <button
                  key={c.id}
                  aria-pressed={plan.ids.includes(c.id)}
                  onClick={() => {
                    const ids = toggle(plan.ids, c.id);
                    warn(ids.length > 4);
                    if (ids.length <= 4) update({ ids });
                  }}
                >
                  {cropIcon(c.id)}
                  <span>
                    {c.name}
                    <small>
                      {c.buy}, {c.containerGallons} gal
                    </small>
                  </span>
                </button>
              ))}
          </div>
        ))}
        <p>A garden to grow into. Add a layer each season.</p>
        <a href="/good-roots">Ready for more layers? Plan them in Good Roots.</a>
        <div aria-live="polite">
          {limit && <p>4 is plenty for your first season.</p>}
          {!county && <p>Choose a county above for planting dates.</p>}
        </div>
      </section>
      <section>
        {heading(4)}
        <div className="pair">
          {['Bucket', 'Bed'].map((name, i) => (
            <button key={name} aria-pressed={plan.bed === !!i} onClick={() => update({ bed: !!i })}>
              {picture(name.toLowerCase() + '-cutaway')}
              {name}
              <small>{i ? 'Mix compost into your soil.' : 'Use potting mix and drainage holes.'}</small>
            </button>
          ))}
        </div>
        {!plan.bed && <p>Use a separate pot for each crop.</p>}
        {!selected.length && <p>Choose crops above to see planting depths.</p>}
        {selected.map((c) => (
          <p key={c.id}>
            <b>{c.name}</b> · {c.seedDepthInches ? c.seedDepthInches + ' in deep' : 'Same depth as their pot'}
          </p>
        ))}
        <label>
          I planted on
          <input type="date" value={plan.planted} onChange={(e) => update({ planted: e.target.value })} />
        </label>
      </section>
      <section>
        {heading(5)}
        <p>{guide.heat}</p>
        <div className="stages">
          {stages.map(([id, title, job]) => (
            <div key={id}>
              {picture('study-' + id)}
              <b>{title}</b>
              {job}
            </div>
          ))}
        </div>
        <div className="pair">
          <div>
            {picture('soil-check', 'Dry soil compared with damp soil')}
            <b>Dry 1 in down? Water. Damp? Wait.</b>
          </div>
          <div>
            Check soil daily. Mark a drop.
            <div className="week-nav">
              <button disabled={!week} onClick={() => setWeek(week - 1)}>
                Previous
              </button>
              <b aria-live="polite">Week {week + 1}</b>
              <button disabled={week === 7} onClick={() => setWeek(week + 1)}>
                Next
              </button>
            </div>
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className={i === week ? 'week active' : 'week'}>
                <span>Week {i + 1}</span>
                {Array.from({ length: 7 }, (_, j) => {
                  const day = 'Week ' + (i + 1) + ', day ' + (j + 1);
                  return (
                    <button
                      key={day}
                      aria-label={day}
                      aria-pressed={plan.days.includes(day)}
                      onClick={() => update({ days: toggle(plan.days, day) })}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        <div className="fixes">
          {problems.map(([id, title, fix]) => (
            <details key={id}>
              <summary>
                {picture('uhoh-' + id)}
                {title}
              </summary>
              {fix}
            </details>
          ))}
        </div>
      </section>
      <section>
        {heading(6)}
        {!selected.length && <p>Choose crops above to see when to harvest.</p>}
        <div className="stages">
          {selected.map((c) => {
            const estimate = frost && schedule(c, frost, today).harvest;
            return (
              <div key={c.id}>
                {cropIcon(c.id)}
                <b>{c.name}</b>
                {harvest[c.id]}
                {estimate && (
                  <small>First harvest around {date(estimate)} if planted at the start of the window.</small>
                )}
              </div>
            );
          })}
        </div>
        <label>
          My first harvest
          <input type="date" value={plan.picked} onChange={(e) => update({ picked: e.target.value })} />
        </label>
      </section>
      <section id="my-plan">
        <div className="plan-brand">
          <img src="/images/icons/logo.svg" alt="" width="45" height="45" />
          Olivia’s Garden Foundation
        </div>
        <h2>My garden plan</h2>
        <p>
          {county
            ? county.county + ' County · Last frost ' + frostDates.join(' and ')
            : 'Choose a county for planting dates.'}
        </p>
        <p>
          <b>My spot</b> {plan.spot || <span className="write-in" />} · {plan.bed ? 'Bed' : 'Buckets'}
          {plan.sun.length > 0 && ' · ' + plan.sun.join(' · ')}
        </p>
        {selected.map((c) => (
          <div className="plan-crop" key={c.id}>
            {cropIcon(c.id)}
            <div>
              <b>{c.name}</b> · {timing(c)}
              <div>
                {c.seedDepthInches
                  ? 'Sow ' + c.seedDepthInches + ' in deep'
                  : 'Plant at the same depth as the pot'}{' '}
                · {c.containerGallons} gal bucket
              </div>
              <div>
                <b>Pick it</b> · {harvest[c.id]}
              </div>
            </div>
          </div>
        ))}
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
              set(initial);
              setWeek(0);
              warn(false);
            }}
          >
            Start over
          </button>
        </div>
        <p className="privacy">Your choices stay in this browser. No sign-up needed.</p>
      </section>
      <footer>
        <h2>Good Roots Network</h2>
        <p>Keep track of planting dates and plan your next season.</p>
        <a className="garden-action" href="/good-roots">
          Plan the whole garden in Good Roots
        </a>
      </footer>
    </article>
  );
}
