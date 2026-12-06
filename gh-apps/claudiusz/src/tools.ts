import { withBadge } from './badge.ts';
import { ToolError, appIdentity, graphql, rest, type GitHubEnv } from './github.ts';

type Args = Record<string, unknown>;

const REACTIONS = ['+1', '-1', 'laugh', 'confused', 'heart', 'hooray', 'rocket', 'eyes'] as const;
const GRAPHQL_REACTIONS: Record<string, string> = {
  '+1': 'THUMBS_UP',
  '-1': 'THUMBS_DOWN',
  laugh: 'LAUGH',
  confused: 'CONFUSED',
  heart: 'HEART',
  hooray: 'HOORAY',
  rocket: 'ROCKET',
  eyes: 'EYES',
};

export function str(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new ToolError(`${key} must be a non-empty string`);
  return value;
}

export function int(args: Args, key: string): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new ToolError(`${key} must be a positive integer`);
  }
  return value;
}

function repoPath(args: Args): { owner: string; base: string } {
  const owner = str(args, 'owner');
  const repo = str(args, 'repo');
  return { owner, base: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}` };
}

const repoProps = { owner: { type: 'string' }, repo: { type: 'string' } } as const;
const id = { type: 'integer' } as const;
const text = { type: 'string' } as const;

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const idempotent = { ...write, idempotentHint: true };

function schema(properties: Record<string, unknown>, required: string[]) {
  return {
    type: 'object',
    properties: { ...repoProps, ...properties },
    required: ['owner', 'repo', ...required],
    additionalProperties: false,
  };
}

// Lean on purpose: names, descriptions and schemas load into every session.
// Workflow and conventions: skills/claudiusz, loaded on demand.
export const TOOLS = [
  {
    name: 'whoami',
    description: 'Bot identity, app permissions, installations.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: read,
  },
  {
    name: 'comment',
    description: 'Comment on an issue or PR conversation.',
    inputSchema: schema({ number: id, body: text }, ['number', 'body']),
    annotations: write,
  },
  {
    name: 'edit_comment',
    description: 'Edit a bot issue/PR conversation comment.',
    inputSchema: schema({ comment_id: id, body: text }, ['comment_id', 'body']),
    annotations: idempotent,
  },
  {
    name: 'react',
    description: 'Add a reaction. target issue: number (issue/PR); issue_comment|review_comment: comment_id; node: node_id.',
    inputSchema: schema(
      {
        target: { type: 'string', enum: ['issue', 'issue_comment', 'review_comment', 'node'] },
        number: id,
        comment_id: id,
        node_id: text,
        content: { type: 'string', enum: [...REACTIONS] },
      },
      ['target', 'content'],
    ),
    annotations: idempotent,
  },
  {
    name: 'reply_review_comment',
    description: 'Reply in a PR review thread; comment_id: any comment in it.',
    inputSchema: schema({ pull_number: id, comment_id: id, body: text }, ['pull_number', 'comment_id', 'body']),
    annotations: write,
  },
  {
    name: 'review',
    description: 'Submit a PR review; body required unless APPROVE.',
    inputSchema: schema(
      { pull_number: id, event: { type: 'string', enum: ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'] }, body: text },
      ['pull_number', 'event'],
    ),
    annotations: write,
  },
  {
    name: 'resolve_thread',
    description: 'Resolve or unresolve a PR review thread (PRRT_ id).',
    inputSchema: schema({ thread_id: text, unresolve: { type: 'boolean' } }, ['thread_id']),
    annotations: idempotent,
  },
  {
    name: 'discussion_comment',
    description: 'Comment on a Discussion; reply_to_id (DC_ id) threads it.',
    inputSchema: schema({ number: id, body: text, reply_to_id: text }, ['number', 'body']),
    annotations: write,
  },
] as const;

export type ToolName = (typeof TOOLS)[number]['name'];

interface Html {
  id?: number | string;
  node_id?: string;
  html_url?: string;
}

const brief = (value: Html) => ({ id: value.id, node_id: value.node_id, url: value.html_url });

export async function callTool(env: GitHubEnv, name: string, args: Args): Promise<unknown> {
  switch (name) {
    case 'whoami':
      return appIdentity(env);

    case 'comment': {
      const { owner, base } = repoPath(args);
      const created = await rest<Html>(env, owner, 'POST', `${base}/issues/${int(args, 'number')}/comments`, 'comment', {
        body: withBadge(str(args, 'body')),
      });
      return brief(created);
    }

    case 'edit_comment': {
      const { owner, base } = repoPath(args);
      const updated = await rest<Html>(env, owner, 'PATCH', `${base}/issues/comments/${int(args, 'comment_id')}`, 'edit comment', {
        body: withBadge(str(args, 'body')),
      });
      return brief(updated);
    }

    case 'react': {
      const { owner, base } = repoPath(args);
      const content = str(args, 'content');
      if (!(REACTIONS as readonly string[]).includes(content)) throw new ToolError(`unsupported reaction: ${content}`);
      const target = str(args, 'target');
      if (target === 'node') {
        await graphql(
          env,
          owner,
          'mutation($id:ID!,$c:ReactionContent!){addReaction(input:{subjectId:$id,content:$c}){reaction{content}}}',
          { id: str(args, 'node_id'), c: GRAPHQL_REACTIONS[content] },
          'react',
        );
        return { ok: true };
      }
      const path =
        target === 'issue'
          ? `${base}/issues/${int(args, 'number')}/reactions`
          : target === 'issue_comment'
            ? `${base}/issues/comments/${int(args, 'comment_id')}/reactions`
            : target === 'review_comment'
              ? `${base}/pulls/comments/${int(args, 'comment_id')}/reactions`
              : null;
      if (!path) throw new ToolError(`unknown target: ${target}`);
      const reaction = await rest<{ id?: number; content?: string }>(env, owner, 'POST', path, 'react', { content });
      return { id: reaction.id, content: reaction.content };
    }

    case 'reply_review_comment': {
      const { owner, base } = repoPath(args);
      const created = await rest<Html>(
        env,
        owner,
        'POST',
        `${base}/pulls/${int(args, 'pull_number')}/comments/${int(args, 'comment_id')}/replies`,
        'reply review comment',
        { body: withBadge(str(args, 'body')) },
      );
      return brief(created);
    }

    case 'review': {
      const { owner, base } = repoPath(args);
      const event = str(args, 'event');
      if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(event)) throw new ToolError(`unknown event: ${event}`);
      const raw = typeof args.body === 'string' && args.body.trim() ? withBadge(args.body) : undefined;
      const body = raw?.trim() ? raw : undefined;
      if (event !== 'APPROVE' && !body) throw new ToolError(`body is required for ${event}`);
      const review = await rest<Html & { state?: string }>(
        env,
        owner,
        'POST',
        `${base}/pulls/${int(args, 'pull_number')}/reviews`,
        'review',
        { event, ...(body ? { body } : {}) },
      );
      return { ...brief(review), state: review.state };
    }

    case 'resolve_thread': {
      const { owner } = repoPath(args);
      const mutation = args.unresolve === true ? 'unresolveReviewThread' : 'resolveReviewThread';
      const data = await graphql<Record<string, { thread?: { isResolved?: boolean } }>>(
        env,
        owner,
        `mutation($id:ID!){${mutation}(input:{threadId:$id}){thread{isResolved}}}`,
        { id: str(args, 'thread_id') },
        mutation,
      );
      return { isResolved: data[mutation]?.thread?.isResolved };
    }

    case 'discussion_comment': {
      const { owner } = repoPath(args);
      const found = await graphql<{ repository?: { discussion?: { id?: string } } }>(
        env,
        owner,
        'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){discussion(number:$n){id}}}',
        { o: owner, r: str(args, 'repo'), n: int(args, 'number') },
        'find discussion',
      );
      const discussionId = found.repository?.discussion?.id;
      if (!discussionId) throw new ToolError('discussion not found');
      const replyTo = typeof args.reply_to_id === 'string' && args.reply_to_id ? args.reply_to_id : undefined;
      const data = await graphql<{ addDiscussionComment?: { comment?: { id?: string; url?: string } } }>(
        env,
        owner,
        'mutation($d:ID!,$b:String!,$r:ID){addDiscussionComment(input:{discussionId:$d,body:$b,replyToId:$r}){comment{id url}}}',
        { d: discussionId, b: withBadge(str(args, 'body')), r: replyTo ?? null },
        'discussion comment',
      );
      return { node_id: data.addDiscussionComment?.comment?.id, url: data.addDiscussionComment?.comment?.url };
    }

    default:
      throw new ToolError(`unknown tool: ${name}`);
  }
}
