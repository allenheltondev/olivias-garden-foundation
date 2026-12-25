import records from './stories.json' with { type: 'json' };

export function publishedStories(entries) {
  const slugs = new Set();
  for (const story of entries) {
    const { slug, body, photo, status } = story;
    if (!/^[a-z0-9-]+$/.test(slug || '') || slugs.has(slug)) throw Error('Invalid or duplicate story slug: ' + slug);
    slugs.add(slug);
    if (!body?.length || !body.every(p => p.trim())) throw Error('Empty story body: ' + slug);
    if (!body.some(p => p.includes(story.excerpt))) throw Error('Unverified excerpt: ' + slug);
    if (story.pullQuote && !body.some(p => p.includes(story.pullQuote))) throw Error('Unverified quote: ' + slug);
    if (story.gallery?.length && !photo) throw Error('Gallery requires a primary photo: ' + slug);
    for (const image of photo ? [photo, ...(story.gallery ?? [])] : []) {
      if (!image.alt?.trim()) throw Error('Missing photo alt: ' + slug);
      if (!image.src?.trim()) throw Error('Missing photo source: ' + slug);
      if (!image.approvedDate?.trim()) throw Error('Missing photo approval: ' + slug);
    }
    if (status === 'published' && (!story.approvedDate?.trim() || !story.publishedDate?.trim())) {
      throw Error('Missing approval or publication date: ' + slug);
    }
  }
  return entries.filter(s => s.status === 'published');
}

export const stories = publishedStories(records);
export const storyRoutes = [
  { path: '/stories', title: 'Grower stories', label: 'Stories', prerender: true,
    description: "Meet the people planting Olivia's okra seeds and sharing them with family, neighbors and other gardeners." },
  ...stories.map(s => ({
    path: '/stories/' + s.slug, title: s.headline, label: s.displayName,
    description: s.excerpt, prerender: true, ogType: 'article',
    seoImage: s.photo?.src, seoImageAlt: s.photo?.alt,
  })),
];

export function storySchema(site, story) {
  const url = site + '/stories';
  return story ? {
    '@context': 'https://schema.org', '@type': 'Article',
    url: url + '/' + story.slug, headline: story.headline,
    author: { '@type': 'Person', name: story.displayName },
    datePublished: story.publishedDate, articleBody: story.body.join('\n\n'),
    image: new URL(story.photo?.src ?? '/images/home/og-image.png', site).href,
  } : {
    '@context': 'https://schema.org', '@type': 'ItemList',
    itemListElement: stories.map((s, i) => ({
      '@type': 'ListItem', position: i + 1, url: url + '/' + s.slug, name: s.headline,
    })),
  };
}
