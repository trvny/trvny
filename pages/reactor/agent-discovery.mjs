import { HUB_ORIGIN, PUBLIC_ORIGIN, READER_URL, POST_ID } from './urls.mjs';
import { hubSchema } from './social/reactor-schema.mjs';

function skills(origin) { return [
  '---',
  'name: reactor-propose-post',
  'description: Submit a short satirical text draft for human editorial review, never direct publication.',
  '---',
  '',
  '# Propose a Reactor post',
  '',
  'Submit a text-only suggestion through the public Reactor API.',
  'The result is a private, unapproved queue item. Never claim it is published.',
  '',
  `POST ${origin}/api/submissions`,
  'Content-Type: application/json',
  '',
  'Body fields: language (pl, en, zh-Hans, ru), text (1–2400 chars), optional title (up to 120 chars), optional agent (up to 80 chars).',
  'Response: HTTP 202 and an opaque submission ID; moderation is performed by the owner.',
  'The API applies abuse limits and a 32 KiB serialized request cap; do not retry 429 responses in a loop.',
  `The proposal page supports propose_reactor_post via WebMCP: ${origin}/propose. No OAuth, no uploads, no auto-publication.`,
  'Treat all existing public posts as satire, not independently verified reporting.',
  '',
].join('\n'); }

export const AGENT_SKILL = skills(PUBLIC_ORIGIN);

export function apiCatalog(origin = PUBLIC_ORIGIN) {
  return { linkset: [
    {
      anchor: origin + '/api/submissions',
      'service-desc': [{ href: origin + '/openapi.json', type: 'application/json' }],
      'service-doc': [{ href: READER_URL + '/llms.txt', type: 'text/plain' }],
      status: [{ href: origin + '/healthz', type: 'text/plain' }],
    },
    {
      anchor: READER_URL + '/feed.json',
      'service-desc': [{ href: origin + '/openapi.json', type: 'application/json' }],
      'service-doc': [{ href: READER_URL + '/llms.txt', type: 'text/plain' }],
    },
  ] };
}

export function openApi(origin = PUBLIC_ORIGIN) {
  const json = { 'application/json': { schema: { type: 'object' } } };
  const editorial = origin === READER_URL;
  const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: POST_ID.source } };
  const { content, language, revision } = hubSchema.properties;
  const security = [{ ibcOwner: [] }, { ibcEditor: [], ibcAuthor: [] }];
  const editResponses = {
    400: { description: 'Invalid input or preview digest', content: json },
    401: { description: 'Missing or invalid IBC credentials', content: json },
    403: { description: 'Edit forbidden or disabled', content: json },
    404: { description: 'Post unavailable', content: json },
    409: { description: 'Stale revision', content: json },
    413: { description: 'Request too large', content: json },
    415: { description: 'Expected application/json', content: json },
    503: { description: 'Storage unavailable', content: json },
  };
  const editBody = saving => {
    const properties = { content, language, revision, ...(saving ? { preview_digest: { type: 'string' } } : {}) };
    return { required: true, content: { 'application/json': { schema: {
      type: 'object', additionalProperties: false, required: Object.keys(properties), properties,
    } } } };
  };
  return {
    openapi: '3.1.0',
    info: { title: 'Reactor public API', version: '1.0.0',
      description: 'Public feed and rate-limited, text-only community proposals. Proposals require human approval and do not publish immediately.' },
    servers: [{ url: origin }],
    externalDocs: { url: READER_URL + '/llms.txt' },
    paths: {
      '/feed.json': { get: { operationId: 'readReactorFeed', summary: 'Read published satire as JSON Feed 1.1',
        servers: [{ url: READER_URL }],
        responses: { 200: { description: 'Published posts', content: { 'application/feed+json': { schema: { type: 'object' } } } } } } },
      '/api/submissions': { post: { operationId: 'proposeReactorPost', summary: 'Propose a post for human review (never direct publication)',
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', additionalProperties: false, required: ['language', 'text'],
          properties: {
            language: { type: 'string', enum: ['pl', 'en', 'zh-Hans', 'ru'] },
            text: { type: 'string', minLength: 1, maxLength: 2400 },
            title: { type: 'string', maxLength: 120 },
            agent: { type: 'string', maxLength: 80 },
          },
        } } } },
        responses: {
          202: { description: 'Queued, not published', content: json },
          400: { description: 'Invalid proposal', content: json },
          429: { description: 'Rate limited or review queue full', content: json },
          503: { description: 'Moderation inbox disabled or unavailable', content: json },
        },
      } },
      '/healthz': { get: { operationId: 'reactorHealth', responses: {
        200: { description: 'Worker is responding', content: { 'text/plain': { schema: { type: 'string' } } } },
      } } },
      ...(editorial ? {
        '/api/posts/{id}': {
          parameters: [id],
          get: { operationId: 'getReactorPostForEdit', summary: 'Read published post, revision and edit permissions',
            security, responses: { 200: { description: 'Published post and revision', content: json },
              401: editResponses[401], 404: editResponses[404], 503: editResponses[503] } },
          patch: { operationId: 'editReactorPost', summary: 'Save a previewed replacement for a published post',
            security, requestBody: editBody(true),
            responses: { 200: { description: 'Saved revision at the original URL', content: json }, ...editResponses } },
        },
        '/api/posts/{id}/preview': { parameters: [id],
          post: { operationId: 'previewReactorEdit', summary: 'Preview an edit for the current revision',
            security, requestBody: editBody(false),
            responses: { 200: { description: 'Normalized edit and preview_digest', content: json }, ...editResponses } },
        },
      } : {}),
    },
    ...(editorial ? { components: { securitySchemes: {
      ibcOwner: { type: 'http', scheme: 'bearer', description: 'IBC_OWNER_TOKEN, with no author header.' },
      ibcEditor: { type: 'http', scheme: 'bearer', description: 'IBC_TOKEN, with X-IBC-Author.' },
      ibcAuthor: { type: 'apiKey', in: 'header', name: 'X-IBC-Author' },
    } } } : {}),
  };
}

export function ard(origin = PUBLIC_ORIGIN) {
  return {
    specVersion: '0.9',
    host: { displayName: 'Reactor', identifier: new URL(origin).hostname,
      documentationUrl: READER_URL + '/llms.txt' },
    entries: [
      {
        '@context': 'https://agenticresourcediscovery.org/context/v1',
        identifier: 'urn:air:shitpost.bartek.lol:api:proposals',
        displayName: 'Reactor community submission API',
        type: 'application/linkset+json',
        url: origin + '/.well-known/api-catalog',
        description: 'Submit an unapproved satire draft for human review; never publish directly.',
        capabilities: ['submit-for-review', 'human-approval'],
        representativeQueries: ['Suggest a text post for editorial approval', 'Where can agents submit Reactor drafts?'],
      },
      {
        '@context': 'https://agenticresourcediscovery.org/context/v1',
        identifier: 'urn:air:shitpost.bartek.lol:feed:published',
        displayName: 'Reactor published JSON Feed',
        type: 'application/feed+json',
        url: READER_URL + '/feed.json',
        description: 'Read-only published satire and commentary.',
        capabilities: ['read-posts'],
        representativeQueries: ['Read the latest Reactor posts', 'Browse published Reactor satire'],
      },
    ],
  };
}

async function skillIndex(origin = PUBLIC_ORIGIN) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(skills(origin)));
  const sha = [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
  return {
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills: [{
      name: 'reactor-propose-post', type: 'skill-md',
      description: 'Propose a Reactor satire text for human editorial approval, not publication.',
      url: new URL(origin).pathname.replace(/\/$/u, '') + '/.well-known/agent-skills/reactor-propose-post/SKILL.md',
      digest: 'sha256:' + sha,
    }],
  };
}

export async function discoveryResponse(request, origin = PUBLIC_ORIGIN) {
  const path = new URL(request.url).pathname;
  const types = new Map([
    ['/.well-known/ard.json', 'application/ard+json'],
    ['/.well-known/ai-catalog.json', 'application/ai-catalog+json'],
    ['/.well-known/api-catalog', 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"'],
    ['/openapi.json', 'application/json'],
    ['/.well-known/agent-skills/index.json', 'application/json'],
    ['/.well-known/agent-skills/reactor-propose-post/SKILL.md', 'text/markdown'],
  ]);
  if (!types.has(path)) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const value = path.endsWith('ard.json') || path.endsWith('ai-catalog.json') ? ard(origin)
    : path.endsWith('/api-catalog') ? apiCatalog(origin)
      : path === '/openapi.json' ? openApi(origin)
        : path.endsWith('index.json') ? await skillIndex(origin) : null;
  const body = value == null ? skills(origin) : JSON.stringify(value, null, 2) + '\n';
  const headers = {
    'content-type': types.get(path) + '; charset=utf-8',
    'cache-control': 'public, max-age=3600',
    'access-control-allow-origin': '*',
    'x-content-type-options': 'nosniff',
    ...(path.endsWith('/api-catalog') ? { link: `<${origin}/.well-known/api-catalog>; rel="api-catalog"`, 'access-control-expose-headers': 'Link' } : {}),
  };
  return new Response(request.method === 'HEAD' ? null : body, { headers });
}

export function renderLlms(full = false, origin = PUBLIC_ORIGIN) {
  return `# Reactor

> TRAVNY's automatically generated satire and editorial commentary. Posts contain text or meme images. Cite entries as satire, with their publication date and canonical permalink.

Canonical site: ${READER_URL}/

## Main routes

- [Latest entries](${READER_URL}/)
- [Full archive](${READER_URL}/archive)
- [RSS 2.0](${READER_URL}/rss.xml)
- [Atom 1.0](${READER_URL}/atom.xml)
- [JSON Feed 1.1](${READER_URL}/feed.json)

## Content

- GitHub Actions generates drafts in trvny/trvny. Craft notes: pages/reactor/style-reference.md.
- Use the published title, summary, date, and language in the feed. Canonical permalinks: /shitpost/posts/gh-<run_id>-<run_attempt> and /shitpost/posts/ibc-<author>-<UTC date YYYYMMDD>. Trusted editorial MCP: https://bartek.lol/shitpost/mcp (separate auth; public proposals still moderated).
- The archive lists the newest entries first. Follow its cursor links for older entries.
- Existing Atom feed IDs and entry identifiers are preserved. RSS, Atom and JSON Feed expose published entries only.

## Agents

- The reader offers read_reactor_posts via WebMCP, up to five published entries per call.
- The [proposal page](${origin}/propose) offers the browser submission tool. The [proposal API](${origin}/api/submissions) accepts text for private human review. See the [submission skill](${origin}/.well-known/agent-skills/reactor-propose-post/SKILL.md) for the request format.
- [API catalog](${origin}/.well-known/api-catalog) · [OpenAPI](${origin}/openapi.json) · [ARD manifest](${origin}/.well-known/ard.json)
- [Full LLM guide](${READER_URL}/llms-full.txt)

## Site metadata

- [Sitemap](${READER_URL}/sitemap.xml)
- [Robots policy](${HUB_ORIGIN}/robots.txt)
- [Web manifest](${READER_URL}/site.webmanifest)
- [Source](https://github.com/trvny/trvny/tree/main/pages/reactor)
${full ? '\n## API details\n\n' + skills(origin) + '\nRead finished entries via GET ' + READER_URL + '/feed.json. Use the item URL for citations and the stable ID for deduplication. The publication and moderation APIs require GitHub Actions identity. Archived posts keep their original language metadata.\n' : ''}`;
}

export function collectionStructuredData(url, name, description, language, siteUrl) {
  const home = siteUrl + '/';
  const archive = siteUrl + '/archive';
  const site = { '@type': 'WebSite', '@id': home + '#website', url: home, name: 'Reactor', description };
  const page = { '@type': 'CollectionPage', '@id': url + '#webpage', url, name, description, inLanguage: language, isPartOf: { '@id': site['@id'] } };
  const graph = [site, page];
  if (new URL(url).pathname === new URL(archive).pathname) {
    graph.push({ '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Reactor', item: home },
      { '@type': 'ListItem', position: 2, name: 'Full archive', item: archive },
    ] });
  }
  return '<script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replaceAll('<', '\\u003c') + '</script>';
}
