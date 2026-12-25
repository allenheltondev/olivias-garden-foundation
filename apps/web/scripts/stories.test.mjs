import assert from 'node:assert/strict';
import test from 'node:test';
import { publishedStories, stories } from '../src/site/stories.mjs';
import { seoRoutes } from './seo-data.mjs';

test('only publish complete, approved, uniquely addressed stories', () => {
  const [story] = stories;
  for (const patch of [
    { approvedDate: ' ' }, { publishedDate: '' }, { body: [] },
    { body: [' '] }, { photo: { src: '/garden.jpg', alt: ' ' } },
    { pullQuote: 'Unapproved quote' },
    { excerpt: 'Unapproved copy' },
  ]) {
    assert.throws(() => publishedStories([{ ...story, ...patch }]));
  }
  assert.throws(() => publishedStories([story, story]), /duplicate/);
  assert.deepEqual(publishedStories([{ ...story, status: 'approved' }]), []);
});

test('prerender the index and each published article with exact paragraphs', () => {
  const index = seoRoutes.find(r => r.path === '/stories').extraJsonLd[0].data;
  assert.equal(index['@type'], 'ItemList');
  assert.equal(index.itemListElement.length, stories.length);
  for (const story of stories) {
    const route = seoRoutes.find(r => r.path === '/stories/' + story.slug);
    const article = route.extraJsonLd[0].data;
    assert.equal(article['@type'], 'Article');
    assert.equal(article.articleBody, story.body.join('\n\n'));
    assert.ok(index.itemListElement.some(item => item.url === article.url));
  }
});
