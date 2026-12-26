import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CtaButton, PageHero, Section } from '../chrome';
import { stories, type Story } from '../stories.mjs';
import './Stories.css';

const themes = [...new Set(stories.flatMap(s => s.themes))];

const lead = stories.find(s => s.featured && s.pullQuote);
const icons = ['seedling', 'pot', 'trowel', 'hands'];
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

function useStoryFilter() {
  const [params, setParams] = useSearchParams();
  const filter = themes.find(theme => theme === params.get('theme')) ?? 'All';
  const matches = stories.filter(s => filter === 'All' || s.themes.includes(filter));
  const query = filter === 'All' ? '' : '?' + new URLSearchParams({ theme: filter });

  function select(theme: string) {
    const updated = new URLSearchParams(params);
    if (theme === 'All') updated.delete('theme');
    else updated.set('theme', theme);
    setParams(updated, { replace: true });
  }

  return { filter, matches, query, select };
}

function byline(story: Story) {
  return [story.displayName, story.location].filter(Boolean).join(', ');
}

function StoryCard({ story, query = '' }: { story: Story; query?: string }) {
  const icon = icons[stories.indexOf(story) % icons.length];
  return (
    <article className="grower-card">
      {story.photo ? <img className="grower-cover" loading="lazy" src={story.photo.src} alt={story.photo.alt} /> :
        <img className="grower-seedling" src={`/images/icons/${icon}.webp`} alt="" />}
      <h3>{story.headline}</h3>
      <p>{story.excerpt}</p>
      <strong>{byline(story)}</strong>
      <a href={'/stories/' + story.slug + query}>Read {story.displayName}’s story</a>
    </article>
  );
}

export function Showcase({ slug }: { slug?: string }) {
  const selected = stories.filter(s => slug ? s.slug === slug : s.featured);
  if (!selected.length) return null;
  return (
    <Section title={slug ? 'From a grower' : 'Meet the growers'}>
      <div className="grower-grid">
        {selected.map(story => <StoryCard story={story} key={story.slug} />)}
      </div>
      <a href="/stories">Browse all grower stories</a>
    </Section>
  );
}

function StoryActions() {
  return (
    <Section title="Grow with us">
      <div className="grower-actions">
        <CtaButton href="/okra">Get free okra seeds</CtaButton>
        <a href="https://oliviasgarden.org/okra">Upload summer photos</a>
        <a href="/contact">Share your story</a>
        <a href="/donate">Donate</a>
      </div>
    </Section>
  );
}

export function StoriesPage() {
  const { filter, matches, query, select } = useStoryFilter();
  return (
    <>
      <PageHero title="Olivia's garden is growing in a lot of places now."
        body="Growers shared these stories with permission."
        aside={lead && filter === 'All' && (
          <figure className="grower-quote">
            {lead.photo && <img src={lead.photo.src} alt={lead.photo.alt} />}
            <blockquote>“{lead.pullQuote}”</blockquote>
            <figcaption>
              {byline(lead)} · <a href={'/stories/' + lead.slug}>Read {lead.displayName}’s story</a>
            </figcaption>
          </figure>
        )} />
      <Section title="Grower stories">
        <label className="grower-select">
          Theme
          <select value={filter} onChange={event => select(event.target.value)}>
            {['All', ...themes].map(theme => <option key={theme}>{theme}</option>)}
          </select>
        </label>
        <div className="grower-actions grower-filters" role="group" aria-label="Filter stories by theme">
          {['All', ...themes].map(theme => (
            <button type="button" key={theme} aria-pressed={theme === filter}
              onClick={() => select(theme)}>{theme}</button>
          ))}
        </div>
        <p role="status">{matches.length} {matches.length === 1 ? 'story' : 'stories'}</p>
        <div className="grower-grid">
          {matches.map(story => <StoryCard query={query} key={story.slug} story={story} />)}
        </div>
      </Section>
      <StoryActions />
    </>
  );
}

function StoryGallery({ story }: { story: Story }) {
  const [selected, setSelected] = useState(0);
  if (!story.photo) return null;
  const photos = [story.photo, ...(story.gallery ?? [])];
  const photo = photos[selected];
  return (
    <div className="grower-gallery">
      <figure aria-live="polite" aria-atomic="true">
        <img src={photo.src} alt={photo.alt} />
        <figcaption>{[photo.caption, photo.credit].filter(Boolean).join(' · ')}</figcaption>
      </figure>
      {photos.length > 1 && (
        <div role="group" aria-label="Choose a garden photo">
          {photos.map((image, index) => (
            <button key={image.src} type="button" aria-pressed={selected === index}
              aria-label={`Photo ${index + 1} of ${photos.length}: ${image.alt}`}
              onClick={() => setSelected(index)}>
              <img loading="lazy" src={image.src} alt="" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function StoryPage({ story }: { story: Story }) {
  const { matches, query, filter } = useStoryFilter();
  const next = matches[(matches.indexOf(story) + 1) % matches.length];
  const { publishedDate } = story;
  return (
    <>
      <PageHero title={story.headline} body={byline(story)} />
      <article className="grower-body">
        {publishedDate && <><time dateTime={publishedDate}>{dateFormat.format(new Date(publishedDate))}</time> · </>}{story.themes.join(' · ')}
        <StoryGallery key={story.slug} story={story} />
        {story.body.map(p => <p key={p}>{p}</p>)}
        <nav className="grower-actions grower-nav" aria-label="More grower stories">
          <a href={'/stories' + query}>← {filter === 'All' ? 'All stories' : filter + ' stories'}</a>
          {next !== story && (
            <a className="grower-next" href={'/stories/' + next.slug + query}>
              Next story · {next.displayName} →
              <strong>{next.headline}</strong>
            </a>
          )}
        </nav>
      </article>
      <StoryActions />
    </>
  );
}
