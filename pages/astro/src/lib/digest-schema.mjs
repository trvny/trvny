import { z } from 'zod';
import { isHttpsUrl, isDigestMediaUrl, digestEmbed } from './digest-magazine.mjs';

const text = z.string().trim().min(1);
const link = z.strictObject({ label: text, url: text.refine(isHttpsUrl).describe('Public HTTPS URL; no embedded credentials.') });
const fact = z.strictObject({ label: text, value: text });
const sectionKind = z.enum(["news","memes","freebies","cars","timeline","data","poland","world","science","ai","games","football","music","film","local","weather","gallery"]);
const media = z.strictObject({
  kind: z.enum(['image', 'video', 'embed']).default('image'),
  src: text.describe("HTTPS media or /przeglad/assets/ file. For embed, use original YouTube, Vimeo, TikTok or Spotify URL, not iframe code."),
  alt: text,
  credit: text,
  source: text.refine(isHttpsUrl).optional(),
  aspect: z.enum(['wide', 'square', 'portrait']).optional().describe("Omit for official embeds; provider controls dimensions."),
  transcript: text.optional().describe("Required for direct video; meaningful audio/visual description."),
}).refine(item => item.kind === 'embed' ? Boolean(digestEmbed(item.src)) : isDigestMediaUrl(item.src), {
  message: 'Use a supported official source URL or a valid digest media URL.',
}).refine(item => item.kind !== 'embed' || item.aspect === undefined, {
  message: 'Embeds use provider-specific dimensions; omit aspect.',
}).refine(item => item.kind !== 'video' || Boolean(item.transcript), {
  message: 'Video requires a transcript or description of meaningful audio and visuals.',
});
const card = z.strictObject({
  title: text,
  body: text.optional(),
  media: media.optional(),
  gallery: z.array(media).max(8).optional(),
  kicker: text.optional(),
  quote: z.strictObject({ text, attribution: text }).optional(),
  score: z.strictObject({ home: text, away: text, result: text, detail: text.optional() }).optional(),
  price: text.optional(),
  previousPrice: text.optional(),
  deadline: text.optional(),
  facts: z.array(fact).max(12).optional(),
  links: z.array(link).max(10).optional(),
});
const callout = z.strictObject({
  tone: z.enum(['info', 'tip', 'warning', 'fact']).default('info'),
  title: text,
  body: text,
  links: z.array(link).max(5).optional(),
});
export const magazineSchema = z.strictObject({
  cover: media.optional(),
  stats: z.array(fact).max(6).optional(),
  sections: z.array(z.strictObject({
    kind: sectionKind,
    layout: z.enum(['grid', 'list', 'feature']).default('grid'),
    gallery: z.array(media).max(12).optional(),
    table: z.strictObject({
      title: text,
      columns: z.array(text).min(2).max(8),
      rows: z.array(z.array(text).min(2).max(8)).min(1).max(30),
    }).refine(table => table.rows.every(row => row.length === table.columns.length), {
      message: 'Table rows must match column count.',
    }).optional(),
    title: text,
    intro: text.optional(),
    cards: z.array(card).max(30).optional(),
    chart: z.strictObject({
      title: text,
      unit: text,
      source: link.optional(),
      items: z.array(z.strictObject({ label: text, value: z.number().finite().nonnegative() })).min(1).max(20),
    }).optional(),
    note: text.optional(),
    callouts: z.array(callout).max(8).optional(),
  })).max(20).optional(),
  note: text.optional(),
  callouts: z.array(callout).max(8).optional(),
});

export function magazineJsonSchema() {
  return {
    ...z.toJSONSchema(magazineSchema, { io: 'input', reused: 'ref' }),
    title: 'CoCzyDziennik magazine',
    description: 'Declarative magazine layout; server also validates media URLs, embed providers, video transcripts and table row widths.',
  };
}
