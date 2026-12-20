import { timingSafeEqual, createHash } from "node:crypto";
import { micromark, parse, postprocess, preprocess } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { digestTopics } from "../../astro/src/lib/digest-topics.mjs";
import { magazineSchema } from "../../astro/src/lib/digest-schema.mjs";
import { magazineToMarkdown } from "../../astro/src/lib/digest-render.mjs";

export const MAX_REQUEST_BYTES = 128 * 1024;
const MAX_MARKDOWN_BYTES = 100 * 1024;
const MAX_PENDING = 100;
const MAX_PUBLIC_PENDING = 10;
const MAX_PUBLIC_DAILY = 10;
const MAX_PUBLIC_PER_DATE = 2;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const META = "id,date,title,description,status,created_at,updated_at,published_at,topics,anonymous";
const encoder = new TextEncoder();

function json(data, status = 200, extra = {}) {
  return Response.json(data, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra } });
}

export function secureCompare(actual, expected) {
  if (typeof actual !== "string" || typeof expected !== "string" || !actual || !expected) return false;
  const digest = value => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

export function validDate(date) {
  if (typeof date !== "string" || !DATE_RE.test(date)) return false;
  const timestamp = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
}

export function validateDigestMetadata(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some(key => !["date", "title", "description", "markdown", "magazine"].includes(key))) {
    return { ok: false, error: "Invalid metadata." };
  }
  if (!validDate(value.date)) return { ok: false, error: "Invalid date." };
  for (const [field, max] of [["title", 160], ["description", 500]]) {
    if (typeof value[field] !== "string" || !value[field].trim() || [...value[field]].length > max
      || [...value[field]].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return { ok: false, error: `Invalid ${field}.` };
  }
  const magazine = value.magazine === undefined ? null : magazineSchema.safeParse(value.magazine);
  if (magazine && !magazine.success) {
    const problem = magazine.error.issues[0];
    const location = problem.path.join(".") || "root";
    const reason = problem.code === "unrecognized_keys" ? "Unknown field." : problem.message;
    return { ok: false, error: `Invalid magazine at ${location}: ${reason}` };
  }
  const markdown = value.markdown === undefined ? "" : value.markdown;
  if (typeof markdown !== "string" || encoder.encode(markdown).length > MAX_MARKDOWN_BYTES) {
    return { ok: false, error: "Invalid markdown." };
  }
  if (!markdown.trim() && !magazine?.data.sections?.length) {
    return { ok: false, error: "Invalid markdown: required without magazine sections." };
  }
  return { ok: true, value: {
    ...(magazine ? { magazine: magazine.data } : {}),
    date: value.date, title: value.title.trim(), description: value.description.trim(),
    // Empty string marks magazine-only editions; no second stored copy.
    markdown: markdown.replace(/\r\n?/g, "\n").trim(),
  } };
}

export function parseDigestEnvelope(contentType, text) {
  const type = (contentType || "").split(";")[0].trim().toLowerCase();
  try {
    if (type === "application/json") return validateDigestMetadata(JSON.parse(text));
    if (!["text/plain", "text/markdown"].includes(type)) return { ok: false, error: "Unsupported content type." };
    const envelope = /^coczydziennik-v([12])\r?\n([^\r\n]+)\r?\n---(?:\r?\n([\s\S]*))?$/u.exec(text);
    if (!envelope) return { ok: false, error: "Invalid envelope." };
    const metadata = JSON.parse(envelope[2]);
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || "markdown" in metadata || (envelope[1] === "2") !== ("magazine" in metadata)) {
      return { ok: false, error: "Invalid envelope metadata." };
    }
    return validateDigestMetadata({ ...metadata, markdown: envelope[3] ?? "" });
  } catch {
    return { ok: false, error: "Invalid JSON." };
  }
}

export async function readBoundedRequest(request, maxBytes = MAX_REQUEST_BYTES) {
  if (Number(request.headers.get("content-length") || 0) > maxBytes) return { ok: false, status: 413 };
  if (!request.body) return { ok: false, status: 400 };
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413 };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { ok: true, text: text + decoder.decode() };
  } catch {
    await reader.cancel().catch(() => undefined);
    return { ok: false, status: 400 };
  } finally {
    reader.releaseLock();
  }
}

export function digestHash(value) {
  return createHash("sha256").update(JSON.stringify([value.date, value.title, value.description, value.markdown, ...(value.magazine ? [value.magazine] : [])])).digest("hex");
}

function topicsFor(markdown, sections = []) {
  const events = postprocess(parse({ extensions: [gfm()] }).document().write(preprocess()(markdown, undefined, true)));
  const headings = [];
  let heading = null;
  for (const [phase, token] of events) {
    if (phase === "enter" && ["atxHeading", "setextHeading"].includes(token.type)) {
      heading = { depth: 0, text: "" };
    } else if (heading && phase === "exit") {
      const source = () => markdown.slice(token.start.offset, token.end.offset);
      if (token.type === "atxHeadingSequence" && !heading.depth) heading.depth = source().length;
      if (token.type === "setextHeadingLineSequence") heading.depth = source()[0] === "=" ? 1 : 2;
      if (["atxHeadingText", "setextHeadingText"].includes(token.type)) heading.text = source();
      if (["atxHeading", "setextHeading"].includes(token.type)) {
        headings.push(heading);
        heading = null;
      }
    }
  }
  return JSON.stringify(digestTopics(headings, sections));
}

export async function staticDigestIndex(context) {
  const response = await context.env.ASSETS.fetch(new URL("/przeglad/index.json", context.request.url).href);
  if (!response.ok) throw new Error("Static digest index unavailable");
  const items = await response.json();
  if (!Array.isArray(items)) throw new Error("Invalid static digest index");
  return items.filter(item => item && validDate(item.id));
}

export async function listPublishedIssues(env) {
  if (!env?.DIGEST_DB) return [];
  const { results } = await env.DIGEST_DB.prepare(
    "SELECT date,title,description,published_at,updated_at,topics FROM digest_submissions WHERE status='published' ORDER BY date DESC"
  ).all();
  return results.map(row => ({ id: row.date, date: row.date, title: row.title, description: row.description,
    published_at: row.published_at, updated: row.updated_at, topics: JSON.parse(row.topics), runtime: true }));
}

export function getPublishedIssue(env, date) {
  if (!env?.DIGEST_DB || !validDate(date)) return Promise.resolve(null);
  return env.DIGEST_DB.prepare(
    "SELECT date,title,description,markdown,published_at,updated_at,magazine,ibc_author,edited_by,revision FROM digest_submissions WHERE date=? AND status='published'"
  ).bind(date).first().then(decodeMagazine);
}

function decodeMagazine(row) {
  if (!row) return null;
  const { magazine, ...rest } = row;
  if (!magazine) return rest;
  const parsed = magazineSchema.safeParse(JSON.parse(magazine));
  if (parsed.success) return { ...rest, magazine: parsed.data };
  // Do not lose the original editorial prose if a future schema rejects old data.
  console.warn("digest_magazine_invalid", { date: rest.date });
  return { ...rest, magazineUnavailable: true };
}

function receipt(row) {
  return { ok: true, id: row.id, date: row.date, status: row.status,
    ...(row.status === "published" ? { url: "https://bartek.lol/przeglad/" + row.date + "/" } : {}) };
}

function publicReceipt() {
  // Do not disclose private submission IDs or prior moderation decisions.
  return json({ ok: true, status: "received" }, 202);
}

function rateLimited(seconds) {
  return json({ error: "Public inbox limit reached. Retry later or use a submit token." }, 429,
    seconds ? { "retry-after": String(seconds) } : {});
}

async function applyPublicLimit(env, name, key) {
  try {
    return (await env[name].limit({ key })).success;
  } catch {
    // No request payload, IP, token or upstream exception contents in logs.
    console.error("digest_public_rate_unavailable", { binding: name });
    return null;
  }
}

async function publicAdmission(context) {
  const { request, env } = context;
  if (env.DIGEST_PUBLIC_SUBMISSIONS !== "true") return json({ error: "Unauthorized." }, 401);
  const origin = request.headers.get("origin");
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site") {
    return json({ error: "Cross-origin browser submission denied." }, 403);
  }
  if (!env.DIGEST_SUBMIT_RATE || !env.DIGEST_PUBLIC_RATE) {
    return json({ error: "Public inbox unavailable." }, 503);
  }
  // Cloudflare supplies this header; never trust caller-provided X-Forwarded-For.
  const key = request.headers.get("cf-connecting-ip") || "unknown";
  const local = await applyPublicLimit(env, "DIGEST_SUBMIT_RATE", key);
  if (local === null) return json({ error: "Public inbox unavailable." }, 503);
  if (!local) return rateLimited(60);
  const global = await applyPublicLimit(env, "DIGEST_PUBLIC_RATE", "digest-public");
  if (global === null) return json({ error: "Public inbox unavailable." }, 503);
  return global ? null : rateLimited(60);
}

async function submitPublic(context) {
  const blocked = await publicAdmission(context);
  if (blocked) return blocked;
  const { request, env } = context;
  const db = env.DIGEST_DB;
  const body = await readBoundedRequest(request);
  if (!body.ok) return json({ error: body.status === 413 ? "Request too large." : "Invalid body." }, body.status);
  const parsed = parseDigestEnvelope(request.headers.get("content-type"), body.text);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const value = parsed.value;
  const now = new Date();
  const day = Date.parse(now.toISOString().slice(0, 10) + "T00:00:00Z");
  const distance = (Date.parse(value.date + "T00:00:00Z") - day) / 86400000;
  if (distance < -14 || distance > 1) return json({ error: "Public issue date must be within the last 14 days or tomorrow (UTC)." }, 400);
  const hash = `public:${digestHash(value)}`;
  if ((await staticDigestIndex(context)).some(item => item.id === value.date)) {
    return json({ error: "Issue already exists." }, 409);
  }
  const published = () => db.prepare("SELECT 1 FROM digest_submissions WHERE date=? AND status='published'").bind(value.date).first();
  if (await published()) return json({ error: "Issue already exists." }, 409);
  // One atomic admission decision for new and duplicate public submissions.
  // Never query trusted draft hashes in the unauthenticated path.
  const cutoff = new Date(now.getTime() - 86400000).toISOString();
  const timestamp = now.toISOString();
  const result = await db.prepare(`INSERT INTO digest_submissions
    (id,date,title,description,markdown,content_hash,status,created_at,updated_at,topics,magazine,anonymous)
    SELECT ?,?,?,?,?,?,'pending',?,?,?,?,1
    WHERE NOT EXISTS (SELECT 1 FROM digest_submissions WHERE date=? AND status='published')
    AND (SELECT COUNT(*) FROM digest_submissions WHERE anonymous=1 AND created_at>=?) < ?
    AND (SELECT COUNT(*) FROM digest_submissions WHERE anonymous=1 AND status='pending') < ?
    AND (SELECT COUNT(*) FROM digest_submissions WHERE anonymous=1 AND status='pending' AND date=?) < ?
    AND (SELECT COUNT(*) FROM digest_submissions WHERE status='pending') < ?
    ON CONFLICT(content_hash) DO UPDATE SET content_hash=excluded.content_hash`)
    .bind(crypto.randomUUID(), value.date, value.title, value.description, value.markdown, hash,
      timestamp, timestamp, topicsFor(value.markdown, value.magazine?.sections),
      value.magazine ? JSON.stringify(value.magazine) : null,
      value.date, cutoff, MAX_PUBLIC_DAILY, MAX_PUBLIC_PENDING, value.date, MAX_PUBLIC_PER_DATE, MAX_PENDING).run();
  if (result.meta.changes) return publicReceipt();
  if (await published()) return json({ error: "Issue already exists." }, 409);
  // Pending limits require moderation, not a fixed cooldown.
  return rateLimited();
}

async function submit(context, direct, author = null) {
  const { request, env } = context;
  const db = env.DIGEST_DB;
  const body = await readBoundedRequest(request);
  if (!body.ok) return json({ error: body.status === 413 ? "Request too large." : "Invalid body." }, body.status);
  const parsed = parseDigestEnvelope(request.headers.get("content-type"), body.text);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const value = parsed.value;
  const hash = digestHash(value);
  const lookup = () => db.prepare(`SELECT ${META} FROM digest_submissions WHERE content_hash=? OR (content_hash=? AND status='published') ORDER BY (status='published') DESC LIMIT 1`).bind(hash, `public:${hash}`).first();
  const old = await lookup();
  if (old?.status === "published") return json(receipt(old));
  if (old?.status === "rejected") return direct ? json({ error: "Submission rejected." }, 409) : json(receipt(old));
  if ((await staticDigestIndex(context)).some(item => item.id === value.date)) {
    return json({ error: "Issue already exists." }, 409);
  }
  const occupied = await db.prepare("SELECT id FROM digest_submissions WHERE date=? AND status='published'").bind(value.date).first();
  if (occupied) {
    const current = await lookup();
    if (current?.status === "published") return json(receipt(current));
    return json({ error: "Issue already exists." }, 409);
  }
  if (old && !direct) return json(receipt(old));
  // Do not appropriate someone else's moderated draft or published issue.
  if (old && author !== null) return json({ error: "Existing submission requires owner review." }, 409);
  const now = new Date().toISOString();
  const id = old?.id || crypto.randomUUID();
  async function promote(row) {
    try {
      await db.prepare("UPDATE digest_submissions SET status='published',updated_at=?,published_at=? WHERE id=? AND status='pending'")
        .bind(now, now, row.id).run();
    } catch (error) {
      if (/unique constraint/i.test(String(error?.message))) return json({ error: "Issue date already reserved." }, 409);
      throw error;
    }
    const current = await lookup();
    return current?.status === "published"
      ? json(receipt(current), 200) : json({ error: "Submission changed." }, 409);
  }
  try {
    if (old) {
      return await promote(old);
    } else {
      const status = direct ? "published" : "pending";
      const result = await db.prepare(
        "INSERT INTO digest_submissions (id,date,title,description,markdown,content_hash,status,created_at,updated_at,published_at,topics,magazine,ibc_author) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM digest_submissions WHERE date=? AND status='published') AND (?='published' OR (SELECT COUNT(*) FROM digest_submissions WHERE status='pending') < ?)"
      ).bind(id,value.date,value.title,value.description,value.markdown,hash,status,now,now,direct ? now : null,
        topicsFor(value.markdown, value.magazine?.sections),value.magazine ? JSON.stringify(value.magazine) : null,author,value.date,status,MAX_PENDING).run();
      if (!result.meta.changes) {
        const duplicate = await lookup();
        if (duplicate?.status === "published" || (duplicate && !direct)) return json(receipt(duplicate));
        return json({ error: "Issue already exists or inbox full." }, 409);
      }
    }
  } catch (error) {
    if (!/unique constraint/i.test(String(error?.message))) throw error;
    const duplicate = await lookup();
    if (duplicate?.status === "published" || (duplicate && !direct)) return json(receipt(duplicate));
    if (duplicate?.status === "pending" && direct && author === null) return await promote(duplicate);
    return json({ error: "Issue date already reserved or submission changed." }, 409);
  }
  return json(receipt({ id, date: value.date, status: direct ? "published" : "pending" }), 201);
}

function publishingAvailable(env) {
  return Boolean(env.DIGEST_DB && env.DIGEST_PUBLISH_TOKEN &&
    (!env.DIGEST_SUBMIT_TOKEN || env.DIGEST_SUBMIT_TOKEN !== env.DIGEST_PUBLISH_TOKEN));
}

// Internal direct publisher. Caller must authenticate and authorize publication.
// HTTP owner API and IBC use the same validation, date locks and D1 write.
export async function publishDigestIssue(context, author = null) {
  if (!publishingAvailable(context.env)) return json({ error: "Publishing unavailable." }, 503);
  try { return await submit(context, true, author); }
  catch { return json({ error: "Publishing unavailable." }, 503); }
}

// Internal revision write. Authenticated caller supplies author, never issue JSON.
// The D1 trigger archives the old version in the same atomic update.
export async function editDigestIssue(context, author, revision) {
  const { env, request } = context;
  if (!publishingAvailable(env)) return json({ error: "Publishing unavailable." }, 503);
  try {
    const body = await readBoundedRequest(request);
    if (!body.ok) return json({ error: "Invalid body." }, body.status);
    const parsed = parseDigestEnvelope(request.headers.get("content-type"), body.text);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const value = parsed.value;
    if (!value.magazine?.sections?.length || value.markdown) return json({ error: "Complete v2 magazine required." }, 400);
    if ((await staticDigestIndex(context)).some(item => item.id === value.date)) return json({ error: "Static archive is read-only." }, 409);
    const hash = digestHash(value);
    const result = await env.DIGEST_DB.prepare(
      "UPDATE digest_submissions SET title=?,description=?,markdown=?,magazine=?,content_hash=CASE WHEN anonymous=1 THEN 'public:'||? ELSE ? END,topics=?,updated_at=?,edited_by=?,revision=revision+1 WHERE date=? AND status='published' AND revision=? AND (?='owner' OR ibc_author=?)"
    ).bind(value.title,value.description,value.markdown,JSON.stringify(value.magazine),hash,hash,
      topicsFor(value.markdown,value.magazine.sections),new Date().toISOString(),author,value.date,revision,author,author).run();
    if (!result.meta.changes) return json({ error: "Revision changed or edit forbidden." }, 409);
    return json({ ok: true, status: "published", date: value.date, url: "https://bartek.lol/przeglad/" + value.date + "/", revision: revision + 1, edited: true });
  } catch (error) {
    if (/unique constraint/i.test(String(error?.message))) return json({ error: "Content conflict." }, 409);
    return json({ error: "Publishing unavailable." }, 503);
  }
}

export async function digestApi(context) {
  const { request, env } = context;
  const path = new URL(request.url).pathname;
  const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") || "")?.[1] || "";
  const owner = secureCompare(token, env.DIGEST_PUBLISH_TOKEN);
  const guest = secureCompare(token, env.DIGEST_SUBMIT_TOKEN);
  if (!publishingAvailable(env)) {
    return json({ error: "Publishing unavailable." }, 503);
  }
  try {
    if (request.method === "POST" && path === "/api/przeglad/submissions") {
      if (owner || guest) return await submit(context, false);
      if (request.headers.has("authorization")) return json({ error: "Unauthorized." }, 401);
      return await submitPublic(context);
    }
    if (!owner) return json({ error: "Unauthorized." }, 401);
    if (request.method === "POST" && path === "/api/przeglad/publish") return await publishDigestIssue(context);
    const db = env.DIGEST_DB;
    if (request.method === "GET" && path === "/api/przeglad/submissions") {
      const { results } = await db.prepare("SELECT " + META + " FROM digest_submissions WHERE status='pending' ORDER BY created_at DESC LIMIT 100").all();
      return json({ ok: true, submissions: results });
    }
    const match = /^\/api\/przeglad\/submissions\/([a-f0-9-]{36})(?:\/(approve|reject))?$/.exec(path);
    if (!match) return json({ error: "Not found." }, 404);
    const [, id, action] = match;
    const row = await db.prepare("SELECT " + META + ",markdown,magazine FROM digest_submissions WHERE id=?").bind(id).first();
    if (!row) return json({ error: "Not found." }, 404);
    if (request.method === "GET" && !action) {
      const detail = decodeMagazine(row);
      return json({ ok: true, submission: detail });
    }
    if (request.method !== "POST" || !action) return json({ error: "Method not allowed." }, 405);
    const status = action === "approve" ? "published" : "rejected";
    if (row.status === status) return json(receipt(row));
    if (row.status !== "pending") return json({ error: "Submission changed." }, 409);
    if (status === "published" && decodeMagazine(row).magazineUnavailable) return json({ error: "Stored magazine is invalid." }, 409);
    if (status === "published" && (await staticDigestIndex(context)).some(item => item.id === row.date)) {
      return json({ error: "Issue already exists." }, 409);
    }
    const now = new Date().toISOString();
    try {
      const result = await db.prepare(
        "UPDATE digest_submissions SET status=?,updated_at=?,published_at=? WHERE id=? AND status='pending'"
      ).bind(status, now, status === "published" ? now : null, id).run();
      if (!result.meta.changes) return json({ error: "Submission changed." }, 409);
    } catch (error) {
      if (/unique constraint/i.test(String(error?.message))) return json({ error: "Issue already exists." }, 409);
      throw error;
    }
    return json(receipt({ ...row, status }));
  } catch {
    return json({ error: "Publishing unavailable." }, 503);
  }
}

export function renderDigestMarkdown(markdown) {
  return micromark(markdown, { allowDangerousHtml: false, allowDangerousProtocol: false,
    extensions: [gfm()], htmlExtensions: [gfmHtml()] })
    // Link external images instead of causing a reader-side request.
    .replace(/<a\b[^>]*>[\s\S]*?<\/a>|<img\b[^>]*>/gi, fragment => {
      const altText = image => /\balt="([^"]*)"/i.exec(image)?.[1] || "Image";
      if (fragment.startsWith("<a")) return fragment.replace(/<img\b[^>]*>/gi, altText);
      const src = /\bsrc="([^"]*)"/i.exec(fragment)?.[1];
      const alt = altText(fragment);
      return src && /^https?:\/\//i.test(src)
        ? `<a href="${src}" rel="noreferrer noopener">${alt}</a>` : alt;
    });
}

export function markdownResponse(issue, headOnly = false) {
  const parts = headOnly ? null : ["# " + issue.title, issue.description, issue.markdown,
    issue.magazine ? magazineToMarkdown(issue.magazine) : issue.magazineUnavailable ? "Magazine content unavailable." : ""];
  return new Response(parts ? parts.filter(Boolean).join("\n\n") + "\n" : null, {
    headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store",
      "x-content-type-options": "nosniff", vary: "Accept", link: "<https://bartek.lol/przeglad/" + issue.date + "/>; rel=\"canonical\"" },
  });
}
