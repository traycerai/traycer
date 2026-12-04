#!/usr/bin/env python3
"""Summarize one isolated swipe from client, host and fixture trace slices."""

import argparse
import collections
import json
import math
from pathlib import Path

MARKER = "TRAYCER_DRAG "


def read_trace(path):
    result = []
    for line in path.read_text(errors="replace").splitlines():
        if MARKER not in line:
            continue
        raw = line.split(MARKER, 1)[1]
        try:
            event, _ = json.JSONDecoder().raw_decode(raw)
        except json.JSONDecodeError:
            continue
        if isinstance(event, dict):
            result.append(event)
    return result


def stage(events, name):
    return [event for event in events if event.get("stage") == name]


def amounts(events):
    return {axis: round(math.fsum(event.get(axis) or 0 for event in events), 4)
            for axis in ("dx", "dy")}


def group_wheel(events):
    grouped = collections.defaultdict(list)
    for event in events:
        epoch, seq = event.get("armEpoch"), event.get("seq")
        if not isinstance(epoch, int) or not isinstance(seq, int):
            continue
        grouped[(epoch, seq)].append(event)
    for key, copies in grouped.items():
        if len({(copy.get("dx"), copy.get("dy")) for copy in copies}) > 1:
            raise SystemExit(f"Conflicting copies for armEpoch/seq {key}; check swipe boundaries")
    return grouped


def show_missing(sent, raw, matched):
    return [
        {"armEpoch": key[0], "seq": key[1],
         "dy": sent[key][0].get("dy"), "labels": sorted({e["label"] for e in sent[key]})}
        for key in sorted(sent.keys() - raw.keys() - matched.keys())
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--client", type=Path, required=True)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--page", type=Path, required=True)
    parser.add_argument("--row", required=True)
    args = parser.parse_args()

    client = read_trace(args.client)
    host = read_trace(args.host)
    page = [event for event in read_trace(args.page) if event.get("row") == args.row]
    begin, end = stage(client, "touch_begin"), stage(client, "touch_up")
    if len(begin) != 1 or len(end) != 1 or stage(client, "touch_cancel"):
        raise SystemExit("Each row must contain exactly one complete uncancelled swipe")
    if begin[0]["pointerId"] != end[0]["pointerId"]:
        raise SystemExit("The start and finish have different pointer IDs")
    sent = group_wheel(stage(client, "client_send"))
    raw = group_wheel(stage(host, "wire_ingress"))
    matched_events = stage(host, "control_ingress")
    subscribers = {event.get("subscriber") for event in matched_events}
    if len(subscribers) > 1:
        raise SystemExit("More than one host subscriber in this slice")
    matched = group_wheel(matched_events)
    verdicts = stage(host, "queue_verdict")
    accepted = group_wheel([event for event in verdicts if event.get("verdict") == "accepted"])
    commands = stage(host, "host_dispatch")
    results = stage(host, "host_dispatch_result")
    baseline, settled = stage(page, "page_baseline"), stage(page, "page_settled")
    if len(baseline) != 1 or not settled:
        raise SystemExit("Need one baseline and at least one settled fixture event for this row")
    last = settled[-1]
    if last["minY"] <= 0 or last["maxY"] >= last["extent"]:
        raise SystemExit("Swipe hit a scroll extent")
    modes = {event["plane"] for event in (begin + end + stage(client, "touch_encode"))}
    if len(modes) != 1:
        raise SystemExit(f"Swipe changed capture planes: {modes}")
    encode = stage(client, "touch_encode")
    report = {
        "row": args.row,
        "plane": modes.pop(),
        "finger_total_css": {axis: begin[0][axis] - end[0][axis] for axis in ("x", "y")},
        "touch_translation_css": amounts(encode),
        "touch_translation_outcomes": dict(collections.Counter(event["outcome"] for event in encode)),
        "client_outbound_unique_css": amounts([copies[0] for copies in sent.values()]),
        "client_outbound_labels": dict(collections.Counter(
            event["label"] for event in stage(client, "client_send"))),
        "raw_ingress_unique_css": amounts([copies[0] for copies in raw.values()]),
        "raw_ingress_duplicates": sum(len(copies) - 1 for copies in raw.values()),
        "pre_dedup_control_ingress_unique_css": amounts([copies[0] for copies in matched.values()]),
        "queue_accepted_unique_css": amounts([copies[0] for copies in accepted.values()]),
        "queue_verdicts": dict(collections.Counter(event["verdict"] for event in verdicts)),
        "actual_dispatched_css": amounts(commands),
        "actual_dispatch_commands": len(commands),
        "actual_dispatch_results": dict(collections.Counter(event["outcome"] for event in results)),
        "page_start_y": baseline[0]["y"],
        "page_final_y": last["y"],
        "page_delta_css": last["y"] - baseline[0]["y"],
        "page_delivered_wheel_dy": last["wheelDy"],
        "not_seen_at_ingress": show_missing(sent, raw, matched),
        "arrived_but_not_queue_accepted": [
            {"armEpoch": key[0], "seq": key[1], "dy": (raw.get(key) or matched[key])[0].get("dy")}
            for key in sorted((raw.keys() | matched.keys()) - accepted.keys())
        ],
    }
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
