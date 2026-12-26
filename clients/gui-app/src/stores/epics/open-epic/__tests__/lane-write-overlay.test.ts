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
import type {
  LanePinEvidence,
  LaneReplySighting,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  SORT_BY_NAME,
  entryOf,
  levelKey,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  artifactIndexTreeRowAt,
  layoutArtifactIndexTree,
  type ArtifactIndexTreeLayout,
  TASK_ROOT,
} from "@/stores/epics/artifact-index/artifact-index-tree";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import {
  drawnIndexArtifact,
  type IndexWrites,
} from "@/stores/epics/artifact-index/index-write-overlay";
import {
  createLaneWriteOverlay,
  type LaneWriteOverlay,
  type LaneWriteStart,
} from "../lane-write-overlay";
import type {
  EpicWriteCommandIntent,
  LaneWriteAdmission,
  LaneWriteIntent,
  LaneWriteStanding,
} from "../runtime/epic-write-command";
import type { ArtifactRecordPort } from "../artifact-record";
import { openLaneRecords, type LaneRecords } from "./lane-write-rig";

const ARTIFACT = "doc-1";
const TTL_MS = 30_000;

const records: LaneRecords[] = [];
const overlays: LaneWriteOverlay[] = [];

/** The pins the overlay held and let go, by artifact. */
interface HoldLog {
  readonly acquired: Map<string, number>;
  readonly released: Map<string, number>;
  /** Releases of a hold that was already released. */
  extraReleases: number;
  /** Reads of an artifact's record or pinned row. */
  reads: number;
}

function countHolds(port: ArtifactRecordPort): {
  readonly port: ArtifactRecordPort;
  readonly log: HoldLog;
} {
  const log: HoldLog = {
    acquired: new Map(),
    released: new Map(),
    extraReleases: 0,
    reads: 0,
  };
  return {
    log,
    port: {
      ...port,
      read: (artifactId) => {
        log.reads += 1;
        return port.read(artifactId);
      },
      pinnedRow: (artifactId) => {
        log.reads += 1;
        return port.pinnedRow(artifactId);
      },
      hold: (artifactId) => {
        log.acquired.set(artifactId, (log.acquired.get(artifactId) ?? 0) + 1);
        const release = port.hold(artifactId);
        let done = false;
        return () => {
          if (done) {
            log.extraReleases += 1;
            return;
          }
          done = true;
          log.released.set(artifactId, (log.released.get(artifactId) ?? 0) + 1);
          release();
        };
      },
    },
  };
}

interface Rig extends LaneRecords {
  readonly holds: HoldLog;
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
  const counted = countHolds(base.port);
  const rig: Rig = {
    ...base,
    holds: counted.log,
    published,
    evidence,
    scope: null,
    overlay: createLaneWriteOverlay({
      records: counted.port,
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

function renameTo(
  title: string,
): Extract<LaneWriteIntent, { kind: "rename-artifact" }> {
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

/** The write's start, which a case that is not about a refusal expects. */
function begin(
  overlay: LaneWriteOverlay,
  intent: LaneWriteIntent,
): LaneWriteStart {
  const start = overlay.begin(intent);
  if (start === null) throw new Error("the overlay refused the write");
  return start;
}

/** `begin` then `stamp`, as the queue admits a write. */
function write(rig: Rig, intent: LaneWriteIntent, commandId: string) {
  const start = begin(rig.overlay, intent);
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
    const start = begin(rig.overlay, renameTo("new"));

    expect(pinned(rig, ARTIFACT)).toBe(true);
    start.cancel();
    rig.settle();
    expect(pinned(rig, ARTIFACT)).toBe(false);
  });

  it("takes its baseline from the pin's live answer", () => {
    rig.pin(ARTIFACT);

    const start = begin(rig.overlay, renameTo("new"));

    expect(start.baseline).toEqual({
      identity: { kind: "spec", createdAt: 1 },
      value: "base",
    });
    start.cancel();
  });

  it("takes it from a current listed row when the pin has no answer", () => {
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    rig.settle();

    const start = begin(rig.overlay, renameTo("new"));

    expect(start.baseline).toEqual({
      identity: { kind: "spec", createdAt: 1 },
      value: "base",
    });
    start.cancel();
  });

  it("has no baseline where neither says", () => {
    const start = begin(rig.overlay, renameTo("new"));

    expect(start.baseline).toBeNull();
    start.cancel();
  });
});

describe("a rename that says what its editor opened on", () => {
  const OPENED = {
    identity: { kind: "spec" as const, createdAt: 1 },
    value: "as opened",
  };

  function renameFrom(openedOn: typeof OPENED | null): LaneWriteIntent {
    return { ...renameTo("new"), openedOn };
  }

  /** A pin's answer the lane can deliver again. */
  function lastPins(rig: Rig) {
    const frame = rig.lane.session.deliveredFrames.findLast(
      (delivered) => delivered.kind === "pins",
    );
    if (frame === undefined) throw new Error("the pin has no answer");
    return frame;
  }

  /** The index stands again, and only its levels are answered. */
  function standWithPinsUnanswered(rig: Rig): void {
    rig.lane.mode = "queued";
    rig.lane.setIndexConfirmed(true);
    rig.settle();
    for (const frame of rig.lane.session.queued.splice(0)) {
      if (frame.kind === "watch") rig.lane.answer(rig.lane.session, frame);
      else rig.lane.session.queued.push(frame);
    }
    rig.settle();
  }

  /**
   * A pin that shows `base`, not confirmed since a hold, under a level that
   * lists the same creation as `listed`: the pin heard `listed` during the
   * hold, and then `base` last.
   */
  function unconfirmedPinUnderANewerRow() {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    rig.pin(ARTIFACT);
    const earlier = lastPins(rig);
    rig.lane.setIndexConfirmed(false);
    rig.settle();
    rig.lane.upsert([entryOf(ARTIFACT, { title: "listed" })]);
    rig.settle();
    rig.lane.session.deliver(earlier);
    standWithPinsUnanswered(rig);
    expect(rig.port.pinnedRow(ARTIFACT)?.artifact.title).toBe("base");
    expect(rig.port.listedArtifact(ARTIFACT)?.title).toBe("listed");
    expect(rig.port.answerConfirmed(ARTIFACT)).toBe(false);
    return rig;
  }

  it("is not refused, and is made on that artifact, where the pin shows another creation that already has the new title", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "new", createdAt: 2 })]);
    rig.pin(ARTIFACT);
    expect(rig.port.answerConfirmed(ARTIFACT)).toBe(true);

    const start = begin(rig.overlay, renameFrom(OPENED));

    expect(start.baseline).toEqual(OPENED);
    start.cancel();
  });

  it("takes the listed row's title over an unconfirmed pin of the same creation", () => {
    const rig = unconfirmedPinUnderANewerRow();

    const start = begin(rig.overlay, renameFrom(OPENED));

    expect(start.baseline).toEqual({ ...OPENED, value: "listed" });
    start.cancel();
  });

  it("keeps the editor's title when the level answered during a hold", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "listed" })]);
    rig.lane.mode = "queued";
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    rig.settle();
    rig.lane.setIndexConfirmed(false);
    rig.settle();
    for (const frame of rig.lane.session.queued.splice(0)) {
      if (frame.kind === "watch") rig.lane.answer(rig.lane.session, frame);
      else rig.lane.session.queued.push(frame);
    }
    rig.settle();
    rig.lane.setIndexConfirmed(true);
    rig.settle();
    expect(rig.port.indexConfirmed()).toBe(true);
    expect(rig.port.answerConfirmed(ARTIFACT)).toBe(false);
    expect(rig.port.listedArtifact(ARTIFACT)?.title).toBe("listed");

    const start = begin(rig.overlay, renameFrom(OPENED));

    expect(start.baseline).toEqual(OPENED);
    start.cancel();
  });

  it("takes the pin's title once that answer is confirmed", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    rig.pin(ARTIFACT);
    const earlier = lastPins(rig);
    rig.lane.upsert([entryOf(ARTIFACT, { title: "listed" })]);
    rig.settle();
    // The pin's answer reaches the app behind the level that lists the row.
    rig.lane.session.deliver(earlier);
    rig.settle();
    expect(rig.port.answerConfirmed(ARTIFACT)).toBe(true);
    expect(rig.port.pinnedRow(ARTIFACT)?.artifact.title).toBe("base");
    expect(rig.port.listedArtifact(ARTIFACT)?.title).toBe("listed");

    const start = begin(rig.overlay, renameFrom(OPENED));

    expect(start.baseline).toEqual({ ...OPENED, value: "base" });
    start.cancel();
  });

  it("has no baseline and no identity where its editor knew of nothing, whatever an unconfirmed pin shows", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    rig.lane.setIndexConfirmed(false);
    rig.settle();
    standWithPinsUnanswered(rig);
    expect(rig.port.pinnedRow(ARTIFACT)?.artifact.title).toBe("base");
    expect(rig.port.answerConfirmed(ARTIFACT)).toBe(false);

    const start = begin(rig.overlay, renameFrom(null));

    expect(start.baseline).toBeNull();
    expect(start.identity).toBeNull();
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

  it("draws nothing when the command commits before any answer, and releases its pin once the committed window ends", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    const start = begin(rig.overlay, renameTo("new"));
    start.stamp("c1");

    rig.overlay.followCommands([committed(renameTo("new"), "c1")]);
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(pinned(rig, ARTIFACT)).toBe(true);
    rig.advance(TTL_MS);
    rig.settle();
    expect(pinned(rig, ARTIFACT)).toBe(false);
  });

  it("does not take a first answer from another authority", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    const start = begin(rig.overlay, renameTo("new"));
    start.stamp("c1");
    rig.lane.changeAuthorityEpoch("another-authority");
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(0);
  });

  it("draws as answered, and expires after the bound, when the command's outcome is unknown", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    const start = begin(rig.overlay, renameTo("new"));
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

describe("a carried write the queue abandoned as the prefix was prepared", () => {
  it("draws nothing for it and holds no pin for it", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    const identity = { kind: "spec", createdAt: 1 } as const;
    const intent: LaneWriteIntent = {
      ...renameTo("new"),
      lane: {
        pair: "state2Index1",
        authorityEpoch: "epoch-before",
        baseline: { identity, value: "base" },
        identity,
        destinationChain: null,
      },
    };
    rig.overlay.followCommands([command("c1", intent, "abandoned", "settled")]);

    expect(rig.overlay.adopt("c1", intent, "epoch-after", [])).toBe(false);

    expect(rig.holds.acquired.size).toBe(0);
    expect(rig.overlay.writes().overlay.size).toBe(0);
  });
});

describe("a carried write behind one that committed before it was carried", () => {
  /** Old, then One (committed on the replaced session), then Two, whose proof lists One. */
  function carriedTwo(rig: Rig): LaneWriteIntent {
    const identity = { kind: "spec", createdAt: 1 } as const;
    const two: LaneWriteIntent = {
      ...renameTo("Two"),
      lane: {
        pair: "state2Index1",
        authorityEpoch: "epoch-before",
        baseline: { identity, value: "Old" },
        identity,
        destinationChain: null,
      },
    };
    expect(rig.overlay.adopt("c2", two, rig.authority(), ["One"])).toBe(true);
    return two;
  }

  it("keeps its draw while it is in flight and the pin shows the value that committed, and drops it once the pin moves off its own echo", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "One" })]);
    rig.pin(ARTIFACT);
    const two = carriedTwo(rig);
    rig.overlay.followCommands([command("c2", two, "pending", "sending")]);
    rig.settle();

    // The confirmed value is a baseline of the chain, published beside the write.
    expect(rig.overlay.writes().overlay.size).toBe(1);
    expect(rig.overlay.writes().confirmed.get("c2")).toEqual(["One"]);
    expect(drawnTitle(rig, "One")).toBe("Two");

    // The ACK arrives before the pin echoes: the row still shows the confirmed value.
    rig.overlay.followCommands([committed(two, "c2")]);
    rig.settle();
    expect(drawnTitle(rig, "One")).toBe("Two");

    rig.lane.upsert([entryOf(ARTIFACT, { title: "Two" })]);
    rig.settle();
    expect(drawnTitle(rig, "Two")).toBe("Two");

    rig.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(0);
  });

  it("drops it when the pin shows a value that is neither confirmed nor its own", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "One" })]);
    rig.pin(ARTIFACT);
    carriedTwo(rig);

    rig.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    rig.settle();

    expect(rig.overlay.writes().overlay.size).toBe(0);
  });
});

/** A carried move of the artifact under `parentId`, from `baselineParent`, whose destination path is that one link. */
function carriedMove(
  parentId: string,
  baselineParent: string | null,
  linkParent: string | null,
): LaneWriteIntent {
  const identity = { kind: "spec", createdAt: 1 } as const;
  return {
    ...moveTo(parentId),
    lane: {
      pair: "state2Index1",
      authorityEpoch: "epoch-before",
      baseline: { identity, value: baselineParent },
      identity,
      destinationChain: [
        { artifactId: parentId, identity, parentId: linkParent },
      ],
    },
  };
}

describe("the proof of a queue of carried writes", () => {
  function carriedRenames(rig: Rig, count: number): LaneWriteIntent[] {
    const identity = { kind: "spec", createdAt: 1 } as const;
    const intents: LaneWriteIntent[] = [];
    for (let index = 0; index < count; index += 1) {
      const intent: LaneWriteIntent = {
        ...renameTo(`t${String(index)}`),
        lane: {
          pair: "state2Index1",
          authorityEpoch: "epoch-before",
          baseline: { identity, value: "base" },
          identity,
          destinationChain: null,
        },
      };
      expect(
        rig.overlay.adopt(`c${String(index)}`, intent, rig.authority(), []),
      ).toBe(true);
      intents.push(intent);
    }
    return intents;
  }

  it("judges each write once, so the reads of one pass grow with the queue and not with its depth", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    carriedRenames(rig, 19);
    rig.holds.reads = 0;

    const proofs = rig.overlay.carriedProofs();

    expect(proofs.size).toBe(19);
    expect([...proofs.values()].every((verdict) => verdict === "proven")).toBe(
      true,
    );
    expect(rig.holds.reads).toBeLessThanOrEqual(2 * 19 * 2);
  });

  it("proves a write behind one whose confirmed value the pin shows, though its own proof lists none", () => {
    const identity = { kind: "spec", createdAt: 1 } as const;
    const renameFrom = (title: string): LaneWriteIntent => ({
      ...renameTo(title),
      lane: {
        pair: "state2Index1",
        authorityEpoch: "epoch-before",
        baseline: { identity, value: "Old" },
        identity,
        destinationChain: null,
      },
    });
    // Old -> One committed elsewhere; Two carries ["One"], Three was queued on top of it and lists none.
    const rig = openRig([entryOf(ARTIFACT, { title: "One" })]);
    rig.pin(ARTIFACT);
    expect(
      rig.overlay.adopt("two", renameFrom("Two"), rig.authority(), ["One"]),
    ).toBe(true);
    expect(
      rig.overlay.adopt("three", renameFrom("Three"), rig.authority(), []),
    ).toBe(true);

    expect(Object.fromEntries(rig.overlay.carriedProofs())).toEqual({
      two: "proven",
      three: "proven",
    });
  });

  it("keeps a write proven behind one that committed and was dismissed, while the pin shows the original baseline", () => {
    const identity = { kind: "spec", createdAt: 1 } as const;
    const renameFrom = (title: string): LaneWriteIntent => ({
      ...renameTo(title),
      lane: {
        pair: "state2Index1",
        authorityEpoch: "epoch-before",
        baseline: { identity, value: "base" },
        identity,
        destinationChain: null,
      },
    });
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    const first = renameFrom("One");
    const second = renameFrom("Two");
    expect(rig.overlay.adopt("first", first, rig.authority(), [])).toBe(true);
    expect(rig.overlay.adopt("second", second, rig.authority(), [])).toBe(true);
    rig.overlay.followCommands([
      committed(first, "first"),
      command("second", second, "pending", "queued"),
    ]);

    rig.overlay.followCommands([
      command("second", second, "pending", "queued"),
    ]);

    expect(rig.overlay.carriedProofs().get("second")).toBe("proven");
  });

  it("judges only the head when the head asks to go out, however long the carried suffix is", () => {
    const readsOfOneSend = (count: number): number => {
      const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
      rig.pin(ARTIFACT);
      const [head] = carriedRenames(rig, count);
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.holds.reads = 0;
      const { lane } = head;
      if (lane === undefined) throw new Error("no lane evidence");
      expect(rig.overlay.standing("c0", head, lane, null)).toBe("send");
      return rig.holds.reads;
    };

    expect(readsOfOneSend(19)).toBe(readsOfOneSend(2));
  });

  describe("a move behind another move of its artifact", () => {
    function twoMoves(): Rig {
      const rig = openRig([
        entryOf(ARTIFACT, {}),
        entryOf("p", { parentId: "q" }),
        entryOf("q", {}),
      ]);
      for (const id of [ARTIFACT, "p", "q"]) rig.pin(id);
      // Under `p`, which now shows under `q`: refuted. Under `q`: holds as it was.
      expect(
        rig.overlay.adopt(
          "first",
          carriedMove("p", null, null),
          rig.authority(),
          [],
        ),
      ).toBe(true);
      expect(
        rig.overlay.adopt(
          "second",
          carriedMove("q", null, null),
          rig.authority(),
          [],
        ),
      ).toBe(true);
      return rig;
    }

    it("is refuted with it while the refuted one has not gone out", () => {
      const rig = twoMoves();

      expect(Object.fromEntries(rig.overlay.carriedProofs())).toEqual({
        first: "refuted",
        second: "refuted",
      });
    });

    it("keeps its own proof once the refuted one is on the wire", () => {
      const rig = twoMoves();
      rig.overlay.followCommands([
        command("first", carriedMove("p", null, null), "pending", "sending"),
      ]);

      expect(Object.fromEntries(rig.overlay.carriedProofs())).toEqual({
        first: "refuted",
        second: "proven",
      });
    });
  });
});

describe("the rows drawn with a carried write behind one that committed", () => {
  const identity = { kind: "spec", createdAt: 1 } as const;

  /** The levels of the root, `p` and `q`, held whole. */
  function openedLevels(entries: readonly FakeIndexEntry[]): Rig {
    const rig = openRig(entries);
    for (const key of [
      ROOT_LEVEL,
      levelKey({ kind: "artifact", artifactId: "p" }, SORT_BY_NAME),
      levelKey({ kind: "artifact", artifactId: "q" }, SORT_BY_NAME),
    ]) {
      rig.session.holdLevel(key).setWindow({ start: 0, end: 10 });
    }
    rig.settle();
    return rig;
  }

  function layoutOf(rig: Rig): ArtifactIndexTreeLayout {
    return layoutArtifactIndexTree(
      rig.session.store.getState().levels,
      {
        sort: SORT_BY_NAME,
        expanded: new Set(["p", "q"]),
        writes: rig.overlay.writes(),
      },
      TASK_ROOT,
    );
  }

  function outline(layout: ArtifactIndexTreeLayout): string[] {
    const rows: string[] = [];
    for (let index = 0; index < layout.root.flatSize; index += 1) {
      const row = artifactIndexTreeRowAt(layout, index);
      if (row?.kind === "artifact") {
        rows.push(`${"  ".repeat(row.depth)}${row.row.artifact.id}`);
      }
    }
    return rows;
  }

  it("draws the move's artifact out of the folder the committed move put it in, and into the folder the carried one names", () => {
    const rig = openedLevels([
      entryOf("p", {}),
      entryOf("q", {}),
      entryOf(ARTIFACT, { parentId: "p" }),
    ]);
    rig.pin(ARTIFACT);
    const move = carriedMove("q", "old", null);
    expect(rig.overlay.adopt("c2", move, rig.authority(), ["p"])).toBe(true);
    rig.overlay.followCommands([command("c2", move, "pending", "sending")]);
    rig.settle();

    expect(outline(layoutOf(rig))).toEqual(["p", "q", `  ${ARTIFACT}`]);
    expect(Object.fromEntries(rig.overlay.writes().childDeltas)).toEqual({
      p: -1,
      q: 1,
    });

    // The ACK arrives with the pin still under the confirmed parent.
    rig.overlay.followCommands([committed(move, "c2")]);
    rig.settle();

    expect(outline(layoutOf(rig))).toEqual(["p", "q", `  ${ARTIFACT}`]);
    expect(Object.fromEntries(rig.overlay.writes().childDeltas)).toEqual({
      p: -1,
      q: 1,
    });
  });

  it("draws the rename's row at the carried write's target while it is in flight, and at the pin's own value once it echoes", () => {
    const rig = openedLevels([entryOf(ARTIFACT, { title: "One" })]);
    rig.pin(ARTIFACT);
    const two: LaneWriteIntent = {
      ...renameTo("Two"),
      lane: {
        pair: "state2Index1",
        authorityEpoch: "epoch-before",
        baseline: { identity, value: "Old" },
        identity,
        destinationChain: null,
      },
    };
    expect(rig.overlay.adopt("c2", two, rig.authority(), ["One"])).toBe(true);
    rig.overlay.followCommands([command("c2", two, "pending", "sending")]);
    rig.settle();

    const drawn = (layout: ArtifactIndexTreeLayout): string | null => {
      const row = artifactIndexTreeRowAt(layout, 0);
      return row?.kind === "artifact" ? row.row.artifact.title : null;
    };
    expect(drawn(layoutOf(rig))).toBe("Two");

    rig.lane.upsert([entryOf(ARTIFACT, { title: "Two" })]);
    rig.settle();
    rig.overlay.followCommands([committed(two, "c2")]);
    rig.settle();

    expect(drawn(layoutOf(rig))).toBe("Two");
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
    const rig = openRig([
      entryOf(ARTIFACT, { title: "base" }),
      entryOf("q", {}),
    ]);
    rig.pin(ARTIFACT);
    rig.pin("q");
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

  it("sends nothing without a scope, and every answer as unanswered, under the same number, while the pins answer for another authority", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    write(rig, renameTo("new"), "c1");
    expect(rig.evidence).toEqual([]);

    scoped(rig, 1);
    rig.overlay.recordModeChanged();
    const live = rig.evidence.at(-1)?.pins[0];
    rig.scope = { authorityEpoch: "not-the-lanes", cycle: 2 };
    rig.overlay.recordModeChanged();

    expect(live).toMatchObject({ answer: { state: "live" }, heardUnder: null });
    expect(rig.evidence.at(-1)).toEqual({
      authorityEpoch: "not-the-lanes",
      cycle: 2,
      pins: [
        {
          artifactId: ARTIFACT,
          seq: live?.seq,
          heardUnder: null,
          answer: { state: "unanswered" },
        },
      ],
      dispatches: [],
    });
  });

  it("calls a peer's value superseded from the pins as they are when asked, and sends once no answer stands under a new confirmation", () => {
    const base = openLaneRecords([entryOf(ARTIFACT, { title: "base" })]);
    records.push(base);
    const asked: LaneWriteStanding[] = [];
    let ask: (() => LaneWriteStanding) | null = null;
    // Subscribed before the overlay, so it is called first.
    const stopAsking = base.port.subscribe(() => {
      if (ask !== null) asked.push(ask());
    });
    const overlay = createLaneWriteOverlay({
      records: base.port,
      scheduler: base.scheduler,
      publish: () => undefined,
      scope: () => ({ authorityEpoch: base.authority(), cycle: 1 }),
      observe: () => undefined,
    });
    overlays.push(overlay);
    base.pin(ARTIFACT);
    const start = begin(overlay, renameTo("new"));
    start.stamp("c1");
    base.settle();
    const lane: LaneWriteAdmission = {
      pair: "state2Index1",
      authorityEpoch: base.authority(),
      baseline: start.baseline,
      identity: start.identity,
      destinationChain: start.destinationChain,
    };
    ask = () => overlay.standing("c1", renameTo("new"), lane, ["base"]);
    expect(ask()).toBe("send");

    base.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    base.settle();
    expect(asked.at(-1)).toBe("superseded");

    base.lane.setIndexConfirmed(false);
    base.settle();
    base.lane.mode = "queued";
    base.lane.setIndexConfirmed(true);
    base.settle();
    stopAsking();

    expect(base.port.answerConfirmed(ARTIFACT)).toBe(false);
    expect(base.port.pinnedRow(ARTIFACT)?.artifact.title).toBe("peer");
    expect(asked.at(-1)).toBe("send");
  });

  it.each<
    readonly [
      string,
      (overlay: LaneWriteOverlay, lane: LaneWriteAdmission) => void,
      LaneWriteStanding,
    ]
  >([
    ["before the transport takes an attempt", () => undefined, "superseded"],
    [
      "while the taken attempt is unanswered",
      (overlay, lane) => {
        overlay.handedOff("c1", 1, renameTo("new"), lane);
      },
      "send",
    ],
    [
      "after the taken attempt fails and may have run",
      (overlay, lane) => {
        overlay.handedOff("c1", 1, renameTo("new"), lane);
        overlay.failed("c1", true);
      },
      "send",
    ],
    [
      "after the taken attempt fails without having run",
      (overlay, lane) => {
        overlay.handedOff("c1", 1, renameTo("new"), lane);
        overlay.failed("c1", false);
      },
      "superseded",
    ],
    [
      "after an attempt that may have run and then one that did not",
      (overlay, lane) => {
        overlay.handedOff("c1", 1, renameTo("new"), lane);
        overlay.failed("c1", true);
        overlay.handedOff("c1", 2, renameTo("new"), lane);
        overlay.failed("c1", false);
      },
      "send",
    ],
  ])(
    "judges a pin that shows the write's own target %s",
    (_when, attempts, expected) => {
      const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
      scoped(rig, 1);
      rig.pin(ARTIFACT);
      const lane = admissionOf(rig, write(rig, renameTo("new"), "c1"));
      attempts(rig.overlay, lane);

      rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
      rig.settle();

      expect(rig.port.pinnedRow(ARTIFACT)?.artifact.title).toBe("new");
      expect(rig.overlay.standing("c1", renameTo("new"), lane, ["base"])).toBe(
        expected,
      );
    },
  );

  it("sends a live answer with its identity and number, and a drawn value never", () => {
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
            seq: 1,
            heardUnder: { authorityEpoch: rig.authority(), cycle: 1 },
            answer: {
              state: "live",
              identity: { kind: "spec", createdAt: 1 },
              title: "base",
              status: null,
              parentId: null,
            },
          },
        ],
        dispatches: [],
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
    expect(rig.evidence[1].pins[0].seq).toBe(rig.evidence[0].pins[0].seq);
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

      expect(rig.evidence.at(-1)?.pins).toMatchObject([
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

    expect(rig.evidence.at(-1)?.pins).toMatchObject([
      { artifactId: ARTIFACT, answer: { state: "unanswered" } },
    ]);
  });
});

describe("the child counts a move in flight shifts", () => {
  const ENTRIES = [
    entryOf("p", {}),
    entryOf("q", {}),
    entryOf("r", {}),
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

    const start = begin(rig.overlay, moveTo("q"));
    start.stamp("c1");

    expect(deltas(rig)).toEqual({ p: -1, q: 1 });
  });

  it("keeps the shift once the move is answered, until the pin leaves the old parent", () => {
    const rig = opened();
    rig.pin(ARTIFACT);
    write(rig, moveTo("q"), "c1");

    rig.overlay.followCommands([committed(moveTo("q"), "c1")]);
    expect(deltas(rig)).toEqual({ p: -1, q: 1 });

    // A peer moves it on, to a third parent: the old parent no longer holds it.
    rig.lane.upsert([entryOf(ARTIFACT, { parentId: "r" })]);
    rig.settleAllButFirst();
    rig.advance(0);

    expect(deltas(rig)).toEqual({});
  });

  it("counts the moves of the artifact a current level lists under the id, and none of the one it replaced, while the pin has no answer", () => {
    const rig = opened();
    rig.pin(ARTIFACT);
    write(rig, moveTo("q"), "c1");
    expect(deltas(rig)).toEqual({ p: -1, q: 1 });

    rig.reopenHoldingPins([entryOf(ARTIFACT, { parentId: "q", createdAt: 2 })]);
    begin(rig.overlay, moveTo("r")).stamp("c2");

    expect(deltas(rig)).toEqual({ q: -1, r: 1 });
  });

  describe("while the pin has no answer and a current level lists the artifact", () => {
    /** The move p→q is acknowledged, then the lane reopens listing the artifact under `parentId`. */
    function listedUnder(parentId: string): Rig {
      const rig = opened();
      rig.session
        .holdLevel({
          position: { kind: "artifact", artifactId: "r" },
          sort: { field: "name", direction: "asc" },
        })
        .setWindow({ start: 0, end: 10 });
      rig.pin(ARTIFACT);
      write(rig, moveTo("q"), "c1");
      rig.overlay.applied("c1", 1);
      rig.overlay.followCommands([committed(moveTo("q"), "c1")]);
      rig.reopenHoldingPins([entryOf(ARTIFACT, { parentId })]);
      expect(rig.port.pinnedRow(ARTIFACT)).toBeNull();
      return rig;
    }

    it("counts nothing for a move once the listed row shows a peer's parent", () => {
      const rig = listedUnder("r");

      expect(deltas(rig)).toEqual({});
    });

    it("shifts from the parent the listed row shows when it is the move's baseline", () => {
      const rig = listedUnder("p");

      expect(deltas(rig)).toEqual({ p: -1, q: 1 });
    });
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

  it("shifts a second move from the parent the pin shows to its target, until the pin or a level shows it there", () => {
    const rig = opened();
    rig.pin(ARTIFACT);
    rig.pin("r");
    write(rig, moveTo("q"), "c1");
    rig.lane.upsert([entryOf(ARTIFACT, { parentId: "q" })]);
    rig.settleAllButFirst();
    rig.advance(0);

    write(rig, moveTo("r"), "c2");

    expect(deltas(rig)).toEqual({ q: -1, r: 1 });
    rig.lane.upsert([entryOf(ARTIFACT, { parentId: "r" })]);
    rig.settleAllButFirst();
    rig.advance(0);
    expect(deltas(rig)).toEqual({});
  });

  /** An overlay whose pin has no answer, over rows a test says a level lists. */
  function withSilentPin(initiallyListed: boolean) {
    const row = entryOf(ARTIFACT, { parentId: "p" }).artifact;
    const destination = entryOf("q", {}).artifact;
    let listed = initiallyListed;
    const listeners = new Set<() => void>();
    const overlay = createLaneWriteOverlay({
      records: {
        read: () => ({ state: "live", kind: "spec" }),
        pinnedRow: () => null,
        listedArtifact: (id) => (id === "q" ? destination : row),
        confirmedListedArtifact: (id) => (id === "q" ? destination : row),
        listedUnder: () => listed,
        authorityEpoch: () => "authority",
        indexConfirmed: () => true,
        answerConfirmed: () => true,
        refreshNegative: () => undefined,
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
    return {
      overlay,
      list: () => {
        listed = true;
        for (const listener of listeners) listener();
      },
      deltas: () => Object.fromEntries(overlay.writes().childDeltas),
    };
  }

  it.each([
    ["no current level lists it under the new parent", false, { p: -1, q: 1 }],
    ["a current level lists it under the new parent", true, {}],
  ] as const)(
    "with the pin silent, shifts by the counts when %s",
    (_name, listed, expected) => {
      const silent = withSilentPin(listed);

      begin(silent.overlay, moveTo("q")).stamp("c1");

      expect(silent.deltas()).toEqual(expected);
    },
  );

  it("republishes when only the counts' shift changes, as a level comes to list the move", () => {
    const silent = withSilentPin(false);
    begin(silent.overlay, moveTo("q")).stamp("c1");
    expect(silent.deltas()).toEqual({ p: -1, q: 1 });

    silent.list();

    expect(silent.deltas()).toEqual({});
    expect(silent.overlay.writes().overlay.size).toBe(1);
  });

  it("keeps the shift of a committed move until a level lists it", () => {
    const silent = withSilentPin(false);
    begin(silent.overlay, moveTo("q")).stamp("c1");

    silent.overlay.followCommands([committed(moveTo("q"), "c1")]);
    expect(silent.deltas()).toEqual({ p: -1, q: 1 });

    silent.list();
    expect(silent.deltas()).toEqual({});
  });
});

describe("the pins a write holds for evidence", () => {
  function twoWrites(): Rig {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    rig.pin(ARTIFACT);
    write(rig, renameTo("one"), "c1");
    write(rig, renameTo("two"), "c2");
    return rig;
  }

  it("keeps a committed write's hold for 30 s, echo or not, and a pending write's until it settles", () => {
    const rig = twoWrites();
    const before = rig.holds.released.get(ARTIFACT) ?? 0;

    // The first write commits and stays in the queue's history; the second
    // is still pending.
    rig.overlay.followCommands([
      committed(renameTo("one"), "c1"),
      command("c2", renameTo("two"), "pending", "sending"),
    ]);
    rig.settle();
    expect(rig.holds.released.get(ARTIFACT) ?? 0).toBe(before);

    // The pin shows the first write's value: its hold stays.
    rig.lane.upsert([entryOf(ARTIFACT, { title: "one" })]);
    rig.settle();
    expect(rig.holds.released.get(ARTIFACT) ?? 0).toBe(before);
    rig.evidence.length = 0;
    rig.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    rig.settle();
    expect(rig.evidence).toHaveLength(1);

    rig.overlay.followCommands([
      committed(renameTo("one"), "c1"),
      committed(renameTo("two"), "c2"),
    ]);
    rig.lane.upsert([entryOf(ARTIFACT, { title: "two" })]);
    rig.settle();
    expect(rig.holds.released).not.toEqual(rig.holds.acquired);
    rig.advance(TTL_MS);
    rig.settle();
    expect(rig.holds.released).toEqual(rig.holds.acquired);
    rig.evidence.length = 0;
    rig.lane.upsert([entryOf(ARTIFACT, { title: "peer again" })]);
    rig.settle();
    expect(rig.evidence).toEqual([]);
  });

  it("releases each hold once, whatever the order of a late stamp, cancel, settlement or disposal", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    const stamped = begin(rig.overlay, renameTo("one"));
    stamped.stamp("c1");
    const cancelled = begin(rig.overlay, renameTo("two"));
    cancelled.cancel();
    const acquired = new Map(rig.holds.acquired);

    rig.overlay.followCommands([committed(renameTo("one"), "c1")]);
    rig.overlay.followCommands([]);
    stamped.stamp("c1");
    cancelled.stamp("c2");
    cancelled.cancel();
    rig.overlay.dispose();
    stamped.stamp("c1");
    stamped.cancel();
    rig.overlay.followCommands([committed(renameTo("one"), "c1")]);

    expect(rig.holds.extraReleases).toBe(0);
    expect(rig.holds.acquired).toEqual(acquired);
    expect(rig.holds.released).toEqual(acquired);
  });

  it("keeps its holds across a same-epoch re-open, which only sends the answers again", () => {
    const rig = twoWrites();
    const acquired = new Map(rig.holds.acquired);
    const released = new Map(rig.holds.released);

    rig.scope = { authorityEpoch: rig.authority(), cycle: 2 };
    rig.overlay.recordModeChanged();

    expect(rig.holds.acquired).toEqual(acquired);
    expect(rig.holds.released).toEqual(released);
    expect(rig.evidence.at(-1)?.cycle).toBe(2);
  });
});

describe("the evidence a committed write keeps", () => {
  function committedOnce(): Rig {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    rig.pin(ARTIFACT);
    write(rig, renameTo("new"), "c1");
    rig.overlay.followCommands([committed(renameTo("new"), "c1")]);
    rig.settle();
    return rig;
  }

  /** Whether a peer's answer reaches the worker now. */
  function forwardsPeer(rig: Rig, title: string): boolean {
    rig.evidence.length = 0;
    rig.lane.upsert([entryOf(ARTIFACT, { title })]);
    rig.settle();
    return rig.evidence.length > 0;
  }

  it("still forwards a peer's answer within 30 s of the ACK, and ends at 30 s, releasing every hold once", () => {
    const rig = committedOnce();

    expect(forwardsPeer(rig, "peer")).toBe(true);
    rig.advance(TTL_MS - 1);
    expect(forwardsPeer(rig, "peer again")).toBe(true);

    rig.advance(1);
    rig.settle();
    expect(rig.holds.released).toEqual(rig.holds.acquired);
    expect(forwardsPeer(rig, "later peer")).toBe(false);
    expect(rig.holds.extraReleases).toBe(0);
  });

  it("keeps hearing the artifact past the echo, and ends at 30 s releasing every hold once", () => {
    const rig = committedOnce();

    rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
    rig.settle();
    expect(forwardsPeer(rig, "peer")).toBe(true);
    expect(rig.holds.released).not.toEqual(rig.holds.acquired);

    rig.advance(TTL_MS);
    rig.settle();
    expect(rig.holds.released).toEqual(rig.holds.acquired);
    expect(rig.holds.extraReleases).toBe(0);
    expect(forwardsPeer(rig, "later peer")).toBe(false);
  });

  it("sends the first answer that shows the written value, then keeps hearing", () => {
    const rig = committedOnce();
    rig.evidence.length = 0;

    rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
    rig.settle();

    expect(
      rig.evidence.flatMap((batch) => batch.pins).map((pin) => pin.answer),
    ).toContainEqual(expect.objectContaining({ state: "live", title: "new" }));
    expect(forwardsPeer(rig, "peer")).toBe(true);
  });

  it("sends nothing heard while it had no scope, and after the gap only the current answer, as heard then", () => {
    const rig = committedOnce();
    rig.scope = null;
    rig.overlay.recordModeChanged();
    rig.evidence.length = 0;
    rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
    rig.settle();
    rig.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    rig.settle();
    expect(rig.evidence).toHaveLength(0);

    rig.scope = { authorityEpoch: rig.authority(), cycle: 2 };
    rig.overlay.recordModeChanged();

    expect(rig.evidence).toHaveLength(1);
    expect(rig.evidence[0]?.cycle).toBe(2);
    expect(rig.evidence[0]?.pins).toMatchObject([
      { answer: { state: "live", title: "peer" }, heardUnder: null },
    ]);
  });

  it.each([
    [
      "another artifact under the same id",
      (rig: Rig) =>
        rig.lane.upsert([entryOf(ARTIFACT, { title: "new", createdAt: 9 })]),
    ],
    [
      "another authority",
      (rig: Rig) => {
        rig.lane.changeAuthorityEpoch("another-authority");
        rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
      },
    ],
  ])("is not ended by the written value on %s", (_label, change) => {
    const rig = committedOnce();

    change(rig);
    rig.settle();

    expect(forwardsPeer(rig, "peer")).toBe(true);
    rig.advance(TTL_MS);
    rig.settle();
    expect(rig.holds.released).toEqual(rig.holds.acquired);
    expect(forwardsPeer(rig, "later peer")).toBe(false);
  });

  it("ends a hold begun with no raw row of the artifact only at 30 s, whatever the pin shows", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    write(rig, renameTo("new"), "c1");
    rig.overlay.followCommands([committed(renameTo("new"), "c1")]);
    rig.settle();

    rig.lane.upsert([entryOf(ARTIFACT, { title: "new" })]);
    rig.settle();

    expect(forwardsPeer(rig, "peer")).toBe(true);
    rig.advance(TTL_MS);
    rig.settle();
    expect(rig.holds.released).toEqual(rig.holds.acquired);
    expect(forwardsPeer(rig, "later peer")).toBe(false);
  });

  it.each(["rejected", "abandoned", "superseded"] as const)(
    "ends at once when the write ends %s",
    (state) => {
      const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.pin(ARTIFACT);
      write(rig, renameTo("new"), "c1");
      rig.overlay.followCommands([
        command("c1", renameTo("new"), "pending", "sending"),
      ]);

      rig.overlay.followCommands([
        command("c1", renameTo("new"), state, "settled"),
      ]);
      rig.settle();

      expect(forwardsPeer(rig, "peer")).toBe(false);
      expect(rig.holds.released).toEqual(rig.holds.acquired);
    },
  );

  it("ends at once when the queue stops listing a write it listed", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    rig.pin(ARTIFACT);
    write(rig, renameTo("new"), "c1");
    rig.overlay.followCommands([
      command("c1", renameTo("new"), "pending", "sending"),
    ]);

    rig.overlay.followCommands([]);
    rig.settle();

    expect(forwardsPeer(rig, "peer")).toBe(false);
    expect(rig.holds.released).toEqual(rig.holds.acquired);
  });
});

describe("a move whose path an earlier move from this device changes", () => {
  const ROW = [entryOf("a", {}), entryOf("b", {})];

  function movedUnder(artifactId: string, parentId: string): LaneWriteIntent {
    return { kind: "reparent-artifact", artifactId, parentId };
  }

  it("refuses to begin through the path while the earlier move is not shown, and begins again once the pin shows it", () => {
    const rig = openRig(ROW);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["a", "b"]) rig.pin(id);
    begin(rig.overlay, movedUnder("a", "b")).cancel();

    write(rig, movedUnder("b", "a"), "c1");
    rig.overlay.followCommands([committed(movedUnder("b", "a"), "c1")]);
    rig.settle();

    expect(rig.overlay.begin(movedUnder("a", "b"))).toBeNull();
  });

  it("refuses to begin through the path while the earlier move has not been stamped, with an independent write begun in between", () => {
    const rig = openRig([...ROW, entryOf("c", {})]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["a", "b", "c"]) rig.pin(id);

    const first = begin(rig.overlay, movedUnder("b", "a"));
    const blocker = begin(rig.overlay, {
      kind: "rename-artifact",
      artifactId: "c",
      title: "blocker",
    });

    expect(rig.overlay.begin(movedUnder("a", "b"))).toBeNull();
    first.cancel();
    blocker.cancel();
  });

  it("is not refused by a move made under another authority", () => {
    const rig = openRig(ROW);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["a", "b"]) rig.pin(id);
    write(rig, movedUnder("b", "a"), "c1");

    rig.lane.changeAuthorityEpoch("another-authority");
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    rig.settle();
    for (const id of ["a", "b"]) rig.pin(id);

    expect(rig.overlay.begin(movedUnder("a", "b"))).not.toBeNull();
  });

  it("judges a path against the latest committed earlier move of a link's artifact, when the pin jumps straight to the last target", () => {
    const rig = openRig([
      entryOf("x", {}),
      entryOf("p", {}),
      entryOf("q", {}),
      entryOf("z", {}),
    ]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["x", "p", "q", "z"]) rig.pin(id);
    write(rig, movedUnder("x", "p"), "c1");
    write(rig, movedUnder("x", "q"), "c2");
    rig.overlay.followCommands([
      committed(movedUnder("x", "p"), "c1"),
      committed(movedUnder("x", "q"), "c2"),
    ]);
    rig.lane.upsert([entryOf("x", { parentId: "q" })]);
    rig.settle();

    expect(rig.overlay.begin(movedUnder("z", "x"))).not.toBeNull();
  });

  it("refuses a path through a committed move while a pending corrective move to the row's parent waits", () => {
    const rig = openRig(ROW);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["a", "b"]) rig.pin(id);
    const toRoot: LaneWriteIntent = {
      kind: "reparent-artifact",
      artifactId: "b",
      parentId: null,
    };
    write(rig, movedUnder("b", "a"), "c1");
    write(rig, toRoot, "c2");
    rig.overlay.followCommands([
      committed(movedUnder("b", "a"), "c1"),
      command("c2", toRoot, "pending", "sending"),
    ]);

    // `b`'s row still shows the root, which the pending move names.
    expect(rig.overlay.begin(movedUnder("a", "b"))).toBeNull();
  });

  it("refuses a path through a link whose artifact any pending earlier move puts elsewhere", () => {
    const rig = openRig([
      entryOf("x", {}),
      entryOf("p", {}),
      entryOf("q", {}),
      entryOf("z", {}),
    ]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["x", "p", "q", "z"]) rig.pin(id);
    write(rig, movedUnder("x", "p"), "c1");
    write(rig, movedUnder("x", "q"), "c2");
    rig.lane.upsert([entryOf("x", { parentId: "q" })]);
    rig.settle();

    expect(rig.overlay.begin(movedUnder("z", "x"))).toBeNull();
  });
});

describe("an answer that shows a committed move", () => {
  const ROW = [
    entryOf("x", {}),
    entryOf("p", {}),
    entryOf("q", {}),
    entryOf("z", {}),
  ];
  const toP: LaneWriteIntent = {
    kind: "reparent-artifact",
    artifactId: "x",
    parentId: "p",
  };

  /**
   * ACK x→p with the pin showing `p` after the transport took the attempt,
   * then a peer moves x to q: whether a move through x under q may begin.
   */
  function beginsThroughX(
    scopeFromStart: boolean,
    peerPlacedItBeforeTake: boolean,
  ): boolean {
    const rig = openRig(ROW);
    const scope = { authorityEpoch: rig.authority(), cycle: 1 };
    if (scopeFromStart) rig.scope = scope;
    for (const id of ["x", "p", "q", "z"]) rig.pin(id);
    const start = begin(rig.overlay, toP);
    start.stamp("c1");
    if (peerPlacedItBeforeTake) {
      rig.lane.upsert([entryOf("x", { parentId: "p" })]);
      rig.settle();
    }
    takeAs(rig, "c1", toP, start);
    if (!peerPlacedItBeforeTake) {
      rig.lane.upsert([entryOf("x", { parentId: "p" })]);
      rig.settle();
    }
    if (!scopeFromStart) {
      // The scope resumes under a new cycle, with the answer cached.
      rig.scope = { ...scope, cycle: 2 };
      rig.overlay.recordModeChanged();
    }
    rig.overlay.followCommands([committed(toP, "c1")]);
    rig.lane.upsert([entryOf("x", { parentId: "q" })]);
    rig.settle();
    return (
      rig.overlay.begin({
        kind: "reparent-artifact",
        artifactId: "z",
        parentId: "x",
      }) !== null
    );
  }

  it("lets a later peer move of the artifact stand, when the answer was heard under the mode main holds", () => {
    expect(beginsThroughX(true, false)).toBe(true);
  });

  it("does not count an answer first heard while main had no scope, though it is sent again unchanged under the new cycle", () => {
    expect(beginsThroughX(false, false)).toBe(false);
  });

  it("does not count an answer showing the target that was heard before the transport took the attempt", () => {
    expect(beginsThroughX(true, true)).toBe(false);
  });
});

/** The lane evidence the intent of a write begun as `start` carries. */
function admissionOf(rig: Rig, start: LaneWriteStart): LaneWriteAdmission {
  return {
    pair: "state2Index1",
    authorityEpoch: rig.authority(),
    baseline: start.baseline,
    identity: start.identity,
    destinationChain: start.destinationChain,
  };
}

/** The transport takes the write's first attempt. */
function takeAs(
  rig: Rig,
  commandId: string,
  intent: LaneWriteIntent,
  start: LaneWriteStart,
): void {
  rig.overlay.handedOff(commandId, 1, intent, admissionOf(rig, start));
}

describe("a write begun with no raw row of its artifact", () => {
  const ROW = [
    entryOf("x", {}),
    entryOf("p", {}),
    entryOf("q", {}),
    entryOf("r", {}),
    entryOf("z", {}),
  ];
  const toP: LaneWriteIntent = {
    kind: "reparent-artifact",
    artifactId: "x",
    parentId: "p",
  };
  const toR: LaneWriteIntent = {
    kind: "reparent-artifact",
    artifactId: "x",
    parentId: "r",
  };

  /**
   * Whether a move through x under q may begin, after x was deleted and put
   * back under r by a move begun while no raw row showed it, and a peer then
   * moved it to q.
   */
  function afterPeerMove(earlierMove: boolean): {
    readonly allowed: boolean;
    readonly identity: LaneWriteStart["identity"];
  } {
    const rig = openRig(ROW);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["x", "p", "q", "r", "z"]) rig.pin(id);
    const commands = [committed(toR, "c2")];
    if (earlierMove) {
      const first = begin(rig.overlay, toP);
      first.stamp("c1");
      takeAs(rig, "c1", toP, first);
      rig.lane.upsert([entryOf("x", { parentId: "p" })]);
      rig.settle();
      commands.unshift(committed(toP, "c1"));
    }
    rig.lane.remove([markerOf("x")]);
    rig.settle();
    const second = begin(rig.overlay, toR);
    second.stamp("c2");
    rig.lane.upsert([entryOf("x", {})]);
    rig.settle();
    takeAs(rig, "c2", toR, second);
    rig.lane.upsert([entryOf("x", { parentId: "r" })]);
    rig.settle();
    rig.overlay.followCommands(commands);
    rig.lane.upsert([entryOf("x", { parentId: "q" })]);
    rig.settle();
    return {
      allowed:
        rig.overlay.begin({
          kind: "reparent-artifact",
          artifactId: "z",
          parentId: "x",
        }) !== null,
      identity: second.identity,
    };
  }

  it("inherits the identity of the earlier write of the same field, so the answer that shows it releases the path veto", () => {
    const { allowed, identity } = afterPeerMove(true);

    expect(identity).toEqual({ kind: "spec", createdAt: 1 });
    expect(allowed).toBe(true);
  });

  it("keeps the veto while there is no earlier write to inherit an identity from", () => {
    const { allowed, identity } = afterPeerMove(false);

    expect(identity).toBeNull();
    expect(allowed).toBe(false);
  });

  /**
   * x→p committed with nothing showing it, then x→r begun with no raw row, and
   * where it stands.
   */
  function secondMove(replacement: boolean): LaneWriteStanding {
    const rig = openRig(ROW);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["x", "p", "q", "r", "z"]) rig.pin(id);
    const first = begin(rig.overlay, toP);
    first.stamp("c1");
    takeAs(rig, "c1", toP, first);
    rig.overlay.followCommands([committed(toP, "c1")]);
    rig.lane.remove([markerOf("x")]);
    rig.settle();
    const second = begin(rig.overlay, toR);
    second.stamp("c2");
    rig.lane.upsert([entryOf("x", replacement ? { createdAt: 2 } : {})]);
    rig.settle();
    return rig.overlay.standing("c2", toR, admissionOf(rig, second), null);
  }

  it("lets the attempt go while the pin returns with the artifact it inherited", () => {
    expect(secondMove(false)).toBe("send");
  });

  it("refuses the attempt when the pin shows another artifact under the id before it goes out, though no baseline named one", () => {
    expect(secondMove(true)).toBe("refuse");
  });
});

describe("a display begun with an inherited identity", () => {
  /** The title the row draws once the session reopens with the artifact `createdAt` names. */
  function drawnAfterReopen(createdAt: number): {
    readonly title: string;
    readonly identity: LaneWriteStart["identity"];
    readonly baseline: LaneWriteStart["baseline"];
  } {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.pin(ARTIFACT);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    const first = write(rig, renameTo("one"), "c1");
    rig.lane.upsert([entryOf(ARTIFACT, { title: "one" })]);
    rig.settle();
    rig.overlay.followCommands([committed(renameTo("one"), "c1")]);
    // A peer's title ends the display of the first write, while its evidence
    // hold stays.
    rig.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    rig.settle();
    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(first.identity).not.toBeNull();

    rig.lane.session.drop();
    rig.settle();
    const second = begin(rig.overlay, renameTo("two"));
    second.stamp("c2");
    rig.settle();
    rig.lane.upsert([entryOf(ARTIFACT, { title: "base", createdAt })]);
    rig.lane.session.connect();
    rig.settle();
    rig.overlay.followCommands([
      committed(renameTo("one"), "c1"),
      command("c2", renameTo("two"), "pending", "queued"),
    ]);
    rig.settle();
    const artifact = entryOf(ARTIFACT, { title: "base", createdAt }).artifact;
    return {
      title: drawnIndexArtifact(artifact, rig.overlay.writes()).title,
      identity: second.identity,
      baseline: second.baseline,
    };
  }

  it("takes the first live pin of the artifact it inherited as its baseline, and draws the edit", () => {
    const drawn = drawnAfterReopen(1);

    expect(drawn.baseline).toBeNull();
    expect(drawn.identity).toEqual({ kind: "spec", createdAt: 1 });
    expect(drawn.title).toBe("two");
  });

  it("does not draw the edit on a replacement under the same id", () => {
    expect(drawnAfterReopen(2).title).toBe("base");
  });
});

describe("the no-op check against what readers draw", () => {
  it("refuses a rename to the title a listed row draws, and admits one to the value a held write still names, once a peer's title is listed", () => {
    const rig = openRig([entryOf(ARTIFACT, { title: "Base" })]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    rig.pin(ARTIFACT);
    write(rig, renameTo("A"), "c1");
    rig.overlay.applied("c1", 1);
    rig.overlay.followCommands([committed(renameTo("A"), "c1")]);
    rig.reopenHoldingPins([entryOf(ARTIFACT, { title: "Peer" })]);
    expect(rig.port.pinnedRow(ARTIFACT)).toBeNull();
    expect(rig.port.listedArtifact(ARTIFACT)?.title).toBe("Peer");

    expect(rig.overlay.begin(renameTo("Peer"))).toBeNull();
    expect(rig.overlay.begin(renameTo("A"))).not.toBeNull();
  });
});

describe("a rename begun from a listed peer value", () => {
  /** Base→A is held; the lane then reopens listing the artifact titled `listed`. */
  function listedAs(listed: string): Rig {
    const rig = openRig([entryOf(ARTIFACT, { title: "Base" })]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    rig.pin(ARTIFACT);
    write(rig, renameTo("A"), "c1");
    rig.overlay.applied("c1", 1);
    rig.overlay.followCommands([committed(renameTo("A"), "c1")]);
    rig.reopenHoldingPins([entryOf(ARTIFACT, { title: listed })]);
    expect(rig.port.pinnedRow(ARTIFACT)).toBeNull();
    return rig;
  }

  const drawnIds = (rig: Rig): string[] => [
    ...rig.overlay.writes().overlay.keys(),
  ];
  const titleDrawn = (rig: Rig, title: string): string =>
    drawnIndexArtifact(
      entryOf(ARTIFACT, { title }).artifact,
      rig.overlay.writes(),
    ).title;

  it("retires the drawn write the peer's value contradicts, and draws the new one from its own baseline, through the stamp and the returning pin", () => {
    const rig = listedAs("Peer");

    begin(rig.overlay, renameTo("A")).stamp("c2");
    expect(drawnIds(rig)).toEqual(["c2"]);
    expect(titleDrawn(rig, "Peer")).toBe("A");

    rig.answerPins();

    expect(drawnIds(rig)).toEqual(["c2"]);
    expect(titleDrawn(rig, "Peer")).toBe("A");
  });

  it("keeps the earlier write when the listed row shows its own value", () => {
    const rig = listedAs("A");

    begin(rig.overlay, renameTo("B")).stamp("c2");

    expect(drawnIds(rig)).toEqual(["c1", "c2"]);
  });

  it("does not retire a write made on another artifact under the id", () => {
    const rig = listedAs("Peer");
    rig.reopenHoldingPins([entryOf(ARTIFACT, { title: "Peer", createdAt: 2 })]);

    begin(rig.overlay, renameTo("A")).stamp("c2");

    expect(drawnIds(rig)).toEqual(["c1", "c2"]);
  });

  describe("under another authority", () => {
    interface TwoAuthorities {
      readonly rig: Rig;
      readonly first: string;
    }

    /** Base→A is held under the first authority; the second lists the row as `peerRow` while its pin is pending, and `second` is stamped there. */
    function renamedUnderSecond(
      first: LaneWriteIntent,
      second: LaneWriteIntent,
      peerRow: FakeIndexEntry,
    ): TwoAuthorities {
      const rig = openRig([entryOf(ARTIFACT, { title: "Base" })]);
      const firstAuthority = rig.authority();
      rig.scope = { authorityEpoch: firstAuthority, cycle: 1 };
      rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
      rig.pin(ARTIFACT);
      write(rig, first, "c1");
      rig.lane.changeAuthorityEpoch("authority-2");
      rig.settle();
      rig.reopenHoldingPins([peerRow]);
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      begin(rig.overlay, second).stamp("c2");
      return { rig, first: firstAuthority };
    }

    it("draws only the second authority's write, keeps the first's held, and draws it again once the first is current", () => {
      const { rig, first } = renamedUnderSecond(
        renameTo("A"),
        renameTo("A"),
        entryOf(ARTIFACT, { title: "Peer" }),
      );

      expect(drawnIds(rig)).toEqual(["c2"]);

      rig.lane.changeAuthorityEpoch(first);
      rig.settle();
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.settle();

      expect(drawnIds(rig)).toContain("c1");
    });

    it("draws a rename of the listed row from that row, then keeps it when the pin answers that row's own title", () => {
      const { rig, first } = renamedUnderSecond(
        renameTo("A"),
        renameTo("B"),
        entryOf(ARTIFACT, { title: "Peer" }),
      );

      expect(drawnIds(rig)).toEqual(["c2"]);
      expect(titleDrawn(rig, "Peer")).toBe("B");

      rig.answerPins();

      expect(drawnIds(rig)).toEqual(["c2"]);
      expect(titleDrawn(rig, "Peer")).toBe("B");

      // The second authority's pin answered a peer's title: the first's write was not judged by it, and the first authority lists the row as it was.
      rig.lane.upsert([entryOf(ARTIFACT, { title: "Base" })]);
      rig.lane.changeAuthorityEpoch(first);
      rig.settle();
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.settle();
      expect(drawnIds(rig)).toContain("c1");
    });

    it("keeps a write of another field held and undrawn, the same as one of the same field", () => {
      const ticket = entryOf(ARTIFACT, { kind: "ticket", title: "Peer" });
      const { rig, first } = renamedUnderSecond(
        {
          kind: "update-artifact-status",
          artifactId: ARTIFACT,
          artifactType: "ticket",
          status: 2,
        },
        renameTo("B"),
        ticket,
      );

      expect(drawnIds(rig)).toEqual(["c2"]);

      rig.lane.changeAuthorityEpoch(first);
      rig.settle();
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.settle();

      expect(drawnIds(rig)).toContain("c1");
    });

    it("shifts no child count for a move made under the first authority", () => {
      const rig = openRig([
        entryOf(ARTIFACT, { parentId: "p" }),
        entryOf("p", {}),
        entryOf("q", {}),
      ]);
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
      for (const parent of ["p", "q"]) {
        rig.session
          .holdLevel({
            position: { kind: "artifact", artifactId: parent },
            sort: { field: "name", direction: "asc" },
          })
          .setWindow({ start: 0, end: 10 });
      }
      rig.pin(ARTIFACT);
      write(rig, moveTo("q"), "c1");
      expect(Object.fromEntries(rig.overlay.writes().childDeltas)).toEqual({
        p: -1,
        q: 1,
      });

      rig.lane.changeAuthorityEpoch("authority-2");
      rig.settle();
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.settle();
      // Something is drawn under the second authority, so the readers get its deltas.
      write(
        rig,
        { kind: "rename-artifact", artifactId: "q", title: "Q2" },
        "c2",
      );

      expect(drawnIds(rig)).toEqual(["c2"]);
      expect(Object.fromEntries(rig.overlay.writes().childDeltas)).toEqual({});
    });
  });
});

describe("a write waiting for its baseline under another authority's tombstone", () => {
  /** A rename begun while no raw row shows the artifact, so it waits for its baseline. */
  function waiting(): { readonly rig: Rig; readonly first: string } {
    const rig = openRig([]);
    const first = rig.authority();
    rig.scope = { authorityEpoch: first, cycle: 1 };
    write(rig, renameTo("A"), "c1");
    expect(drawnIds(rig)).toEqual([]);
    return { rig, first };
  }
  const drawnIds = (rig: Rig): string[] => [
    ...rig.overlay.writes().overlay.keys(),
  ];

  it("is not dropped by the second authority's deletion of the id, and takes its baseline once its own authority lists the artifact", () => {
    const { rig, first } = waiting();

    rig.lane.changeAuthorityEpoch("authority-2");
    rig.settle();
    rig.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
    rig.settle();
    rig.lane.remove([markerOf(ARTIFACT)]);
    rig.settle();
    rig.pin(ARTIFACT);
    expect(rig.port.read(ARTIFACT)?.state).toBe("deleted");
    rig.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
    rig.settle();

    rig.lane.changeAuthorityEpoch(first);
    rig.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
    rig.settle();
    rig.scope = { authorityEpoch: first, cycle: 1 };
    rig.settle();

    expect(drawnIds(rig)).toEqual(["c1"]);
  });

  it("is dropped by its own authority's deletion of the id", () => {
    const { rig } = waiting();

    rig.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
    rig.settle();
    rig.lane.remove([markerOf(ARTIFACT)]);
    rig.settle();
    rig.pin(ARTIFACT);
    expect(rig.port.read(ARTIFACT)?.state).toBe("deleted");

    rig.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
    rig.settle();
    expect(drawnIds(rig)).toEqual([]);
  });
});

describe("a committed move's path veto on main, kept apart from its command and hold", () => {
  const ROW = [
    entryOf("x", {}),
    entryOf("p", {}),
    entryOf("q", {}),
    entryOf("r", {}),
    entryOf("y", {}),
  ];
  const moveX = (parentId: string): LaneWriteIntent => ({
    kind: "reparent-artifact",
    artifactId: "x",
    parentId,
  });
  const throughX: LaneWriteIntent = {
    kind: "reparent-artifact",
    artifactId: "y",
    parentId: "x",
  };
  const gone = (
    id: string,
    parentId: string,
  ): CommandRecord<EpicWriteCommandIntent> =>
    command(id, moveX(parentId), "superseded", "settled");

  function opened(): Rig {
    const rig = openRig(ROW);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    for (const id of ["x", "p", "q", "r", "y"]) rig.pin(id);
    return rig;
  }

  /**
   * The transport takes x→p, which is acknowledged, on a replacement if
   * `replaced`.
   */
  function acknowledgedMove(rig: Rig, replaced: boolean): void {
    const first = begin(rig.overlay, moveX("p"));
    first.stamp("c1");
    takeAs(rig, "c1", moveX("p"), first);
    if (replaced) {
      rig.lane.remove([markerOf("x")]);
      rig.settle();
      rig.lane.upsert([entryOf("x", { createdAt: 2 })]);
      rig.settle();
    }
    rig.overlay.applied("c1", 1);
    rig.overlay.followCommands([committed(moveX("p"), "c1")]);
  }

  it("stands after the queue supersedes the move on a replacement, until 30 s from its commit", () => {
    const rig = opened();
    acknowledgedMove(rig, true);
    rig.overlay.followCommands([gone("c1", "p")]);

    expect(rig.overlay.begin(throughX)).toBeNull();
    rig.advance(29_999);
    expect(rig.overlay.begin(throughX)).toBeNull();
    rig.advance(1);
    expect(rig.overlay.begin(throughX)).not.toBeNull();
  });

  it("stands after the queue no longer lists the move, until its bound", () => {
    const rig = opened();
    acknowledgedMove(rig, true);
    rig.overlay.followCommands([]);

    expect(rig.overlay.begin(throughX)).toBeNull();
    rig.advance(30_000);
    expect(rig.overlay.begin(throughX)).not.toBeNull();
  });

  it("is not taken again when its command stays listed past the bound and the queue publishes later", () => {
    const rig = opened();
    acknowledgedMove(rig, false);
    rig.advance(30_001);
    expect(rig.overlay.begin(throughX)).not.toBeNull();

    // Cannot kill "end forgets while listed": main takes vetoes only from holds, and the committed hold ends at this same bound.
    rig.overlay.followCommands([committed(moveX("p"), "c1")]);

    expect(rig.overlay.begin(throughX)).not.toBeNull();
  });

  it("is not lifted by a peer's parent, but by an answer that shows the move's own, which stays shown after the command is superseded", () => {
    const rig = opened();
    acknowledgedMove(rig, false);
    rig.lane.upsert([entryOf("x", { parentId: "q" })]);
    rig.settle();
    expect(rig.overlay.begin(throughX)).toBeNull();

    rig.lane.upsert([entryOf("x", { parentId: "p" })]);
    rig.settle();
    rig.lane.upsert([entryOf("x", { parentId: "q" })]);
    rig.settle();
    expect(rig.overlay.begin(throughX)).not.toBeNull();
    rig.overlay.followCommands([gone("c1", "p")]);

    expect(rig.overlay.begin(throughX)).not.toBeNull();
  });

  it("lifts the veto on an answer heard after the move was dismissed, before its bound", () => {
    const rig = opened();
    acknowledgedMove(rig, false);
    rig.overlay.followCommands([]);

    rig.lane.upsert([entryOf("x", { parentId: "p" })]);
    rig.settle();
    rig.lane.upsert([entryOf("x", { parentId: "q" })]);
    rig.settle();

    expect(rig.overlay.begin(throughX)).not.toBeNull();
  });

  describe("an answer heard before the transport took the move, with its hold and command gone", () => {
    const ROW_UNDER_Y = [
      entryOf("x", { parentId: "y" }),
      entryOf("y", {}),
      entryOf("p", {}),
      entryOf("q", {}),
      entryOf("z", {}),
    ];
    const toY = moveX("y");
    const throughXFromZ: LaneWriteIntent = {
      kind: "reparent-artifact",
      artifactId: "z",
      parentId: "x",
    };

    /**
     * The transport takes x→p then x→y before x's pin changes, both are
     * acknowledged and dismissed, and an unrelated rename of x is stamped.
     */
    function dismissedBackToY(): Rig {
      const rig = openRig(ROW_UNDER_Y);
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
      for (const id of ["x", "y", "p", "q", "z"]) rig.pin(id);
      const first = begin(rig.overlay, moveX("p"));
      first.stamp("c1");
      takeAs(rig, "c1", moveX("p"), first);
      const second = begin(rig.overlay, toY);
      second.stamp("c2");
      takeAs(rig, "c2", toY, second);
      rig.overlay.applied("c1", 1);
      rig.overlay.applied("c2", 1);
      rig.overlay.followCommands([
        committed(moveX("p"), "c1"),
        committed(toY, "c2"),
      ]);
      rig.overlay.followCommands([]);
      write(rig, renameTo("renamed"), "c3");
      return rig;
    }

    it("is not numbered again as the move's show, so the veto stands while the pin shows another parent", () => {
      const rig = dismissedBackToY();

      rig.lane.upsert([entryOf("x", { parentId: "p" })]);
      rig.settle();

      expect(rig.overlay.begin(throughXFromZ)).toBeNull();
    });

    it("lifts the veto once the pin answers the move's parent after its mark", () => {
      const rig = dismissedBackToY();
      rig.lane.upsert([entryOf("x", { parentId: "p" })]);
      rig.settle();
      rig.lane.upsert([entryOf("x", { parentId: "y" })]);
      rig.settle();
      rig.lane.upsert([entryOf("x", { parentId: "q" })]);
      rig.settle();

      expect(rig.overlay.begin(throughXFromZ)).not.toBeNull();
    });
  });

  describe("the pin a standing veto holds", () => {
    /** x's pin is held by the move alone: no tile holds it, and its dismissal as superseded releases the move's own holds. */
    function openedForTheMoveAlone(): Rig {
      const rig = openRig(ROW);
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
      for (const id of ["p", "q", "r", "y"]) rig.pin(id);
      return rig;
    }
    const unpinnedX = (rig: Rig, from: number): boolean =>
      rig.lane.session.sentFrames
        .slice(from)
        .some(
          (frame) => frame.kind === "unpin" && frame.artifactIds.includes("x"),
        );

    it("is held across the release of the move's hold, and given up once an answer shows the move", () => {
      const rig = openedForTheMoveAlone();
      acknowledgedMove(rig, false);
      const from = rig.lane.session.sentFrames.length;

      rig.overlay.followCommands([gone("c1", "p")]);
      rig.settle();
      expect(unpinnedX(rig, from)).toBe(false);

      rig.lane.upsert([entryOf("x", { parentId: "p" })]);
      rig.settle();
      expect(unpinnedX(rig, from)).toBe(true);
    });

    const outstandingX = (rig: Rig): number =>
      (rig.holds.acquired.get("x") ?? 0) - (rig.holds.released.get("x") ?? 0);

    it("is released exactly once at its bound, with no records change or publication in between", () => {
      const rig = openedForTheMoveAlone();
      acknowledgedMove(rig, false);
      rig.overlay.followCommands([gone("c1", "p")]);
      rig.settle();
      expect(outstandingX(rig)).toBe(1);

      rig.advance(30_000);

      expect(outstandingX(rig)).toBe(0);
      expect(rig.holds.extraReleases).toBe(0);
    });

    it("is kept when an older veto of the same artifact ends at its bound, until the newer one's own", () => {
      const rig = openedForTheMoveAlone();
      acknowledgedMove(rig, true);
      rig.advance(10_000);
      // The artifact now under the id is another one, so the new move does not retire the old.
      const second = begin(rig.overlay, moveX("r"));
      second.stamp("c2");
      takeAs(rig, "c2", moveX("r"), second);
      rig.overlay.applied("c2", 1);
      rig.overlay.followCommands([
        committed(moveX("p"), "c1"),
        committed(moveX("r"), "c2"),
      ]);
      rig.overlay.followCommands([gone("c1", "p"), gone("c2", "r")]);
      rig.settle();
      const from = rig.lane.session.sentFrames.length;

      rig.advance(20_000);
      rig.settle();
      expect(unpinnedX(rig, from)).toBe(false);

      rig.advance(10_000);
      rig.settle();
      expect(unpinnedX(rig, from)).toBe(true);
    });

    describe("a veto no answer can show", () => {
      const outstanding = (rig: Rig): number =>
        (rig.holds.acquired.get("x") ?? 0) - (rig.holds.released.get("x") ?? 0);

      const acquiredX = (rig: Rig): number => rig.holds.acquired.get("x") ?? 0;

      /** The path through x stays refused until the bound, and no pin of x was taken for the veto, even for a moment. */
      function expectRefusedWithoutAPin(
        rig: Rig,
        acquiredBefore: number,
      ): void {
        rig.overlay.followCommands([gone("c1", "r")]);
        rig.settle();
        expect(outstanding(rig)).toBe(0);
        expect(acquiredX(rig)).toBe(acquiredBefore);
        expect(rig.overlay.begin(throughX)).toBeNull();
        rig.advance(29_999);
        expect(rig.overlay.begin(throughX)).toBeNull();
        rig.advance(1);
        expect(rig.overlay.begin(throughX)).not.toBeNull();
      }

      it("holds no pin when its move was made with no raw row of the artifact, and is refused until its bound", () => {
        const rig = openedForTheMoveAlone();
        rig.lane.remove([markerOf("x")]);
        rig.settle();
        const start = begin(rig.overlay, moveX("r"));
        start.stamp("c1");
        rig.lane.upsert([entryOf("x", {})]);
        rig.settle();
        takeAs(rig, "c1", moveX("r"), start);
        expect(start.identity).toBeNull();
        rig.overlay.applied("c1", 1);
        const acquiredBefore = acquiredX(rig);
        rig.overlay.followCommands([committed(moveX("r"), "c1")]);

        expectRefusedWithoutAPin(rig, acquiredBefore);
      });

      it("gives up the pin an older showable veto took once an answer shows it, though a newer veto of the artifact with no identity stands", () => {
        const rig = openedForTheMoveAlone();
        const first = begin(rig.overlay, moveX("p"));
        first.stamp("c1");
        takeAs(rig, "c1", moveX("p"), first);
        rig.overlay.applied("c1", 1);
        rig.overlay.followCommands([committed(moveX("p"), "c1")]);
        rig.overlay.followCommands([gone("c1", "p")]);
        rig.lane.remove([markerOf("x")]);
        rig.settle();
        // Begun with no raw row of x and no earlier write of its field to take an identity from, so with none: it does not retire the first.
        const second = begin(rig.overlay, moveX("r"));
        second.stamp("c2");
        rig.lane.upsert([entryOf("x", {})]);
        rig.settle();
        takeAs(rig, "c2", moveX("r"), second);
        expect(second.identity).toBeNull();
        rig.overlay.applied("c2", 1);
        rig.overlay.followCommands([
          gone("c1", "p"),
          committed(moveX("r"), "c2"),
        ]);
        rig.overlay.followCommands([gone("c1", "p"), gone("c2", "r")]);
        rig.settle();
        const from = rig.lane.session.sentFrames.length;
        expect(unpinnedX(rig, from)).toBe(false);

        rig.lane.upsert([entryOf("x", { parentId: "p" })]);
        rig.settle();

        expect(unpinnedX(rig, from)).toBe(true);
        expect(outstanding(rig)).toBe(0);
        // With its pin given up and no level listing x, nothing says where x is, so the path is refused whatever the vetoes say.
        expect(rig.overlay.begin(throughX)).toBeNull();

        // A tile pins x again: it is under p, which the second veto, still standing, denies.
        rig.pin("x");
        rig.advance(29_999);
        expect(rig.overlay.begin(throughX)).toBeNull();
        rig.advance(1);
        expect(rig.overlay.begin(throughX)).not.toBeNull();
      });

      it("holds no pin when the move was never marked, and is refused until its bound", () => {
        const rig = openedForTheMoveAlone();
        const start = begin(rig.overlay, moveX("r"));
        start.stamp("c1");
        const acquiredBefore = acquiredX(rig);
        rig.overlay.followCommands([committed(moveX("r"), "c1")]);

        expectRefusedWithoutAPin(rig, acquiredBefore);
      });
    });

    it("is given up at the bound of a veto no answer showed, with nothing else changed", () => {
      const rig = openedForTheMoveAlone();
      acknowledgedMove(rig, false);
      rig.overlay.followCommands([gone("c1", "p")]);
      rig.settle();
      const from = rig.lane.session.sentFrames.length;

      rig.advance(29_999);
      rig.settle();
      expect(unpinnedX(rig, from)).toBe(false);

      rig.advance(1);
      rig.settle();
      expect(unpinnedX(rig, from)).toBe(true);
    });
  });

  it("is decided by the latest committed move: a shown one lifts the earlier unshown one, dismissed or not", () => {
    for (const dismiss of [false, true]) {
      const rig = opened();
      const first = begin(rig.overlay, moveX("p"));
      first.stamp("c1");
      takeAs(rig, "c1", moveX("p"), first);
      rig.overlay.applied("c1", 1);
      rig.overlay.followCommands([committed(moveX("p"), "c1")]);
      const second = begin(rig.overlay, moveX("r"));
      second.stamp("c2");
      takeAs(rig, "c2", moveX("r"), second);
      rig.lane.upsert([entryOf("x", { parentId: "r" })]);
      rig.settle();
      rig.overlay.applied("c2", 1);
      rig.overlay.followCommands([
        committed(moveX("p"), "c1"),
        { ...committed(moveX("r"), "c2"), issuedAtMs: 1 },
      ]);
      if (dismiss) {
        rig.overlay.followCommands([committed(moveX("p"), "c1")]);
      }

      expect(rig.overlay.begin(throughX)).not.toBeNull();
      rig.advance(30_001);
      expect(rig.overlay.begin(throughX)).not.toBeNull();
    }
  });
});

describe("a replacement that overlaps a move's attempt", () => {
  const ROW = [entryOf("x", {}), entryOf("p", {}), entryOf("y", {})];
  const toP: LaneWriteIntent = {
    kind: "reparent-artifact",
    artifactId: "x",
    parentId: "p",
  };
  const throughX: LaneWriteIntent = {
    kind: "reparent-artifact",
    artifactId: "y",
    parentId: "x",
  };
  const REPLACEMENT = [entryOf("x", { createdAt: 2 })];

  /**
   * The transport takes x→p, which is acknowledged; the pin of x goes pending
   * while a current range lists the replacement at the root, before the host
   * applied the attempt, after it, or not at all: whether a move of y through
   * x may begin.
   */
  function beginsThroughX(
    pendingAt: "before the reply" | "after the reply",
    appliedReported: boolean,
  ): boolean {
    const rig = openRig(ROW);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    for (const id of ["x", "p", "y"]) rig.pin(id);
    const first = begin(rig.overlay, toP);
    first.stamp("c1");
    takeAs(rig, "c1", toP, first);
    if (pendingAt === "before the reply") rig.reopenHoldingPins(REPLACEMENT);
    if (appliedReported) rig.overlay.applied("c1", 1);
    rig.overlay.followCommands([committed(toP, "c1")]);
    if (pendingAt === "after the reply") rig.reopenHoldingPins(REPLACEMENT);
    rig.settle();
    expect(rig.port.pinnedRow("x")).toBeNull();
    expect(rig.port.listedArtifact("x")?.createdAt).toBe(2);
    return rig.overlay.begin(throughX) !== null;
  }

  it("keeps the veto of the move when the pin was pending as the host applied it, since the request may have landed on the replacement", () => {
    expect(beginsThroughX("before the reply", true)).toBe(false);
  });

  it("lets a move through the replacement begin when the pin goes pending only after the reply", () => {
    expect(beginsThroughX("after the reply", true)).toBe(true);
  });

  it("vetoes when the reply is never reported as applied, though the pin showed the artifact", () => {
    expect(beginsThroughX("after the reply", false)).toBe(false);
  });

  /** What main saw as the reply came back is what it judges by, whatever the pin does next. */
  describe("the sighting the reply carries", () => {
    function acknowledged(
      hook: (rig: Rig) => void,
      attempt: number,
    ): { readonly rig: Rig; readonly sighting: LaneReplySighting | null } {
      const rig = openRig(ROW);
      rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
      rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
      for (const id of ["x", "p", "y"]) rig.pin(id);
      const first = begin(rig.overlay, toP);
      first.stamp("c1");
      takeAs(rig, "c1", toP, first);
      hook(rig);
      const sighting = rig.overlay.applied("c1", attempt);
      rig.overlay.followCommands([committed(toP, "c1")]);
      rig.reopenHoldingPins(REPLACEMENT);
      return { rig, sighting };
    }

    it("is what the artifact's pin showed as the reply came back, under the current record mode", () => {
      const { sighting } = acknowledged(() => undefined, 1);

      expect(sighting).toMatchObject({
        attempt: 1,
        heardUnder: { cycle: 1 },
        answer: { state: "live", identity: { kind: "spec", createdAt: 1 } },
      });
    });

    it("is none for an attempt main did not mark, and the move is then never exempted", () => {
      const { rig, sighting } = acknowledged(() => undefined, 2);

      expect(sighting).toBeNull();
      expect(rig.overlay.begin(throughX)).toBeNull();
    });

    it.each([
      [
        "the pin went pending",
        (rig: Rig) => {
          rig.reopenHoldingPins(REPLACEMENT);
        },
      ],
      [
        "no record mode was current",
        (rig: Rig) => {
          rig.scope = null;
        },
      ],
      [
        "the artifact was deleted",
        (rig: Rig) => {
          rig.lane.remove([markerOf("x")]);
          rig.settle();
        },
      ],
      [
        "the pin already showed another artifact",
        (rig: Rig) => {
          rig.lane.upsert(REPLACEMENT);
          rig.settle();
        },
      ],
    ])(
      "never exempts the move when, as the reply came back, %s",
      (_label, hook) => {
        const { rig } = acknowledged(hook, 1);

        expect(rig.overlay.begin(throughX)).toBeNull();
      },
    );
  });
});

describe("a replacement under the id of an artifact with a write in flight", () => {
  const drawnOn = (rig: Rig, createdAt: number): string =>
    drawnIndexArtifact(
      entryOf(ARTIFACT, { title: "base", createdAt }).artifact,
      rig.overlay.writes(),
    ).title;

  /**
   * A rename of the first artifact is in flight when the lane reopens with
   * the replacement under its id: the root's range lists it while the pin has
   * no answer. `second` renames the row that range lists, `null` for none.
   */
  function reopened(first: string, second: string | null): Rig {
    const rig = openRig([entryOf(ARTIFACT, { title: "base" })]);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    rig.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    rig.pin(ARTIFACT);
    write(rig, renameTo(first), "c1");
    rig.reopenHoldingPins([entryOf(ARTIFACT, { title: "base", createdAt: 2 })]);
    expect(rig.port.pinnedRow(ARTIFACT)).toBeNull();
    expect(rig.port.listedArtifact(ARTIFACT)?.createdAt).toBe(2);
    if (second !== null) begin(rig.overlay, renameTo(second)).stamp("c2");
    return rig;
  }

  it("draws a pending write on its own artifact's row only, while the pin has no answer", () => {
    const rig = reopened("A", null);

    expect(drawnOn(rig, 1)).toBe("A");
    expect(drawnOn(rig, 2)).toBe("base");
  });

  it("drops the first artifact's write on the replacement's first pin, and keeps the write made on the replacement", () => {
    const rig = reopened("A", "B");
    expect(drawnOn(rig, 2)).toBe("B");

    rig.answerPins();

    expect(drawnOn(rig, 2)).toBe("B");
    expect(drawnOn(rig, 1)).toBe("base");
  });

  it("drops the write made on the replacement when the first pin shows the first artifact, and keeps the first artifact's own", () => {
    const rig = reopened("A", "B");
    rig.lane.upsert([entryOf(ARTIFACT, { title: "base", createdAt: 1 })]);

    rig.answerPins();

    expect(drawnOn(rig, 1)).toBe("A");
    expect(drawnOn(rig, 2)).toBe("base");
  });

  it("does not refuse a rename of the replacement to the value the first artifact's write is drawing", () => {
    const rig = reopened("B", null);

    expect(rig.overlay.begin(renameTo("B"))).not.toBeNull();
  });
});

describe("the veto of a path through a moved artifact, after a later move was shown", () => {
  const ROW = [
    entryOf("x", {}),
    entryOf("p", {}),
    entryOf("q", {}),
    entryOf("r", {}),
    entryOf("z", {}),
  ];
  const moveX = (parentId: string): LaneWriteIntent => ({
    kind: "reparent-artifact",
    artifactId: "x",
    parentId,
  });
  const throughX: LaneWriteIntent = {
    kind: "reparent-artifact",
    artifactId: "z",
    parentId: "x",
  };

  /**
   * x→p is acknowledged and never shown, x→r is shown and acknowledged, and
   * a peer puts x under q: whether a move through x under q may begin, after
   * the queue dismisses x→r or not, and whether x→r's show and the peer's
   * move came before the queue named its hold.
   */
  function beginsThroughX(
    dismissSecond: boolean,
    showBeforeStamp: boolean,
  ): boolean {
    const rig = openRig(ROW);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["x", "p", "q", "r", "z"]) rig.pin(id);
    const first = begin(rig.overlay, moveX("p"));
    first.stamp("c1");
    takeAs(rig, "c1", moveX("p"), first);
    const second = begin(rig.overlay, moveX("r"));
    if (!showBeforeStamp) second.stamp("c2");
    takeAs(rig, "c2", moveX("r"), second);
    rig.lane.upsert([entryOf("x", { parentId: "r" })]);
    rig.settle();
    rig.lane.upsert([entryOf("x", { parentId: "q" })]);
    rig.settle();
    if (showBeforeStamp) second.stamp("c2");
    rig.overlay.followCommands([
      committed(moveX("p"), "c1"),
      committed(moveX("r"), "c2"),
    ]);
    rig.settle();
    if (dismissSecond) {
      rig.overlay.followCommands([committed(moveX("p"), "c1")]);
      rig.settle();
    }
    return rig.overlay.begin(throughX) !== null;
  }

  it.each([
    ["while the shown move is listed", false, false],
    ["after the queue dismisses the shown move", true, false],
    [
      "when the show and the peer's move came before the queue named the hold",
      false,
      true,
    ],
  ] as const)("lets the path begin %s", (_label, dismissSecond, early) => {
    expect(beginsThroughX(dismissSecond, early)).toBe(true);
  });
});

describe("an earlier committed move on another incarnation of the id", () => {
  const ROW = [
    entryOf("x", {}),
    entryOf("p", {}),
    entryOf("q", {}),
    entryOf("y", {}),
  ];
  const toP: LaneWriteIntent = {
    kind: "reparent-artifact",
    artifactId: "x",
    parentId: "p",
  };
  const throughX: LaneWriteIntent = {
    kind: "reparent-artifact",
    artifactId: "y",
    parentId: "x",
  };

  /**
   * x→p is held with nothing showing it, and x then stands under q as
   * `createdAt`'s artifact: whether a move of y through x may begin.
   */
  function beginsThroughXUnderQ(createdAt: number, committedMove: boolean) {
    const rig = openRig(ROW);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of ["x", "p", "q", "y"]) rig.pin(id);
    const first = begin(rig.overlay, toP);
    first.stamp("c1");
    takeAs(rig, "c1", toP, first);
    if (committedMove) rig.overlay.applied("c1", 1);
    rig.overlay.followCommands([
      committedMove
        ? committed(toP, "c1")
        : command("c1", toP, "pending", "sending"),
    ]);
    rig.lane.remove([markerOf("x")]);
    rig.settle();
    rig.lane.upsert([entryOf("x", { parentId: "q", createdAt })]);
    rig.settle();
    return rig.overlay.begin(throughX) !== null;
  }

  it("does not veto a path through the replacement, though it still vetoes the artifact it was made on", () => {
    expect(beginsThroughXUnderQ(2, true)).toBe(true);
    expect(beginsThroughXUnderQ(1, true)).toBe(false);
  });

  it("still vetoes a path through the replacement while the move is pending, since its request names only the id", () => {
    expect(beginsThroughXUnderQ(2, false)).toBe(false);
  });
});

describe("the last check before a request goes out", () => {
  const PATH = [
    entryOf("r", {}),
    entryOf("p", { parentId: "r" }),
    entryOf(ARTIFACT, {}),
  ];

  /** A move into `p`, under `r`, queued and stamped, and the lane its intent carries. */
  function queuedMove(): {
    readonly rig: Rig;
    readonly lane: LaneWriteAdmission;
  } {
    const rig = openRig(PATH);
    rig.scope = { authorityEpoch: rig.authority(), cycle: 1 };
    for (const id of [ARTIFACT, "p", "r"]) rig.pin(id);
    const start = begin(rig.overlay, moveTo("p"));
    start.stamp("c1");
    rig.settle();
    return { rig, lane: admissionOf(rig, start) };
  }

  it("shows a move's whole destination path in its intent", () => {
    const { lane } = queuedMove();

    expect(lane.destinationChain).toEqual([
      {
        artifactId: "p",
        identity: { kind: "spec", createdAt: 1 },
        parentId: "r",
      },
      {
        artifactId: "r",
        identity: { kind: "spec", createdAt: 1 },
        parentId: null,
      },
    ]);
  });

  it("marks an attempt the transport took with the newest answer it had heard", () => {
    const { rig, lane } = queuedMove();

    rig.overlay.handedOff("c1", 1, moveTo("p"), lane);

    const evidence = rig.evidence.at(-1);
    const newest = Math.max(
      ...rig.evidence.flatMap((batch) => batch.pins.map((pin) => pin.seq)),
    );
    expect(evidence?.dispatches).toEqual([
      { commandId: "c1", attempt: 1, observedThrough: newest },
    ]);
  });

  it("keeps the first mark of an attempt the transport takes again", () => {
    const { rig, lane } = queuedMove();
    const marks = () => rig.evidence.flatMap((batch) => batch.dispatches);
    rig.overlay.handedOff("c1", 1, moveTo("p"), lane);
    const first = marks();
    expect(first).toHaveLength(1);

    rig.lane.upsert([entryOf(ARTIFACT, { title: "renamed by a peer" })]);
    rig.settle();
    const newest = Math.max(
      ...rig.evidence.flatMap((batch) => batch.pins.map((pin) => pin.seq)),
    );
    expect(newest).toBeGreaterThan(first[0].observedThrough);
    rig.overlay.handedOff("c1", 1, moveTo("p"), lane);
    expect(marks()).toEqual(first);

    // A new cycle sends every mark main holds again.
    rig.scope = { authorityEpoch: rig.authority(), cycle: 2 };
    rig.overlay.recordModeChanged();

    expect(rig.evidence.at(-1)?.dispatches).toEqual(first);
  });

  it.each([
    ["an ancestor is deleted", (rig: Rig) => rig.lane.remove([markerOf("p")])],
    [
      "an ancestor has another parent",
      (rig: Rig) => rig.lane.upsert([entryOf("p", { parentId: "elsewhere" })]),
    ],
    [
      "an ancestor is another artifact",
      (rig: Rig) =>
        rig.lane.upsert([entryOf("p", { parentId: "r", createdAt: 9 })]),
    ],
    [
      "the moved artifact is deleted",
      (rig: Rig) => rig.lane.remove([markerOf(ARTIFACT)]),
    ],
    [
      "the moved artifact is another artifact",
      (rig: Rig) => rig.lane.upsert([entryOf(ARTIFACT, { createdAt: 9 })]),
    ],
    [
      "the pins answer for another authority",
      (rig: Rig) => rig.lane.changeAuthorityEpoch("another-authority"),
    ],
  ])("refuses the attempt, and marks nothing, when %s", (_label, change) => {
    const { rig, lane } = queuedMove();
    rig.overlay.handedOff("c1", 1, moveTo("p"), lane);
    change(rig);
    rig.settle();

    expect(rig.overlay.standing("c1", moveTo("p"), lane, null)).toBe("refuse");

    // A resend under a new cycle carries the first attempt's mark only.
    rig.scope = { authorityEpoch: rig.scope?.authorityEpoch ?? "", cycle: 2 };
    rig.overlay.recordModeChanged();
    expect(rig.evidence.at(-1)?.dispatches.map((mark) => mark.attempt)).toEqual(
      [1],
    );
  });

  it("lets a move go whose ancestor has no current answer, and refuses one whose ancestor is answered under another parent", () => {
    const { rig, lane } = queuedMove();
    rig.lane.upsert([entryOf("p", { parentId: "elsewhere" })]);
    rig.settle();
    rig.lane.setIndexConfirmed(false);
    rig.settle();
    rig.lane.mode = "queued";
    rig.lane.setIndexConfirmed(true);
    rig.settle();
    expect(rig.port.answerConfirmed("p")).toBe(false);
    expect(rig.port.pinnedRow("p")?.artifact.parentId).toBe("elsewhere");

    expect(rig.overlay.standing("c1", moveTo("p"), lane, null)).toBe("send");

    rig.lane.flush();
    rig.settle();
    expect(rig.port.answerConfirmed("p")).toBe(true);
    expect(rig.overlay.standing("c1", moveTo("p"), lane, null)).toBe("refuse");
  });
});

describe("a write the overlay refuses", () => {
  const ENTRIES = [
    entryOf(ARTIFACT, { title: "base" }),
    entryOf("kid", { parentId: ARTIFACT }),
    entryOf("q", {}),
  ];

  function shown(): Rig {
    const rig = openRig(ENTRIES);
    for (const id of [ARTIFACT, "kid", "q"]) rig.pin(id);
    return rig;
  }

  it.each([
    ["a rename to the title already shown", renameTo("base")],
    ["a move into its own subtree", moveTo("kid")],
    ["a move to an artifact no raw row shows", moveTo("ghost")],
  ])("refuses %s, and holds no pin for it", (_label, intent) => {
    const rig = shown();
    const acquired = new Map(rig.holds.acquired);

    expect(rig.overlay.begin(intent)).toBeNull();

    expect(rig.holds.acquired).toEqual(acquired);
  });

  it("refuses a rename to the value another write of the artifact already draws", () => {
    const rig = shown();
    write(rig, renameTo("one"), "c1");

    expect(rig.overlay.begin(renameTo("one"))).toBeNull();
  });

  it("starts a move to the root with an empty path, and a move under a shown artifact", () => {
    const rig = shown();

    expect(
      rig.overlay.begin({
        kind: "reparent-artifact",
        artifactId: "kid",
        parentId: null,
      })?.destinationChain,
    ).toEqual([]);
    expect(rig.overlay.begin(moveTo("q"))?.destinationChain).toEqual([
      {
        artifactId: "q",
        identity: { kind: "spec", createdAt: 1 },
        parentId: null,
      },
    ]);
  });
});
