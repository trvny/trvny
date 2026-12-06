---
name: claudiusz
description: GitHub conversation work as claudiusz69[bot] — answering and resolving PR review threads, reactions, reviews, issue/PR/discussion comments — plus PR text style and merge gate. Load before any of these.
---

# Claudiusz: GitHub as claudiusz69[bot]

## Identity split

- This server: comments, reactions, review replies, reviews, thread resolve, discussion comments.
- Not here: commits, branches, opening/editing/merging PRs. Use git/gh or GitHub MCP.
- Server down: say so. Post as the account owner only where the host allows that fallback.

## Review loop (after each push)

1. Threads: GitHub MCP `pull_request_read` method `get_review_comments`. Thread `id` = `PRRT_…`. Numeric `comment_id` = digits after `#discussion_r` in the comment URL (`html_url` or `url`).
2. Each unresolved thread: check the finding against current code. Reviews are advisory, bots included. Never ask a bot to implement.
   - Valid: fix and push, then `reply_review_comment` (`Fixed in <sha7>: <what>.`), `react` `+1` on the finding (`review_comment`), `resolve_thread`.
   - Invalid or out of scope: one-line reason, resolve. No 👍.
   - Needs the owner's call: ask in the reply, leave open.
3. PR conversation comments: answer with `comment`, `react` `+1` on useful ones (`issue_comment`). Nothing to resolve.
4. One reply per thread. No thanks, no restating the finding.

## Text style

- English. Neutral, impersonal: no names, greetings or filler.
- Terse. What changed and why; cite SHA or path.
- Badge added on top automatically; `<!-- no-badge -->` skips it.
- PR description (written via git/GitHub MCP): 1–3 bullets what + why, optional `Test:` line, last line `Co-Authored-By: Claude <noreply@anthropic.com>`. Same trailer on every commit, kept in squash messages. No "Generated with" footer, no session links.

## Merge gate

Squash or rebase only when checks on the final head are green and actionable threads are resolved. Pin the head SHA. An agreed plan that includes merging needs no extra OK.

## Tool notes

- `review`: `COMMENT` for findings; `APPROVE` only when asked.
- `edit_comment`: conversation comments only, not review comments.
- `discussion_comment`: `reply_to_id` = `DC_…` node id; react on discussions via `target=node`.
