import base64
import unittest
from datetime import datetime, timedelta, timezone

from gptomek_mailbox_cleanup import ISSUE, PROTECTED_ID, digest, paginated_items, sweep

NOW = datetime(2026, 12, 28, tzinfo=timezone.utc)
RAW = '```gptomek\nraw-v1 test\n{"id":"test-1","op":"comment","repository":"trvny/trvny","body":{"raw":1}}\n--test--\nhi\n--test--\n```'
LEGACY = '```gptomek\n{"id":"test-2","op":"comment","repository":"travnie/twojstar","body":"hi"}\n```'


def comment(cid, days, body=RAW, login="trvny", **kwargs):
    stamp = (NOW - timedelta(days=days)).isoformat()
    return dict(id=cid, body=body, user={"login": login}, issue_url=ISSUE,
                created_at=stamp, updated_at=stamp, reactions={"-1": 0}) | kwargs


def receipt(cid, target, days=8, **kwargs):
    return comment(cid, days, f"Rejected.\n\n<!-- gptomek-error:{target['id']}:{digest(target['body'])} -->",
                   login="gptomek[bot]", **kwargs)


class Fake:
    def __init__(self, *items, reactions=None, latest=None):
        self.items = {item["id"]: item for item in items}
        self.deleted = []
        self._reactions = reactions or {}
        self.latest = latest or {}

    def comments(self):
        return list(self.items.values())

    def reactions(self, cid):
        return self._reactions.get(cid, [])

    def get(self, cid):
        return self.latest.get(cid, self.items.get(cid))

    def delete(self, cid):
        self.deleted.append(cid)
        self.items.pop(cid, None)
        return True


def run(api):
    logs = []
    sweep(api, NOW, logs.append)
    return logs


class CleanupTest(unittest.TestCase):
    def test_paginated_output(self):
        self.assertEqual(paginated_items('[{"id":1}][{"id":2}]\n[]\n'), [{"id": 1}, {"id": 2}])
        with self.assertRaises(ValueError):
            paginated_items('[{"id":1}]{} ')

    def test_expired_unacknowledged_commands_only(self):
        api = Fake(comment(1, 14), comment(2, 20, LEGACY), comment(3, 13),
                   comment(4, 90, "regular text"), comment(PROTECTED_ID, 90),
                   comment(5, 90, RAW, login="other"),
                   comment(6, 90, RAW, issue_url=ISSUE + "0"),
                   comment(7, 90, RAW, updated_at=NOW.isoformat()),
                   comment(8, 90, "```gptomek\nexample\n```"),
                   comment(9, 90, "<!-- gptomek-command:example -->"))
        logs = run(api)
        self.assertEqual(api.deleted, [1, 2])
        self.assertTrue(all("outcome unknown; do not replay" in line for line in logs))
        self.assertTrue(all(RAW not in line for line in logs))

    def test_standalone_legacy_marker_expires_only_after_14_days(self):
        payload = base64.urlsafe_b64encode(LEGACY.splitlines()[1].encode()).decode()
        marker = f"<!-- gptomek-command:{payload} -->"
        api = Fake(comment(1, 14, marker), comment(2, 13, marker),
                   comment(3, 30, "notes: " + marker), comment(4, 30, marker, issue_url=ISSUE + "0"))
        run(api)
        self.assertEqual(api.deleted, [1])

    def test_confirmed_failure_receipt_without_reaction(self):
        target = comment(1, 8)
        api = Fake(target, receipt(2, target))
        logs = run(api)
        self.assertEqual(api.deleted, [1, 2])
        self.assertIn("confirmed failure", logs[0])

    def test_mismatch_and_untrusted_receipts_preserved(self):
        target = comment(1, 8)
        wrong = comment(1, 8, LEGACY)
        api = Fake(target, receipt(2, wrong),
                   comment(3, 8, f"<!-- gptomek-error:1:{digest(RAW)} -->", login="other"))
        run(api)
        self.assertEqual(api.deleted, [])

    def test_bot_reaction_not_user_reaction(self):
        down = {"-1": 1}
        api = Fake(comment(1, 7, reactions=down), comment(2, 7, reactions=down),
                   comment(3, 6, reactions=down),
                   reactions={1: [{"user": {"login": "gptomek[bot]"}, "content": "-1"}],
                              2: [{"user": {"login": "trvny"}, "content": "-1"}],
                              3: [{"user": {"login": "gptomek[bot]"}, "content": "-1"}]})
        run(api)
        self.assertEqual(api.deleted, [1])

    def test_fresh_reread_prevents_delete(self):
        original = comment(1, 20)
        api = Fake(original, comment(2, 20), comment(3, 7, reactions={"-1": 1}),
                   latest={1: original | {"body": LEGACY}, 2: None,
                           3: comment(3, 7)},
                   reactions={3: [{"user": {"login": "github-actions[bot]"}, "content": "-1"}]})
        run(api)
        self.assertEqual(api.deleted, [])

    def test_only_machine_receipts_pruned(self):
        api = Fake(comment(1, 30, login="gptomek[bot]", body="legacy smoke test"),
                   receipt(2, comment(44, 30)), receipt(3, comment(45, 4), days=4))
        run(api)
        self.assertEqual(api.deleted, [2])


if __name__ == "__main__":
    unittest.main()
