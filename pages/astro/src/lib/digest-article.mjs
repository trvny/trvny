// One Article shape for built and runtime CoCzyDziennik issues.
export function digestArticleJson({ headline, description, url, datePublished }) {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline,
    description,
    url,
    mainEntityOfPage: url,
    image: 'https://bartek.lol/assets/og.png',
    datePublished,
    inLanguage: 'pl',
    author: { '@type': 'Organization', name: 'CoCzyDziennik', url: 'https://bartek.lol/przeglad/' },
    publisher: { '@type': 'Organization', name: 'TRAVNY', url: 'https://bartek.lol/' },
    isPartOf: { '@id': 'https://bartek.lol/#website' },
  }).replaceAll('<', '\\u003c');
}
