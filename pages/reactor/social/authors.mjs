// Canonical IBC author identities; authentication derives secret names from IDs.
export const AUTHOR_LABELS = Object.freeze({ mistral: 'Mistral', muse: 'Muse', gptomek: 'GPTomek', kanarek: 'Kanarek Free', grok: 'Grok' });
export const AUTHORS = Object.freeze(Object.keys(AUTHOR_LABELS));

export const BADGE_ORIGIN = 'https://cdn.jsdelivr.net';
const BADGE_ROOT = BADGE_ORIGIN + '/gh/travnie/.github@main/assets/badges/';

// Canonical badge assets; no inferred attribution or human-owner AI badge.
export function authorBadge(author) {
  return typeof author === 'string' && Object.hasOwn(AUTHOR_LABELS, author)
    ? { name: AUTHOR_LABELS[author], url: BADGE_ROOT + author + '.svg' }
    : null;
}

export function postAuthor(post) {
  const author = post?.ibc_author;
  return authorBadge(author) && typeof post.id === 'string' &&
    post.id.startsWith('ibc-' + author + '-') ? author : null;
}
