import { pathToFileURL } from 'node:url';
import { createAnchorBotClient, type AnchorBotClient } from './client.ts';
import { boundedJson, isObject, type JsonObject } from '../../gh-apps/core/http-response.ts';

const HANDOFF_ID = 'a1a1f12b-4f21-7063-9a00-1151b376a37f';
const PUBLISH_URL = 'https://bartek.lol/api/przeglad/publish';
const PUBLIC_BASE = 'https://bartek.lol/przeglad/';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_LINES = 2000;
const MAX_HANDOFF_BYTES = 786432;

function timestamp(value: unknown): number {
  if (typeof value !== 'string' || value.length < 20 || value.length > 35) return NaN;
  if (!validDate(value.slice(0, 10)) || value[10] !== 'T') return NaN;
  if (!/^\d{2}:\d{2}:\d{2}$/.test(value.slice(11, 19))) return NaN;
  if (Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19)) > 59) return NaN;
  const tail = value.slice(19);
  const zone = tail.endsWith('Z') ? 'Z' : tail.slice(-6);
  if (zone !== 'Z' && (!/^[+-]\d{2}:\d{2}$/.test(zone) || Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) return NaN;
  const fraction = tail.slice(0, -zone.length);
  if (fraction && !/^\.\d{1,9}$/.test(fraction)) return NaN;
  return Date.parse(value);
}

function fail(code: string): never { throw new Error('digest_' + code); }

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function localDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const year = parts.find(function (part) { return part.type === 'year'; })?.value;
  const month = parts.find(function (part) { return part.type === 'month'; })?.value;
  const day = parts.find(function (part) { return part.type === 'day'; })?.value;
  if (!year || !month || !day) fail('local_date_invalid');
  return year + '-' + month + '-' + day;
}

export function expectedIssueDate(now = new Date()): string {
  return new Date(Date.parse(localDate(now) + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
}

function decodeHandoff(raw: string, errorCode = 'handoff_invalid'): JsonObject {
  try {
    const value: unknown = JSON.parse(raw);
    if (isObject(value)) return value;
  } catch { /* malformed or incomplete handoff */ }
  return fail(errorCode);
}

// Anchor front matter: scalar fields and one inline JSON magazine. No YAML execution.
function legacyMetadata(text: string): JsonObject {
  const metadata: JsonObject = {};
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    const field = /^(title|description|date|draft|magazine):\s*(.+)$/.exec(line);
    if (!field || seen.has(field[1])) fail('frontmatter_invalid');
    const [, name, raw] = field;
    seen.add(name);
    if (name === 'draft') {
      if (raw !== 'false') fail('draft_not_publishable');
      continue;
    }
    if (name === 'magazine') {
      metadata.magazine = decodeHandoff(raw, 'magazine_invalid');
      continue;
    }
    let value: unknown = raw;
    if (raw.startsWith('"')) {
      try { value = JSON.parse(raw); } catch { fail('frontmatter_invalid'); }
    } else if (raw.startsWith("'")) {
      if (!raw.endsWith("'")) fail('frontmatter_invalid');
      value = raw.slice(1, -1).replaceAll("''", "'");
    }
    if (typeof value !== 'string') fail('frontmatter_invalid');
    switch (name) {
      case 'title': metadata.title = value; break;
      case 'description': metadata.description = value; break;
      case 'date': metadata.date = value; break;
      default: fail('frontmatter_invalid');
    }
  }
  return metadata;
}

export function parseHandoff(raw: string, expected: string, now = new Date()): { payload: JsonObject; format: 'v1' | 'v2' | 'frontmatter' } {
  if (!validDate(expected) || expected > localDate(now)) fail('expected_date_invalid');
  const handoff = decodeHandoff(raw);
  if (handoff.version !== 1 || handoff.status !== 'ready') fail('handoff_not_ready');
  if (handoff.issue_date !== expected) fail('handoff_date_mismatch');
  const completed = timestamp(handoff.completed_at);
  if (!Number.isFinite(completed) || completed > now.getTime() || localDate(new Date(completed)) < expected) {
    fail('handoff_completion_invalid');
  }
  if (typeof handoff.edition_markdown !== 'string') fail('handoff_content_missing');
  const text = handoff.edition_markdown.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  let metadata: JsonObject;
  let markdown: string;
  let format: 'v1' | 'v2' | 'frontmatter';
  const header = lines[0];
  if ((header === 'coczydziennik-v1' || header === 'coczydziennik-v2') && lines[1] && lines[2] === '---') {
    metadata = decodeHandoff(lines[1]);
    markdown = lines.slice(3).join('\n');
    format = header === 'coczydziennik-v2' ? 'v2' : 'v1';
    if ((format === 'v2') !== Object.hasOwn(metadata, 'magazine')) fail('envelope_invalid');
    if (format === 'v2' && !isObject(metadata.magazine)) fail('envelope_invalid');
  } else {
    const end = lines.indexOf('---', 1);
    if (header !== '---' || end < 2) return fail('envelope_invalid');
    metadata = legacyMetadata(lines.slice(1, end).join('\n'));
    markdown = lines.slice(end + 1).join('\n');
    format = Object.hasOwn(metadata, 'magazine') ? 'v2' : 'frontmatter';
  }
  if (Object.keys(metadata).some(key => !['date', 'title', 'description', 'magazine'].includes(key))) fail('metadata_invalid');
  if (metadata.date !== expected) fail('edition_date_mismatch');
  if (!validMetadataText(metadata.title, 160) || !validMetadataText(metadata.description, 500)) fail('metadata_invalid');
  const hasSections = isObject(metadata.magazine) && Array.isArray(metadata.magazine.sections) && metadata.magazine.sections.length > 0;
  if ((!markdown.trim() && !hasSections) || Buffer.byteLength(markdown) > 102_400) fail('markdown_invalid');
  if (isObject(metadata.magazine)) metadata.magazine = normalizeMagazine(metadata.magazine);
  const payload = { ...metadata, ...(markdown.trim() ? { markdown } : {}) };
  if (Buffer.byteLength(requestBody(payload).body) > 131_072) fail('payload_too_large');
  return { payload, format };
}

function numericDistance(value: string): boolean {
  if (!value.endsWith(' km')) return false;
  const number = value.slice(0, -3);
  const groups = number.split(' ');
  if (groups.length === 1) return /^\d{1,9}$/.test(number);
  return groups.length <= 3 && /^\d{1,3}$/.test(groups[0]) &&
    groups.slice(1).every(function (group) { return /^\d{3}$/.test(group); });
}

function explicitPower(value: string): boolean {
  if (!value.endsWith(' KM')) return false;
  const last = value.slice(0, -3).lastIndexOf(' ');
  const drive = value.slice(0, last).replace(/,$/, '');
  const power = value.slice(last + 1, -3);
  return ['Hybryda plug-in', 'Hybryda', 'Benzyna', 'Diesel', 'Elektryczny'].includes(drive) &&
    /^\d{1,4}$/.test(power);
}

function explicitGearbox(value: string): boolean {
  if (['Skrzynia automatyczna', 'DSG automatyczna', 'e-CVT automatyczna', 'Automatyczna'].includes(value)) return true;
  const prefix = 'Automatyczna (1-biegowa), zasięg ok. ';
  return value.startsWith(prefix) && numericDistance(value.slice(prefix.length));
}

// Known Mistral car tuple. Preserve values; never infer arbitrary fact lists.
function legacyCarFacts(facts: unknown): JsonObject[] | undefined {
  if (!Array.isArray(facts) || facts.length !== 4) return undefined;
  const [year, mileage, power, gearbox] = facts;
  if (typeof year !== 'string' || !/^\d{4}$/.test(year) ||
    typeof mileage !== 'string' || !numericDistance(mileage) ||
    typeof power !== 'string' || !explicitPower(power) ||
    typeof gearbox !== 'string' || !explicitGearbox(gearbox)) return undefined;
  return [
    { label: 'Rok', value: year }, { label: 'Przebieg', value: mileage },
    { label: 'Napęd / moc', value: power }, { label: 'Skrzynia / zasięg', value: gearbox },
  ];
}

function normalizeMagazine(magazine: JsonObject): JsonObject {
  if (!Array.isArray(magazine.sections)) return magazine;
  return { ...magazine, sections: magazine.sections.map(function (section) {
    if (!isObject(section) || section.kind !== 'cars' || !Array.isArray(section.cards)) return section;
    return { ...section, cards: section.cards.map(function (card) {
      if (!isObject(card)) return card;
      const facts = legacyCarFacts(card.facts);
      return facts ? { ...card, facts } : card;
    }) };
  }) };
}

function validMetadataText(value: unknown, limit: number): boolean {
  return typeof value === 'string' && Boolean(value.trim()) && [...value].length <= limit &&
    ![...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
}

function requestBody(payload: JsonObject): { body: string; contentType: string } {
  const json = JSON.stringify(payload);
  if (Buffer.byteLength(json) <= 131_072) return { body: json, contentType: 'application/json' };
  const { markdown, ...metadata } = payload;
  return {
    body: 'coczydziennik-v' + (metadata.magazine ? '2' : '1') + '\n' + JSON.stringify(metadata) + '\n---' + (markdown === undefined ? '' : '\n' + String(markdown)),
    contentType: 'text/markdown',
  };
}

export async function readHandoff(client: AnchorBotClient): Promise<string> {
  const pages: string[] = [];
  let bytes = 0;
  for (let start = 1; start <= MAX_HANDOFF_BYTES; start += PAGE_LINES) {
    const result = await client.call('read_file', { file_id: HANDOFF_ID, start_line: start, max_lines: PAGE_LINES });
    if (start === 1 && result.truncated !== true && Object.hasOwn(result, 'edition_markdown')) {
      const serialized = JSON.stringify(result);
      if (Buffer.byteLength(serialized) > MAX_HANDOFF_BYTES) fail('handoff_too_large');
      return serialized;
    }
    const content = typeof result.content === 'string' ? result.content : result.text;
    if (typeof content !== 'string') return fail('handoff_content_missing');
    bytes += Buffer.byteLength(content) + 1;
    if (bytes > MAX_HANDOFF_BYTES) fail('handoff_too_large');
    pages.push(content);
    if (result.truncated !== true) return pages.join('\n');
    if (content.replace(/\n$/, '').split('\n').length !== PAGE_LINES) fail('handoff_truncated');
  }
  return fail('handoff_too_large');
}

export async function publishDigest(
  client: AnchorBotClient,
  publishToken: string,
  expected: string,
  fetcher: typeof fetch = fetch,
  now = new Date(),
): Promise<{ date: string; format: string; url: string }> {
  const token = publishToken.trim();
  if (!token) fail('publish_token_missing');
  const { payload, format } = parseHandoff(await readHandoff(client), expected, now);
  const { body, contentType } = requestBody(payload);
  const response = await fetcher(PUBLISH_URL, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000),
    headers: { authorization: 'Bearer ' + token, 'content-type': contentType },
    body,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    fail('publish_http_' + response.status);
  }
  const receipt = await boundedJson(response, 16_384, 'digest_receipt_invalid', 'digest_receipt_too_large');
  const url = PUBLIC_BASE + expected + '/';
  if (!isObject(receipt) || receipt.ok !== true || receipt.status !== 'published' || receipt.date !== expected || receipt.url !== url || typeof receipt.id !== 'string' || !UUID_RE.test(receipt.id)) {
    fail('receipt_invalid');
  }
  const page = await fetcher(url, {
    redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { 'cache-control': 'no-cache' },
  });
  await page.body?.cancel().catch(() => undefined);
  if (!page.ok) fail('permalink_http_' + page.status);
  return { date: expected, format, url };
}

async function main() {
  const client = createAnchorBotClient(process.env.ANCHOR_BOT_KEY ?? '');
  const inputDate = process.env.DIGEST_ISSUE_DATE ?? '';
  if (inputDate && !validDate(inputDate)) fail('expected_date_invalid');
  const selectedDate = inputDate === '' ? undefined : inputDate;
  if (process.env.DIGEST_VERIFY_ONLY === 'true') {
    const handoff = decodeHandoff(await readHandoff(client));
    if (typeof handoff.issue_date !== 'string') fail('handoff_date_mismatch');
    const { format } = parseHandoff(JSON.stringify(handoff), selectedDate ?? handoff.issue_date);
    process.stdout.write('Anchor handoff read; envelope checked: ' + format + '\n');
    return;
  }
  const created = timestamp(process.env.DIGEST_RUN_CREATED_AT);
  if (!selectedDate && !Number.isFinite(created)) fail('run_created_at_invalid');
  const date = selectedDate ?? expectedIssueDate(new Date(created));
  const result = await publishDigest(client, process.env.DIGEST_PUBLISH_TOKEN ?? '', date);
  process.stdout.write('CoCzyDziennik published: ' + JSON.stringify(result) + '\n');
  if (result.format !== 'v2') process.stdout.write('::warning::Legacy handoff; rich magazine media requires coczydziennik-v2.\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    // Public Actions logs: fixed codes only, never issue content or upstream errors.
    const message = error instanceof Error && /^(digest|anchor)_[a-z0-9_]+$/.test(error.message)
      ? error.message : 'digest_publish_failed';
    process.stderr.write(message + '\n');
    process.exitCode = 1;
  });
}
