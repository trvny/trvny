import { z } from 'zod';
import { isHttpsUrl, digestEmbed } from './digest-magazine.mjs';

const text = z.string().trim().min(1);
const https = text.regex(/^https:\/\/[^\s\\]+$/u).refine(isHttpsUrl).describe('Public HTTPS URL; no embedded credentials.');
const link = z.strictObject({ label: text, url: https });
const fact = z.strictObject({ label: text, value: text });
const sectionKind = z.enum(["news","memes","freebies","cars","timeline","data","poland","world","science","ai","games","football","music","film","local","weather","gallery"]);
const mediaBase = { alt: text, credit: text, source: https.optional() };
const aspect = z.enum(['wide', 'square', 'portrait']).optional();
const localImage = text.regex(/^\/przeglad\/assets\/[a-zA-Z0-9_-]+\.(?:svg|png|webp|jpe?g|gif|avif)$/u);
const localVideo = text.regex(/^\/przeglad\/assets\/[a-zA-Z0-9_-]+\.(?:mp4|webm)$/u);
const media = z.union([
  z.strictObject({ kind: z.literal('image').default('image'), src: z.union([https, localImage]), ...mediaBase, aspect, transcript: text.optional() }),
  z.strictObject({ kind: z.literal('video'), src: z.union([https, localVideo]), ...mediaBase, aspect, transcript: text.describe('Meaningful audio and visual description.') }),
  z.strictObject({ kind: z.literal('embed'), src: https.refine(value => Boolean(digestEmbed(value)), { message: 'Use an official YouTube, Vimeo, TikTok or Spotify source URL.' }), ...mediaBase, transcript: text.optional() }),
]);
const table = z.strictObject({
  title: text,
  columns: z.array(text).min(2).max(8),
  rows: z.array(z.array(text).min(2).max(8)).min(1).max(30),
}).refine(value => value.rows.every(row => row.length === value.columns.length), {
  message: 'Table rows must match column count.',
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
    table: table.optional(),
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
    ...z.toJSONSchema(magazineSchema, {
      io: 'input', reused: 'ref',
      override: ({ zodSchema, jsonSchema }) => {
        if (zodSchema !== table) return;
        jsonSchema.allOf = Array.from({ length: 7 }, (_, index) => {
          const width = index + 2;
          const size = { minItems: width, maxItems: width };
          return {
            if: { properties: { columns: size } },
            then: { properties: { rows: { items: size } } },
          };
        });
      },
    }),
    title: 'CoCzyDziennik magazine',
    description: 'Declarative magazine layout; server also verifies parsed HTTPS URLs, official player IDs and trimmed nonblank text.',
  };
}
