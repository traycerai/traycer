/**
 * Main's overlay of this device's lane writes, over a real record port on a
 * real index session reading a fake lane: the pin it holds, the baseline it
 * takes, when a chain is drawn and dropped, and the evidence it forwards.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import type {
  CommandDeliveryState,
  CommandState,
} from "@traycer-clients/shared/replica-runtime/command-overlay";
import type { LanePinEvidence } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import {
  drawnIndexArtifact,
  type IndexWrites,
} from "@/stores/epics/artifact-index/index-write-overlay";
import {
  createLaneWriteOverlay,
  type LaneWriteIntent,
  type LaneWriteOverlay,
} from "../lane-write-overlay";
import type { EpicWriteCommandIntent } from "../runtime/epic-write-command";
import { openLaneRecords, type LaneRecords } from "./lane-write-rig";

const ARTIFACT = "doc-1";
const TTL_MS = 30_000;

const records: LaneRecords[] = [];
const overlays: LaneWriteOverlay[] = [];

interface Rig extends LaneRecords {
  readonly overlay: LaneWriteOverlay;
  readonly published: IndexWrites[];
  readonly evidence: LanePinEvidence[];
  scope: { authorityEpoch: string; cycle: number } | null;
}

function openRig(entries: readonly FakeIndexEntry[]): Rig {
  const base = openLaneRecords(entries);
  records.push(base);
  const published: IndexWrites[] = [];
  const evidence: LanePinEvidence[] = [];
  const rig: Rig = {
    ...base,
    published,
    evidence,
    scope: null,
    overlay: createLaneWriteOverlay({
      records: base.port,
      scheduler: base.scheduler,
      publish: (writes) => published.push(writes),
      scope: () => rig.scope,
      observe: (batch) => evidence.push(batch),
    }),
  };
  overlays.push(rig.overlay);
  return rig;
}

afterEach(() => {
  for (const overlay of overlays.splice(0)) overlay.dispose();
  for (const lane of records.splice(0)) lane.dispose();
});

function renameTo(title: string): LaneWriteIntent {
  return { kind: "rename-artifact", artifactId: ARTIFACT, title };
}

function moveTo(parentId: string | null): LaneWriteIntent {
  return { kind: "reparent-artifact", artifactId: ARTIFACT, parentId };
}

function command(
  commandId: string,
  intent: EpicWriteCommandIntent,
  state: CommandState,
  delivery: CommandDeliveryState,
): CommandRecord<EpicWriteCommandIntent> {
  return {
    commandId,
    intent,
    state,
    delivery,
    issuedAtMs: 0,
    attempts: 1,
    expectedEntityVersion: null,
    resolution: null,
  };
}

/** The writes' first mutation of a kind, as the readers get it. */
function drawnTitle(rig: Rig, title: string): string {
  const artifact = entryOf(ARTIFACT, { title }).artifact;
  return drawnIndexArtifact(artifact, rig.overlay.writes()).title;
}

/** `begin` then `stamp`, as the queue admits a write. */
function write(rig: Rig, intent: LaneWriteIntent, commandId: string) {
  const start = rig.overlay.begin(intent);
  start.stamp(commandId);
  rig.settle();
  return start;
}

function pinned(rig: Rig, artifactId: string): boolean {
  return indexPinOf(rig.session.store.getState(), artifactId) !== null;
}

function committed(
  intent: LaneWriteIntent,
  commandId: string,
): CommandRecord<EpicWriteCommandIntent> {
  return command(commandId, intent, "committed", "settled");
}

describe("begin", () => {
  let rig: Rig;
  beforeEach(() => {
    rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
  });

  it("holds the artifact's pin at once, before the write is stamped, and releases it on cancel", () => {
    const start = rig.overlay.begin(renameTo("new"));

    expect(pinned(rig, ARTIFACT)).toBe(true);
    start.cancel();
    rig.settle();
    expect(pinned(rig, ARTIFACT)).toBe(false);
  });

  it("takes its baseline from the pin's live answer", () => {
    rig.pin(ARTIFACT);

    const start = rig.overlay.begin(renameTo("new"));

    expect(start.baseline).toEqual({
      identity: { kind: "spec", createdAt: 1 },
      value: "base",
    });
    start.cancel();
  });

  it("takes it from a current listed row when the pin has no answer", () => {
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    rig.settle();

    const start = rig.overlay.begin(renameTo("new"));

    expect(start.baseline).toEqual({
      identity: { kind: "spec", createdAt: 1 },
      value: "base",
    });
    start.cancel();
  });

  it("has no baseline where neither says", () => {
    const start = rig.overlay.begin(renameTo("new"));

    expect(start.baseline).toBeNull();
    start.cancel();
  });
});

describe("a write begun with no baseline", () => {
  it("takes the pin's first live answer from the same authority, while the write is unanswered, and draws", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    write(rig, renameTo("new"), "c1");

    expect(rig.overlay.writes().overlay.get("c1")).toMatchObject({
      kind: "rename",
      baseline: "base",
      title: "new",
      landed: false,
    });
    expect(drawnTitle(rig, "base")).toBe("new");
  });

  it("draws nothing, and releases its pin, when the command commits before any answer", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    const start = rig.overlay.begin(renameTo("new"));
    start.stamp("c1");

    rig.overlay.followCommands([committed(renameTo("new"), "c1")]);
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(pinned(rig, ARTIFACT)).toBe(false);
  });

  it("does not take a first answer from another authority", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    const start = rig.overlay.begin(renameTo("new"));
    start.stamp("c1");
    rig.lane.changeAuthorityEpoch("another-authority");
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(0);
  });

  it("draws as answered, and expires after the bound, when the command's outcome is unknown", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    const start = rig.overlay.begin(renameTo("new"));
    start.stamp("c1");
    rig.overlay.followCommands([
      command("c1", renameTo("new"), "pending", "unknown-outcome"),
    ]);

    rig.settle();

    expect(rig.overlay.writes().overlay.get("c1")).toMatchObject({
      landed: true,
    });
    rig.advance(TTL_MS - 1);
    expect(rig.overlay.writes().overlay.size).toBe(1);
    rig.advance(1);
    expect(rig.overlay.writes().overlay.size).toBe(0);
  });
});

describe("a chain after the commit", () => {
  function acked(): Rig {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, renameTo("new"), "c1");
    rig.overlay.followCommands([committed(renameTo("new"), "c1")]);
    return rig;
  }

  it("keeps the acked value drawn on a stale source when the pin echoes first, and drops the chain when the pin moves off the echo", () => {
    const rig = acked();

    rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
    rig.settle();
    expect(drawnTitle(rig, "base")).toBe("new");

    rig.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
    rig.settle();
    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(drawnTitle(rig, "base")).toBe("base");
  });

  it("keeps it when the level echoes first, then drops it when the pin echoes and moves off", () => {
    const rig = acked();

    // A level row already at the value, with the pin still at the baseline.
    expect(drawnTitle(rig, "new")).toBe("new");
    expect(rig.overlay.writes().overlay.size).toBe(1);
    rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
    rig.settle();
    rig.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(0);
  });

  it("keeps the newest intent drawn when acks settle out of order", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, renameTo("b"), "cb");
    write(rig, renameTo("c"), "cc");

    rig.overlay.followCommands([
      committed(renameTo("c"), "cc"),
      command("cb", renameTo("b"), "pending", "sending"),
    ]);
    expect(drawnTitle(rig, "base")).toBe("c");

    rig.overlay.followCommands([committed(renameTo("b"), "cb")]);
    expect(drawnTitle(rig, "base")).toBe("c");
  });
});

describe("a peer's write", () => {
  it("drops the chain when the pin shows a third value", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, renameTo("new"), "c1");

    rig.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(drawnTitle(rig, "peer")).toBe("peer");
  });

  it("keeps the chain when the pin shows our own unanswered target, applied before the ack", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, renameTo("new"), "c1");

    rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(1);
  });
});

describe("a command the queue refuses", () => {
  it.each<readonly [string, CommandState]>([
    ["rejected", "rejected"],
    ["abandoned", "abandoned"],
    ["superseded", "superseded"],
  ])(
    "drops a %s write and releases its pin, and a later committed record does not bring it back",
    (_name, state) => {
      const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
      rig.pin(ARTIFACT);
      const intent = renameTo("new");
      write(rig, intent, "c1");
      expect(rig.overlay.writes().overlay.size).toBe(1);

      rig.overlay.followCommands([command("c1", intent, state, "settled")]);
      rig.overlay.followCommands([committed(intent, "c1")]);
      rig.settle();

      expect(rig.overlay.writes().overlay.size).toBe(0);
    },
  );

  it("releases the dropped write's own pin hold", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    write(rig, renameTo("new"), "c1");
    expect(pinned(rig, ARTIFACT)).toBe(true);

    rig.overlay.followCommands([
      command("c1", renameTo("new"), "rejected", "settled"),
    ]);
    rig.settle();

    expect(pinned(rig, ARTIFACT)).toBe(false);
  });
});

describe("the bound on an answered write", () => {
  function acked(rig: Rig, intent: LaneWriteIntent, commandId: string): void {
    write(rig, intent, commandId);
    rig.overlay.followCommands([committed(intent, commandId)]);
  }

  it("drops an all-answered chain together, after the bound from its last-stamped write", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    acked(rig, renameTo("b"), "cb");
    acked(rig, renameTo("c"), "cc");

    rig.advance(TTL_MS - 1);
    expect(rig.overlay.writes().overlay.size).toBe(2);
    rig.advance(1);

    expect(rig.overlay.writes().overlay.size).toBe(0);
  });

  it("does not expire an answered chain tail while an earlier write is unanswered", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, renameTo("b"), "cb");
    acked(rig, renameTo("c"), "cc");

    rig.advance(TTL_MS * 4);

    expect(rig.overlay.writes().overlay.size).toBe(2);
  });

  it("does not expire an answered interior write while a later one is unanswered", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    acked(rig, renameTo("b"), "cb");
    write(rig, renameTo("c"), "cc");

    rig.advance(TTL_MS * 4);

    expect(rig.overlay.writes().overlay.size).toBe(2);
  });

  it("makes a retried write unanswered again, and cancels its bound", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    const intent = renameTo("new");
    write(rig, intent, "c1");
    rig.overlay.followCommands([
      command("c1", intent, "pending", "unknown-outcome"),
    ]);
    expect(rig.overlay.writes().overlay.get("c1")).toMatchObject({
      landed: true,
    });

    rig.overlay.followCommands([command("c1", intent, "pending", "queued")]);
    rig.advance(TTL_MS * 4);

    expect(rig.overlay.writes().overlay.get("c1")).toMatchObject({
      landed: false,
    });
  });
});

describe("the artifact's state", () => {
  it("drops a chain when the artifact is deleted", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, renameTo("new"), "c1");

    rig.lane.remove([markerOf(ARTIFACT)]);
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(0);
  });

  it("keeps a chain where the lane does not know the id", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, renameTo("new"), "c1");

    rig.lane.forget([ARTIFACT]);
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(1);
  });

  it.each([
    ["another kind", { kind: "ticket" as const }],
    ["another creation time", { createdAt: 99 }],
  ])(
    "drops a chain when another artifact is under the id: %s",
    (_name, fields) => {
      const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
      rig.pin(ARTIFACT);
      write(rig, renameTo("new"), "c1");

      rig.lane.upsert([entryOf(ARTIFACT, { title: "base", ...fields })]);
      rig.settle();

      expect(rig.overlay.writes().overlay.size).toBe(0);
    },
  );
});

describe("the moved artifact's pinned row", () => {
  it("is republished when only the pinned row changes", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, moveTo("q"), "c1");
    const before = rig.overlay.writes().pinnedRows.get(ARTIFACT);

    rig.lane.upsert([entryOf(ARTIFACT, { title: "renamed by a peer" })]);
    rig.settle();

    const after = rig.overlay.writes().pinnedRows.get(ARTIFACT);
    expect(before?.artifact.title).toBe("base");
    expect(after?.artifact.title).toBe("renamed by a peer");
    expect(rig.overlay.writes().overlay.size).toBe(1);
  });
});

describe("the evidence the overlay forwards", () => {
  function scoped(rig: Rig, cycle: number): void {
    rig.scope = { authorityEpoch: rig.authority(), cycle };
  }

  it("sends nothing without a scope, or under another authority", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, renameTo("new"), "c1");
    expect(rig.evidence).toEqual([]);

    rig.scope = { authorityEpoch: "not-the-lanes", cycle: 1 };
    // Our own target applied before its ack: the answer moves, the chain stays.
    rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
    rig.settle();

    expect(rig.evidence).toEqual([]);
  });

  it("sends a live answer with its identity, and a drawn value never", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    scoped(rig, 1);

    write(rig, renameTo("new"), "c1");

    expect(rig.evidence).toEqual([
      {
        authorityEpoch: rig.authority(),
        cycle: 1,
        pins: [
          {
            artifactId: ARTIFACT,
            answer: {
              state: "live",
              identity: { kind: "spec", createdAt: 1 },
              title: "base",
              status: null,
              parentId: null,
            },
          },
        ],
      },
    ]);
  });

  it("sends only the answers that changed, and an artifact's answer again when a new write on it is stamped", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    scoped(rig, 1);
    write(rig, renameTo("one"), "c1");
    expect(rig.evidence).toHaveLength(1);

    rig.settle();
    // The row changes, and none of what the answer says.
    rig.lane.upsert([
      {
        ...entryOf(ARTIFACT, { title: "base" }),
        artifact: {
          ...entryOf(ARTIFACT, { title: "base" }).artifact,
          updatedAt: 9,
        },
      },
    ]);
    rig.settle();
    expect(rig.evidence).toHaveLength(1);

    write(rig, renameTo("two"), "c2");
    expect(rig.evidence).toHaveLength(2);
  });

  it("sends everything again when the record mode moves to a new cycle", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    scoped(rig, 1);
    write(rig, renameTo("new"), "c1");
    expect(rig.evidence).toHaveLength(1);

    scoped(rig, 2);
    rig.overlay.recordModeChanged();

    expect(rig.evidence).toHaveLength(2);
    expect(rig.evidence[1].cycle).toBe(2);
  });

  it.each(["deleted", "unknownId"] as const)(
    "tells %s from an answer not given yet",
    (name) => {
      const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
      rig.pin(ARTIFACT);
      scoped(rig, 1);
      write(rig, renameTo("new"), "c1");
      rig.evidence.length = 0;

      if (name === "deleted") rig.lane.remove([markerOf(ARTIFACT)]);
      else rig.lane.forget([ARTIFACT]);
      rig.settle();

      expect(rig.evidence.at(-1)?.pins).toEqual([
        { artifactId: ARTIFACT, answer: { state: name } },
      ]);
    },
  );

  it("sends `unanswered` for a pin with no current answer", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    scoped(rig, 1);
    write(rig, renameTo("new"), "c1");
    rig.evidence.length = 0;

    rig.lane.session.drop();
    rig.settle();

    expect(rig.evidence.at(-1)?.pins).toEqual([
      { artifactId: ARTIFACT, answer: { state: "unanswered" } },
    ]);
  });
});

describe("the child counts a move in flight shifts", () => {
  const ENTRIES = [
    entryOf("p", {}),
    entryOf("q", {}),
    entryOf(ARTIFACT, { parentId: "p" }),
  ];

  function opened(): Rig {
    const rig = openRig(ENTRIES);
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    for (const parent of ["p", "q"]) {
      rig.session
        .holdLevel({
          position: { kind: "artifact", artifactId: parent },
          sort: { field: "name", direction: "asc" },
        })
        .setWindow({ start: 0, end: 10 });
    }
    rig.settle();
    return rig;
  }

  const deltas = (rig: Rig) =>
    Object.fromEntries(rig.overlay.writes().childDeltas);

  it("moves by -1 and +1 on the two parents while the pin shows the old parent", () => {
    const rig = opened();
    rig.pin(ARTIFACT);

    write(rig, moveTo("q"), "c1");

    expect(deltas(rig)).toEqual({ p: -1, q: 1 });
  });

  it("moves them while the pin has not answered", () => {
    const rig = opened();

    const start = rig.overlay.begin(moveTo("q"));
    start.stamp("c1");

    expect(deltas(rig)).toEqual({ p: -1, q: 1 });
  });

  it("moves none once the move is answered", () => {
    const rig = opened();
    rig.pin(ARTIFACT);
    write(rig, moveTo("q"), "c1");

    rig.overlay.followCommands([committed(moveTo("q"), "c1")]);

    expect(deltas(rig)).toEqual({});
  });

  it("moves none once the pin shows the move, though no level lists it yet", () => {
    const rig = opened();
    rig.pin(ARTIFACT);
    write(rig, moveTo("q"), "c1");

    rig.lane.upsert([entryOf(ARTIFACT, { parentId: "q" })]);
    rig.settleAllButFirst();
    rig.advance(0);

    expect(deltas(rig)).toEqual({});
  });

  it.each([
    ["no current level lists it under the new parent", false, { p: -1, q: 1 }],
    ["a current level lists it under the new parent", true, {}],
  ] as const)(
    "with the pin silent, shifts by the counts when %s",
    (_name, listed, expected) => {
      const row = entryOf(ARTIFACT, { parentId: "p" }).artifact;
      const overlay = createLaneWriteOverlay({
        records: {
          read: () => ({ state: "live", kind: "spec" }),
          pinnedRow: () => null,
          listedArtifact: () => row,
          listedUnder: () => listed,
          authorityEpoch: () => "authority",
          hold: () => () => undefined,
          subscribe: () => () => undefined,
        },
        scheduler: {
          schedule: () => ({ cancel: () => undefined }),
          scheduleMicrotask: (run) => run(),
        },
        publish: () => undefined,
        scope: () => null,
        observe: () => undefined,
      });
      overlays.push(overlay);

      overlay.begin(moveTo("q")).stamp("c1");

      expect(Object.fromEntries(overlay.writes().childDeltas)).toEqual(
        expected,
      );
    },
  );

  it("republishes when only the counts' shift changes, as a level comes to list the move", () => {
    const row = entryOf(ARTIFACT, { parentId: "p" }).artifact;
    let listed = false;
    const listeners = new Set<() => void>();
    const overlay = createLaneWriteOverlay({
      records: {
        read: () => ({ state: "live", kind: "spec" }),
        pinnedRow: () => null,
        listedArtifact: () => row,
        listedUnder: () => listed,
        authorityEpoch: () => "authority",
        hold: () => () => undefined,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      scheduler: {
        schedule: () => ({ cancel: () => undefined }),
        scheduleMicrotask: (run) => run(),
      },
      publish: () => undefined,
      scope: () => null,
      observe: () => undefined,
    });
    overlays.push(overlay);
    overlay.begin(moveTo("q")).stamp("c1");
    expect(Object.fromEntries(overlay.writes().childDeltas)).toEqual({
      p: -1,
      q: 1,
    });

    listed = true;
    for (const listener of listeners) listener();

    expect(Object.fromEntries(overlay.writes().childDeltas)).toEqual({});
    expect(overlay.writes().overlay.size).toBe(1);
  });
});
