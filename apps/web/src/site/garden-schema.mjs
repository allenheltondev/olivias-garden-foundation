import garden from './texas-garden.json' with { type: 'json' };

export function gardenSchema(siteUrl, image) {
  return {
    '@context': 'https://schema.org', '@type': 'Article', headline: garden.title,
    description: garden.description, mainEntityOfPage: siteUrl + garden.path,
    author: { '@type': 'Organization', name: "Olivia's Garden Foundation" },
    image: new URL(image, siteUrl).href,
  };
}
