import { defineCollection } from 'astro:content';
import { file, glob } from 'astro/loaders';
import { z } from 'astro/zod';

import { magazineSchema } from './lib/digest-schema.mjs';

const text = z.string().trim().min(1);

const digests = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/digests' }),
  schema: z.object({
    title: z.string().trim().min(1),
    description: z.string().trim().min(1),
    date: z.coerce.date(),
    updated: z.coerce.date().optional(),
    draft: z.boolean().default(false),
    magazine: magazineSchema.optional(),
  }),
});

const texts = defineCollection({
  loader: file('../site/teksty/posts.json', {
    parser: content => JSON.parse(content).map(post => ({ ...post, id: post.slug })),
  }),
  schema: z.object({
    slug: z.string().regex(/^[a-z0-9-]+$/),
    title: text,
    summary: text,
    date: text,
    updated: text.optional(),
    published: text.optional(),
    kind: text,
    tags: z.array(text).default([]),
    lang: text.optional(),
    titleLang: text.optional(),
    featured: z.boolean().default(false),
    featureOrder: z.number().int().optional(),
    featuredOnly: z.boolean().optional(),
  }),
});

export const collections = { digests, texts };
