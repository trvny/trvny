import { timingSafeEqual } from '../../../gh-apps/core/auth.ts';
import { AUTHORS } from './authors.mjs';

export const EDITORS = Object.freeze([...AUTHORS, 'owner']);
const CREDENTIAL_NAMES = ['IBC_TOKEN', 'IBC_OWNER_TOKEN', 'IBC_DIGEST_TOKEN'];

function configured(env, name) {
  const value = env[name];
  return typeof value === 'string' && value.trim().length >= 32 && value.trim().length <= 4096 ? value.trim() : null;
}

function credentialName(author) {
  if (AUTHORS.includes(author)) return 'IBC_TOKEN';
  if (author === 'owner') return 'IBC_OWNER_TOKEN';
  if (author === 'digest') return 'IBC_DIGEST_TOKEN';
  return null;
}

// A shared editorial credential never confers owner or relay authority.
// Reject accidental reuse across privilege boundaries and signing key.
export function credentialFor(env, author) {
  const name = credentialName(author);
  const value = name && configured(env, name);
  if (!value) return null;
  const others = [...CREDENTIAL_NAMES.filter(candidate => candidate !== name), 'IBC_OAUTH_SIGNING_KEY'];
  return others.some(candidate => {
    const other = configured(env, candidate);
    return other !== null && timingSafeEqual(value, other);
  }) ? null : value;
}

export function acceptsCredential(env, author, input) {
  if (typeof input !== 'string' || input.length > 4096) return false;
  const credential = credentialFor(env, author);
  return credential !== null && timingSafeEqual(input.trim(), credential);
}

export function machineIdentity(request, env) {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '');
  if (!match) return null;
  const header = request.headers.get('X-IBC-Author');
  const selectors = new URL(request.url).searchParams.getAll('author');
  // Explicit bearer mode for clients that cannot set custom headers.
  // Author is public metadata, never a credential or privileged identity.
  if (selectors.length > 1 || (selectors.length && header !== null && header !== selectors[0])) return null;
  const selected = selectors.length ? selectors[0] : header;
  if (selected !== null) {
    return AUTHORS.includes(selected) && acceptsCredential(env, selected, match[1]) ? selected : null;
  }
  // Existing privileged machine callers need no author selector.
  return ['owner', 'digest'].find(author => acceptsCredential(env, author, match[1])) ?? null;
}
