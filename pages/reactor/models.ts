type TextContent = { kind: 'text'; title?: string; text: string };
type MemeContent = {
  kind: 'meme';
  title?: string;
  template: string;
  top_text: string;
  bottom_text: string;
};
type LegacyMeme = { dialect: string; format: string; caption: string; visual: string; alt_text: string };
type PostContent = TextContent | MemeContent;

export type Draft = {
  generated_at: string;
  provider: string;
  model: string;
  topic: string | null;
  language?: string;
  skill?: { source: string; sha256: string };
} & (
  | { schema_version: 1; meme: LegacyMeme; content?: never }
  | { schema_version: 2; content: PostContent; meme?: never }
);

export type IndexEntry = { id: string; published_at: string };
export type PublishedPost = Draft & IndexEntry & {
  url: string;
  submission?: { id: string; agent: string | null };
  ibc_author?: string;
  updated_at?: string;
  edited_by?: string;
};
export type IndexState = { entries: IndexEntry[]; complete: boolean; etag: string | null };

export type ReactorEnv = {
  FEED: R2Bucket;
  HUB_RUNTIME?: boolean;
  DEPLOY_COMMIT?: string;
  SUBMISSION_LIMIT?: RateLimit;
};

export type PostView = {
  href: string;
  title: string;
  summary: string;
  image: string | null;
  alt: string;
  published: string;
  authorBadge?: { name: string; url: string } | null;
  sourceHref?: string | null;
};
export type ReactorView = {
  mode: 'home' | 'archive' | 'post' | 'propose';
  hubRuntime?: boolean;
  basePath: string;
  posts: PostView[];
  title: string;
  description: string;
  canonicalUrl: string;
  socialImage: string;
  language: string;
  locale: string;
  robots: string;
  olderHref: string | null;
  newerHref: string | null;
  structuredData: string;
};
export type PageInput = Pick<ReactorView, 'mode'> & {
  posts: PublishedPost[];
  siteUrl?: string;
} & Partial<Omit<ReactorView, 'mode' | 'posts' | 'locale'>>;
export interface ReactorRenderer {
  view(view: ReactorView): Promise<Response>;
  page(request: Request, view: ReactorView, env: ReactorEnv, ctx: ExecutionContext): Promise<Response>;
}
export type ResponseOptions = { cache?: string; status?: number; lastModified?: string };

export type OidcClaims = Record<string, unknown> & {
  run_id: string | number;
  run_attempt: string | number;
  event_name: string;
};
export type Proposal = {
  id: string;
  status: string;
  post_id?: string;
  submitted_at: string;
  language: string;
  title?: string;
  text: string;
  agent?: string;
};

export type StoredProposal = Proposal & { _etag: string };

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
