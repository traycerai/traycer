"""Summarize run.json files from compare.spec.ts. Give one output folder per run."""

import collections
import json
import sys
from pathlib import Path


def summarize(data):
    trace = data["trace"]
    before = next(row for row in trace if row[0] == "before")
    changed = next(i for i, row in enumerate(trace) if row[0] == "changed")
    final = trace[-1]

    def at_tail(row):
        return row[13] == final[13] and row[14] is not None

    def aligned(row):
        # The fixture's desktop footer is 16 px. A negative delta means
        # extra space below the reply, a positive delta means less space.
        return at_tail(row) and abs(row[14] + 16) <= 1

    # Do not count travel toward the requested end as a departure. The
    # forced command may land and resize within a single frame.
    arrived = (data["forced"] and aligned(before)) or any(
        row[0] == "paint" and aligned(row) for row in trace[:changed]
    )
    deviations = []
    recovery_ms = None
    missing = 0
    for row in trace[changed + 1 :]:
        if row[0] != "paint":
            continue
        if row[14] is None:
            missing += 1
        if not at_tail(row):
            continue
        if aligned(row):
            if deviations and recovery_ms is None:
                recovery_ms = row[1] - deviations[0][1]
            arrived = True
        elif arrived:
            deviations.append((row[14] + 16, row[1]))
            recovery_ms = None
    return {
        "off_at_end": not aligned(final) or final[6] != "following-end",
        "jump": bool(deviations),
        "frames": len(deviations),
        "peak_px": max((v for v, _ in deviations), key=abs, default=0),
        "recovery_ms": recovery_ms,
        "missing": missing,
        "lock": before[7] is not None,
        "instant": before[8] is not None and not any(before[9:12]),
        "pending": trace[changed][12],
        "saved": any(row[0] == "accepted" for row in data["samples"]),
    }


for folder in sys.argv[1:]:
    groups = collections.defaultdict(list)
    for file in sorted(Path(folder).rglob("run.json")):
        data = json.loads(file.read_text())
        key = (data["action"], data["grow"], data["forced"])
        if data["fail"] or not data["changed"]:
            print("incomplete", key, data["i"])
            continue
        report = summarize(data)
        groups[key].append(report)
        if report["jump"] or report["off_at_end"] or report["missing"]:
            print(folder, key, data["i"], data["order"] if data["forced"] else "", report)
    for key, rows in sorted(groups.items()):
        print(folder, key, len(rows), {
            k: sum(bool(row[k]) for row in rows)
            for k in ("jump", "off_at_end", "missing", "lock", "instant", "pending", "saved")
        })
