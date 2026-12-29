import guide from '../texas-garden.json';
import './GardenGuide.css';

export function GardenGuide({ index = false }: { index?: boolean }) {
  if (index) return (
    <section className="garden-guide">
      <h1>Kitchen garden guides</h1>
      <h2><a href={guide.path}>{guide.title}</a></h2>
      <p>{guide.description}</p>
    </section>
  );

  return (
    <article className="garden-guide">
      <a href="/guides">Kitchen garden guides</a>
      <h1>{guide.title}</h1>
      <p>{guide.intro}</p>
      <aside>
        <h2>What can you plant this week?</h2>
        <p>Use the free Good Roots Network planner to choose crops for your location, plan your space and track what you plant.</p>
        <a className="og-button og-button--primary og-button--md" href="/good-roots">Plan my garden with Good Roots Network</a>
      </aside>
      <a href={guide.path + '.pdf'} download>Download the printable checklist (PDF, 1 page)</a>
      {guide.sections.map(({ title, steps }) => (
        <section key={title}>
          <h2>{title}</h2>
          {steps.map(step => <label key={step}><input type="checkbox" />{step}</label>)}
        </section>
      ))}
      <h2>Growing okra in Texas?</h2>
      {guide.links.map(([label, href]) => <a key={href} href={href}>{label}</a>)}
    </article>
  );
}
