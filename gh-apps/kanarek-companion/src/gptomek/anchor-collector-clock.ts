import type { GitHubInstallationClient } from '../../../core/github-app.ts';
import { githubBotRequestAllowed, gptomekClient } from './github-gateway.ts';

export const ANCHOR_COLLECTOR_CRON = '17 4,8 * * 2,5';
const REPOSITORY = 'trvny/trvny';
const ROOT = '/repos/' + REPOSITORY;
const WORKFLOW = ROOT + '/actions/workflows/anchor-ci.yml';
const DISPATCH = ROOT + '/dispatches';
type ClockClient = Pick<GitHubInstallationClient, 'json' | 'void' | 'permissions'>;

// Use the scheduled timestamp, not delivery time.
export function anchorCollectorSlot(cron: string, scheduledTime: number): string | null {
  if (cron !== ANCHOR_COLLECTOR_CRON || !Number.isFinite(scheduledTime)) return null;
  const date = new Date(scheduledTime);
  if (![2, 5].includes(date.getUTCDay()) ||
      ![4, 8].includes(date.getUTCHours()) || date.getUTCMinutes() !== 17) return null;
  return date.toISOString().slice(0, 10);
}

export async function dispatchAnchorCollector(client: ClockClient, slot: string) {
  if (client.permissions.contents !== 'write') throw new Error('anchor_clock_contents_write_required');
  const workflow = await client.json<{ state: string; path: string }>(WORKFLOW, 'anchor_clock_workflow');
  if (workflow.state !== 'active' || workflow.path !== '.github/workflows/anchor-ci.yml') {
    throw new Error('anchor_clock_workflow_unavailable');
  }

  const query = new URLSearchParams({
    event: 'repository_dispatch', branch: 'main', created: slot, per_page: '100',
  });
  const result = await client.json<{
    total_count: number;
    workflow_runs: { display_title: string }[];
  }>(WORKFLOW + '/runs?' + query, 'anchor_clock_runs');
  if (!Array.isArray(result.workflow_runs) || result.total_count > result.workflow_runs.length) {
    throw new Error('anchor_clock_incomplete_run_list');
  }
  if (result.workflow_runs.some((run) => run.display_title === 'Anchor Collector ' + slot)) {
    return 'already_dispatched';
  }

  const body = { event_type: 'anchor-collector', client_payload: { slot } };
  if (!githubBotRequestAllowed('POST', DISPATCH, body)) throw new Error('anchor_clock_dispatch_denied');
  // No immediate retry on an ambiguous response; the backup tick checks runs.
  await client.void(DISPATCH, 'anchor_clock_dispatch', { method: 'POST', body: JSON.stringify(body) });
  return 'dispatched';
}

export async function runAnchorCollectorClock(
  controller: Pick<ScheduledController, 'cron' | 'scheduledTime'>,
  env: Parameters<typeof gptomekClient>[0],
): Promise<void> {
  const slot = anchorCollectorSlot(controller.cron, controller.scheduledTime);
  if (!slot) return;
  const boundedFetch: typeof fetch = (url, init) => fetch(url, {
    ...init, signal: AbortSignal.timeout(10_000), redirect: 'error',
  });
  const client = await gptomekClient(env, boundedFetch, REPOSITORY);
  const status = await dispatchAnchorCollector(client, slot);
  console.info(JSON.stringify({ anchorCollectorClock: status, slot }));
}
