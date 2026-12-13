import {
  actionFetch,
  combineMcpSurfaces,
  gatewayManifest,
  githubGateway,
  handleMcp,
  scopedMcpManifest,
  scopedRuntimeOpenApi,
  selectedSpecialistSurface,
  type ActionInvoke,
  type JsonObject,
  type RuntimeEnv,
  type SpecialistToolName,
} from 'kanarek-companion/runtime';
import { operatorSurface, operatorToolNames } from './operator-mcp-surface.ts';
import { entries, files } from '../.cache/mcp-skills.ts';
import { withMcpApp, readDashboard } from '../../core/mcp-app.ts';
import { skillsForRequest, withMcpSkills } from '../../core/mcp-skills.ts';

const APP = {
  name: 'gremlin_dashboard_open', uri: 'ui://gremlin/dashboard/v1', title: 'Gremlin repository cockpit',
  description: 'Open the read-only repository cockpit.', readTools: ['getRepositoryContext'],
  html: readDashboard({ title: 'Gremlin repository cockpit', kind: 'repository' }),
};
const SKILL_TOOL = 'gremlin_skill';
const INSTRUCTIONS = 'Guarded GPTomek workflows and Feedseek. Load gremlin skill; fallback: gremlin_skill. Use direct provider apps for ordinary calls.';


// Gremlin owns the plugin's 18 high-value operators. The legacy Custom GPT
// keeps its separately curated, broader Action surface.
export const GREMLIN_MCP_OPERATION_IDS = [
  'getOperatorBootstrap',
  'getGremlinKnowledge',
  'inspectPackage',
  'getOperatorCapabilities',
  'runOperatorSmokeTest',
  'runOperatorAutopilot',
  'getAccountMaintenance',
  'runAccountMaintenanceAutofix',
  'getRepositoryContext',
  'prepareChange',
  'implementCodeChange',
  'investigateCode',
  'reviewCodeChange',
  'inspectPullRequest',
  'finalizePullRequest',
  'orchestrateRelease',
  'diagnoseWorkflowRun',
  'githubBotRequest',
] as const;

// The shared MCP adapter enforces the chosen specialist scope and keeps
// guarded Action dispatch as the single mutation path.
export const GREMLIN_SPECIALIST_TOOL_NAMES = [
  'feedseek_search',
  'feedseek_fetch',
  'feedseek_recent',
] as const satisfies readonly SpecialistToolName[];

function gremlinOperatorOpenApi(origin: string): JsonObject {
  return scopedRuntimeOpenApi(
    origin,
    GREMLIN_MCP_OPERATION_IDS,
    'plugin_mcp_operations_missing',
  );
}

function manifestForOpenApi(openApi: JsonObject): JsonObject {
  const manifest = scopedMcpManifest(operatorToolNames(openApi), GREMLIN_SPECIALIST_TOOL_NAMES);
  return { ...manifest, toolNames: [...manifest.toolNames as string[], SKILL_TOOL, APP.name].sort(), skillToolNames: [SKILL_TOOL] };
}

export function gremlinMcpManifest(origin: string): JsonObject {
  return manifestForOpenApi(gremlinOperatorOpenApi(origin));
}

export async function gremlinGatewayManifest(
  origin: string,
  metadata?: RuntimeEnv['CF_VERSION_METADATA'],
): Promise<JsonObject> {
  const openApi = gremlinOperatorOpenApi(origin);
  return {
    ...await gatewayManifest(openApi, metadata),
    service: 'gremlin',
    mcp: manifestForOpenApi(openApi),
  };
}

export function handleGremlinMcp(
  request: Request,
  env: RuntimeEnv,
  invoke: ActionInvoke,
  fetcher: typeof fetch = actionFetch,
): Promise<Response | null> {
  const document = gremlinOperatorOpenApi(new URL(request.url).origin);
  const surface = combineMcpSurfaces(
    operatorSurface(request, document, invoke),
    selectedSpecialistSurface(env, fetcher, GREMLIN_SPECIALIST_TOOL_NAMES),
    INSTRUCTIONS,
  );
  const served = skillsForRequest(withMcpApp(withMcpSkills(surface, SKILL_TOOL, entries, files), APP), request.url);
  return handleMcp(request, githubGateway(request, env, fetcher), served);
}
