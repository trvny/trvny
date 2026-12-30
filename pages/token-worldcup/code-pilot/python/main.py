import re
import sys
from collections import defaultdict

totals = defaultdict(int)
skipped = 0

for line in sys.stdin:
    if not line.strip():
        continue
    fields = [f.strip() for f in line.split(",")]
    if (
        len(fields) != 4
        or not fields[0]
        or not fields[1]
        or not re.fullmatch(r"[0-9]+", fields[2])
        or not re.fullmatch(r"[0-9]+", fields[3])
        or int(fields[2]) == 0
    ):
        skipped += 1
        continue
    totals[fields[0]] += int(fields[2]) * int(fields[3])

for name, cents in sorted(totals.items(), key=lambda kv: (-kv[1], kv[0])):
    print(f"{name} {cents // 100}.{cents % 100:02}")
print(f"skipped: {skipped}")
