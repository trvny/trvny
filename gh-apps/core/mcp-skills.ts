import { isObject, type JsonObject } from './http-response.ts';

export interface McpSurface {
  serverInfo: JsonObject;
  instructions: string;
  serializeBatchToolCalls?: boolean;
  skills?: { rpc(method: string, params: unknown): JsonObject | null };
  tools(): JsonObject[];
  hasTool(name: string): boolean;
  callTool(name: string, args: unknown): Promise<JsonObject>;
}

export class InvalidToolArgumentsError extends Error {}

type SkillFile = { uri: string; mimeType: string } & ({ text: string; blob?: never } | { text?: never; blob: string });
type SkillEntry = { uri: string; frontmatter: { name: string; description: string; [key: string]: unknown }; resources: { uri: string; digest: string; size: number }[] };
const cache = { resultType: 'complete', ttlMs: 300_000, cacheScope: 'private' };

export function withMcpSkills(surface: McpSurface, name: string, entries: SkillEntry[], files: SkillFile[]): McpSurface {
  if (surface.hasTool(name) || surface.skills) throw new Error('Duplicate skill surface');
  const byUri = new Map(files.map(file => [file.uri, file]));
  const bySkill = new Map(entries.map(skill => [skill.uri, skill]));
  const invalid = { error: { code: -32602, message: 'Invalid skill/resource parameters' } };
  const descriptor = {
    name, description: 'Read one skill file by URI; omit URI for compact catalog.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: { uri: { type: 'string' } }, additionalProperties: false },
  };
  return {
    ...surface,
    tools: () => [...surface.tools(), descriptor],
    hasTool: tool => tool === name || surface.hasTool(tool),
    async callTool(tool, args) {
      if (tool !== name) return await surface.callTool(tool, args);
      const params = args === undefined ? {} : args;
      if (!isObject(params) || Object.keys(params).some(key => key !== 'uri') || ('uri' in params && typeof params.uri !== 'string')) throw new InvalidToolArgumentsError('uri');
      if (params.uri === undefined) {
        const catalog = entries.map(({ uri, frontmatter }) => ({ uri, name: frontmatter.name, description: frontmatter.description }));
        return { content: [{ type: 'text', text: JSON.stringify(catalog) }], isError: false };
      }
      const file = byUri.get(params.uri as string);
      if (!file) throw new InvalidToolArgumentsError('uri');
      return { content: [file.text !== undefined ? { type: 'text', text: file.text } : { type: 'resource', resource: file }], isError: false };
    },
    skills: {
      rpc(method, args) {
        if (!['skills/list', 'skills/get', 'resources/list', 'resources/read', 'resources/templates/list'].includes(method)) return null;
        const params = args === undefined ? {} : args;
        if (!isObject(params)) return invalid;
        if (method.endsWith('/list') && params.cursor !== undefined) return invalid;
        if (method === 'skills/list') return { result: { ...cache, skills: entries } };
        if (method === 'resources/list') return { result: { ...cache, resources: files.map(({ uri, mimeType }) => ({ uri, mimeType, name: uri.slice(8) })) } };
        if (method === 'resources/templates/list') return { result: { ...cache, resourceTemplates: [] } };
        if (typeof params.uri !== 'string') return invalid;
        if (method === 'skills/get') {
          const skill = bySkill.get(params.uri);
          return skill ? { result: { ...cache, skill } } : invalid;
        }
        const file = byUri.get(params.uri);
        return file ? { result: { ...cache, contents: [file] } } : invalid;
      },
    },
  };
}
