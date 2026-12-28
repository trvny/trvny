"""Expire inactive #203 transport comments; never send a command to the bridge."""

import base64
import binascii
import hashlib
import json
import os
import re
import subprocess
from datetime import datetime, timedelta, timezone

REPO = "trvny/trvny"
ISSUE = f"https://api.github.com/repos/{REPO}/issues/203"
PATH = f"repos/{REPO}/issues/comments"
PROTECTED_ID = 5296728014  # Original legacy mailbox smoke test.
FENCE = re.compile(r"\s*```gptomek[ \t]*\r?\n([\s\S]*?)\r?\n```\s*")
COMMENT_MARKER = re.compile(r"\s*<!--\s*gptomek-command:([A-Za-z0-9+/_-]+={0,2})\s*-->\s*")
RAW_HEADER = re.compile(r"raw-v1 ([A-Za-z0-9_-]{1,64})\r?\n")
RECEIPT = re.compile(r"<!-- gptomek-error:([1-9][0-9]*):([a-f0-9]{64}) -->$")
BOT_LOGINS = {"gptomek[bot]", "github-actions[bot]"}


def digest(body):
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def aged(comment, login, now, days):
    """Only immutable comments belonging to the exact control issue."""
    body = comment.get("body")
    created = comment.get("created_at")
    cid = comment.get("id")
    if (
        type(cid) is not int or cid <= 0 or cid == PROTECTED_ID
        or comment.get("issue_url") != ISSUE
        or (comment.get("user") or {}).get("login") != login
        or not isinstance(body, str) or not isinstance(created, str)
        or created != comment.get("updated_at")
    ):
        return False
    try:
        timestamp = datetime.fromisoformat(created.replace("Z", "+00:00"))
        return timestamp <= now - timedelta(days=days)
    except (ValueError, TypeError):
        return False


def command_envelope(body):
    """Recognize command envelopes without executing or decoding raw blocks."""
    match = FENCE.fullmatch(body)
    legacy = COMMENT_MARKER.fullmatch(body)
    try:
        if legacy:
            # Issue-body markers in standalone comments are inert; never read the issue body.
            encoded = legacy.group(1)
            header = json.loads(base64.b64decode(
                encoded + "=" * (-len(encoded) % 4), altchars=b"-_", validate=True
            ))
        elif match:
            content = match.group(1).lstrip()
            raw = RAW_HEADER.match(content)
            if raw:
                header, end = json.JSONDecoder().raw_decode(content[raw.end():].lstrip())
                tail = content[raw.end():].lstrip()[end:].strip()
                marker = f"--{raw.group(1)}--"
                if tail and (tail.splitlines()[0] != marker or tail.splitlines()[-1] != marker):
                    return False
            else:
                header = json.loads(content)
        else:
            return False
    except (ValueError, RecursionError, binascii.Error):
        return False
    return (
        isinstance(header, dict)
        and isinstance(header.get("id"), str)
        and re.fullmatch(r"[A-Za-z0-9._-]{1,100}", header["id"]) is not None
        and isinstance(header.get("op"), str) and bool(header["op"])
        and isinstance(header.get("repository"), str)
        and re.fullmatch(r"(?:trvny|travnie)/[A-Za-z0-9_.-]+", header["repository"]) is not None
    )


def receipt_marker(comment, now):
    if aged(comment, "gptomek[bot]", now, 0):
        match = RECEIPT.search(comment["body"])
        if match:
            return int(match.group(1)), match.group(2)
    return None


def negative_count(comment):
    return (comment.get("reactions") or {}).get("-1", 0) > 0


def unchanged(original, latest):
    return latest is not None and all(
        latest.get(field) == original.get(field)
        for field in ("id", "issue_url", "user", "created_at", "updated_at", "body")
    )


def sweep(api, now, report):
    snapshot = api.comments()
    receipts = {marker for item in snapshot if (marker := receipt_marker(item, now))}
    present = {item["id"] for item in snapshot}
    for comment in snapshot:
        if not aged(comment, "trvny", now, 7):
            continue
        fenced = FENCE.fullmatch(comment["body"]) is not None
        expired = aged(comment, "trvny", now, 14) and command_envelope(comment["body"])
        if not fenced and not expired:
            continue
        cid = comment["id"]
        body_hash = digest(comment["body"])
        receipt = fenced and (cid, body_hash) in receipts
        reaction = False
        if fenced and not receipt and negative_count(comment):
            reaction = any(
                (entry.get("user") or {}).get("login") in BOT_LOGINS and entry.get("content") == "-1"
                for entry in api.reactions(cid)
            )
        confirmed = receipt or reaction
        if not confirmed and not expired:
            continue

        latest = api.get(cid)
        if not unchanged(comment, latest):
            if latest is None:
                present.discard(cid)
            continue
        if not aged(latest, "trvny", now, 7):
            continue
        # A removed reaction cannot authorize early expiry.
        if reaction and not negative_count(latest) and not receipt:
            confirmed = False
        if not confirmed and not expired:
            continue
        if api.delete(cid):
            status = "confirmed failure" if confirmed else "outcome unknown; do not replay"
            report(f"Expired command #{cid} ({status}; sha256={body_hash})")
        present.discard(cid)

    # Keep unmatched receipts while their source still exists for diagnostics.
    for comment in snapshot:
        marker = receipt_marker(comment, now)
        if not marker or not aged(comment, "gptomek[bot]", now, 7) or marker[0] in present:
            continue
        cid = comment["id"]
        if unchanged(comment, api.get(cid)) and api.delete(cid):
            report(f"Removed expired failure receipt #{cid}")


def paginated_items(output):
    """gh --paginate concatenates JSON arrays, including on older CLI releases."""
    decoder = json.JSONDecoder()
    items = []
    offset = 0
    while offset < len(output):
        while offset < len(output) and output[offset].isspace():
            offset += 1
        if offset == len(output):
            break
        page, offset = decoder.raw_decode(output, offset)
        if not isinstance(page, list):
            raise ValueError("Expected paginated GitHub API arrays")
        items.extend(page)
    return items


class GitHub:
    @staticmethod
    def request(path, *, method="GET", paginate=False, missing_ok=False):
        args = ["gh", "api", "--method", method, path]
        if paginate:
            args.append("--paginate")
        result = subprocess.run(args, capture_output=True, text=True, check=False)
        if result.returncode:
            if missing_ok and re.search(r"\bHTTP 404\b", result.stderr):
                return None
            # Do not log response bodies or command content.
            raise RuntimeError(f"GitHub API {method} failed (exit {result.returncode})")
        if method == "DELETE":
            return True
        return paginated_items(result.stdout) if paginate else json.loads(result.stdout)

    def comments(self):
        return self.request(f"repos/{REPO}/issues/203/comments?per_page=100", paginate=True)

    def reactions(self, cid):
        return self.request(f"{PATH}/{cid}/reactions?per_page=100", paginate=True, missing_ok=True) or []

    def get(self, cid):
        return self.request(f"{PATH}/{cid}", missing_ok=True)

    def delete(self, cid):
        return self.request(f"{PATH}/{cid}", method="DELETE", missing_ok=True) is True


def main():
    def report(line):
        print(line)
        if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(summary, "a", encoding="utf-8") as handle:
                handle.write(f"- {line}\n")

    sweep(GitHub(), datetime.now(timezone.utc), report)


if __name__ == "__main__":
    main()
