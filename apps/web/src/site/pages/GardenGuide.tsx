import guide from '../texas-garden.json';
import './GardenGuide.css';

export function GardenGuide({ index = false }: { index?: boolean }) {
  if (index) return (
    <section className="garden-guide">
      <h1>Kitchen garden guides</h1>
      <img className="garden-landscape" src="/images/responsive/home/sunset-garden-768.avif" alt="Raised garden beds at sunset" />
      <h2><a href={guide.path}>{guide.title}</a></h2>
      <p>{guide.description}</p>
    </section>
  );

  return (
    <article className="garden-guide">
      <a href="/guides">Kitchen garden guides</a>
      <div className="garden-lead">
        <h1>{guide.title}</h1>
        <img src="/images/responsive/okra/guides/how-to-grow-okra/okra-plants-in-backyard-garden-768.avif" alt="Rows of vegetables in a sunny fenced backyard" />
      </div>
      <p>{guide.intro}</p>
      <aside>
        <img src="/images/responsive/good-roots/app-garden-map-480.avif" alt="Garden beds laid out in the Good Roots planner" />
        <div>
          <h2>What can you plant this week?</h2>
          <p>Use the free Good Roots Network planner to choose crops for your location, plan your space and track what you plant.</p>
          <a className="og-button og-button--primary og-button--md" href="/good-roots">Plan my garden with Good Roots Network</a>
        </div>
      </aside>
      <a href={guide.path + '.pdf'} download>Download the printable checklist (PDF, 3 pages)</a>
      <div className="planting-dates">
        <h2>{guide.map.title}</h2>
        <p>{guide.map.note}</p>
        <div className="planting-chart">
          <img src={guide.map.image} width="650" height="600" alt="Eight Texas regions for spring bush bean sowing. Dates for each region follow in the table." />
          <table>
            <caption>Approximate sowing starts</caption>
            <thead><tr><th>Region</th><th>Bush beans</th><th>Radishes</th></tr></thead>
            <tbody>
              {guide.map.regions.map(({ region, city, beans, radishes, source }, i) => (
                <tr key={region}><th scope="row">{i + 1}. {region}<br /><a href={source}>{city}</a></th><td>{beans}</td><td>{radishes}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>{guide.map.key}</p>
        <h3>What to watch for in your area</h3>
        <ol className="regional-tips">
          {guide.map.regions.map(({ city, tip }) => <li key={city}><strong>{city}</strong> — {tip}</li>)}
        </ol>
        <a href="/good-roots">Plan your next planting with Good Roots Network</a>
      </div>
      <a href={guide.county}>Find your Texas A&amp;M AgriLife county office</a>
      {guide.sections.map(({ title, steps, image, alt, caption }) => (
        <section key={title}>
          <figure>
            <img loading="lazy" src={image} alt={alt} />
            <figcaption>{caption}</figcaption>
          </figure>
          <div>
            <h2>{title}</h2>
            {steps.map(step => <label key={step}><input type="checkbox" />{step}</label>)}
          </div>
        </section>
      ))}
      <h2>Growing okra in Texas?</h2>
      {guide.links.map(([label, href]) => <a key={href} href={href}>{label}</a>)}
    </article>
  );
}
