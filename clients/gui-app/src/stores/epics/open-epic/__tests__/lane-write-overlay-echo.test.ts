/**
 * A write made on the value the pin echoed of its chain: the overlay anchors
 * it on that echo, so the pin still showing the echo while the write lands
 * unanswered is stale and not a peer's, and a pin that moves off its echo to
 * anything but a later write's target is a peer's.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  drawnIndexArtifact,
  type IndexWrites,
} from "@/stores/epics/artifact-index/index-write-overlay";
import {
  createLaneWriteOverlay,
  type LaneWriteOverlay,
} from "../lane-write-overlay";
import type {
  EpicWriteCommandIntent,
  LaneWriteIntent,
} from "../runtime/epic-write-command";
import { openLaneRecords, type LaneRecords } from "./lane-write-rig";

const ARTIFACT = "doc-1";
const TTL_MS = 30_000;

const records: LaneRecords[] = [];
const overlays: LaneWriteOverlay[] = [];

interface Rig extends LaneRecords {
  readonly overlay: LaneWriteOverlay;
  readonly published: IndexWrites[];
}

function openRig(title: string): Rig {
  const base = openLaneRecords([entryOf(ARTIFACT, { title })]);
  records.push(base);
  const published: IndexWrites[] = [];
  const overlay = createLaneWriteOverlay({
    records: base.port,
    scheduler: base.scheduler,
    publish: (writes) => published.push(writes),
    scope: () => null,
    observe: () => undefined,
  });
  overlays.push(overlay);
  base.pin(ARTIFACT);
  return { ...base, overlay, published };
}

afterEach(() => {
  for (const overlay of overlays.splice(0)) overlay.dispose();
  for (const lane of records.splice(0)) lane.dispose();
});

function renameTo(title: string): LaneWriteIntent {
  return { kind: "rename-artifact", artifactId: ARTIFACT, title };
}

function committed(
  intent: EpicWriteCommandIntent,
  commandId: string,
): CommandRecord<EpicWriteCommandIntent> {
  return {
    commandId,
    intent,
    state: "committed",
    delivery: "settled",
    issuedAtMs: 0,
    attempts: 1,
    expectedEntityVersion: null,
    resolution: null,
  };
}

/** Renames from the pin's row as the queue admits it: begun, then stamped. */
function stampRename(rig: Rig, title: string, commandId: string): void {
  const start = rig.overlay.begin(renameTo(title));
  if (start === null) throw new Error("the overlay refused the write");
  start.stamp(commandId);
  rig.settle();
}

/** The queue's commit of the rename `stampRename` stamped. */
function commit(rig: Rig, title: string, commandId: string): void {
  rig.overlay.followCommands([committed(renameTo(title), commandId)]);
  rig.settle();
}

/** The pin's answer, as a peer or our own echo sets it. */
function pinShows(rig: Rig, title: string, createdAt: number): void {
  rig.lane.upsert([entryOf(ARTIFACT, { title, createdAt })]);
  rig.settle();
}

/** The title a reader of the pin draws. */
function drawnOnPin(rig: Rig): string {
  const pinned = rig.port.pinnedRow(ARTIFACT);
  if (pinned === null) throw new Error("the pin has no answer");
  return drawnIndexArtifact(pinned.artifact, rig.overlay.writes()).title;
}

/** The title a reader of a level row listing `title` draws. */
function drawnOnLevelRow(rig: Rig, title: string): string {
  return drawnIndexArtifact(
    entryOf(ARTIFACT, { title }).artifact,
    rig.overlay.writes(),
  ).title;
}

/** A rig whose rename A landed and was echoed by the pin. */
function echoedA(): Rig {
  const rig = openRig("base");
  stampRename(rig, "A", "c1");
  commit(rig, "A", "c1");
  pinShows(rig, "A", 1);
  return rig;
}

/** `echoedA`, then AB stamped and committed with the pin still showing "A". */
function committedAB(): Rig {
  const rig = echoedA();
  stampRename(rig, "AB", "c2");
  commit(rig, "AB", "c2");
  return rig;
}

/** The pin has echoed AB, and ABC is stamped and committed with the pin still at AB. */
function committedABC(): Rig {
  const rig = committedAB();
  pinShows(rig, "AB", 1);
  stampRename(rig, "ABC", "c3");
  commit(rig, "ABC", "c3");
  return rig;
}

/** `echoedA`, AB committed, ABC stamped with the pin still at "A", then the pin shows "AB" while ABC is unanswered. */
function prefixEchoed(): Rig {
  const rig = echoedA();
  stampRename(rig, "AB", "c2");
  commit(rig, "AB", "c2");
  stampRename(rig, "ABC", "c3");
  pinShows(rig, "AB", 1);
  return rig;
}

describe("a write made on the value the pin echoed", () => {
  it("stays drawn once committed while the pin still shows the echo, on the pin and on a level row listing it, and nothing is left once the pin echoes it", () => {
    const rig = committedAB();

    expect(rig.overlay.writes().overlay.size).toBe(2);
    expect(rig.overlay.writes().confirmed.get("c2")).toEqual(["A"]);
    expect(drawnOnPin(rig)).toBe("AB");
    expect(drawnOnLevelRow(rig, "A")).toBe("AB");

    pinShows(rig, "AB", 1);

    expect(drawnOnPin(rig)).toBe("AB");
    expect(drawnOnLevelRow(rig, "A")).toBe("AB");
    rig.advance(TTL_MS);
    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(rig.overlay.writes().confirmed.size).toBe(0);
  });

  it("drops the chain when a peer sets the pin back to an older value of it, and every reader draws that value", () => {
    const rig = committedABC();
    expect(drawnOnPin(rig)).toBe("ABC");

    pinShows(rig, "A", 1);

    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(rig.overlay.writes().confirmed.size).toBe(0);
    expect(drawnOnPin(rig)).toBe("A");
    expect(drawnOnLevelRow(rig, "A")).toBe("A");
  });

  it("does not take a level row still listing an older value for a peer's: it draws the newest write", () => {
    const rig = committedABC();

    expect(drawnOnLevelRow(rig, "A")).toBe("ABC");
    expect(drawnOnLevelRow(rig, "AB")).toBe("ABC");
    expect(rig.overlay.writes().overlay.size).toBe(3);
  });

  it("drops the chain when the pin shows the title from before the first write, once it has echoed past it", () => {
    const rig = committedAB();

    pinShows(rig, "base", 1);

    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(drawnOnPin(rig)).toBe("base");
    expect(drawnOnLevelRow(rig, "base")).toBe("base");
  });

  it("does not anchor a write on another artifact's echo under the same id and the same title", () => {
    const rig = echoedA();

    // The id is replaced by an artifact made later, titled the same.
    pinShows(rig, "A", 2);
    expect(rig.overlay.writes().overlay.size).toBe(0);
    stampRename(rig, "AB", "c2");

    expect(rig.overlay.writes().overlay.has("c2")).toBe(true);
    expect(rig.overlay.writes().confirmed.has("c2")).toBe(false);
  });

  it("anchors a write made on the echo of a carried write, as on any other", () => {
    const identity = { kind: "spec", createdAt: 1 } as const;
    const rig = openRig("One");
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
    rig.overlay.followCommands([committed(two, "c2")]);
    rig.settle();
    expect(rig.overlay.writes().confirmed.get("c2")).toEqual(["One"]);

    pinShows(rig, "Two", 1);
    stampRename(rig, "Three", "c3");
    commit(rig, "Three", "c3");

    expect(rig.overlay.writes().confirmed.get("c3")).toEqual(["Two"]);
    expect(drawnOnPin(rig)).toBe("Three");
    expect(drawnOnLevelRow(rig, "Two")).toBe("Three");
  });

  it("holds for the 30 s bound after its last write lands, and no longer: a level row listing the echo then draws it", () => {
    const rig = committedAB();

    rig.advance(TTL_MS - 1);
    expect(rig.overlay.writes().overlay.size).toBe(2);
    expect(drawnOnLevelRow(rig, "A")).toBe("AB");

    rig.advance(1);

    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(drawnOnLevelRow(rig, "A")).toBe("A");
  });
});

describe("the pin showing a landed write's target while a later write is unanswered", () => {
  it("echoes the chain up to it: ABC committed with the pin still at AB draws on the pin and on a level row listing AB, anchored on AB", () => {
    const rig = prefixEchoed();
    expect(drawnOnPin(rig)).toBe("ABC");

    commit(rig, "ABC", "c3");

    expect(rig.overlay.writes().confirmed.get("c3")).toEqual(["AB"]);
    expect(rig.overlay.writes().overlay.size).toBe(3);
    expect(drawnOnPin(rig)).toBe("ABC");
    expect(drawnOnLevelRow(rig, "AB")).toBe("ABC");

    pinShows(rig, "ABC", 1);

    expect(drawnOnPin(rig)).toBe("ABC");
    rig.advance(TTL_MS);
    expect(rig.overlay.writes().overlay.size).toBe(0);
  });

  it("is a peer's once every write has landed: AB first shown after ABC committed drops the chain", () => {
    const rig = echoedA();
    stampRename(rig, "AB", "c2");
    commit(rig, "AB", "c2");
    stampRename(rig, "ABC", "c3");
    commit(rig, "ABC", "c3");

    pinShows(rig, "AB", 1);

    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(drawnOnPin(rig)).toBe("AB");
  });

  it("drops the chain when a peer then sets the pin back to an older value", () => {
    const rig = prefixEchoed();
    commit(rig, "ABC", "c3");

    pinShows(rig, "A", 1);

    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(drawnOnPin(rig)).toBe("A");
    expect(drawnOnLevelRow(rig, "A")).toBe("A");
  });
});

describe("the pin lagging the chain", () => {
  it("echoes the earliest landed write the pin moved to when it lags two commits: ABCD committed with the pin at AB draws ABCD, and a peer setting the pin back drops the chain", () => {
    const rig = echoedA();
    stampRename(rig, "AB", "c2");
    commit(rig, "AB", "c2");
    stampRename(rig, "ABC", "c3");
    commit(rig, "ABC", "c3");
    stampRename(rig, "ABCD", "c4");
    pinShows(rig, "AB", 1);

    commit(rig, "ABCD", "c4");

    expect(rig.overlay.writes().overlay.size).toBe(4);
    expect(drawnOnPin(rig)).toBe("ABCD");
    expect(drawnOnLevelRow(rig, "AB")).toBe("ABCD");

    pinShows(rig, "A", 1);

    expect(rig.overlay.writes().overlay.size).toBe(0);
    expect(drawnOnPin(rig)).toBe("A");
  });

  it("does not advance the echo while the pin has not moved: a title repeated by a later write is not an echo of it", () => {
    const rig = echoedA();
    stampRename(rig, "AB", "c2");
    commit(rig, "AB", "c2");
    // A2 renames back to "A", committed while the pin still shows the original "A".
    stampRename(rig, "A", "c3");
    commit(rig, "A", "c3");
    stampRename(rig, "X", "c4");

    pinShows(rig, "AB", 1);

    expect(rig.overlay.writes().overlay.size).toBe(4);
    expect(drawnOnPin(rig)).toBe("X");

    commit(rig, "X", "c4");
    expect(drawnOnPin(rig)).toBe("X");

    pinShows(rig, "A", 1);
    expect(rig.overlay.writes().overlay.size).toBe(4);
    expect(drawnOnPin(rig)).toBe("X");

    pinShows(rig, "X", 1);
    expect(drawnOnPin(rig)).toBe("X");
    expect(drawnOnLevelRow(rig, "A")).toBe("X");
  });
});

describe("publication", () => {
  it("publishes nothing when an index change touches no chain, with an anchored write held", () => {
    const rig = committedAB();
    expect(rig.overlay.writes().confirmed.get("c2")).toEqual(["A"]);
    const before = rig.overlay.writes();
    const publishes = rig.published.length;

    rig.lane.upsert([entryOf("other", { title: "x" })]);
    rig.pin("other");
    rig.lane.upsert([entryOf("other", { title: "y" })]);
    rig.settle();

    expect(rig.published).toHaveLength(publishes);
    expect(rig.overlay.writes()).toBe(before);
  });
});

describe("the pin's evidence of an echo", () => {
  it("takes no echo from a pin that never moved: a rename back to the baseline, committed with the pin at it, settles nothing", () => {
    const rig = openRig("base");
    stampRename(rig, "A", "c1");
    commit(rig, "A", "c1");
    stampRename(rig, "base", "c2");
    commit(rig, "base", "c2");
    stampRename(rig, "X", "c3");

    pinShows(rig, "A", 1);

    expect(rig.overlay.writes().overlay.size).toBe(3);
    expect(drawnOnPin(rig)).toBe("X");

    pinShows(rig, "base", 1);

    expect(rig.overlay.writes().overlay.size).toBe(3);
    expect(drawnOnPin(rig)).toBe("X");

    commit(rig, "X", "c3");
    pinShows(rig, "X", 1);

    expect(drawnOnPin(rig)).toBe("X");
    expect(drawnOnLevelRow(rig, "base")).toBe("X");
  });

  describe("a pin that moved to a repeated title of a chain it lagged", () => {
    /** A echoed, then B, C and B again committed with the pin at "A", then the pin shows "B". */
    function pinAtFirstB(): Rig {
      const rig = echoedA();
      stampRename(rig, "B", "c2");
      commit(rig, "B", "c2");
      stampRename(rig, "C", "c3");
      commit(rig, "C", "c3");
      stampRename(rig, "B", "c4");
      commit(rig, "B", "c4");
      pinShows(rig, "B", 1);
      return rig;
    }

    it("settles only up to the first write it showed: the later C still reads as the chain's own with Y pending, and so does B again", () => {
      const rig = pinAtFirstB();
      stampRename(rig, "Y", "c5");

      pinShows(rig, "C", 1);

      expect(rig.overlay.writes().overlay.size).toBe(5);
      expect(drawnOnPin(rig)).toBe("Y");

      pinShows(rig, "B", 1);

      expect(rig.overlay.writes().overlay.size).toBe(5);
      expect(drawnOnPin(rig)).toBe("Y");
    });

    it("is a peer's when it then shows C with every write landed: an intermediate value stays a peer's", () => {
      const rig = pinAtFirstB();
      expect(rig.overlay.writes().overlay.size).toBe(4);

      pinShows(rig, "C", 1);

      expect(rig.overlay.writes().overlay.size).toBe(0);
      expect(drawnOnPin(rig)).toBe("C");
    });
  });
});

describe("a carried write against the pin's first answer", () => {
  it("echoes nothing from a pin that never moved off the answer the carried write already shows: Two, then One again, committed with the pin at One", () => {
    const identity = { kind: "spec", createdAt: 1 } as const;
    const rig = openRig("One");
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
    rig.overlay.followCommands([committed(two, "c2")]);
    rig.settle();
    stampRename(rig, "One", "c3");
    commit(rig, "One", "c3");
    stampRename(rig, "Three", "c4");

    pinShows(rig, "Two", 1);

    expect(rig.overlay.writes().overlay.size).toBe(3);
    expect(drawnOnPin(rig)).toBe("Three");

    pinShows(rig, "One", 1);

    expect(rig.overlay.writes().overlay.size).toBe(3);
    expect(drawnOnPin(rig)).toBe("Three");
  });
});

describe("the pin's first answer for a chain", () => {
  it("is the pin's value as the first write began, though the pin shows the write before the queue names it", () => {
    const rig = openRig("base");
    const start = rig.overlay.begin(renameTo("A"));
    if (start === null) throw new Error("the overlay refused the write");
    pinShows(rig, "A", 1);
    start.stamp("c1");
    rig.settle();
    commit(rig, "A", "c1");

    stampRename(rig, "AB", "c2");
    commit(rig, "AB", "c2");

    expect(rig.overlay.writes().overlay.size).toBe(2);
    expect(drawnOnPin(rig)).toBe("AB");
    expect(drawnOnLevelRow(rig, "A")).toBe("AB");
  });

  it("is never taken from a chain a replacement emptied: the new artifact's first answer is its own", () => {
    const rig = openRig("base");
    stampRename(rig, "W", "c1");
    // The id is replaced by a later artifact, which drops c1 and empties the chain.
    pinShows(rig, "X", 2);
    expect(rig.overlay.writes().overlay.size).toBe(0);
    pinShows(rig, "Y", 2);

    stampRename(rig, "Z", "c2");
    commit(rig, "Z", "c2");
    stampRename(rig, "Y", "c3");
    commit(rig, "Y", "c3");
    stampRename(rig, "Q", "c4");

    pinShows(rig, "Z", 2);

    expect(rig.overlay.writes().overlay.size).toBe(3);
    expect(drawnOnPin(rig)).toBe("Q");
  });
});
