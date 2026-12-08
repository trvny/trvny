[![ChatGPT](https://custom-icon-badges.demolab.com/badge/ChatGPT-74aa9c?logo=openai&logoColor=white)](#) ![GitHub](https://img.shields.io/badge/-181717?logo=github&logoColor=fff&style=plastic) ![Actions](https://img.shields.io/badge/-2088FF?logo=githubactions&logoColor=fff&style=plastic) [![JSON](https://img.shields.io/badge/JSON-000?logo=json&logoColor=fff)](#)  
🌞Solar-powered coding bot😎

# GPTomek

GitHub App for bot-authored commits, patches, comments, review replies and
reactions in `trvny/*` and `travnie/*`. Open PRs as `trvny`. Not a shell.

## Quick operator guide

1. **Read:** repo instructions, live branch/PR, recent changes and open PRs.
2. **Choose:** [operation examples](docs/REFERENCE.md#operation-examples).
   Validated exact-base `git diff` → patch; otherwise `commit_files` (≤48,000
   UTF-16 units/file, ≤32 files). Larger files/payloads → upload blobs, `commit_tree`.
   Create new branches from the live base before committing.
3. **Send:** one new comment on [#203](https://github.com/trvny/trvny/issues/203)
   as `trvny`. Use `raw-v1` for **every** operation; copy current examples,
   not cached ones.

   ````text
   ```gptomek
   raw-v1 example123
   {
     "id": "docs-unique-1",
     "op": "commit_files",
     "repository": "trvny/trvny",
     "branch": "docs/example",
     "expectedHeadSha": "0123456789abcdef0123456789abcdef01234567",
     "message": "docs: update example",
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
   Complete new contents

   --example123--
   ```
   ````

   Replace placeholders with live values. Follow the [framing rules](docs/REFERENCE.md#raw-text-blocks).
   No raw blocks (e.g. `commit_tree`)? Close the fence after JSON; no markers.
   Never edit old commands. Before posting, scan the entire wire body for mention-like tokens (an at-sign followed by an ASCII letter or digit).
   If found, use the [mention-safe JSON header](docs/REFERENCE.md#mention-safe-wire)
   for the complete hydrated command, without raw blocks or markers.
4. **Verify:** keep the comment ID; check #203 receipts and live state.
   Success normally deletes the command. 👎 + bot error receipt: inspect code,
   fix the command, use a fresh ID for changed payload. No receipt and no
   confirmed write? Inspect live state, then use [#203 issue-body wake](docs/REFERENCE.md#agent-recovery-issue-203-wake)
   with the identical ID/payload within 7 days. Never blindly replay.
5. **Finish:** open/update PR as `trvny`; fix valid reviews, resolve threads,
   recheck CI on final head. Rebase merge to preserve GPTomek attribution.

## Guards

- Fresh unique `id` (1–100 ASCII letters/digits, `.`, `_`, `-`; no `/`;
  batch max 90).
  Use e.g. `feat-docbench-20261114-1`, not a branch name. Identical retry
  only within 7 days.
  `command_outcome_uncertain`: never blindly replay; inspect live state.
  See [replay rules](docs/REFERENCE.md#command-model).
- Existing branch: fresh `expectedHeadSha` before **each** write. New branch
  from patch: immutable `baseSha`. Batch: `steps`, 1–10, no inner `id` or
  `repository`, no rollback. Count replies and reactions separately; split >10
  into fresh batches. Omit completed steps before changing a retry.
- [Adopt branch](docs/REFERENCE.md#adopt-a-prepared-branch): after `git`/`gh`
  or non-GPTomek commits, consolidate the pushed final tree into one GPTomek
  commit. Use PR merge base + live `expectedHeadSha`; pause other writers.
  Skip only if already one correct GPTomek commit. Recheck CI and reviews.
- `operator_action` cannot bypass guards or create PRs. Do not touch #176 or
  `gptomek/control` (recovery only).

## Reference and recovery

- [Operations, framing, constraints](docs/REFERENCE.md#operation-examples)
- [Troubleshooting](docs/REFERENCE.md#troubleshooting)
- [Transport internals](docs/REFERENCE.md#transport-internals-and-recovery)
- [Devbox](../../.devcontainer/README.md#gptomek-remote-power-and-diagnostics):
  scoped dispatch, not shell access.

Failure check: #203 error receipt → live repo/ref → Worker logs if accessible.
Actions only for manual fallback/rollback. GPTomek adds the Codex co-author trailer automatically.
