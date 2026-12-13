import { isObject, type JsonObject } from './http-response.ts';

export interface McpSurface {
  serverInfo: JsonObject;
  instructions: string;
  serializeBatchToolCalls?: boolean;
  skills?: { rpc(method: string, params: unknown): JsonObject | null };
  /** False: the Skills extension is hidden (`?skills=0`); resources and the fallback tool stay. */
  skillsExtension?: boolean;
  tools(): JsonObject[];
  hasTool(name: string): boolean;
  callTool(name: string, args: unknown): Promise<JsonObject>;
}

export class InvalidToolArgumentsError extends Error {}

const SKILLS_OFF = new Set(['0', 'false', 'off', 'no']);
export const SKILLS_EXTENSION = 'io.modelcontextprotocol/skills';

/** `?skills=0|false|off|no` on the MCP URL turns the Skills extension off; absent or anything else keeps it on. */
export function skillsExtensionEnabled(url: string): boolean {
  const value = new URL(url).searchParams.get('skills');
  return value === null || !SKILLS_OFF.has(value.trim().toLowerCase());
}

/** No extension capability, no `skills/list` / `skills/get`. Resources, MCP Apps and the fallback skill tool stay. */
export function withoutSkillsExtension(surface: McpSurface): McpSurface {
  const skills = surface.skills;
  return {
    ...surface,
    skillsExtension: false,
    ...(skills ? { skills: { rpc: (method: string, params: unknown) => method.startsWith('skills/') ? null : skills.rpc(method, params) } } : {}),
  };
}

/** Applies the URL toggle to a surface. */
export function skillsForRequest(surface: McpSurface, url: string): McpSurface {
  return skillsExtensionEnabled(url) ? surface : withoutSkillsExtension(surface);
}

/** Capabilities object without the Skills extension when it is off. */
export function skillsCapabilities<T extends { extensions?: Record<string, unknown> }>(capabilities: T, enabled: boolean): T {
  if (enabled || !capabilities.extensions || !(SKILLS_EXTENSION in capabilities.extensions)) return capabilities;
  const extensions = Object.fromEntries(Object.entries(capabilities.extensions).filter(([key]) => key !== SKILLS_EXTENSION));
  const out: T = { ...capabilities, extensions };
  if (!Object.keys(extensions).length) delete out.extensions;
  return out;
}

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
