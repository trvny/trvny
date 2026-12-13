import { timingSafeEqual } from '../../../gh-apps/core/auth.ts';
import { AUTHORS } from './authors.mjs';

export const EDITORS = Object.freeze([...AUTHORS, 'owner']);
const IDENTITIES = [...EDITORS, 'digest'];

function configured(env, author) {
  const value = env['IBC_' + author.toUpperCase() + '_TOKEN'];
  return typeof value === 'string' && value.trim().length >= 32 ? value.trim() : null;
}

export function identifyCredential(env, input) {
  if (typeof input !== 'string' || input.length > 4096) return null;
  const matches = IDENTITIES.filter(author => {
    const value = configured(env, author);
    return value !== null && timingSafeEqual(input.trim(), value);
  });
  return matches.length === 1 ? matches[0] : null;
}

export function credentialFor(env, author) {
  const value = configured(env, author);
  return value !== null && identifyCredential(env, value) === author ? value : null;
}

export function machineIdentity(request, env) {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '');
  return match ? identifyCredential(env, match[1]) : null;
}
