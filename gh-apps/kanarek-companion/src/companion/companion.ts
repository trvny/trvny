import { createInstallationClient } from '../../../core/github-app.ts';
import { handleGptomekControl } from '../gptomek/gptomek.ts';
import { isGptomekFallbackPullRequest } from '../gptomek/gptomek-control.ts';
import {
  CompanionEvidenceIncomplete, CompanionRequestBudget, CompanionRequestLimit, EvidenceScanPending,
  checkEvidenceFailures, completeEvidence,
} from './companion-budget.ts';
import { EvidenceScan, type EvidenceScanStore } from './companion-evidence-scan.ts';
import { FILE_SCAN_THRESHOLD, sameFileEvidence, scanFileAreas, type FileScanStore } from './companion-file-scan.ts';
import {
  archiveQuip,
  bankContext,
  canUsePool,
  claimAiWindow,
  loadBank,
  maintainBank,
  poolEntries,
  pooledQuip,
  QUIP_KEY_RE,
  QUIP_RE,
  rememberQuip,
  QUIP_PROMPT_SCOPE,
  scopedBankKey,
  shouldAskAiForBank,
  SOURCE_RE,
  storeBank,
} from './companion-bank.ts';
import {
  clearCompanionComments,
  comments,
  comparison,
  files,
  pull,
  projectEvidencePage,
  reviews,
  checks,
  upsert,
} from './companion-github.ts';
import {
  contextLanguage,
  contextualPreset,
  matchesLanguage,
  reusableQuip,
} from './companion-language.ts';
import {
  deletePaidState,
  loadPaidState,
  storePaidState,
} from './companion-paid.ts';
import { syncReaction } from './companion-reactions.ts';
import {
  branchUpdatePermissionWarning,
  shouldUpdateBranch,
  updateBranch,
} from './companion-update.ts';
import {
  areas,
  behindState,
  blockerKinds,
  render,
  requireCi,
  size,
  status,
} from './companion-view.ts';
import {
  aiQuip,
  decoded,
  genericQuip,
  hash,
  quipPromptInput,
  sanitize,
  shouldAskAi,
} from './quip.ts';
import { isDependabotPullRequest, webhookReviewState } from './webhook-review.ts';
import { liveReviewBadge } from './companion-review-threads.ts';
import type { BankContext } from './companion-bank.ts';
import type {
  CompanionEnv,
  CompanionResult,
  CompanionTarget,
  PullRequest,
  QuipEntry,
} from './companion-types.ts';

const COMMENT_STATE_RE = /<!-- kanarek-state:([a-f0-9]{16}) -->/;
const QUIP_SCOPE_RE = /<!-- kanarek-quip-scope:(\d+) -->/;
const QUIP_HEAD_RE = /<!-- kanarek-quip-head:([a-f0-9]{40}) -->/;

type QuipFacts = {
  scopeVersion: 2;
  repository: string;
  areas: string[];
  status: string;
  blockers: string[];
  area: string;
  size: string;
  language: string;
};

type CommentStateInput = {
  head: string;
  behind: number | null;
  reviews: { approvals: number; changes: number };
  autoMerge: string | null;
  files: number;
};

export async function commentStateHash(
  quipFacts: QuipFacts,
  state: CommentStateInput,
): Promise<string> {
  if (quipFacts.status === 'merged' || quipFacts.status === 'closed') {
    return hash({
      ...quipFacts,
      files: state.files,
    });
  }
  return hash({
    ...quipFacts,
    // Hash the same value the badge renders. Hashing the exact count while
    // rendering a state would churn the hash without changing the body.
    behind: behindState(state.behind),
    reviews: state.reviews,
    autoMerge: state.autoMerge,
    files: state.files,
  });
}

export { associatedPullRequestNumbers } from './companion-github.ts';
export { contextLanguage } from './companion-language.ts';
export { reactionForState } from './companion-reactions.ts';
export { shouldUpdateBranch } from './companion-update.ts';
export {
  areas,
  behindState,
  blockerKinds,
  MARKER,
  render,
  size,
  status,
} from './companion-view.ts';
export type {
  CompanionEnv,
  CompanionResult,
  CompanionTarget,
} from './companion-types.ts';

export function isCompanionDisabled(pr: Pick<PullRequest, 'labels'>): boolean {
  return Boolean(
    pr.labels?.some((label) => label.name?.trim().toLowerCase() === 'no-goblin'),
  );
}

function evidenceRevision(pr: PullRequest, generation: string): string {
  return JSON.stringify([
    generation, pr.head.sha, pr.base.sha, pr.base.ref, pr.updated_at, pr.changed_files,
    pr.state, pr.draft, pr.merged, pr.mergeable, pr.mergeable_state, pr.auto_merge?.merge_method,
    isCompanionDisabled(pr),
  ]);
}

// A new PR head gets a new rollout opportunity; repeated webhook events do not.
export function reuseQuipForHead(
  previousKey: string | undefined,
  quipKey: string,
  previousHead: string | undefined,
  currentHead: string,
  previousQuip: string,
): boolean {
  // Legacy comments had no head marker. Stamp them without generating another paid quip.
  return previousKey === quipKey && (previousHead === undefined || previousHead === currentHead) && Boolean(previousQuip);
}

// Keep the existing adaptive percentage, but roll per revision, not per PR lifetime.
export async function quipRolloutNumber(prNumber: number, head: string): Promise<number> {
  return Number.parseInt((await hash(`${prNumber}:${head}`)).slice(0, 8), 16);
}

export function shouldCheckPaidReceipt(
  stateKey: string,
  quip: string,
  previousSource: string,
  previousStateHash: string | undefined,
  stateHash: string,
): boolean {
  return (
    canUsePool(stateKey) &&
    (!quip || (previousSource === 'ai' && previousStateHash === stateHash))
  );
}

// Older-scope quips may carry another PR's subject: never feed them to the model.
export function promptPreviousQuip(body: string | null | undefined, learned: string): string {
  return body?.match(QUIP_SCOPE_RE)?.[1] === String(QUIP_PROMPT_SCOPE) ? learned : '';
}

export function paidQuipForBank(
  pendingPaidQuip: string | null,
  sameQuipState: boolean,
  source: string,
  quip: string,
): string | null {
  return pendingPaidQuip ?? (!sameQuipState && source === 'ai' ? quip : null);
}

export async function refreshCompanion(
  target: CompanionTarget,
  env: CompanionEnv,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  fileScan?: FileScanStore,
  evidenceStore?: EvidenceScanStore,
): Promise<CompanionResult> {
  // The fallback mailbox executes guarded GPTomek commands, not ordinary quips.
  if (isGptomekFallbackPullRequest(target.repository, target.pullRequestNumber)) {
    return refreshWithBudget(target, env, fetcher);
  }
  const budget = new CompanionRequestBudget(fetcher);
  let state = 'failed';
  try {
    const result = await refreshWithBudget(target, env, budget.fetch, budget, fileScan, evidenceStore);
    state = result.state;
    return result;
  } catch (error) {
    if (error instanceof EvidenceScanPending) {
      state = 'evidence-pending';
      return { changed: false, commentId: null, quipSource: 'preset', state };
    }
    if (!(error instanceof CompanionEvidenceIncomplete) && !(error instanceof CompanionRequestLimit)) throw error;
    state = error instanceof CompanionRequestLimit && error.phase === 'mutation'
      ? 'subrequest-budget-exhausted'
      : 'evidence-incomplete';
    console.warn(JSON.stringify({
      event: 'kanarek_companion_budget_stop',
      repository: target.repository,
      pullRequestNumber: target.pullRequestNumber,
      state,
      reason: error.message,
    }));
    // No ready badge/branch update/quip from incomplete evidence. Mutation-phase
    // exhaustion may have applied some writes; paid receipts remain recoverable.
    // Do not repeatedly alarm-retry a deterministic oversized refresh.
    return { changed: false, commentId: null, quipSource: 'preset', state };
  } finally {
    console.info(JSON.stringify({
      event: 'kanarek_companion_requests',
      repository: target.repository,
      pullRequestNumber: target.pullRequestNumber,
      state,
      ...budget.snapshot(),
    }));
  }
}

async function refreshWithBudget(
  target: CompanionTarget,
  env: CompanionEnv,
  fetcher: typeof fetch,
  budget?: CompanionRequestBudget,
  fileScan?: FileScanStore,
  evidenceStore?: EvidenceScanStore,
): Promise<CompanionResult> {
  const client = await createInstallationClient(
    env.GITHUB_APP_ID,
    env.GITHUB_PRIVATE_KEY,
    target.installationId,
    fetcher,
  );
  const pr = await pull(client, target.repository, target.pullRequestNumber);
  const { repository, pullRequestNumber } = target;
  const gptomek = await handleGptomekControl(target, pr, env, fetcher);
  if (gptomek.control) {
    return {
      changed: gptomek.handled,
      commentId: null,
      quipSource: 'preset',
      state: 'gptomek-control',
    };
  }
  const revision = evidenceRevision(pr, evidenceStore?.generation ?? '');
  const scan = budget && evidenceStore ? await EvidenceScan.open(evidenceStore, budget, revision) : undefined;
  const pageClient = scan?.pageClient(client, projectEvidencePage) ?? client;
  const confirmRevision = async () => {
    const latest = await pull(client, repository, pullRequestNumber, false);
    if (!sameFileEvidence(pr, latest) || evidenceRevision(latest, evidenceStore?.generation ?? '') !== revision) {
      await fileScan?.clear();
      await evidenceStore?.clear();
      throw new EvidenceScanPending();
    }
    if (scan?.resumed) await evidenceStore?.clear();
  };
  if (isCompanionDisabled(pr)) {
    await fileScan?.clear();
    const readComments = () => comments(pageClient, repository, pullRequestNumber);
    const oldComments = scan ? await scan.collect(readComments) : await readComments();
    if (scan?.resumed) await confirmRevision();
    budget?.allowMutations();
    const [commentChanged, reactionChanged] = await Promise.all([
      clearCompanionComments(
        client,
        env.GITHUB_APP_SLUG,
        target.repository,
        oldComments,
      ),
      syncReaction(
        client,
        env.GITHUB_APP_SLUG,
        target.repository,
        target.pullRequestNumber,
        'disabled',
      ),
    ]);
    return {
      changed: commentChanged || reactionChanged,
      commentId: null,
      quipSource: 'preset',
      state: 'disabled',
    };
  }

  let scannedAreas: string[] | undefined;
  if (fileScan && pr.changed_files > FILE_SCAN_THRESHOLD) {
    const scanned = await scanFileAreas(client, target.repository, pr, fileScan);
    if (scanned === null) {
      return { changed: false, commentId: null, quipSource: 'preset', state: 'file-evidence-pending' };
    }
    scannedAreas = scanned;
  } else {
    await fileScan?.clear();
  }
  const ciRequired = requireCi(env, target.repository);
  const readEvidence = async () => {
    const evidence = await Promise.allSettled([
      comparison(client, repository, pr),
      scannedAreas !== undefined ? Promise.resolve(null) : files(pageClient, repository, pullRequestNumber),
      checks(pageClient, repository, pr.head.sha),
      reviews(pageClient, repository, pullRequestNumber),
      comments(pageClient, repository, pullRequestNumber),
    ]);
    checkEvidenceFailures(evidence);
    const [branchResult, fileResult, ciResult, reviewResult, commentResult] = evidence;
    const changedFiles = completeEvidence(fileResult);
    const branch = completeEvidence(branchResult);
    const ci = completeEvidence(ciResult);
    const review = completeEvidence(reviewResult);
    const oldComments = completeEvidence(commentResult);
    if (changedFiles !== null && changedFiles.length !== pr.changed_files) {
      throw new CompanionEvidenceIncomplete('list_pull_request_files');
    }
    const reviewJobState = isDependabotPullRequest(pr)
      ? { settled: true, badge: null }
      : await webhookReviewState(env, repository, pullRequestNumber, pr.head.sha);
    const aiReviewBadge = pr.merged || pr.state === 'closed'
      ? reviewJobState.badge
      : await liveReviewBadge(
          client, repository, pullRequestNumber, pr.head.sha, env.GITHUB_APP_SLUG, reviewJobState.badge, scan,
        );
    return { changedFiles, branch, ci, review, oldComments, reviewJobState, aiReviewBadge };
  };
  const { changedFiles, branch, ci, review, oldComments, reviewJobState, aiReviewBadge } = scan
    ? await scan.collect(readEvidence)
    : await readEvidence();
  if (scannedAreas !== undefined || scan?.resumed) await confirmRevision();
  budget?.allowMutations();
  const bankMaintenance = maintainBank(env);
  const projectAreas = scannedAreas ?? areas(changedFiles ?? [], target.repository);
  const prSize = size(pr);
  const branchUpdateCandidate = shouldUpdateBranch(
    pr,
    branch,
    ci,
    review,
    target.repository,
    ciRequired,
    env,
  );
  const branchUpdateEligible = branchUpdateCandidate && reviewJobState.settled;
  const branchUpdateWarning = branchUpdateEligible
    ? branchUpdatePermissionWarning(client)
    : null;
  let branchUpdatePending = false;
  if (branchUpdateEligible && !branchUpdateWarning) {
    const updateResult = await updateBranch(
      client,
      target.repository,
      target.pullRequestNumber,
      pr.head.sha,
    );
    if (updateResult !== 'rejected') {
      branchUpdatePending = true;
    } else {
      try {
        const refreshedPr = await pull(
          client,
          target.repository,
          target.pullRequestNumber,
        );
        branchUpdatePending = refreshedPr.head.sha !== pr.head.sha;
      } catch {
        branchUpdatePending = true;
      }
    }
  }
  const current = status(pr, branch, ci, review, ciRequired, branchUpdatePending);
  const kinds = blockerKinds(pr, branch, ci, review, ciRequired, branchUpdatePending);
  const language = contextLanguage(
    `${pr.title ?? ''}\n${pr.body ?? ''}`,
    `${target.repository}#${target.pullRequestNumber}`,
  );
  const legacyQuipFacts = {
    status: current.key,
    blockers: kinds,
    area: projectAreas[0] ?? 'Other',
    size: prSize.key,
    language,
  };
  const quipFacts: QuipFacts = {
    scopeVersion: 2,
    repository: target.repository.toLowerCase(),
    areas: [...projectAreas].sort(),
    ...legacyQuipFacts,
  };
  const legacyQuipKey = await hash(legacyQuipFacts);
  const quipKey = await scopedBankKey(target.repository, legacyQuipKey);
  const stateInput: CommentStateInput = {
    head: pr.head.sha,
    behind: branch.behind,
    reviews: review,
    autoMerge: pr.auto_merge?.merge_method ?? null,
    files: pr.changed_files,
  };
  const stateHash = await commentStateHash(quipFacts, stateInput);
  const receiptHash = await hash({ state: stateHash, head: stateInput.head });
  const previous = oldComments[0];
  const previousKey = previous?.body?.match(QUIP_KEY_RE)?.[1];
  const previousQuipHead = previous?.body?.match(QUIP_HEAD_RE)?.[1];
  const previousStateHash = previous?.body?.match(COMMENT_STATE_RE)?.[1];
  const previousSource = previous?.body?.match(SOURCE_RE)?.[1] ?? 'preset';
  const previousQuip = sanitize(
    decoded(previous?.body?.match(QUIP_RE)?.[1] ?? ''),
  );
  const previousLearnedQuip = ['ai', 'pool'].includes(previousSource)
    ? reusableQuip(previousQuip, language, legacyQuipFacts.area) ?? ''
    : previousQuip;
  const previousPromptQuip = promptPreviousQuip(previous?.body, previousLearnedQuip);
  let pool = rememberQuip(
    poolEntries(previous?.body),
    previousKey,
    previousLearnedQuip,
    previousSource,
    language,
  );
  const sameQuipState = reuseQuipForHead(
    previousKey,
    quipKey,
    previousQuipHead,
    pr.head.sha,
    previousLearnedQuip,
  );
  let quip = sameQuipState ? previousLearnedQuip : '';
  let source: 'ai' | 'pool' | 'preset' =
    sameQuipState && ['ai', 'pool', 'preset'].includes(previousSource)
      ? (previousSource as 'ai' | 'pool' | 'preset')
      : 'preset';
  let bank: QuipEntry[] = [];
  let poolAttempted = false;
  let measuredBank: BankContext | undefined;
  let pendingPaidQuip: string | null = null;
  let paidReceiptStored: boolean | null = null;
  let paidBankedBeforeGithub = false;
  let paidRecovered = false;
  let recoveredSpecific = false;
  const tryPool = async (): Promise<void> => {
    if (poolAttempted || !canUsePool(current.key)) return;
    poolAttempted = true;
    bank = await loadBank(env, quipKey, stateHash, measuredBank, language, quipFacts.area);
    const pooled = await pooledQuip(
      quipKey,
      stateHash,
      oldComments,
      bank,
      previousLearnedQuip,
      language,
      quipFacts.area,
    );
    if (pooled) {
      quip = pooled;
      source = 'pool';
    }
  };

  const checkCurrentReceipt = shouldCheckPaidReceipt(
    current.key,
    quip,
    previousSource,
    previousStateHash,
    stateHash,
  );
  if (checkCurrentReceipt) {
    const recovered = await loadPaidState(
      env,
      target.repository,
      target.pullRequestNumber,
      receiptHash,
      quipKey,
      language,
    );
    // A change-specific receipt is neither reused nor banked; it still counts
    // as paid for this state, so no second AI call either.
    if (recovered && !genericQuip(recovered, quipFacts.area)) {
      recoveredSpecific = true;
    } else if (recovered) {
      pendingPaidQuip = recovered;
      paidRecovered = true;
      paidReceiptStored = true;
      if (!quip) {
        quip = recovered;
        source = 'ai';
      }
    }
  }

  let aiSelected = false;
  if (!quip && !recoveredSpecific) {
    const rolloutNumber = await quipRolloutNumber(target.pullRequestNumber, pr.head.sha);
    const baseAiSelected = await shouldAskAi(
      rolloutNumber,
      quipKey,
      current.key,
      env,
    );
    if (baseAiSelected) {
      measuredBank = await bankContext(env, quipKey);
      aiSelected = await shouldAskAiForBank(
        rolloutNumber,
        quipKey,
        current.key,
        env,
        measuredBank,
      );
      if (aiSelected) {
        aiSelected = await claimAiWindow(
          env,
          target.repository,
          target.pullRequestNumber,
        );
      }
    }
    if (!aiSelected) await tryPool();
  }
  if (!quip && aiSelected) {
    const facts = quipPromptInput({
      language,
      status: current.key,
      blockers: kinds,
      area: quipFacts.area,
      size: prSize.key,
      previousQuip: previousPromptQuip || null,
    });
    const answer = await aiQuip(facts, env, fetcher);
    const generated = reusableQuip(answer, language, quipFacts.area);
    if (answer && !generated) {
      // Paid text about to be thrown away; provider stats already counted a success.
      console.warn( // skipcq: JS-0002 Cloudflare Worker runtime observability.
        JSON.stringify({
          event: 'kanarek_ai_rejected',
          reason: matchesLanguage(sanitize(answer), language) ? 'validator' : 'language',
          language,
          chars: sanitize(answer).length,
          quip_key: quipKey,
        }),
      );
    }
    if (generated) {
      quip = generated;
      source = 'ai';
      pendingPaidQuip = quip;
      const archived = await archiveQuip(
        env,
        target.repository,
        quipKey,
        quip,
        language,
      );
      paidReceiptStored = await storePaidState(
        env,
        target.repository,
        target.pullRequestNumber,
        receiptHash,
        quipKey,
        quip,
        language,
      );
      if (!paidReceiptStored) {
        await bankMaintenance;
        paidBankedBeforeGithub = await storeBank(env, [
          { k: quipKey, l: language, q: quip },
        ]);
      }
      console.info(
        JSON.stringify({
          event: 'kanarek_ai_persistence',
          archived,
          banked_before_github: paidBankedBeforeGithub,
          receipt_stored: paidReceiptStored,
          quip_key: quipKey,
        }),
      );
    }
  }
  if (!quip) await tryPool();
  if (!quip) {
    quip = await contextualPreset(
      current.key,
      `${target.pullRequestNumber}:${stateHash}`,
      previousLearnedQuip,
      language,
    );
    source = 'preset';
  }
  pool = rememberQuip(pool, quipKey, quip, source, language);

  const body = render(
    pr,
    branch,
    ci,
    review,
    projectAreas,
    current,
    quip,
    stateHash,
    quipKey,
    source,
    pool,
    ciRequired,
    aiReviewBadge,
  );
  const result = await upsert(
    client,
    env.GITHUB_APP_SLUG,
    target.repository,
    target.pullRequestNumber,
    body,
    oldComments,
  );
  await bankMaintenance;
  const bankHasQuip = bank.some(
    (entry) => entry.k === quipKey && entry.q === quip,
  );
  const paidQuipToBank = paidQuipForBank(
    pendingPaidQuip,
    sameQuipState,
    source,
    quip,
  );
  const bankHasPaidQuip =
    paidQuipToBank !== null &&
    bank.some((entry) => entry.k === quipKey && entry.q === paidQuipToBank);
  if (paidQuipToBank && !paidBankedBeforeGithub && !bankHasPaidQuip) {
    const archived = await archiveQuip(
      env,
      target.repository,
      quipKey,
      paidQuipToBank,
      language,
    );
    const retained = await storeBank(env, [{ k: quipKey, l: language, q: paidQuipToBank }]);
    if (retained && paidReceiptStored) {
      await deletePaidState(
        env,
        target.repository,
        target.pullRequestNumber,
        receiptHash,
      );
    }
    console.info(
      JSON.stringify({
        event: paidRecovered ? 'kanarek_ai_recovered' : 'kanarek_ai_bank',
        archived,
        retained,
        receipt_stored: retained ? false : paidReceiptStored,
        quip_key: quipKey,
      }),
    );
  }
  if (!sameQuipState && source === 'pool' && !bankHasQuip) {
    await storeBank(env, [{ k: quipKey, l: language, q: quip }]);
  }

  // Reconcile unchanged bodies too: a previous budget stop may have left
  // reactions stale. Complete paid-quip persistence first.
  const reactionChanged = await syncReaction(
    client,
    env.GITHUB_APP_SLUG,
    target.repository,
    target.pullRequestNumber,
    current.key,
  );
  if (budget?.snapshot().denied) throw new CompanionRequestLimit('mutation');
  await fileScan?.clear();
  return {
    changed: result.changed || reactionChanged,
    commentId: result.commentId,
    quipSource: source,
    state: current.key,
  };
}
