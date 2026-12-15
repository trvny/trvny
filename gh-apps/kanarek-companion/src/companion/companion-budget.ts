// Shared across all external fetches in one ordinary companion refresh.
export const EVIDENCE_REQUEST_LIMIT = 30;
export const COMPANION_REQUEST_LIMIT = 44;

export class EvidenceScanPending extends Error {}

export function checkEvidenceFailures(results: PromiseSettledResult<unknown>[]): void {
  // A sibling reaching the page allowance must not mask a transient failure.
  for (const result of results) {
    if (result.status === 'rejected' && !(result.reason instanceof EvidenceScanPending)) throw result.reason;
  }
}

export class CompanionEvidenceIncomplete extends Error {
  readonly operation: string;

  constructor(operation: string) {
    super(`companion_evidence_incomplete:${operation}`);
    this.operation = operation;
  }
}

export class CompanionRequestLimit extends Error {
  readonly phase: 'evidence' | 'mutation';

  constructor(phase: 'evidence' | 'mutation') {
    super(`companion_request_limit:${phase}`);
    this.phase = phase;
  }
}

function requestKind(input: Parameters<typeof fetch>[0]): string {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== 'api.github.com') return 'provider';
  if (url.pathname === '/graphql') return 'graphql';
  if (url.pathname.endsWith('/access_tokens')) return 'installation-token';
  const route = url.pathname.replace(/^\/repos\/[^/]+\/[^/]+\//, '/');
  if (route.startsWith('/compare/')) return 'compare';
  const operation = route.match(/^\/(?:pulls|issues|commits)\/[^/]+\/(files|reviews|comments|check-runs|status|reactions|update-branch)(?:\/|$)/)?.[1];
  if (operation) return operation;
  if (route.startsWith('/issues/comments/')) return 'comments';
  return 'github-other';
}

export class CompanionRequestBudget {
  private phase: 'evidence' | 'mutation' = 'evidence';
  private count = 0;
  private denied = 0;
  private readonly operations: Record<string, number> = {};

  private readonly upstream: typeof fetch;

  constructor(upstream: typeof fetch) {
    this.upstream = upstream;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const limit = this.phase === 'evidence' ? EVIDENCE_REQUEST_LIMIT : COMPANION_REQUEST_LIMIT;
    if (this.count >= limit) {
      this.denied += 1;
      throw new CompanionRequestLimit(this.phase);
    }
    const kind = requestKind(input);
    this.count += 1;
    this.operations[kind] = (this.operations[kind] ?? 0) + 1;
    // Redirect hops also consume subrequests. Never follow outside the budget.
    return this.upstream(input, { ...init, redirect: 'error' });
  };

  allowMutations(): void {
    if (this.denied) throw new CompanionRequestLimit('evidence');
    this.phase = 'mutation';
  }

  canReadEvidencePage(): boolean {
    // Reserve the last evidence request for a fresh PR revision check.
    return this.count < EVIDENCE_REQUEST_LIMIT - 1;
  }

  snapshot() {
    return { fetches: this.count, denied: this.denied, phase: this.phase, operations: { ...this.operations } };
  }
}

export function completeEvidence<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}
