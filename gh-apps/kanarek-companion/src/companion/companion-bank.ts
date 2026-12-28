import { aiPercent, decoded, hash, mentionsSize, sanitize, shouldAskAi, validQuipLength } from './quip.ts';
import {
  isCompanionLanguage,
  reusableQuip,
  reusableStoredQuip,
  type CompanionLanguage,
} from './companion-language.ts';
import type { CompanionEnv, IssueComment, QuipEntry } from './companion-types.ts';

export const BANK_KEY = 'kanarek:companion:quip-bank:v2';
export const ARCHIVE_PREFIX = 'kanarek:companion:quip-archive:v1:';
export const QUIP_KEY_RE = /<!-- kanarek-quip-key:([a-f0-9]+) -->/;
export const QUIP_RE = /<!-- kanarek-quip:([A-Za-z0-9_-]+) -->/;
const POOL_RE = /<!-- kanarek-pool:([A-Za-z0-9_-]+) -->/;
export const SOURCE_RE = /<!-- kanarek-source:(ai|pool|borrowed|preset) -->/;
const LIVE_STATUSES = new Set(['ready', 'blocked']);
const POOL_LIMIT = 24;
export const BANK_LIMIT = 256;
const GLOBAL_BANK_LIMIT = 4_096;
// Fewer usable quips than this: borrow from the same context at other PR sizes.
const SIBLING_MIN_POOL = 3;
const PR_SIZES = ['tiny', 'small', 'medium', 'large'];
const PRUNE_LIMIT = 24;
const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1_000;
const ENTRY_PREFIX = `${BANK_KEY}:entry:`;
const MAINTENANCE_KEY = `${BANK_KEY}:maintenance:last`;
const AI_WINDOW_PREFIX = 'kanarek:companion:quip-ai-window:v1:';
const AI_WINDOW_TTL_SECONDS = 60 * 60;
const ENTRY_KEY_RE = new RegExp(
  `^${ENTRY_PREFIX}([a-f0-9]{16}):([a-f0-9]{16})$`,
);

interface BankKey {
  expiration?: number;
  name: string;
}

export interface BankCapacity {
  available: boolean;
  limit: number;
  size: number;
}

export interface BankContext extends BankCapacity {
  keys: string[];
  siblings?: Array<{ keys: string[]; quipKey: string }>;
}

interface EntryKeyParts {
  identity: string;
  quipKey: string;
}

function compareNames(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function entryKeyParts(name: string): EntryKeyParts | null {
  const match = name.match(ENTRY_KEY_RE);
  return match ? { quipKey: match[1], identity: match[2] } : null;
}

function bankArray(value: unknown): unknown[] | null {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return null;
    }
  }
  return Array.isArray(parsed) ? parsed : null;
}

// Deletable: no entry shaped for this context (broken payload or key mismatch).
// An entry that merely fails today's validators is paid, learned data: filter
// it, never delete it.
function corruptBankValue(value: unknown, quipKey: string): boolean {
  return !bankArray(value)?.some((entry) => {
    const candidate = entry as { k?: unknown; q?: unknown } | null;
    return candidate?.k === quipKey && typeof candidate.q === 'string';
  });
}

function entriesFromValue(value: unknown): QuipEntry[] {
  return (bankArray(value) ?? [])
    .map((entry): QuipEntry | null => {
      if (!entry || typeof entry !== 'object') return null;
      const candidate = entry as { k?: unknown; l?: unknown; q?: unknown };
      if (candidate.l !== undefined && !isCompanionLanguage(candidate.l)) return null;
      const k =
        typeof candidate.k === 'string' && /^[a-f0-9]{16}$/.test(candidate.k)
          ? candidate.k
          : '';
      const q = sanitize(candidate.q);
      if (!k || !validQuipLength(q)) return null;
      return candidate.l === undefined ? { k, q } : { k, l: candidate.l, q };
    })
    .filter((entry): entry is QuipEntry => entry !== null)
    .slice(0, BANK_LIMIT);
}

function mergeEntries(...groups: QuipEntry[][]): QuipEntry[] {
  const result: QuipEntry[] = [];
  const seen = new Set<string>();
  for (const entry of groups.flat()) {
    const normalized = entriesFromValue([entry])[0];
    if (!normalized) continue;
    const identity = `${normalized.k}\u0000${normalized.q}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(normalized);
    if (result.length >= BANK_LIMIT) break;
  }
  return result;
}

export function poolEntries(body: string | null | undefined): QuipEntry[] {
  const encodedPool = body?.match(POOL_RE)?.[1];
  if (!encodedPool) return [];
  try {
    const parsed = JSON.parse(decoded(encodedPool)) as unknown;
    return entriesFromValue(parsed).slice(0, POOL_LIMIT);
  } catch {
    return [];
  }
}

export function rememberQuip(
  pool: QuipEntry[],
  key: string | undefined,
  quip: string,
  source: string,
  language: CompanionLanguage,
): QuipEntry[] {
  const value = reusableQuip(quip, language);
  if (
    !['ai', 'pool'].includes(source) ||
    !/^[a-f0-9]{16}$/.test(key ?? '') ||
    !value
  ) {
    return pool;
  }
  const storedLanguage = pool.find(
    (entry) => entry.k === key && entry.q === value,
  )?.l;
  return [
    { k: key ?? '', l: storedLanguage ?? language, q: value },
    ...pool.filter((entry) => entry.k !== key || entry.q !== value),
  ].slice(0, POOL_LIMIT);
}

function quipsFromComment(body: string | null | undefined, quipKey: string): QuipEntry[] {
  const values = poolEntries(body).filter((entry) => entry.k === quipKey);
  const source = body?.match(SOURCE_RE)?.[1];
  if (
    ['ai', 'pool'].includes(source ?? '') &&
    body?.match(QUIP_KEY_RE)?.[1] === quipKey
  ) {
    const current = sanitize(decoded(body.match(QUIP_RE)?.[1] ?? ''));
    if (validQuipLength(current)) values.unshift({ k: quipKey, q: current });
  }
  return values;
}

export function canUsePool(stateKey: string): boolean {
  return LIVE_STATUSES.has(stateKey);
}

// Prompt generation marker on status comments (gates the previous quip fed to
// the prompt). NOT part of the bank key: the bank key is frozen, see below.
// 2: prompt carries no PR title/body.
export const QUIP_PROMPT_SCOPE = 2;

export async function scopedBankKey(
  repository: string,
  legacyQuipKey: string,
): Promise<string> {
  const normalizedRepository = repository.trim().toLowerCase();
  if (
    !/^[^/]+\/[^/]+$/.test(normalizedRepository) ||
    !/^[a-f0-9]{16}$/.test(legacyQuipKey)
  ) {
    throw new Error('invalid_quip_bank_scope');
  }
  // Frozen: any change orphans every learned quip and refills the bank with paid
  // AI calls. Never add fields here; migrate entries instead.
  return hash({
    repository: normalizedRepository,
    legacyQuipKey,
  });
}

// Bank keys of the same repository, status, blockers, area and language at the
// other PR sizes. Read-only lookups: the frozen key recipe stays untouched.
export async function siblingBankKeys(
  repository: string,
  legacyQuipFacts: { size: string } & Record<string, unknown>,
): Promise<string[]> {
  return Promise.all(
    PR_SIZES.filter((size) => size !== legacyQuipFacts.size).map(async (size) =>
      scopedBankKey(repository, await hash({ ...legacyQuipFacts, size })),
    ),
  );
}

function retainedContextLimit(keys: BankKey[], quipKey: string): number {
  const counts = new Map<string, number>();
  for (const key of keys) {
    const parts = entryKeyParts(key.name);
    if (!parts) continue;
    counts.set(parts.quipKey, (counts.get(parts.quipKey) ?? 0) + 1);
  }
  counts.set(quipKey, BANK_LIMIT);
  const groups = [...counts.entries()].sort(([left], [right]) =>
    compareNames(left, right),
  );
  let retained = 0;
  let target = 0;
  for (let index = 0; index < BANK_LIMIT && retained < GLOBAL_BANK_LIMIT; index += 1) {
    let added = false;
    for (const [key, count] of groups) {
      if (count <= index) continue;
      retained += 1;
      added = true;
      if (key === quipKey) target += 1;
      if (retained >= GLOBAL_BANK_LIMIT) break;
    }
    if (!added) break;
  }
  return target;
}

export async function bankContext(
  env: CompanionEnv,
  quipKey: string,
  siblingKeys: string[] = [],
): Promise<BankContext> {
  const kv = env.KANAREK_QUIP_KV;
  if (!kv) {
    return { available: false, keys: [], limit: BANK_LIMIT, size: 0 };
  }
  try {
    const allKeys = await listBankKeys(env);
    const retained = retainedBankNames(allKeys);
    const namesFor = (context: string): string[] =>
      allKeys
        .filter((key) => retained.has(key.name) && entryKeyParts(key.name)?.quipKey === context)
        .map((key) => key.name);
    const currentKeys = namesFor(quipKey);
    const limit = retainedContextLimit(
      allKeys.filter((key) => retained.has(key.name)),
      quipKey,
    );
    return {
      available: true,
      keys: currentKeys,
      siblings: siblingKeys
        .map((key) => ({ keys: namesFor(key), quipKey: key }))
        .filter((sibling) => sibling.keys.length),
      limit,
      size: Math.min(limit, currentKeys.length),
    };
  } catch (error) {
    console.warn(
      `Kanarek quip bank capacity unavailable: ${error instanceof Error ? error.message : 'unknown_error'}`,
    );
    return { available: false, keys: [], limit: BANK_LIMIT, size: 0 };
  }
}

export function effectiveAiPercent(
  env: CompanionEnv,
  capacity: BankCapacity,
): number {
  const configured = aiPercent(env);
  if (!capacity.available || configured <= 0 || capacity.limit <= 0) return 0;
  const limit = Math.max(1, Math.min(BANK_LIMIT, Math.floor(capacity.limit)));
  const size = Math.max(0, Math.min(limit, Math.floor(capacity.size)));
  const remaining = limit - size;
  if (!remaining) return 0;
  return Math.ceil((configured * remaining) / limit);
}

// Per-PR spend gate across head changes. The existing PR lock serializes writes;
// KV keeps the throttle durable across Worker restarts and deployment changes.
export async function claimAiWindow(
  env: CompanionEnv,
  repository: string,
  pullRequestNumber: number,
): Promise<boolean> {
  const kv = env.KANAREK_QUIP_KV;
  if (!kv) return false;
  try {
    const key = `${AI_WINDOW_PREFIX}${await hash(`${repository.trim().toLowerCase()}#${pullRequestNumber}`)}`;
    if (await kv.get(key)) return false;
    await kv.put(key, '1', { expirationTtl: AI_WINDOW_TTL_SECONDS });
    return true;
  } catch (error) {
    console.warn(
      `Kanarek quip AI window unavailable: ${error instanceof Error ? error.message : 'unknown_error'}`,
    );
    return false;
  }
}

export async function shouldAskAiForBank(
  number: number,
  quipKey: string,
  stateKey: string,
  env: CompanionEnv,
  capacity: BankCapacity,
): Promise<boolean> {
  const percent = effectiveAiPercent(env, capacity);
  return shouldAskAi(number, quipKey, stateKey, {
    ...env,
    KANAREK_AI_PERCENT: String(percent),
  });
}

async function loadEntryBank(
  env: CompanionEnv,
  quipKey: string,
  stateHash: string,
  listedKeys?: string[],
  language?: CompanionLanguage,
  area?: string,
  accept: (quip: string) => boolean = () => true,
): Promise<QuipEntry[]> {
  const kv = env.KANAREK_QUIP_KV;
  if (!kv) return [];
  const keys =
    listedKeys ??
    (await kv.list({
      prefix: `${ENTRY_PREFIX}${quipKey}:`,
      limit: BANK_LIMIT,
    })).keys.map((key) => key.name);
  if (!keys.length) return [];
  const offset = Number.parseInt(stateHash.slice(0, 8), 16) % keys.length;
  const rotated = [...keys.slice(offset), ...keys.slice(0, offset)];
  const entries: QuipEntry[] = [];
  const invalid: string[] = [];
  // Keep sampling past unusable entries (skipped, not deleted) until the pool is
  // full or the keys run out.
  for (
    let start = 0;
    start < rotated.length && entries.length < POOL_LIMIT;
    start += POOL_LIMIT
  ) {
    const selected = rotated.slice(start, start + POOL_LIMIT);
    const values = await Promise.all(selected.map((key) => kv.get(key)));
    for (let index = 0; index < selected.length; index += 1) {
      const value = values[index];
      if (value === null) continue;
      if (corruptBankValue(value, quipKey)) {
        invalid.push(selected[index]);
        continue;
      }
      entries.push(
        ...entriesFromValue(value).filter(
          (entry) =>
            entry.k === quipKey &&
            accept(entry.q) &&
            (!language || reusableStoredQuip(entry.q, entry.l, language, area)),
        ),
      );
    }
  }
  if (invalid.length) {
    const cleanup = await Promise.allSettled(invalid.map((key) => kv.delete(key)));
    const removed = cleanup.filter((result) => result.status === 'fulfilled').length;
    console.info(
      JSON.stringify({
        event: 'kanarek_bank_cleanup',
        removed,
        failed: cleanup.length - removed,
      }),
    );
  }
  return mergeEntries(entries);
}

async function listBankKeys(env: CompanionEnv): Promise<BankKey[]> {
  const kv = env.KANAREK_QUIP_KV;
  if (!kv) return [];
  const keys: BankKey[] = [];
  let cursor: string | undefined;

  do {
    const page = await kv.list({ prefix: ENTRY_PREFIX, limit: 1_000, cursor });
    keys.push(
      ...page.keys.map((key) => ({
        name: key.name,
        expiration: key.expiration,
      })),
    );
    if (page.list_complete) break;
    if (!page.cursor) throw new Error('quip_bank_list_missing_cursor');
    cursor = page.cursor;
  } while (cursor);

  return [...new Map(keys.map((key) => [key.name, key])).values()];
}

function retainedBankNames(keys: BankKey[]): Set<string> {
  const grouped = new Map<
    string,
    Array<{ key: BankKey; parts: EntryKeyParts }>
  >();
  for (const key of keys) {
    const parts = entryKeyParts(key.name);
    if (!parts) continue;
    const group = grouped.get(parts.quipKey) ?? [];
    group.push({ key, parts });
    grouped.set(parts.quipKey, group);
  }
  const groups = [...grouped.entries()]
    .sort(([left], [right]) => compareNames(left, right))
    .map(([, group]) =>
      group.sort(
        (left, right) =>
          compareNames(left.parts.identity, right.parts.identity) ||
          compareNames(left.key.name, right.key.name),
      ),
    );
  const retained = new Set<string>();
  for (let index = 0; index < BANK_LIMIT && retained.size < GLOBAL_BANK_LIMIT; index += 1) {
    let added = false;
    for (const group of groups) {
      const candidate = group[index];
      if (!candidate) continue;
      retained.add(candidate.key.name);
      added = true;
      if (retained.size >= GLOBAL_BANK_LIMIT) break;
    }
    if (!added) break;
  }
  return retained;
}

async function pruneBank(
  kv: KVNamespace,
  keys: BankKey[],
  limit = PRUNE_LIMIT,
): Promise<number> {
  const retained = retainedBankNames(keys);
  const removable = keys
    .filter((key) => ENTRY_KEY_RE.test(key.name) && !retained.has(key.name))
    .sort((left, right) => compareNames(left.name, right.name))
    .slice(0, limit);
  await Promise.all(removable.map((key) => kv.delete(key.name)));
  return removable.length;
}

// Periodic retention pass. storeBank also prunes, but only the keys it saw.
export async function maintainBank(
  env: CompanionEnv,
  force = false,
): Promise<{ pruned: number; skipped: boolean }> {
  const kv = env.KANAREK_QUIP_KV;
  if (!kv) return { pruned: 0, skipped: true };
  try {
    const now = Date.now();
    if (!force && now - lastMaintenance(await kv.get(MAINTENANCE_KEY)) < MAINTENANCE_INTERVAL_MS) {
      return { pruned: 0, skipped: true };
    }
    const pruned = await pruneBank(kv, await listBankKeys(env));
    await kv.put(MAINTENANCE_KEY, JSON.stringify({ last: now }));
    return { pruned, skipped: false };
  } catch (error) {
    console.warn(
      `Kanarek quip bank maintenance failed: ${error instanceof Error ? error.message : 'unknown_error'}`,
    );
    return { pruned: 0, skipped: false };
  }
}

function lastMaintenance(value: string | null): number {
  if (!value) return 0;
  try {
    const parsed = JSON.parse(value) as { last?: unknown };
    return typeof parsed.last === 'number' && Number.isFinite(parsed.last) ? parsed.last : 0;
  } catch {
    return 0;
  }
}

export async function loadBank(
  env: CompanionEnv,
  quipKey: string,
  stateHash: string,
  context?: BankContext,
  language?: CompanionLanguage,
  area?: string,
  accept?: (quip: string) => boolean,
): Promise<QuipEntry[]> {
  if (!env.KANAREK_QUIP_KV) return [];
  try {
    const entries = await loadEntryBank(
      env,
      quipKey,
      stateHash,
      context?.available ? context.keys : undefined,
      language,
      area,
      accept,
    );
    // Change-specific entries are skipped here, never deleted (see genericQuip).
    return entries
      .filter((entry) => !language || reusableStoredQuip(entry.q, entry.l, language, area))
      .slice(0, POOL_LIMIT);
  } catch (error) {
    console.warn(
      `Kanarek quip bank unavailable: ${error instanceof Error ? error.message : 'unknown_error'}`,
    );
    return [];
  }
}

// Quips borrowed from sibling contexts when the current one has too few usable
// entries. Never written back: the learned copy stays under its own key.
export async function loadSiblingBank(
  env: CompanionEnv,
  quipKey: string,
  stateHash: string,
  context: BankContext | undefined,
  bank: QuipEntry[],
  excluded: string,
  language: CompanionLanguage,
  area: string,
): Promise<QuipEntry[]> {
  if (!context?.available || !context.siblings?.length) return [];
  if (bank.filter((entry) => entry.q !== excluded).length >= SIBLING_MIN_POOL) return [];
  const groups = await Promise.all(
    context.siblings.map((sibling) =>
      loadBank(
        env, sibling.quipKey, stateHash, { ...context, keys: sibling.keys }, language, area,
        (quip) => !mentionsSize(quip),
      ),
    ),
  );
  return groups
    .flat()
    .map((entry) => ({ ...entry, k: quipKey }));
}

export async function archiveQuip(
  env: CompanionEnv,
  repository: string,
  quipKey: string,
  quip: string,
  language: CompanionLanguage,
): Promise<boolean> {
  const kv = env.KANAREK_QUIP_KV;
  const normalizedRepository = repository.trim().toLowerCase();
  const value = reusableQuip(quip, language);
  if (
    !kv ||
    !/^[^/]+\/[^/]+$/.test(normalizedRepository) ||
    !/^[a-f0-9]{16}$/.test(quipKey) ||
    !value
  ) {
    return false;
  }
  try {
    const repositoryHash = await hash(normalizedRepository);
    const identity = await hash(
      `${normalizedRepository}\u0000${quipKey}\u0000${value}`,
    );
    await kv.put(
      `${ARCHIVE_PREFIX}${repositoryHash}:${quipKey}:${identity}`,
      JSON.stringify({
        repository: normalizedRepository,
        k: quipKey,
        l: language,
        q: value,
      }),
    );
    return true;
  } catch (error) {
    console.warn(
      `Kanarek quip archive update failed: ${
        error instanceof Error ? error.message : 'unknown_error'
      }`,
    );
    return false;
  }
}

export async function storeBank(
  env: CompanionEnv,
  entries: QuipEntry[],
): Promise<boolean> {
  const kv = env.KANAREK_QUIP_KV;
  if (!kv || !entries.length) return false;
  try {
    const normalized = mergeEntries(entries).filter(
      (entry) => entry.l && reusableQuip(entry.q, entry.l),
    );
    if (!normalized.length) return false;
    const current = await listBankKeys(env);
    let retainedAll = true;
    for (const entry of normalized) {
      const identity = await hash(`${entry.k}\u0000${entry.q}`);
      const keyName = `${ENTRY_PREFIX}${entry.k}:${identity}`;
      const existing = current.find((key) => key.name === keyName);
      const candidateKeys = existing ? current : [...current, { name: keyName }];
      if (!retainedBankNames(candidateKeys).has(keyName)) {
        retainedAll = false;
        continue;
      }
      if (!existing || existing.expiration !== undefined) {
        await kv.put(keyName, JSON.stringify([entry]));
        if (existing) existing.expiration = undefined;
        else current.push({ name: keyName });
      }
    }
    await pruneBank(kv, current);
    return retainedAll;
  } catch (error) {
    console.warn(
      `Kanarek quip bank update failed: ${error instanceof Error ? error.message : 'unknown_error'}`,
    );
    return false;
  }
}

export async function pooledQuip(
  quipKey: string,
  stateHash: string,
  oldComments: IssueComment[],
  bank: QuipEntry[],
  excluded: string,
  language?: CompanionLanguage,
  area?: string,
): Promise<string | null> {
  const candidates = [
    ...oldComments.flatMap((item) => quipsFromComment(item.body, quipKey)),
    ...bank.filter((entry) => entry.k === quipKey),
  ];
  const unique = [
    ...new Set(
      candidates
        .map((entry) =>
          language
            ? reusableStoredQuip(entry.q, entry.l, language, area)
            : sanitize(entry.q),
        )
        .filter((candidate): candidate is string => Boolean(candidate)),
    ),
  ].filter((candidate) => candidate !== excluded);
  if (!unique.length) return null;
  const index =
    Number.parseInt((await hash(`${stateHash}:pool`)).slice(0, 8), 16) % unique.length;
  return unique[index];
}
