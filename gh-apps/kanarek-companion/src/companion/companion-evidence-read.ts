import { createInstallationClient } from '../../../core/github-app.ts';
import { CompanionEvidenceIncomplete, CompanionRequestBudget, CompanionRequestLimit } from './companion-budget.ts';
import { checkRuns, comments, commitStatuses, reviews } from './companion-github.ts';
import type { CheckRun, CommitStatus, CompanionEnv, CompanionTarget, IssueComment, ReviewState } from './companion-types.ts';

export const EVIDENCE_READ_PATH = '/companion-evidence-read';

type Evidence = {
  checkRuns: CheckRun[];
  commitStatuses: CommitStatus[];
  reviews: ReviewState;
  comments: IssueComment[];
};
type EvidenceKind = keyof Evidence;
type EvidenceResult<K extends EvidenceKind> = { value: Evidence[K] } | { incomplete: true };

export type ReadCompanionEvidence = <K extends EvidenceKind>(kind: K, head: string) => Promise<Evidence[K]>;

const readers = {
  checkRuns: (client, target, head) => checkRuns(client, target.repository, head),
  commitStatuses: (client, target, head) => commitStatuses(client, target.repository, head),
  reviews: (client, target) => reviews(client, target.repository, target.pullRequestNumber),
  comments: (client, target) => comments(client, target.repository, target.pullRequestNumber),
} satisfies { [K in EvidenceKind]: (
  client: Awaited<ReturnType<typeof createInstallationClient>>, target: CompanionTarget, head: string,
) => Promise<Evidence[K]> };

export function isEvidenceKind(value: unknown): value is EvidenceKind {
  return typeof value === 'string' && Object.hasOwn(readers, value);
}

export function companionEvidenceReader(lock: DurableObjectNamespace, target: CompanionTarget): ReadCompanionEvidence {
  return async <K extends EvidenceKind>(kind: K, head: string): Promise<Evidence[K]> => {
    // Distinct from the lock that is currently waiting on this read.
    const id = lock.idFromName(`evidence:${target.repository}#${target.pullRequestNumber}:${kind}`);
    const response = await lock.get(id).fetch(`https://kanarek-companion.internal${EVIDENCE_READ_PATH}`, {
      method: 'POST',
      body: JSON.stringify({ target, head, kind }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`companion_evidence_read_failed:${kind}:${response.status}`);
    }
    const result = await response.json<EvidenceResult<K>>();
    if ('incomplete' in result) throw new CompanionEvidenceIncomplete(kind);
    return result.value;
  };
}

export async function readCompanionEvidence(
  env: CompanionEnv,
  target: CompanionTarget,
  head: string,
  kind: EvidenceKind,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<Response> {
  const budget = new CompanionRequestBudget(fetcher);
  let state = 'failed';
  try {
    const client = await createInstallationClient(env.GITHUB_APP_ID, env.GITHUB_PRIVATE_KEY, target.installationId, budget.fetch);
    const value = await readers[kind](client, target, head);
    state = 'complete';
    return Response.json({ value });
  } catch (error) {
    if (!(error instanceof CompanionEvidenceIncomplete || error instanceof CompanionRequestLimit)) throw error;
    state = 'evidence-incomplete';
    return Response.json({ incomplete: true });
  } finally {
    console.info(JSON.stringify({
      event: 'kanarek_companion_requests',
      repository: target.repository,
      pullRequestNumber: target.pullRequestNumber,
      reader: kind,
      state,
      ...budget.snapshot(),
    }));
  }
}
