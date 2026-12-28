# GPTomek reference

Command payloads and exceptional behavior. Normal workflow: [operator guide](../README.md#quick-operator-guide). **Use the relevant operation below; do not read transport internals for routine writes.** Implementation: [`gptomek.ts`](../../kanarek-companion/src/gptomek/gptomek.ts).

## Command model

Post entire `raw-v1` command as new comment on `trvny/trvny#203`. Common keys: `id` (unique, 1–100 ASCII letters/digits, `.`, `_`, `-`; no `/`), `op`, `repository` (`trvny/*` or `travnie/*`). Example ID: `feat-docbench-1`. Batch `id`: max 90 characters (steps append suffixes). Examples use placeholder SHAs.

- Mutating **existing branch**: specify `branch` + **fresh** `expectedHeadSha`. Never trust previous command response as next head; re-read the ref.
- Creating **new branch** via `branch_from_patch`: specify `branch` (must not exist) + immutable `baseSha`, not `expectedHeadSha`.
- Checkpointing: same `id` + **identical command** deduplicates within seven-day retention. Same `id` + different input rejected. After 7 days checkpoint may expire; identical replay can repeat side effects. Check actual state first.
- `command_outcome_uncertain`: GitHub may have applied write without confirmed result. Inspect actual ref/comment/commit, resolve ambiguity, choose **new** command only if warranted. Never blindly retry.
- Worker checkpoints steps, guards ref mutations; no cross-system atomic transaction. Failed final ref update re-read: intended SHA = success, old SHA = retryable, other/unknown SHA = uncertain.

## Mention-safe wire

Mailbox comments are transport, not conversation. GitHub Apps may react to mentions inside code fences. Before sending, scan complete wire for mention-like tokens (`@[A-Za-z0-9]`). Ordinary unified-diff hunk markers (`@@ -1 +1 @@`) do not match. If token matches, keep `raw-v1` preamble, hydrate every raw reference into complete JSON header (file contents, patches, replies). Serialize with `JSON.stringify(command).replaceAll('@', '\\u0040')`. One header-only command, no block delimiters. JSON decoding restores original bytes/characters; never replace actual source text with lookalike. Oversized file contents: use uploaded blobs and `commit_tree`; patches, comments, review replies remain subject to operation-specific limits. Oversized patches: file-based commit only if equivalent; never truncate payloads or silently split operations. Do not send literal bot mentions in retries or manual recovery comments.

## Raw text blocks

One wire format for every operation, including batches:

1. Open `gptomek` fence. Next line: `raw-v1 <boundary>` (1–64 ASCII letters, digits, `_` or `-`). Then JSON header.
2. Text without mention-like tokens: file contents, patches, comment/reply bodies in raw blocks. `{"raw":1}` first block, `{"raw":2}` next, etc. Applies to `files[].content`, `patch`, `replyBody`, `comment`/`reply_review` `body`, also inside `steps`. Keep `content:null` for deletion and structured metadata (including `operator_action.body`) in JSON. Reuse raw reference for identical text across supported slots (e.g. multiple review replies). Every supplied block must be referenced at least once.
3. `--<boundary>--` on own line before, between, after blocks. Choose boundary absent from content as marker line; prefer longer boundary if text might contain short marker. No blocks: close fence directly after JSON (e.g. `commit_tree`). Single redundant marker tolerated for zero blocks, not missing references. Consistent framing EOL (LF or CRLF); preserve raw text exactly. EOL immediately before marker is framing, not content: extra blank line for final EOL or empty block.
4. Close fence. Send exact source, not rendered Markdown; no escaping, trimming, indentation of raw text. Apply mention-safe wire rule before sending. `invalid_comment_raw_*`: fix framing, header or references; no execution occurred.

## Operation examples

### Commit files

Complete UTF-8 text contents, including Markdown/docs. `content: null` deletes file. Max **32 distinct paths**, **48,000 UTF-16 code units** per string content. Measure decoded string length, not escaped JSON. Larger files or large aggregate payloads: create blobs in target repo, then `commit_tree`.

````text
```gptomek
raw-v1 example123
{
  "id": "docs-example-1",
  "op": "commit_files",
  "repository": "trvny/trvny",
  "branch": "docs/example",
  "expectedHeadSha": "0123456789abcdef0123456789abcdef01234567",
  "message": "docs: update guide",
  "files": [
    {
      "path": "README.md",
      "content": {
        "raw": 1
      }
    }
  ]
}
--example123--
Complete replacement

--example123--
```
````

### Apply a unified patch

Existing branches, **prevalidated** diffs. Max **32 text files**, **200,000 patch characters** (transport may limit further). Strict positional/context matching, no fuzz; preserves LF/CRLF, BOM, existing executable bits. Supports text create/delete and `100644`/`100755` creation; **no binary, renames/copies, mode-only changes**.

````text
```gptomek
raw-v1 example123
{
  "id": "patch-example-1",
  "op": "apply_patch",
  "repository": "trvny/trvny",
  "branch": "feat/example",
  "expectedHeadSha": "0123456789abcdef0123456789abcdef01234567",
  "message": "fix: change text",
  "patch": {
    "raw": 1
  }
}
--example123--
diff --git a/x b/x
--- a/x
+++ b/x
@@ -1 +1 @@
-a
+b

--example123--
```
````

Generate diff with `git diff`, run `git apply --check` on **exact guarded tree**. Preserve `\ No newline at end of file` where required; never invent hunk counts or trailing context. Small/awkward files without local validation: `commit_files` within limits, otherwise `commit_tree`. Never hand-adjust hunk counts to silence mismatch.

### Create a branch from a patch

Same patch rules; target branch must **not exist**. GPTomek creates commit before creating ref. Never use `main`, repo default branch or `gptomek/control` as target.

````text
```gptomek
raw-v1 example123
{
  "id": "new-branch-example-1",
  "op": "branch_from_patch",
  "repository": "trvny/trvny",
  "branch": "feat/new",
  "baseSha": "0123456789abcdef0123456789abcdef01234567",
  "message": "feat: start branch",
  "patch": {
    "raw": 1
  }
}
--example123--
diff --git a/x b/x
--- a/x
+++ b/x
@@ -1 +1 @@
-a
+b

--example123--
```
````

### Apply a review fix

One guarded patch + review reply + 👍; optionally resolve thread. PR head must be **in-repo** branch matching `branch`; `commentId` must belong to that PR. Patch rules above apply.

````text
```gptomek
raw-v1 example123
{
  "id": "review-fix-example-1",
  "op": "review_fix",
  "repository": "trvny/trvny",
  "pullRequestNumber": 123,
  "branch": "feat/example",
  "expectedHeadSha": "0123456789abcdef0123456789abcdef01234567",
  "commentId": 456789,
  "reviewThreadId": "PRRT_example",
  "message": "fix: address review",
  "patch": {
    "raw": 1
  },
  "replyBody": {
    "raw": 2
  }
}
--example123--
diff --git a/x b/x
--- a/x
+++ b/x
@@ -1 +1 @@
-a
+b

--example123--
Fixed on the updated head.
--example123--
```
````

`reviewThreadId` and `replyBody` optional (default reply: `Fixed in <short-sha>.`). Verify review thread ID before supplying. Resolution needs GitHub permission; otherwise patch/reply/reaction may succeed with `resolved: false`. Completed substeps deduplicated for retry.

### Adopt a prepared branch

Replace temporary commits with **one** GPTomek-authored commit using branch's final tree and **merge base** of PR base branch and live feature head as `baseSha` (ancestor of head, not equal). Pause other writers: `expectedHeadSha` is guard, **not atomic lock**. Recheck CI after rewrite; use **rebase merge** to preserve attribution.

````text
```gptomek
raw-v1 example123
{
  "id": "adopt-example-1",
  "op": "adopt_branch",
  "repository": "trvny/trvny",
  "branch": "feat/example",
  "expectedHeadSha": "2222222222222222222222222222222222222222",
  "baseSha": "1111111111111111111111111111111111111111",
  "message": "feat: final change"
}
```
````

### Comments, reactions and thread resolution

PR conversation comment: `comment`; inline review reply: `reply_review`; react to **review** vs **issue/PR conversation** comments with matching `react_*` operation. Resolve an already-fixed review thread without a patch: `resolve_thread`.

````text
```gptomek
raw-v1 example123
{
  "id": "comment-example-1",
  "op": "comment",
  "repository": "trvny/trvny",
  "pullRequestNumber": 123,
  "body": {
    "raw": 1
  }
}
--example123--
Docs updated.
--example123--
```
````

````text
```gptomek
raw-v1 example123
{
  "id": "reply-example-1",
  "op": "reply_review",
  "repository": "trvny/trvny",
  "pullRequestNumber": 123,
  "commentId": 456789,
  "body": {
    "raw": 1
  }
}
--example123--
Fixed.
--example123--
```
````

````text
```gptomek
raw-v1 example123
{
  "id": "react-example-1",
  "op": "react_review_comment",
  "repository": "trvny/trvny",
  "commentId": 456789,
  "reaction": "+1"
}
```
````

`react_issue_comment` for top-level issue/PR conversation comments. Allowed reactions: `+1`, `-1`, `laugh`, `confused`, `heart`, `hooray`, `rocket`, `eyes`. Useful review feedback deserves 👍 independently of command mailbox's failure 👎.

````text
```gptomek
raw-v1 example123
{
  "id": "resolve-example-1",
  "op": "resolve_thread",
  "repository": "trvny/trvny",
  "pullRequestNumber": 123,
  "reviewThreadId": "PRRT_example"
}
```
````

`resolve_thread` verifies the thread belongs to `repository` + `pullRequestNumber` before resolving; mismatch rejects with `resolve_thread_thread_mismatch`, unknown/non-thread node with `resolve_thread_invalid_thread`, no resolve permission with `resolve_thread_not_resolvable`; transient GraphQL query failures (rate limit, internal error) reject with retryable `resolve_thread_query_failed`, never terminal. Already-resolved thread succeeds as no-op (`alreadyResolved: true`). Result: `{ reviewThreadId, pullRequestNumber, resolved: true, alreadyResolved }`. Works standalone and as a `batch` step (step omits `id`/`repository`, keeps `pullRequestNumber` + `reviewThreadId`) — e.g. reply + 👍 + resolve per thread in one batch.

### Ordered batch

Same-repository operations, **1–10 sequential** steps. Use `steps`, never `commands`; steps **omit** `id` and `repository`. Stops on first failure, **no rollback**. Step checkpoints avoid repeating completed writes on identical replay. If a later step fails and you need a **new ID/payload**: inspect live state, omit already-applied steps, especially comments/reactions.

````text
```gptomek
raw-v1 example123
{
  "id": "batch-example-1",
  "op": "batch",
  "repository": "trvny/trvny",
  "steps": [
    {
      "op": "comment",
      "pullRequestNumber": 123,
      "body": {
        "raw": 1
      }
    },
    {
      "op": "react_review_comment",
      "commentId": 456789,
      "reaction": "+1"
    }
  ]
}
--example123--
Applied.
--example123--
```
````

### Generic allowed write

`operator_action` wraps shared GPT Actions allowlist for issue/PR metadata, labels, statuses, deployments, `repository_dispatch`; REST path must match `repository`. **Not** raw file/ref editor, PR creator or bypass for secrets, hooks, rulesets, workflows, releases or sensitive administration.

````text
```gptomek
raw-v1 example123
{
  "id": "label-example-1",
  "op": "operator_action",
  "repository": "trvny/trvny",
  "method": "POST",
  "path": "/repos/trvny/trvny/issues/123/labels",
  "body": {
    "labels": [
      "documentation"
    ]
  },
  "expect": "json"
}
```
````

## Advanced Git operations

### Revert current HEAD

`commitSha` must equal guarded HEAD and have exactly **one parent**. Creates new bot-authored commit with parent's tree; does not undo arbitrary older commits.

````text
```gptomek
raw-v1 example123
{
  "id": "revert-example-1",
  "op": "revert_commit",
  "repository": "trvny/trvny",
  "branch": "feat/example",
  "expectedHeadSha": "0123456789abcdef0123456789abcdef01234567",
  "commitSha": "0123456789abcdef0123456789abcdef01234567",
  "message": "revert: bad change"
}
```
````

### Cherry-pick an existing commit

Source exactly **one parent**. For each changed path, target must match source's parent; unrelated changes remain, conflicting paths fail (no line merge). Reuses Git objects (binaries/modes/symlinks/submodules); max **512 file changes**. File/directory transitions rejected. `message` optional (defaults to source message).

````text
```gptomek
raw-v1 example123
{
  "id": "pick-example-1",
  "op": "cherry_pick",
  "repository": "trvny/trvny",
  "branch": "feat/target",
  "expectedHeadSha": "0123456789abcdef0123456789abcdef01234567",
  "commitSha": "89abcdef0123456789abcdef0123456789abcdef"
}
```
````

### Commit existing Git objects

Upload final bytes with GitHub `create_blob` (UTF-8/base64), send `commit_tree` with returned blob SHA per path. Blob upload not a commit; GPTomek owns guarded tree/commit/ref write. Max **512 unique paths**. New entries require `mode`: `100644` file, `100755` executable, `120000` symlink, `160000` gitlink. Existing paths may omit mode. Delete with `sha: null` and **no mode**. Final tree must be free of file/directory collisions.

````text
```gptomek
raw-v1 example123
{
  "id": "tree-example-1",
  "op": "commit_tree",
  "repository": "trvny/trvny",
  "branch": "feat/example",
  "expectedHeadSha": "0123456789abcdef0123456789abcdef01234567",
  "message": "chore: assemble tree",
  "entries": [
    {
      "path": "assets/logo.bin",
      "sha": "89abcdef0123456789abcdef0123456789abcdef",
      "mode": "100644"
    },
    {
      "path": "old.txt",
      "sha": null
    }
  ]
}
```
````

### Move or swap files

`move_files` works on **files**, not directory shorthand. Reuses SHA/mode/type without downloading; supports swaps/rotations. Unmoved occupied destinations and namespace collisions fail. Max **256 moves**.

````text
```gptomek
raw-v1 example123
{
  "id": "move-example-1",
  "op": "move_files",
  "repository": "trvny/trvny",
  "branch": "feat/example",
  "expectedHeadSha": "0123456789abcdef0123456789abcdef01234567",
  "message": "refactor: move files",
  "moves": [
    {
      "from": "old.bin",
      "to": "new.bin"
    }
  ]
}
```
````

### Delete a branch

Uses live `expectedHeadSha`; `main`, repo default branch and `gptomek/control` protected. Missing target is success. GitHub ref deletion has narrow **check/delete race** (not atomic); avoid concurrent writers.

````text
```gptomek
raw-v1 example123
{
  "id": "delete-example-1",
  "op": "delete_branch",
  "repository": "trvny/trvny",
  "branch": "feat/obsolete",
  "expectedHeadSha": "0123456789abcdef0123456789abcdef01234567"
}
```
````

## Troubleshooting

- **👎 on #203:** find bot receipt `GPTomek #<comment ID>` on #203; inspect error code and live ref/PR. Transport failure may follow applied write. Retry identical payload only when safe and within retention. Failed batch: inspect completed steps before building changed command with new ID.
- **`invalid_command_id`:** branch names contain `/`; use unique ID matching `[A-Za-z0-9._-]+` (max 100 chars), not branch path.
- **`file_content_too_large`:** use `commit_tree` with uploaded blobs, not second oversized `commit_files`.
- **`command_outcome_uncertain`:** inspect live GitHub state; never blind-replay.
- **`review_fix_head_changed` / head conflict:** fetch live SHA, rebuild mutation. `branch_from_patch_branch_exists`: inspect existing branch and contents before switching to existing-branch operation.
- **Patch errors** (`invalid_patch_hunk_line`, `patch_hunk_count_mismatch`, `patch_context_mismatch`, `patch_old_eof_mismatch`): regenerate diff on exact base; preserve EOF.
- **`batch_command_id_too_long`:** batch `id` exceeds 90 characters.
- **`invalid_batch_steps`:** split into batches of at most 10 operations. Count each reply and reaction as separate step. No inner `id` or `repository`.
- **`gptomek_create_blob:500` / `gptomek_create_tree:500`:** GitHub Git-object API fault. Immutable blob/tree POSTs retry 500/502/503/504 twice (250ms, 750ms); no ref or comment replay. If exhausted, inspect live branch before retrying.
- **Successful command, comment still present:** cleanup warning/edited comment; check commit first.

Investigate: comment ID → #203 bot error receipt → **live ref/PR/review state** → Worker logs (`commentId`, `wireFormat`) if available. Actions summaries only for fallback runs. Posted comment not evidence of execution.

## Transport internals and recovery

**Normal:** `trvny` posts one fenced `raw-v1` command to [Issue #203](https://github.com/trvny/trvny/issues/203). Signed GitHub App webhook enqueues **comment ID**. Worker independently fetches/verifies issue, author, payload, executes under checkpointed Durable Object locking. One comment per command; no shared command overwritten. [Actions](../../../.github/workflows/gptomek-comment-command.yml) = manual fallback/rollback.

### Direct webhook

- GPTomek App: webhook `https://automation.travny.workers.dev/webhooks/gptomek`; subscribe to Issue comment. Dedicated `GPTOMEK_WEBHOOK_SECRET` Worker secret matching the App's. Never share secret in comments/chat.
- Default standby: signed ping works; comments do not execute until Worker `GPTOMEK_WEBHOOK_PRIMARY=true` (runtime secret/setting). No automatic comment-triggered Actions runs; repository activation variable does not control transport. Production must keep Worker primary enabled; verify fresh command receipt after rollout. Manual dispatch and issue-body wake remain recovery paths. Keep `/gptomek/wake` and manual workflow dispatch `comment_id` for recovery. Rollback: disable Worker primary, use manual dispatch or restore legacy trigger deliberately; keep checkpoint state.
- Signed `issue_comment.created`, exact issue/owner/installation, unedited body digest. Per-comment Durable Object persists job before ACK; alarm executes via existing serialized mailbox lock and checkpoint. Separate cleanup/failure phase. Bounded transport retries, no new Cron Triggers. Failed commands receive bot error receipt and 👎; uncertain exhausted transport retains source and logs stopped job.
- Missing delivery (no durable receipt): prefer agent issue-body wake below; humans inspect App delivery, re-deliver or dispatch fallback using original comment ID after checking live branch. Manual dispatch validates unedited command, forwards digest; errors in run summary, not manual-target reaction. GitHub reaction writes have no compare-and-set; never edit posted command. Existing daily Actions cleanup unchanged in cadence. Do not replay old failed commands automatically.

### Agent recovery: issue #203 wake

- No success/receipt after checking live refs/reviews and allowing webhook retry: use existing issue-body mailbox, **not** new changed command. Do not wake known rejection or `command_outcome_uncertain`; inspect/fix first. Only identical parsed command ID and payload within 7-day checkpoint retention; preserve expected SHA and raw blocks' decoded content.
- Read #203 body; if another `<!-- gptomek-command:` marker exists, do not overwrite. Serialize mailbox writes. Preserve existing body/result.
- Decode `raw-v1` to original complete JSON command (resolve raw references to strings). Encode UTF-8 JSON as unpadded base64url. Append `<!-- gptomek-command:BASE64URL -->` to #203 body via GitHub issue update as `trvny`. Check encoded body size against GitHub issue-body limit; do not truncate or split command. Oversized payload: manual recovery or retry through comment route; inspect completed steps before rebuilding as `commit_tree` with new ID. Body edit wakes existing Issues webhook. Toggle `gptomek-wake` label (remove/add based on current state) if needed, only while same marker remains.
- Read `<!-- gptomek-result:BASE64URL -->` on #203; decode UTF-8 JSON. Confirm matching command ID and live state. Success removes marker. Never overwrite another pending mailbox command; never blindly replay expired or uncertain IDs. Manual Actions/Redeliver for human recovery; #176 last resort only.
- Do not edit original source comment. Original webhook may still arrive; shared checkpoints prevent duplicate successful commands within retention.

**Results and cleanup:** Successful acknowledged execution gets second cleanup wake, reuses checkpoint, deletes unchanged unedited source comment. Failure may leave 👎 and result envelope; daily cleanup expires unedited, owner-authored fenced failure commands after **7 days** (transport-bot 👎 or matching bot receipt with comment ID and body SHA-256); recognized unacknowledged command envelopes (including a standalone, valid legacy command marker mistakenly posted as a comment) expire after **14 days**, with `outcome unknown` and the command ID/body hash in the Actions summary. Expiry is not success and never executes commands. Ordinary comments, edited comments, issue-body/PR fallback anchors and the original legacy smoke test are preserved. Bot error receipts expire after 7 days once their source comment is gone. Manual comment recovery rejects commands older than 7 days. Deterministically stale/permanently invalid failures may discard marker earlier. Cleanup has unavoidable GitHub GET/DELETE race; cleanup warnings do **not** undo side effects. Result envelope: `<!-- gptomek-result:... -->`; bot-authored comments/replies carry command markers for replay guards.

**Compatibility/recovery only:** Older fenced JSON comments still decode to identical commands. Do not choose them for routine writes. Issue-body encoded `<!-- gptomek-command:... -->` markers and closed [PR #176](https://github.com/trvny/trvny/pull/176) still work through older relay. Unrecorded primary wake failure may fail over; recorded command error is **not** transport failure. Both routes same permissions/checkpoints. **Never delete, merge, sync, rebase or repurpose #176 or `gptomek/control`.** Branch being behind `main` is expected.

## Runtime and components

- GitHub App ID `4524407`; installation `152126523`; author `gptomek[bot]`.
- Shared Cloudflare Worker `automation`, source `gh-apps/kanarek-companion`; implementation [`src/gptomek/gptomek.ts`](../../kanarek-companion/src/gptomek/gptomek.ts); secret `GPTOMEK_PRIVATE_KEY`.
- Checkpoints: existing `OPERATOR_CHECKPOINTS` Durable Object, 7-day retention, keyed by command ID and input hash. Branch ref failures re-read to distinguish success, safe retry, uncertainty.
- Worker `fetch` callback must remain bound, e.g. `(input, init) => fetch(input, init)`; passing raw `fetch` can throw `Illegal invocation`.
- GPTomek does **not** run local builds, ADB, ffmpeg or arbitrary shell jobs. [Devbox](../../../.devcontainer/README.md#gptomek-remote-power-and-diagnostics) uses scoped `operator_action`/`repository_dispatch`; machine execution belongs outside GPTomek (Pet Dispatcher boundary).
