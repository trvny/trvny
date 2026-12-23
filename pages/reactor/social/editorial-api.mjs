import { machineIdentity } from './identity.mjs';
import { reactorGet, reactorPreview, reactorWrite } from './reactor-admin.mjs';
import { callDigestTool } from './digest.mjs';
import { isObject } from '../../../gh-apps/core/http-response.ts';
import { MAX_REQUEST_BYTES, readBoundedRequest } from '../../functions/_shared/digest-runtime.ts';
import { HUB_ORIGIN } from '../urls.mjs';

const route = /^\/(shitpost\/api\/posts|api\/przeglad\/issues)\/([^/]+)(\/preview)?$/u;
const allowed = (value, fields) => isObject(value) && Object.keys(value).every(key => fields.includes(key));
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers,
} });
const error = (code, status, headers) => json({ error: code }, status, headers);

function errorStatus(code) {
  if (code.endsWith('_forbidden') || code.endsWith('_disabled')) return 403;
  if (code.endsWith('_not_found')) return 404;
  if (code.endsWith('_conflict') || code === 'digest_edit_unavailable') return 409;
  if (code === 'digest_too_large') return 413;
  if (code.endsWith('_unavailable') || code === 'digest_edit_failed') return 503;
  return 400;
}

export function editorialApi(request, env, editorial, url = new URL(request.url)) {
  const match = route.exec(url.pathname);
  return match ? handleEditorialApi(request, env, editorial, url, match) : null;
}

async function handleEditorialApi(request, env, editorial, url, match) {
  if (url.origin !== HUB_ORIGIN || (request.headers.has('origin') && request.headers.get('origin') !== HUB_ORIGIN)) {
    return error('forbidden', 403);
  }
  const author = machineIdentity(request, env);
  if (!author || author === 'digest') return error('unauthorized', 401, { 'WWW-Authenticate': 'Bearer' });

  const [, resource, target, preview] = match;
  const digest = resource === 'api/przeglad/issues';
  const reading = request.method === 'GET';
  if (preview ? request.method !== 'POST' : !reading && request.method !== 'PATCH') {
    return error('method_not_allowed', 405, { Allow: preview ? 'POST' : 'GET, PATCH' });
  }
  if (!digest && !env.FEED) return error('storage_unavailable', 503);

  let input;
  if (reading) {
    input = digest ? { date: target } : { id: target };
  } else {
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return error('unsupported_media_type', 415);
    }
    // The magazine validator caps the issue itself. Allow a small outer envelope.
    const body = await readBoundedRequest(request, digest ? MAX_REQUEST_BYTES + 1024 : 16_384);
    if (!body.ok) return error(body.status === 413 ? 'request_too_large' : 'invalid_body', body.status);
    try { input = JSON.parse(body.text); }
    catch { return error('invalid_json', 400); }
    const fields = digest ? ['issue', 'revision'] : ['content', 'language', 'revision'];
    if (!preview) fields.push('preview_digest');
    if (!allowed(input, fields) || !Object.hasOwn(input, 'revision') ||
        (!preview && typeof input.preview_digest !== 'string')) return error('invalid_arguments', 400);
    if (digest) {
      if (!isObject(input.issue) || input.issue.date !== target) return error('invalid_issue_date', 400);
      const { issue, ...args } = input;
      input = { ...args, issue_json: JSON.stringify(issue) };
    } else {
      input.id = target;
    }
  }

  try {
    if (digest) {
      const operation = reading ? 'digest_get' : preview ? 'digest_preview' : 'digest_edit';
      const result = await callDigestTool(env, author, operation, input);
      if (result.ok === false) return json(result, errorStatus(result.error));
      if (preview) {
        const { digest: preview_digest, ...draft } = result;
        return json({ ...draft, preview_digest });
      }
      return json(result);
    }
    if (reading) return json(await reactorGet(env, author, input));
    if (preview) return json(await reactorPreview(env, author, input, editorial));
    return json(await reactorWrite(env, author, input, editorial));
  } catch (reason) {
    const code = reason?.message;
    if (!digest && typeof code === 'string' && /^(?:invalid_\w+|unsupported_publish_language|reactor_(?:not_found|edit_forbidden|revision_conflict)|hub_write_disabled|preview_digest_mismatch)$/u.test(code)) {
      return error(code, errorStatus(code));
    }
    return error('storage_unavailable', 503);
  }
}
