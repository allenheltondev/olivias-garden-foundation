import { useState } from 'react';
import { CtaButton, PageHero, Section } from '../chrome';
import { stories, type Story } from '../stories.mjs';
import './Stories.css';

const themes = [...new Set(stories.flatMap(s => s.themes))];

function byline(story: Story) {
  return [story.displayName, story.location].filter(Boolean).join(', ');
}

function StoryCard({ story }: { story: Story }) {
  return (
    <article className="grower-card">
      {story.photo ? <img src={story.photo.src} alt={story.photo.alt} /> :
        <img className="grower-seedling" src="/images/icons/seedling.webp" alt="" />}
      <h3>{story.headline}</h3>
      <p>{story.excerpt}</p>
      <strong>{byline(story)}</strong>
      <a href={'/stories/' + story.slug}>Read {story.displayName}’s story</a>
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
  const [filter, setFilter] = useState('All');
  const matches = stories.filter(s => filter === 'All' || s.themes.includes(filter));
  return (
    <>
      <PageHero title="Olivia's garden is growing in a lot of places now."
        body="These growers have given us permission to share their words here." />
      <Section title="Grower stories">
        <div className="grower-actions" role="group" aria-label="Filter stories by theme">
          {['All', ...themes].map(theme => (
            <button type="button" key={theme} aria-pressed={theme === filter}
              onClick={() => setFilter(theme)}>{theme}</button>
          ))}
        </div>
        <p role="status">{matches.length} {matches.length === 1 ? 'story' : 'stories'}</p>
        <div className="grower-grid">
          {matches.map(story => <StoryCard key={story.slug} story={story} />)}
        </div>
      </Section>
      <StoryActions />
    </>
  );
}

export function StoryPage({ story }: { story: Story }) {
  const next = stories[(stories.indexOf(story) + 1) % stories.length];
  const { photo, publishedDate } = story;
  return (
    <>
      <PageHero title={story.headline} body={byline(story)} />
      <article className="grower-body">
        <time dateTime={publishedDate}>{publishedDate}</time> · {story.themes.join(' · ')}
        {photo && (
          <figure>
            <img src={photo.src} alt={photo.alt} />
            <figcaption>{[photo.caption, photo.credit].filter(Boolean).join(' · ')}</figcaption>
          </figure>
        )}
        {story.body.map(p => <p key={p}>{p}</p>)}
        <nav className="grower-actions" aria-label="More grower stories">
          <a href="/stories">All stories</a>
          {next !== story && <a href={'/stories/' + next.slug}>Read {next.displayName}’s story next</a>}
        </nav>
      </article>
      <StoryActions />
    </>
  );
}
