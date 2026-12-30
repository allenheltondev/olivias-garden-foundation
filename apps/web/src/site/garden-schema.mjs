export function gardenSchema(siteUrl, image, garden) {
  return {
    '@context': 'https://schema.org', '@type': 'Article', headline: garden.title,
    description: garden.description, mainEntityOfPage: siteUrl + garden.path,
    articleSection: garden.sections, inLanguage: 'en-US',
    datePublished: garden.datePublished, dateModified: garden.dateModified,
    isAccessibleForFree: true,
    associatedMedia: { '@type': 'DigitalDocument', encodingFormat: 'application/pdf', url: siteUrl + garden.path + '.pdf' },
    author: { '@type': 'Organization', name: "Olivia's Garden Foundation" },
    image: new URL(image, siteUrl).href,
  };
}
