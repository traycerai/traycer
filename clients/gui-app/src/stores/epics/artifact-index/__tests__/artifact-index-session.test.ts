import { awaitingLandingIndex } from "../use-artifact-index-root-total";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_PINS,
  type EpicIndexDeletedArtifact,
  type EpicIndexSort,
  type EpicIndexLevelKey,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { EpicIndexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import {
  ROOT_LEVEL,
  SORT_BY_NAME,
  entryOf,
  indexStreamClientFactory,
  levelKey,
  markerOf,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "../artifact-index-stream-session";
import type {
  ArtifactIndexSession,
  IndexLocateOutcome,
} from "../artifact-index-session";
import {
  canonicalIndexLevelKey,
  currentIndexPinAnswer,
  indexLevelOf,
  indexLevelRowAt,
  indexPinOf,
} from "../artifact-index-store";
import { artifactPinView } from "../use-artifact-pin";
import type { EpicIndexLocalContentRefs } from "@traycer/protocol/host/epic/index-subscribe";

const EPIC_ID = "epic-1";

interface Rig {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Runs the coverage work the session scheduled, until none is left. */
  settle(): void;
}

/** Every session a test opened, disposed after it. */
const openedSessions: ArtifactIndexSession[] = [];

function rig(lane: FakeEpicIndexLane, entries: readonly FakeIndexEntry[]): Rig {
  return rigWith(lane, entries, indexStreamClientFactory(lane));
}

function rigWith(
  lane: FakeEpicIndexLane,
  entries: readonly FakeIndexEntry[],
  streamClientFactory: EpicIndexStreamClientFactory,
): Rig {
  lane.upsert(entries);
  const tasks: (() => void)[] = [];
  let clock = 0;
  const session = createArtifactIndexSession({
    epicId: EPIC_ID,
    streamClientFactory,
    schedule: (task) => tasks.push(task),
    now: () => {
      clock += 1;
      return clock;
    },
  });
  openedSessions.push(session);
  return {
    lane,
    session,
    settle: () => {
      for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
        task();
      }
    },
  };
}

function openRig(entries: readonly FakeIndexEntry[]): Rig {
  return rig(
    new FakeEpicIndexLane({ autoConnect: true, mode: "sync" }),
    entries,
  );
}

function watchedRanges(r: Rig): { start: number; count: number }[][] {
  return r.lane.session.sentOfKind("watch").flatMap((frame) =>
    frame.levels.map((level) =>
      level.ranges.map((range) => ({
        start: range.start,
        count: range.count,
      })),
    ),
  );
}

function levelOfKey(r: Rig, key: EpicIndexLevelKey) {
  return indexLevelOf(r.session.store.getState(), canonicalIndexLevelKey(key));
}

function pinIds(r: Rig): string[] {
  return r.lane.session
    .sentOfKind("pin")
    .flatMap((frame) => frame.pins.map((pin) => pin.artifactId));
}

/** Only the `standing` of a new authority epoch arrives: the fresh answers are still on their way. */
function voidEpoch(r: Rig): void {
  r.lane.authorityEpoch = "epoch-2";
  r.lane.session.deliver({
    kind: "standing",
    hasBinaryPayload: false,
    authorityEpoch: "epoch-2",
    indexConfirmed: true,
  });
}

/** Levels of an artifact position each, `q0`, `q1`, ... */
function artifactLevelKeys(count: number): EpicIndexLevelKey[] {
  return Array.from({ length: count }, (_, index) =>
    levelKey({ kind: "artifact", artifactId: `q${index}` }, SORT_BY_NAME),
  );
}

afterEach(() => {
  for (const session of openedSessions.splice(0)) session.dispose();
});

describe("artifact index session: levels", () => {
  it("covers at most four ranges for a window far down a 24,000-row level, and receives its total and the rows there", () => {
    const entries = Array.from({ length: 24_000 }, (_, index) => {
      const id = `a${String(index).padStart(5, "0")}`;
      return entryOf(id, { relativePath: `docs/${id}` });
    });
    const r = openRig(entries);
    const key = levelKey(
      { kind: "folder", parent: { kind: "root" }, path: "docs" },
      SORT_BY_NAME,
    );

    const hold = r.session.holdLevel(key);
    hold.setWindow({ start: 20_000, end: 20_030 });
    r.settle();

    const level = levelOfKey(r, key);
    expect(level?.total).toBe(24_000);
    const shown = level === null ? null : indexLevelRowAt(level, 20_010);
    expect(shown?.current).toBe(true);
    expect(
      shown?.row.row === "artifact" ? shown.row.artifact.title : null,
    ).toBe("a20010");
    expect(level === null ? null : indexLevelRowAt(level, 0)).toBeNull();
    for (const ranges of watchedRanges(r)) {
      expect(ranges.length).toBeLessThanOrEqual(4);
    }
    expect(watchedRanges(r).at(-1)).toContainEqual({
      start: 20_000,
      count: 100,
    });
  });

  it("reads the held pages again at the new revision when the level moves", () => {
    const r = openRig(rootEntries(250));
    const hold = r.session.holdLevel(ROOT_LEVEL);
    hold.setWindow({ start: 0, end: 150 });
    r.settle();
    const before = levelOfKey(r, ROOT_LEVEL);
    const oldRevision = before?.revision ?? null;

    r.lane.upsert([entryOf("zzz", {})]);
    r.settle();

    const watches = r.lane.session.sentOfKind("watch");
    expect(watches).toHaveLength(2);
    expect(watches[1].levels[0].ranges).toEqual([
      { start: 0, count: 100, heldRevision: oldRevision },
      { start: 100, count: 100, heldRevision: oldRevision },
    ]);
    const after = levelOfKey(r, ROOT_LEVEL);
    expect(after?.revision).not.toBe(oldRevision);
    expect(after?.total).toBe(251);
    expect(
      after?.ranges.every((range) => range.revision === after.revision),
    ).toBe(true);
  });

  it("coalesces a burst of level changes into one re-read", () => {
    const r = openRig(rootEntries(10));
    r.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    r.settle();

    r.lane.upsert([entryOf("n1", {})]);
    r.lane.upsert([entryOf("n2", {})]);
    r.lane.upsert([entryOf("n3", {})]);
    r.settle();

    expect(r.lane.session.sentOfKind("watch")).toHaveLength(2);
    expect(levelOfKey(r, ROOT_LEVEL)?.total).toBe(13);
  });

  it("unwatches a level when its last hold is released", () => {
    const r = openRig(rootEntries(5));
    const hold = r.session.holdLevel(ROOT_LEVEL);
    hold.setWindow({ start: 0, end: 5 });
    r.settle();

    hold.release();
    r.settle();

    expect(r.lane.session.sentOfKind("unwatch")).toHaveLength(1);
    expect(levelOfKey(r, ROOT_LEVEL)?.coverage).toEqual({ state: "uncovered" });
  });

  it("keeps a level covered while another holder still draws it", () => {
    const r = openRig(rootEntries(5));
    const first = r.session.holdLevel(ROOT_LEVEL);
    r.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 5 });
    r.settle();

    first.release();
    r.settle();

    expect(r.lane.session.sentOfKind("unwatch")).toEqual([]);
    expect(levelOfKey(r, ROOT_LEVEL)?.coverage).toEqual({ state: "covered" });
  });

  describe("past the aggregate level budget", () => {
    function holdLevels(r: Rig, count: number): EpicIndexLevelKey[] {
      const keys = Array.from({ length: count }, (_, index) =>
        levelKey({ kind: "artifact", artifactId: `q${index}` }, SORT_BY_NAME),
      );
      for (const key of keys) {
        r.session.holdLevel(key).setWindow({ start: 0, end: 10 });
      }
      return keys;
    }

    function parentEntries(): FakeIndexEntry[] {
      return [
        entryOf("p0", {}),
        ...["c1", "c2", "c3"].map((id) => entryOf(id, { parentId: "p0" })),
      ];
    }

    it("stops covering the level shown least recently and keeps its rows as a stale cache", () => {
      const r = openRig(parentEntries());
      const first = levelKey(
        { kind: "artifact", artifactId: "p0" },
        SORT_BY_NAME,
      );
      r.session.holdLevel(first).setWindow({ start: 0, end: 10 });
      r.settle();
      expect(levelOfKey(r, first)?.total).toBe(3);

      holdLevels(r, EPIC_INDEX_MAX_LEVELS);
      r.settle();

      const stale = levelOfKey(r, first);
      expect(stale?.coverage).toEqual({ state: "uncovered" });
      expect(stale === null ? null : indexLevelRowAt(stale, 0)).not.toBeNull();
    });

    it("keeps the most recently shown levels covered", () => {
      const r = openRig(parentEntries());
      const keys = holdLevels(r, EPIC_INDEX_MAX_LEVELS + 1);
      r.settle();

      const states = keys.map((key) => levelOfKey(r, key)?.coverage.state);

      expect(states.filter((state) => state === "covered")).toHaveLength(
        EPIC_INDEX_MAX_LEVELS,
      );
      expect(states[0]).toBe("uncovered");
      expect(states.at(-1)).toBe("covered");
    });

    it("covers a stale level again once it is shown, and uncovers the one now shown least recently", () => {
      const r = openRig(parentEntries());
      const hold = r.session.holdLevel(
        levelKey({ kind: "artifact", artifactId: "p0" }, SORT_BY_NAME),
      );
      hold.setWindow({ start: 0, end: 10 });
      const keys = holdLevels(r, EPIC_INDEX_MAX_LEVELS);
      r.settle();

      hold.setWindow({ start: 0, end: 11 });
      r.settle();

      expect(
        levelOfKey(
          r,
          levelKey({ kind: "artifact", artifactId: "p0" }, SORT_BY_NAME),
        )?.coverage.state,
      ).toBe("covered");
      expect(levelOfKey(r, keys[0])?.coverage.state).toBe("uncovered");
    });
  });

  describe("a new authority epoch", () => {
    function openWithHeldContent(): Rig {
      const r = openRig(rootEntries(5));
      r.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 5 });
      r.session.acquirePin("a00001", "row");
      r.settle();
      return r;
    }

    it("voids the rows, total and revision a level held, keeping its key and coverage", () => {
      const r = openWithHeldContent();

      voidEpoch(r);

      const voided = levelOfKey(r, ROOT_LEVEL);
      expect(voided?.ranges).toEqual([]);
      expect(voided?.total).toBeNull();
      expect(voided?.revision).toBeNull();
      expect(voided?.coverage).toEqual({ state: "covered" });
      expect(voided === null ? null : indexLevelRowAt(voided, 0)).toBeNull();
    });

    it("makes pins pending, with no answer of the old authority to draw", () => {
      const r = openWithHeldContent();

      voidEpoch(r);

      const pin = indexPinOf(r.session.store.getState(), "a00001");
      expect(pin?.answer).toBeNull();
      expect(pin?.previous).toBeNull();
      expect(artifactPinView(pin, "row")).toEqual({
        state: "pending",
        previous: null,
        retained: null,
      });
    });

    it("gives an id pinned again after its release no answer of the old authority", () => {
      const r = openRig(rootEntries(5));
      const release = r.session.acquirePin("a00001", "row");
      r.settle();
      release();
      r.settle();

      voidEpoch(r);
      r.session.acquirePin("a00001", "row");

      expect(
        indexPinOf(r.session.store.getState(), "a00001")?.previous,
      ).toBeNull();
    });

    it("moves the Deleted list's cue on every deletionsChanged, an epoch void included, and never resets it", () => {
      const r = openWithHeldContent();
      const before = r.session.store.getState().deletionsCue;

      voidEpoch(r);
      expect(r.session.store.getState().deletionsCue).toBe(before);
      r.lane.session.deliver({
        kind: "deletionsChanged",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-2",
        revision: "d1",
      });

      expect(r.session.store.getState().deletionsCue).toBe(before + 1);
    });

    it("keeps the pin of an artifact whose id is __proto__", () => {
      const r = openRig([entryOf("__proto__", {})]);
      r.session.acquirePin("__proto__", "row");
      r.settle();

      voidEpoch(r);
      expect(indexPinOf(r.session.store.getState(), "__proto__")?.grade).toBe(
        "row",
      );
      r.lane.changeAuthorityEpoch("epoch-2");

      expect(
        artifactPinView(
          indexPinOf(r.session.store.getState(), "__proto__"),
          "row",
        ),
      ).toMatchObject({ state: "live" });
    });

    it("answers both again when the fresh content arrives", () => {
      const r = openWithHeldContent();
      voidEpoch(r);

      r.lane.changeAuthorityEpoch("epoch-2");

      const level = levelOfKey(r, ROOT_LEVEL);
      expect(
        level?.ranges.every((range) => range.revision === level.revision),
      ).toBe(true);
      expect(level?.revision).not.toBeNull();
      expect(
        artifactPinView(
          indexPinOf(r.session.store.getState(), "a00001"),
          "row",
        ),
      ).toMatchObject({ state: "live" });
    });
  });
});

describe("artifact index session: locate", () => {
  const SORT = ROOT_LEVEL.sort;
  const cases: ReadonlyArray<[string, string, string]> = [
    ["found", "a00001", "found"],
    ["deleted", "gone", "deleted"],
    ["unknownId", "nope", "unknownId"],
  ];

  it.each(cases)("resolves %s", async (_label, artifactId, result) => {
    const r = openRig(rootEntries(3));
    r.lane.remove([markerOf("gone")]);

    const outcome = await r.session.locate("goto", artifactId, SORT);

    expect(outcome.kind).toBe("answer");
    expect(outcome.kind === "answer" ? outcome.answer.result : null).toBe(
      result,
    );
  });

  it("cancels an older locate with the same purpose when a newer one is asked", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    const r = rig(lane, rootEntries(3));
    const older = r.session.locate("goto", "a00000", SORT);
    const newer = r.session.locate("goto", "a00001", SORT);
    const other = r.session.locate("reveal", "a00002", SORT);

    lane.flush();

    const outcomes: IndexLocateOutcome[] = await Promise.all([
      older,
      newer,
      other,
    ]);
    expect(outcomes.map((outcome) => outcome.kind)).toEqual([
      "cancelled",
      "answer",
      "answer",
    ]);
  });
});

describe("artifact index session: pins", () => {
  it("holds a pin at the content grade while any holder wants content, and at row once that holder leaves", () => {
    const r = openRig(rootEntries(3));
    r.session.acquirePin("a00000", "row");
    r.settle();
    const releaseContent = r.session.acquirePin("a00000", "content");
    r.settle();

    releaseContent();
    r.settle();

    expect(r.lane.session.sentOfKind("pin").map((frame) => frame.pins)).toEqual(
      [
        [{ artifactId: "a00000", grade: "row" }],
        [{ artifactId: "a00000", grade: "content" }],
        [{ artifactId: "a00000", grade: "row" }],
      ],
    );
  });

  it("does not confirm a held pin answer when it strips the content", () => {
    const r = openRig(rootEntries(1));
    const id = "a00000";
    r.session.acquirePin(id, "row");
    const releaseContent = r.session.acquirePin(id, "content");
    r.settle();
    expect(r.session.pinAnswerConfirmed(id)).toBe(true);

    r.lane.setIndexConfirmed(false);
    r.lane.upsert([entryOf(id, { title: "Heard during the hold" })]);
    r.settle();
    expect(indexPinOf(r.session.store.getState(), id)?.answer).toMatchObject({
      state: "live",
      row: { artifact: { title: "Heard during the hold" } },
      content: { coverage: "unavailable" },
    });

    r.lane.mode = "queued";
    releaseContent();
    r.lane.setIndexConfirmed(true);
    r.settle();

    expect(r.session.store.getState().indexConfirmed).toBe(true);
    expect(indexPinOf(r.session.store.getState(), id)?.answer).toMatchObject({
      state: "live",
      row: { artifact: { title: "Heard during the hold" } },
      content: null,
    });
    expect(r.session.pinAnswerConfirmed(id)).toBe(false);
    r.lane.flush();
    r.settle();
    expect(r.session.pinAnswerConfirmed(id)).toBe(true);
  });

  it("requires a fresh pin answer after live was received under unconfirmed standing", () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.setIndexConfirmed(false);
    const r = rig(lane, [entryOf("remembered", { title: "Remembered" })]);
    r.session.acquirePin("remembered", "row");
    r.settle();
    expect(
      indexPinOf(r.session.store.getState(), "remembered")?.answer,
    ).toMatchObject({
      state: "live",
      row: { artifact: { title: "Remembered" } },
    });
    expect(r.session.pinAnswerConfirmed("remembered")).toBe(false);

    lane.mode = "queued";
    lane.setIndexConfirmed(true);
    r.settle();
    expect(r.session.pinAnswerConfirmed("remembered")).toBe(false);
    lane.flush();
    r.settle();
    expect(r.session.pinAnswerConfirmed("remembered")).toBe(true);
  });

  it("leaves a content holder pending on a row-grade answer while a row holder is live", () => {
    const r = openRig(rootEntries(3));
    r.session.acquirePin("a00000", "row");
    r.settle();
    r.session.acquirePin("a00000", "content");

    const pin = indexPinOf(r.session.store.getState(), "a00000");

    expect(artifactPinView(pin, "row")).toMatchObject({ state: "live" });
    expect(artifactPinView(pin, "content")).toMatchObject({ state: "pending" });
  });

  it("answers every holder once the content grade is answered, content only for the content holder", () => {
    const r = openRig(rootEntries(3));
    r.session.acquirePin("a00000", "row");
    r.session.acquirePin("a00000", "content");
    r.settle();

    const pin = indexPinOf(r.session.store.getState(), "a00000");

    expect(artifactPinView(pin, "row")).toMatchObject({
      state: "live",
      content: null,
    });
    expect(artifactPinView(pin, "content")).toMatchObject({
      state: "live",
      content: { coverage: "unavailable" },
    });
  });

  it("unpins an id when its last holder releases", () => {
    const r = openRig(rootEntries(3));
    const releaseFirst = r.session.acquirePin("a00000", "row");
    const releaseSecond = r.session.acquirePin("a00000", "row");
    r.settle();

    releaseFirst();
    r.settle();
    expect(r.lane.session.sentOfKind("unpin")).toEqual([]);
    releaseSecond();
    r.settle();

    expect(r.lane.session.sentOfKind("unpin")).toEqual([
      expect.objectContaining({ artifactIds: ["a00000"] }),
    ]);
    expect(indexPinOf(r.session.store.getState(), "a00000")).toBeNull();
  });

  describe("past the pin budget", () => {
    function fillTheWire(r: Rig): (() => void)[] {
      const releases = Array.from({ length: EPIC_INDEX_MAX_PINS }, (_, index) =>
        r.session.acquirePin(`r${String(index).padStart(4, "0")}`, "row"),
      );
      r.settle();
      return releases;
    }

    it("keeps waiting pins pending and drops nothing that is on the wire", () => {
      const r = openRig([]);
      fillTheWire(r);

      r.session.acquirePin("late", "content");
      r.settle();

      expect(pinIds(r)).toHaveLength(EPIC_INDEX_MAX_PINS);
      expect(pinIds(r)).not.toContain("late");
      expect(r.lane.session.sentOfKind("unpin")).toEqual([]);
      expect(indexPinOf(r.session.store.getState(), "late")).toMatchObject({
        grade: null,
        answer: null,
      });
    });

    it("admits content grade ahead of row grade, then in order within a grade, as room appears", () => {
      const r = openRig([]);
      const releases = fillTheWire(r);
      for (const id of ["x0", "x1", "x2"]) r.session.acquirePin(id, "row");
      for (const id of ["c0", "c1", "c2"]) r.session.acquirePin(id, "content");

      releases[0]();
      releases[1]();
      r.settle();
      expect(pinIds(r).slice(EPIC_INDEX_MAX_PINS)).toEqual(["c0", "c1"]);

      releases[2]();
      releases[3]();
      releases[4]();
      releases[5]();
      r.settle();
      expect(pinIds(r).slice(EPIC_INDEX_MAX_PINS)).toEqual([
        "c0",
        "c1",
        "c2",
        "x0",
        "x1",
        "x2",
      ]);
      const unpinned = r.lane.session
        .sentOfKind("unpin")
        .flatMap((frame) => frame.artifactIds);
      expect(unpinned).toHaveLength(6);
    });
  });
});

describe("artifact index session: awaiting a pin answer", () => {
  function unpinnedIds(r: Rig): string[] {
    return r.lane.session
      .sentOfKind("unpin")
      .flatMap((frame) => frame.artifactIds);
  }

  it("settles live on the lane's answer and releases the pin it took", async () => {
    const r = openRig(rootEntries(2));
    const outcome = r.session.awaitPinAnswer("a00000", "row", null);

    r.settle();

    await expect(outcome).resolves.toMatchObject({
      state: "live",
      row: { artifact: { id: "a00000" } },
    });
    r.settle();
    expect(pinIds(r)).toEqual(["a00000"]);
    expect(unpinnedIds(r)).toEqual(["a00000"]);
    expect(indexPinOf(r.session.store.getState(), "a00000")).toBeNull();
  });

  it("settles deleted for an artifact the lane holds a marker for", async () => {
    const r = openRig(rootEntries(2));
    r.lane.remove([markerOf("gone")]);
    const outcome = r.session.awaitPinAnswer("gone", "row", null);

    r.settle();

    await expect(outcome).resolves.toMatchObject({
      state: "deleted",
      marker: { id: "gone" },
    });
  });

  it("settles unknownId for an id the lane never held", async () => {
    const r = openRig(rootEntries(2));
    const outcome = r.session.awaitPinAnswer("nope", "row", null);

    r.settle();

    await expect(outcome).resolves.toEqual({ state: "unknownId" });
  });

  it("settles cancelled when its signal aborts, and releases the pin", async () => {
    const r = openRig(rootEntries(2));
    const controller = new AbortController();
    const outcome = r.session.awaitPinAnswer(
      "a00000",
      "row",
      controller.signal,
    );

    controller.abort();

    await expect(outcome).resolves.toEqual({ state: "cancelled" });
    r.settle();
    expect(indexPinOf(r.session.store.getState(), "a00000")).toBeNull();
    expect(pinIds(r)).toEqual([]);
  });

  it("settles cancelled for an already-aborted signal without pinning", async () => {
    const r = openRig(rootEntries(2));
    const controller = new AbortController();
    controller.abort();

    const outcome = await r.session.awaitPinAnswer(
      "a00000",
      "row",
      controller.signal,
    );
    r.settle();

    expect(outcome).toEqual({ state: "cancelled" });
    expect(pinIds(r)).toEqual([]);
    expect(indexPinOf(r.session.store.getState(), "a00000")).toBeNull();
  });

  it("settles cancelled when the session is disposed", async () => {
    const r = openRig(rootEntries(2));
    const outcome = r.session.awaitPinAnswer("a00000", "row", null);

    r.session.dispose();

    await expect(outcome).resolves.toEqual({ state: "cancelled" });
  });

  it("waits pending past the pin budget, never answered gone, and is admitted once a slot frees", async () => {
    const r = openRig(rootEntries(1));
    const releases = Array.from({ length: EPIC_INDEX_MAX_PINS }, (_, index) =>
      r.session.acquirePin(`r${String(index).padStart(4, "0")}`, "row"),
    );
    r.settle();
    let settled = false;
    const outcome = r.session
      .awaitPinAnswer("a00000", "row", null)
      .then((result) => {
        settled = true;
        return result;
      });
    r.settle();

    expect(pinIds(r)).not.toContain("a00000");
    expect(settled).toBe(false);
    expect(
      artifactPinView(indexPinOf(r.session.store.getState(), "a00000"), "row"),
    ).toMatchObject({ state: "pending" });

    releases[0]();
    r.settle();

    await expect(outcome).resolves.toMatchObject({ state: "live" });
    expect(pinIds(r)).toContain("a00000");
  });

  it("admits a waiting content pin before a waiting row pin when a slot frees, and evicts none on the wire", () => {
    const r = openRig([]);
    const releases = Array.from({ length: EPIC_INDEX_MAX_PINS }, (_, index) =>
      r.session.acquirePin(`r${String(index).padStart(4, "0")}`, "row"),
    );
    r.settle();
    r.session.acquirePin("row-waiter", "row");
    r.session.acquirePin("content-waiter", "content");

    releases[0]();
    r.settle();

    expect(pinIds(r).slice(EPIC_INDEX_MAX_PINS)).toEqual(["content-waiter"]);
    expect(unpinnedIds(r)).toEqual(["r0000"]);
  });
});

describe("artifact index session: coverage", () => {
  const PAGE = { start: 0, end: 5 };

  describe("a level held again", () => {
    it("keeps one handle when the last hold is released and the level held again before the flush", () => {
      const r = openRig(rootEntries(5));
      const first = r.session.holdLevel(ROOT_LEVEL);
      first.setWindow(PAGE);
      r.settle();

      first.release();
      r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
      r.settle();

      const handles = r.lane.session
        .sentOfKind("watch")
        .flatMap((frame) => frame.levels.map((level) => level.levelId));
      expect(new Set(handles).size).toBe(1);
      expect(r.lane.session.sentOfKind("unwatch")).toEqual([]);
      expect(levelOfKey(r, ROOT_LEVEL)?.coverage).toEqual({ state: "covered" });
    });

    it("does not apply an answer to a handle that was unwatched", () => {
      const r = openRig(rootEntries(5));
      const first = r.session.holdLevel(ROOT_LEVEL);
      first.setWindow(PAGE);
      r.settle();
      first.release();
      r.settle();
      r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
      r.settle();
      const settled = levelOfKey(r, ROOT_LEVEL)?.revision;

      r.lane.session.deliver({
        kind: "range",
        hasBinaryPayload: false,
        authorityEpoch: r.lane.authorityEpoch,
        generation: r.lane.session.connection?.latestGeneration ?? 1,
        levelId: "L1",
        revision: "retired",
        total: 0,
        folders: 0,
        start: 0,
        rows: [],
      });

      expect(settled).not.toBeNull();
      expect(levelOfKey(r, ROOT_LEVEL)?.revision).toBe(settled);
    });
  });

  describe("a level the lane refused for a budget", () => {
    function refuseLatestWatch(r: Rig): void {
      const watches = r.lane.session.sentOfKind("watch");
      r.lane.session.deliver({
        kind: "refused",
        hasBinaryPayload: false,
        authorityEpoch: r.lane.authorityEpoch,
        refusal: {
          target: "coverage",
          frame: "watch",
          generation: watches[watches.length - 1].generation,
        },
        reason: { reason: "budget", budget: "levels" },
      });
    }

    it("keeps the first visit pending until admission and its one immediate rewatch are spent", () => {
      const r = openRig(rootEntries(1));
      r.lane.mode = "queued";
      r.session.holdLevel(
        levelKey({ kind: "root" }, { field: "updated", direction: "desc" }),
      );
      const pending = () => awaitingLandingIndex(r.session.store.getState());
      expect(pending()).toBe(true);
      r.settle();
      expect(pending()).toBe(true);
      refuseLatestWatch(r);
      expect(pending()).toBe(true);
      r.settle();
      refuseLatestWatch(r);
      expect(pending()).toBe(false);
    });

    it("keeps the root ready while a new pin reaches its budget decision", () => {
      const r = openRig(rootEntries(1));
      r.session.holdLevel(
        levelKey({ kind: "root" }, { field: "updated", direction: "desc" }),
      );
      for (let i = 0; i < EPIC_INDEX_MAX_PINS; i++)
        r.session.acquirePin("other-" + i, "row");
      r.settle();
      expect(awaitingLandingIndex(r.session.store.getState())).toBe(false);
      r.session.acquirePin("remembered", "row");
      expect(
        indexPinOf(r.session.store.getState(), "remembered")?.acquiring,
      ).toBe(true);
      expect(awaitingLandingIndex(r.session.store.getState())).toBe(false);
      r.settle();
      expect(
        indexPinOf(r.session.store.getState(), "remembered")?.acquiring,
      ).toBeFalsy();
      expect(awaitingLandingIndex(r.session.store.getState())).toBe(false);
    });

    it("is covered again once, and then waits", () => {
      const r = openRig(rootEntries(3));
      r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
      r.settle();

      refuseLatestWatch(r);
      r.lane.mode = "queued";
      r.settle();
      expect(r.lane.session.sentOfKind("watch")).toHaveLength(2);
      expect(levelOfKey(r, ROOT_LEVEL)?.coverage).toEqual({ state: "covered" });

      refuseLatestWatch(r);
      r.settle();

      expect(r.lane.session.sentOfKind("watch")).toHaveLength(2);
      expect(levelOfKey(r, ROOT_LEVEL)?.coverage).toEqual({
        state: "uncovered",
      });
    });
  });

  describe("a budget refusal that arrives inside the watch send", () => {
    it("leaves the level uncovered, the retry spent included", () => {
      const r = openRig(rootEntries(3));
      const served = r.lane.session.connection;
      if (served === null) throw new Error("The lane is not open.");
      // The server counts more levels than the client does.
      for (let index = 0; index < EPIC_INDEX_MAX_LEVELS; index += 1) {
        served.levels.set(`ghost${index}`, {
          key: ROOT_LEVEL,
          ranges: [{ start: 0, count: 1 }],
          watchGeneration: 1,
          revision: "ghost",
        });
      }

      r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
      r.settle();

      expect(r.lane.session.deliveredOfKind("refused")).toHaveLength(2);
      expect(r.lane.session.sentOfKind("watch")).toHaveLength(2);
      expect(levelOfKey(r, ROOT_LEVEL)?.coverage).toEqual({
        state: "uncovered",
      });
    });
  });

  describe("after a subscription that did not continue", () => {
    it("reads a pin answered unknownId as pending, with that answer as previous, and the held rows as not current", () => {
      const r = openRig(rootEntries(3));
      r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
      r.session.acquirePin("nope", "row");
      r.settle();
      const answered = indexPinOf(r.session.store.getState(), "nope");
      expect(artifactPinView(answered, "row")).toEqual({
        state: "unknownId",
      });

      r.lane.session.drop();

      expect(
        artifactPinView(indexPinOf(r.session.store.getState(), "nope"), "row"),
      ).toEqual({
        state: "pending",
        previous: { state: "unknownId" },
        retained: null,
      });
      const level = levelOfKey(r, ROOT_LEVEL);
      expect(level === null ? null : indexLevelRowAt(level, 0)?.current).toBe(
        false,
      );
    });

    it("reads a level covered again after it was left out of the budget as not current until its answer", () => {
      const r = openRig([
        entryOf("p0", {}),
        ...["c1", "c2"].map((id) => entryOf(id, { parentId: "p0" })),
      ]);
      const first = levelKey(
        { kind: "artifact", artifactId: "p0" },
        SORT_BY_NAME,
      );
      const hold = r.session.holdLevel(first);
      hold.setWindow(PAGE);
      r.settle();
      for (const key of artifactLevelKeys(EPIC_INDEX_MAX_LEVELS)) {
        r.session.holdLevel(key).setWindow(PAGE);
      }
      r.settle();
      expect(levelOfKey(r, first)?.coverage).toEqual({ state: "uncovered" });

      r.lane.mode = "queued";
      hold.setWindow({ start: 0, end: 6 });
      r.settle();

      const waiting = levelOfKey(r, first);
      expect(waiting?.coverage).toEqual({ state: "covered" });
      expect(
        waiting === null ? null : indexLevelRowAt(waiting, 0)?.current,
      ).toBe(false);
      r.lane.flush();
      const answered = levelOfKey(r, first);
      expect(
        answered === null ? null : indexLevelRowAt(answered, 0)?.current,
      ).toBe(true);
    });
  });

  describe("a subscription replaced after a generation did not increase", () => {
    it("opens a new session and declares the level and the pin on it", () => {
      const r = openRig(rootEntries(3));
      r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
      r.session.acquirePin("a00001", "row");
      r.settle();
      const retired = r.lane.session;
      const served = retired.connection;
      if (served === null) throw new Error("The lane is not open.");
      served.latestGeneration = 1_000;

      r.session.acquirePin("a00002", "row");
      r.settle();

      expect(retired.closed).toBe(true);
      expect(r.lane.sessions).toHaveLength(2);
      const fresh = r.lane.session;
      expect(fresh.sentOfKind("watch")).toHaveLength(1);
      expect(pinIds(r).sort()).toEqual(["a00001", "a00002"]);
      expect(levelOfKey(r, ROOT_LEVEL)?.coverage).toEqual({ state: "covered" });
      expect(
        artifactPinView(
          indexPinOf(r.session.store.getState(), "a00002"),
          "row",
        ),
      ).toMatchObject({ state: "live" });
    });
  });

  describe("pins held before the lane opens", () => {
    it("admits the content pin ahead of the row pins on connect, and evicts nothing", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: false, mode: "sync" });
      const r = rig(lane, []);
      for (let index = 0; index < EPIC_INDEX_MAX_PINS; index += 1) {
        r.session.acquirePin(`r${String(index).padStart(4, "0")}`, "row");
      }
      r.settle();
      r.session.acquirePin("c", "content");
      r.settle();
      expect(lane.session.sentOfKind("pin")).toEqual([]);

      lane.session.connect();
      r.settle();

      const wire = lane.session
        .sentOfKind("pin")
        .flatMap((frame) => frame.pins);
      expect(wire).toHaveLength(EPIC_INDEX_MAX_PINS);
      expect(wire.find((pin) => pin.artifactId === "c")?.grade).toBe("content");
      expect(wire.some((pin) => pin.artifactId === "r1023")).toBe(false);
      expect(lane.session.sentOfKind("unpin")).toEqual([]);
    });
  });

  describe("a row holder and a content holder", () => {
    it("reads a new content holder as pending, not live, once the wire holds the row grade", () => {
      const r = openRig(rootEntries(3));
      r.session.acquirePin("a00000", "row");
      const releaseContent = r.session.acquirePin("a00000", "content");
      r.settle();
      expect(
        indexPinOf(r.session.store.getState(), "a00000")?.answeredGrade,
      ).toBe("content");

      r.lane.mode = "queued";
      releaseContent();
      r.settle();
      r.session.acquirePin("a00000", "content");

      const pin = indexPinOf(r.session.store.getState(), "a00000");
      expect(artifactPinView(pin, "content")).toMatchObject({
        state: "pending",
      });
      expect(artifactPinView(pin, "row")).toMatchObject({
        state: "live",
        content: null,
      });
    });
  });

  describe("cached levels", () => {
    /** The bound on cached rows: `CACHED_INDEX_ROWS`, a full coverage of `EPIC_INDEX_MAX_RANGES` pages of 100 rows. */
    const CACHE_BOUND = EPIC_INDEX_MAX_RANGES * 100;
    const SORTS: readonly EpicIndexSort[] = (
      ["name", "updated", "created"] as const
    ).flatMap((field) => [
      { field, direction: "asc" as const },
      { field, direction: "desc" as const },
    ]);

    /**
     * `count` distinct levels, each reading 400 `spec` children: one level per
     * sort of each of as many parent artifacts as it takes.
     */
    function heavyLevelKeys(count: number): EpicIndexLevelKey[] {
      const keys: EpicIndexLevelKey[] = [];
      for (let parent = 0; keys.length < count; parent += 1) {
        for (const sort of SORTS) {
          keys.push(
            levelKey(
              { kind: "artifact", artifactId: heavyParentId(parent) },
              sort,
            ),
          );
        }
      }
      return keys.slice(0, count);
    }

    function heavyParentId(index: number): string {
      return `p${String(index).padStart(3, "0")}`;
    }

    /** The parents of `levels` levels, each with 400 `spec` children: four pages of 100 rows. */
    function heavyEntries(levels: number): FakeIndexEntry[] {
      const parents = Math.ceil(levels / SORTS.length);
      return Array.from({ length: parents }, (_, parent) => [
        entryOf(heavyParentId(parent), {}),
        ...Array.from({ length: 400 }, (_, index) =>
          entryOf(
            `h${String(parent).padStart(3, "0")}-${String(index).padStart(3, "0")}`,
            {
              parentId: heavyParentId(parent),
            },
          ),
        ),
      ]).flat();
    }

    const FOUR_PAGES = { start: 0, end: 400 };

    function rowsHeld(r: Rig, exceptKey: EpicIndexLevelKey | null): number {
      const except =
        exceptKey === null ? null : canonicalIndexLevelKey(exceptKey);
      return Object.entries(r.session.store.getState().levels)
        .filter(([canonicalKey]) => canonicalKey !== except)
        .reduce(
          (total, [, level]) =>
            total +
            level.ranges.reduce((rows, range) => rows + range.rows.length, 0),
          0,
        );
    }

    it("a held level's window pages survive the bound while the level is uncovered", () => {
      // More levels than the lane covers at once, each holding four full pages
      // that its reader's window draws: 92,000 rows, far past the bound.
      const keys = heavyLevelKeys(230);
      const r = openRig(heavyEntries(keys.length));
      for (const key of keys) {
        r.session.holdLevel(key).setWindow(FOUR_PAGES);
        r.settle();
      }

      const covered = keys.filter(
        (key) => levelOfKey(r, key)?.coverage.state === "covered",
      );

      expect(covered).toHaveLength(EPIC_INDEX_MAX_RANGES / 4);
      expect(covered).toContain(keys[keys.length - 1]);
      for (const key of keys) {
        expect(levelOfKey(r, key)?.ranges).toHaveLength(4);
      }
    });

    it("never holds more cached rows than the bound, however many levels are read", () => {
      const keys = heavyLevelKeys(3 * EPIC_INDEX_MAX_LEVELS);
      const r = openRig(heavyEntries(keys.length));
      for (const key of keys) {
        const hold = r.session.holdLevel(key);
        hold.setWindow(FOUR_PAGES);
        r.settle();
        // The level a reader holds is protected whole; the rest is cache.
        expect(rowsHeld(r, key)).toBeLessThanOrEqual(CACHE_BOUND);

        hold.release();
        r.settle();
        expect(rowsHeld(r, null)).toBeLessThanOrEqual(CACHE_BOUND);
      }

      // Nothing is held now: the bound held by evicting whole levels, and kept
      // the rest as cache.
      expect(rowsHeld(r, null)).toBeGreaterThan(0);
      expect(
        Object.keys(r.session.store.getState().levels).length,
      ).toBeLessThan(keys.length);
    });

    it("trims the pages a moved window leaves behind once the flush has run", () => {
      const keys = heavyLevelKeys(CACHE_BOUND / 400 + 1);
      const [moved] = keys.slice(-1);
      const r = openRig(heavyEntries(keys.length));
      for (const key of keys.slice(0, -1)) {
        const hold = r.session.holdLevel(key);
        hold.setWindow(FOUR_PAGES);
        r.settle();
        hold.release();
        r.settle();
      }
      const hold = r.session.holdLevel(moved);
      hold.setWindow(FOUR_PAGES);
      r.settle();
      expect(rowsHeld(r, null)).toBe(CACHE_BOUND + 400);

      // The window now draws two pages, so the other two become cache.
      hold.setWindow({ start: 0, end: 100 });
      r.settle();

      // The two pages the window still draws are protected beyond the bound.
      expect(rowsHeld(r, null)).toBeLessThanOrEqual(CACHE_BOUND + 200);
      expect(levelOfKey(r, moved)?.ranges).toHaveLength(4);
    });

    it("a holder with no window protects only what the lane covers", () => {
      // 230 levels each read a page while newest, then the lane covers fewer:
      // the rest keep what they read only as cache.
      const keys = heavyLevelKeys(230);
      const r = openRig(heavyEntries(keys.length));
      for (const key of keys) {
        r.session.holdLevel(key).setWindow(null);
        r.settle();
      }

      const uncovered = Object.values(r.session.store.getState().levels).filter(
        (level) => level.coverage.state !== "covered",
      );
      const outsideCovered = uncovered.reduce(
        (total, level) =>
          total +
          level.ranges.reduce((rows, range) => rows + range.rows.length, 0),
        0,
      );

      expect(outsideCovered).toBeLessThanOrEqual(CACHE_BOUND);
      // Each uncovered level had read a page of 100 rows, far more than the bound.
      expect(uncovered.length * 100).toBeGreaterThan(CACHE_BOUND);
      expect(outsideCovered).toBeLessThan(uncovered.length * 100);
    });

    it("rows a holder draws stay even when the wire plan leaves them out", () => {
      const keys = heavyLevelKeys(231);
      const [drawn] = keys;
      const r = openRig(
        Array.from({ length: 500 }, (_, index) =>
          entryOf(`h${String(index).padStart(3, "0")}`, {}),
        ),
      );
      const first = r.session.holdLevel(drawn);
      first.setWindow({ start: 0, end: 100 });
      r.settle();
      // Two holders draw [0, 400) and [400, 500): the four pages the wire
      // plan takes are 1 to 4, and page 0 is left out of it.
      first.setWindow({ start: 0, end: 400 });
      r.session.holdLevel(drawn).setWindow({ start: 400, end: 500 });
      r.settle();
      // Read after page 0, 230 other held levels fill the cache past the bound.
      for (const key of keys.slice(1)) {
        r.session.holdLevel(key).setWindow(null);
        r.settle();
      }

      expect(
        levelOfKey(r, drawn)?.ranges.some((range) => range.start === 0),
      ).toBe(true);
    });

    it("levels with no rows do not pile up", () => {
      const keys = artifactLevelKeys(320);
      const r = openRig([]);
      for (const key of keys) {
        const hold = r.session.holdLevel(key);
        hold.setWindow(PAGE);
        r.settle();
        hold.release();
        r.settle();
      }

      expect(Object.keys(r.session.store.getState().levels)).toEqual([]);
    });

    it("a new authority epoch drops the levels it leaves empty, in the same update", () => {
      const keys = heavyLevelKeys(CACHE_BOUND / 400);
      const r = openRig(heavyEntries(keys.length));
      for (const key of keys) {
        const hold = r.session.holdLevel(key);
        hold.setWindow(FOUR_PAGES);
        r.settle();
        hold.release();
        r.settle();
      }
      expect(Object.keys(r.session.store.getState().levels)).toHaveLength(
        keys.length,
      );

      // No flush runs after the `standing`.
      voidEpoch(r);

      expect(Object.keys(r.session.store.getState().levels)).toEqual([]);
    });

    it("a level just released is kept over levels released before it", () => {
      const keys = heavyLevelKeys(CACHE_BOUND / 400 + 1);
      const [longHeld, ...others] = keys;
      const r = openRig(heavyEntries(keys.length));
      const hold = r.session.holdLevel(longHeld);
      hold.setWindow(FOUR_PAGES);
      r.settle();
      // Read and released after the long hold read its pages.
      for (const key of others) {
        const other = r.session.holdLevel(key);
        other.setWindow(FOUR_PAGES);
        r.settle();
        other.release();
        r.settle();
      }
      expect(rowsHeld(r, null)).toBe(CACHE_BOUND + 400);

      hold.release();
      r.settle();

      expect(levelOfKey(r, longHeld)?.ranges).toHaveLength(4);
      expect(levelOfKey(r, others[0])).toBeNull();
      expect(levelOfKey(r, others[1])?.ranges).toHaveLength(4);
    });

    it("shrinking a covered window trims before the lane's answers to the new watch are published", () => {
      const keys = heavyLevelKeys(CACHE_BOUND / 400 + 1);
      const [held] = keys.slice(-1);
      const r = openRig(heavyEntries(keys.length));
      for (const key of keys.slice(0, -1)) {
        const hold = r.session.holdLevel(key);
        hold.setWindow(FOUR_PAGES);
        r.settle();
        hold.release();
        r.settle();
      }
      const hold = r.session.holdLevel(held);
      hold.setWindow(FOUR_PAGES);
      r.settle();
      expect(rowsHeld(r, null)).toBe(CACHE_BOUND + 400);
      const answeredBefore =
        r.lane.session.deliveredOfKind("rangeUnchanged").length;
      // After the shrink the level's two pages are covered, so 200 rows are
      // protected and every other row is cache.
      const protectedRows = 200;
      const cached: number[] = [];
      const unsubscribe = r.session.store.subscribe(() => {
        cached.push(rowsHeld(r, null) - protectedRows);
      });

      hold.setWindow({ start: 0, end: 100 });
      r.settle();
      unsubscribe();

      // The lane answered the new watch during the flush.
      expect(
        r.lane.session.deliveredOfKind("rangeUnchanged").length,
      ).toBeGreaterThan(answeredBefore);
      expect(cached.length).toBeGreaterThan(0);
      expect(cached.every((rows) => rows <= CACHE_BOUND)).toBe(true);
    });

    it("a window move followed by a new hold publishes no state over the bound", () => {
      const keys = heavyLevelKeys(CACHE_BOUND / 400 + 2);
      const fillers = keys.slice(0, CACHE_BOUND / 400);
      const drawn = keys[CACHE_BOUND / 400];
      const other = keys[CACHE_BOUND / 400 + 1];
      const r = openRig(
        Array.from({ length: 700 }, (_, index) =>
          entryOf(`h${String(index).padStart(3, "0")}`, {}),
        ),
      );
      for (const key of fillers) {
        const hold = r.session.holdLevel(key);
        hold.setWindow(FOUR_PAGES);
        r.settle();
        hold.release();
        r.settle();
      }
      // Page 0 is read, then two windows leave it out of the wire's four pages
      // (1, 2, 3 and 5, nearest the windows' centres) while the first still
      // draws it.
      const first = r.session.holdLevel(drawn);
      first.setWindow({ start: 0, end: 100 });
      r.settle();
      first.setWindow({ start: 0, end: 500 });
      r.session.holdLevel(drawn).setWindow({ start: 500, end: 600 });
      r.settle();

      // The rows no window draws and the wire does not cover: the fillers' and
      // the drawn level's page 0 once the first window stops drawing it.
      const cachedRows = (): number => {
        const rowsOf = (key: EpicIndexLevelKey, startsAt: number | null) =>
          (levelOfKey(r, key)?.ranges ?? [])
            .filter((range) => startsAt === null || range.start === startsAt)
            .reduce((rows, range) => rows + range.rows.length, 0);
        return (
          fillers.reduce((total, key) => total + rowsOf(key, null), 0) +
          rowsOf(drawn, 0)
        );
      };
      const published: number[] = [];
      const unsubscribe = r.session.store.subscribe(() => {
        published.push(cachedRows());
      });

      // Page 0 becomes cache with the wire unchanged, and a new hold publishes
      // before the scheduled flush.
      first.setWindow({ start: 100, end: 400 });
      r.session.holdLevel(other);
      r.settle();
      unsubscribe();

      expect(published.length).toBeGreaterThan(0);
      expect(published.every((rows) => rows <= CACHE_BOUND)).toBe(true);
    });

    it("uncovering a level trims the cache in the same update", () => {
      const keys = heavyLevelKeys(CACHE_BOUND / 400 + 1);
      const [last] = keys.slice(-1);
      const r = openRig(heavyEntries(keys.length));
      // 32 levels read and released fill the cache to the bound exactly.
      for (const key of keys.slice(0, -1)) {
        const hold = r.session.holdLevel(key);
        hold.setWindow(FOUR_PAGES);
        r.settle();
        hold.release();
        r.settle();
      }
      expect(rowsHeld(r, null)).toBe(CACHE_BOUND);
      // One more, held and covered: protected, so beyond the bound legitimately.
      const hold = r.session.holdLevel(last);
      hold.setWindow(FOUR_PAGES);
      r.settle();
      expect(rowsHeld(r, null)).toBe(CACHE_BOUND + 400);
      // Released but not yet flushed, so the lane's refusal is what uncovers it.
      hold.release();
      const watches = r.lane.session.sentOfKind("watch");
      const seen: number[] = [];
      const unsubscribe = r.session.store.subscribe(() => {
        seen.push(rowsHeld(r, null));
      });

      r.lane.session.deliver({
        kind: "refused",
        hasBinaryPayload: false,
        authorityEpoch: r.lane.authorityEpoch,
        refusal: {
          target: "coverage",
          frame: "watch",
          generation: watches[watches.length - 1].generation,
        },
        reason: { reason: "budget", budget: "levels" },
      });
      unsubscribe();

      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((rows) => rows <= CACHE_BOUND)).toBe(true);
      // The ranges read least recently went: the first level read is gone and
      // the last one, whose rows were just unprotected, is kept.
      expect(levelOfKey(r, keys[0])).toBeNull();
      expect(levelOfKey(r, last)?.ranges).toHaveLength(4);
    });
  });

  describe("level keys", () => {
    it("tell a folder under parent a:b at path c from one under parent a at path b:c", () => {
      const r = openRig([]);
      const first = levelKey(
        {
          kind: "folder",
          parent: { kind: "artifact", artifactId: "a:b" },
          path: "c",
        },
        SORT_BY_NAME,
      );
      const second = levelKey(
        {
          kind: "folder",
          parent: { kind: "artifact", artifactId: "a" },
          path: "b:c",
        },
        SORT_BY_NAME,
      );

      r.session.holdLevel(first).setWindow(PAGE);
      r.session.holdLevel(second).setWindow(PAGE);
      r.settle();

      expect(Object.keys(r.session.store.getState().levels)).toHaveLength(2);
      expect(levelOfKey(r, first)?.coverage).toEqual({ state: "covered" });
      expect(levelOfKey(r, second)?.coverage).toEqual({ state: "covered" });
    });

    it("tell levels that differ only in a sort field or a sort direction from each other", () => {
      const r = openRig([]);
      const keys: EpicIndexLevelKey[] = [
        ROOT_LEVEL,
        levelKey({ kind: "root" }, { field: "name", direction: "desc" }),
        levelKey({ kind: "root" }, { field: "updated", direction: "asc" }),
        levelKey({ kind: "root" }, { field: "created", direction: "asc" }),
      ];

      for (const key of keys) r.session.holdLevel(key).setWindow(PAGE);
      r.settle();

      expect(Object.keys(r.session.store.getState().levels)).toHaveLength(
        keys.length,
      );
    });
  });
});

describe("artifact index session: the lane's standing and the Deleted cue", () => {
  const PAGE = { start: 0, end: 5 };

  it("moves the Deleted list's cue when a replacement subscription leads with the token the old one ended on", () => {
    const r = openRig(rootEntries(1));
    const before = r.session.store.getState().deletionsCue;

    r.lane.session.drop();
    r.lane.session.connect();

    expect(
      r.lane.session
        .deliveredOfKind("deletionsChanged")
        .map((frame) => frame.revision),
    ).toEqual(["d1", "d1"]);
    expect(r.session.store.getState().deletionsCue).toBe(before + 1);
  });

  it("retains covered rows and refreshes the held pin when the index is confirmed again", () => {
    const r = openRig(rootEntries(3));
    r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
    r.session.acquirePin("a00001", "row");
    r.settle();
    const level = levelOfKey(r, ROOT_LEVEL);
    const pin = indexPinOf(r.session.store.getState(), "a00001");
    const watches = r.lane.session.sentOfKind("watch").length;
    expect(r.session.pinAnswerConfirmed("a00001")).toBe(true);

    r.lane.mode = "queued";
    r.lane.setIndexConfirmed(false);
    expect(r.session.store.getState().indexConfirmed).toBe(false);
    r.lane.setIndexConfirmed(true);
    r.settle();

    const state = r.session.store.getState();
    expect(state.indexConfirmed).toBe(true);
    expect(r.lane.session.sentOfKind("watch")).toHaveLength(watches);
    expect(levelOfKey(r, ROOT_LEVEL)).toBe(level);
    expect(indexPinOf(state, "a00001")).toBe(pin);
    expect(r.session.pinAnswerConfirmed("a00001")).toBe(false);

    r.lane.flush();
    expect(r.session.pinAnswerConfirmed("a00001")).toBe(true);
  });

  it.each([1, 2] as const)(
    "redeclares answered and unanswered ids once each per standing with %i holders",
    (holders) => {
      const answered = "answered";
      const unanswered = "unanswered";
      const r = openRig([entryOf(answered, {}), entryOf(unanswered, {})]);
      const releases = Array.from({ length: holders }, () =>
        r.session.acquirePin(answered, "row"),
      );
      r.settle();
      expect(r.session.pinAnswerConfirmed(answered)).toBe(true);
      r.lane.mode = "queued";
      releases.push(r.session.acquirePin(unanswered, "row"));
      r.settle();
      expect(r.session.pinAnswerConfirmed(unanswered)).toBe(false);
      const wire = r.lane.session;
      const count = (id: string) =>
        wire
          .sentOfKind("pin")
          .flatMap((frame) =>
            frame.pins.filter(({ artifactId }) => artifactId === id),
          ).length;
      expect([count(answered), count(unanswered)]).toEqual([1, 1]);

      wire.drop();
      r.lane.setIndexConfirmed(false);
      wire.connect();
      r.settle();
      expect(r.session.store.getState().indexConfirmed).toBe(false);
      expect([count(answered), count(unanswered)]).toEqual([2, 2]);
      r.lane.setIndexConfirmed(true);
      r.settle();
      expect([count(answered), count(unanswered)]).toEqual([3, 3]);
      for (const release of releases) release();
    },
  );

  it.each([1, 2] as const)(
    "declares an initial pin once under confirmed standing with %i holders",
    (holders) => {
      const lane = new FakeEpicIndexLane({ autoConnect: false, mode: "sync" });
      const r = rig(lane, [entryOf("first", {})]);
      const releases = Array.from({ length: holders }, () =>
        r.session.acquirePin("first", "row"),
      );
      r.settle();
      lane.session.connect();
      r.settle();
      expect(
        lane.session
          .sentOfKind("pin")
          .flatMap((frame) =>
            frame.pins.filter(({ artifactId }) => artifactId === "first"),
          ),
      ).toEqual([{ artifactId: "first", grade: "row" }]);
      expect(r.session.pinAnswerConfirmed("first")).toBe(true);
      for (const release of releases) release();
    },
  );

  describe("indexConfirmed", () => {
    it("is false before the first standing and true after it", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: false, mode: "sync" });
      const r = rig(lane, []);
      expect(r.session.store.getState().indexConfirmed).toBe(false);

      lane.session.connect();

      expect(r.session.store.getState().indexConfirmed).toBe(true);
    });

    it("follows the lane when it holds the index as confirmed or not", () => {
      const r = openRig([]);

      r.lane.setIndexConfirmed(false);
      expect(r.session.store.getState().indexConfirmed).toBe(false);
      r.lane.setIndexConfirmed(true);

      expect(r.session.store.getState().indexConfirmed).toBe(true);
    });

    it("is false after a subscription ends and true after the next one's standing", () => {
      const r = openRig([]);

      r.lane.session.drop();
      expect(r.session.store.getState().indexConfirmed).toBe(false);
      r.lane.session.connect();

      expect(r.session.store.getState().indexConfirmed).toBe(true);
    });

    it("is unchanged over a held outage", () => {
      const r = openRig([]);

      r.lane.session.hold();
      expect(r.session.store.getState().indexConfirmed).toBe(true);
      r.lane.session.resume();

      expect(r.session.store.getState().indexConfirmed).toBe(true);
    });
  });

  it("reads the rows of a released level as not current", () => {
    const r = openRig(rootEntries(3));
    const hold = r.session.holdLevel(ROOT_LEVEL);
    hold.setWindow(PAGE);
    r.settle();
    const confirmed = levelOfKey(r, ROOT_LEVEL);
    expect(
      confirmed === null ? null : indexLevelRowAt(confirmed, 0)?.current,
    ).toBe(true);

    hold.release();
    r.settle();

    const released = levelOfKey(r, ROOT_LEVEL);
    expect(
      released === null ? null : indexLevelRowAt(released, 0)?.current,
    ).toBe(false);
  });
});

describe("artifact index session: the outbound plan during a hold", () => {
  const PAGE = { start: 0, end: 5 };

  it("declares the first watch and pin in order when the first standing is unconfirmed", () => {
    const lane = new FakeEpicIndexLane({ autoConnect: false, mode: "sync" });
    lane.setIndexConfirmed(false);
    const r = rig(lane, rootEntries(5));
    r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
    r.session.acquirePin("a00000", "row");
    r.settle();

    const send = vi.spyOn(lane.session, "sendClientFrame");
    lane.session.connect();
    r.settle();

    expect(r.session.store.getState().indexConfirmed).toBe(false);
    expect(send.mock.calls.map(([frame]) => JSON.stringify(frame))).toEqual([
      JSON.stringify({
        kind: "watch",
        generation: 1,
        levels: [
          {
            levelId: "L1",
            key: ROOT_LEVEL,
            ranges: [{ start: 0, count: 100, heldRevision: null }],
          },
        ],
        hasBinaryPayload: false,
      }),
      JSON.stringify({
        kind: "pin",
        generation: 2,
        pins: [{ artifactId: "a00000", grade: "row" }],
        hasBinaryPayload: false,
      }),
    ]);
  });

  it.each(["the lane", "task selection"])(
    "sends just the final level and pin plan after a hold from %s",
    async (source) => {
      const r = openRig(rootEntries(5));
      const [releasedLevel, wantedLevel] = artifactLevelKeys(2);
      const root = r.session.holdLevel(ROOT_LEVEL);
      const released = r.session.holdLevel(releasedLevel);
      root.setWindow(PAGE);
      released.setWindow(PAGE);
      r.session.acquirePin("a00000", "row");
      const releasePin = r.session.acquirePin("a00002", "row");
      r.settle();

      const lane = r.lane.session;
      const before = [...lane.sentFrames];
      const releasedWatch = lane
        .sentOfKind("watch")[0]
        .levels.find(
          ({ key }) =>
            canonicalIndexLevelKey(key) ===
            canonicalIndexLevelKey(releasedLevel),
        );
      if (releasedWatch === undefined)
        throw new Error("the level was not watched");

      const setHeld = (held: boolean): void => {
        if (source === "the lane") r.lane.setIndexConfirmed(!held);
        else r.session.setTaskSelectionHeld(held);
      };
      setHeld(true);
      expect(r.session.store.getState().indexConfirmed).toBe(false);
      root.release();
      released.release();
      releasePin();
      const temporary = r.session.acquirePin("a00004", "row");
      r.settle();

      r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
      r.session.holdLevel(wantedLevel).setWindow(PAGE);
      r.session.acquirePin("a00000", "content");
      r.session.acquirePin("a00003", "row");
      temporary();
      const locate = r.session.locate("find", "a00003", SORT_BY_NAME);
      r.settle();

      expect(lane.sentFrames).toEqual(before);
      expect(r.session.pinAnswerConfirmed("a00003")).toBe(false);
      setHeld(false);
      r.settle();

      await expect(locate).resolves.toMatchObject({
        kind: "answer",
        answer: { result: "found" },
      });
      const recovered = lane.sentFrames.slice(before.length);
      expect(recovered.map(({ kind }) => kind)).toEqual([
        "locate",
        "unwatch",
        "watch",
        "unpin",
        "pin",
      ]);
      expect(recovered[1]).toMatchObject({ levelIds: [releasedWatch.levelId] });
      expect(
        lane
          .sentOfKind("watch")
          .at(-1)
          ?.levels.map(({ key }) => key),
      ).toEqual([wantedLevel]);
      expect(recovered[3]).toMatchObject({ artifactIds: ["a00002"] });
      expect(lane.sentOfKind("pin").at(-1)?.pins).toEqual([
        { artifactId: "a00000", grade: "content" },
        { artifactId: "a00003", grade: "row" },
      ]);
      expect(r.session.pinAnswerConfirmed("a00003")).toBe(true);
    },
  );

  it("keeps the plan frozen if task selection holds it while lane standing returns", () => {
    const r = openRig(rootEntries(5));
    r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
    r.settle();
    const before = [...r.lane.session.sentFrames];

    r.lane.setIndexConfirmed(false);
    r.session.acquirePin("a00003", "row");
    const stop = r.session.store.subscribe(({ indexConfirmed }) => {
      if (indexConfirmed) r.session.setTaskSelectionHeld(true);
    });
    r.lane.setIndexConfirmed(true);
    r.settle();
    stop();

    expect(r.session.store.getState().indexConfirmed).toBe(false);
    expect(r.lane.session.sentFrames).toEqual(before);

    r.session.setTaskSelectionHeld(false);
    r.settle();
    expect(r.lane.session.sentFrames.slice(before.length)).toEqual([
      expect.objectContaining({
        kind: "pin",
        pins: [{ artifactId: "a00003", grade: "row" }],
      }),
    ]);
  });

  it.each(["continued", "replaced"] as const)(
    "settles remembered-row acquisition when a held subscription is %s",
    (subscription) => {
      const r = openRig(rootEntries(2));
      r.session.holdLevel(
        levelKey({ kind: "root" }, { field: "updated", direction: "desc" }),
      );
      r.settle();
      const lane = r.lane.session;
      const before = [...lane.sentFrames];
      const pin = (id: string) => indexPinOf(r.session.store.getState(), id);
      r.lane.setIndexConfirmed(false);
      r.session.acquirePin("a00000", "row");
      const release = r.session.acquirePin("a00001", "row");
      r.settle();
      expect(pin("a00000")).toMatchObject({ acquiring: true, grade: null });
      expect(pin("a00001")?.acquiring).toBe(true);
      expect(artifactPinView(pin("a00000"), "row").state).toBe("pending");
      release();
      r.settle();
      expect(lane.sentFrames).toEqual(before);

      if (subscription === "replaced") lane.drop();
      r.lane.setIndexConfirmed(true);
      if (subscription === "replaced") lane.connect();
      r.settle();

      expect(pinIds(r)).toEqual(["a00000"]);
      expect(pin("a00001")).toBeNull();
      expect(pin("a00000")?.acquiring).toBeFalsy();
      expect(artifactPinView(pin("a00000"), "row").state).toBe("live");
    },
  );

  it("declares only the current coverage after the held subscription is replaced", () => {
    const r = openRig(rootEntries(5));
    const root = r.session.holdLevel(ROOT_LEVEL);
    root.setWindow(PAGE);
    const releasePin = r.session.acquirePin("a00000", "row");
    r.settle();

    r.lane.setIndexConfirmed(false);
    root.release();
    releasePin();
    const [replacementLevel] = artifactLevelKeys(1);
    r.session.holdLevel(replacementLevel).setWindow(PAGE);
    r.session.acquirePin("a00003", "row");
    r.settle();

    const lane = r.lane.session;
    const before = lane.sentFrames.length;
    lane.drop();
    lane.connect();
    r.settle();

    expect(lane.sentFrames.slice(before).map(({ kind }) => kind)).toEqual([
      "watch",
      "pin",
    ]);
    expect(
      lane
        .sentOfKind("watch")
        .at(-1)
        ?.levels.map(({ key }) => key),
    ).toEqual([replacementLevel]);
    expect(lane.sentOfKind("pin").at(-1)?.pins).toEqual([
      { artifactId: "a00003", grade: "row" },
    ]);
  });
});

describe("artifact index session: an index not held as confirmed", () => {
  it("reads a pin on a missing id as pending, and unknownId once the index is confirmed", () => {
    const r = openRig([]);
    r.lane.setIndexConfirmed(false);

    r.session.acquirePin("ghost", "row");
    r.settle();
    expect(
      artifactPinView(indexPinOf(r.session.store.getState(), "ghost"), "row")
        .state,
    ).toBe("pending");
    r.lane.setIndexConfirmed(true);
    r.settle();

    expect(
      artifactPinView(indexPinOf(r.session.store.getState(), "ghost"), "row")
        .state,
    ).toBe("unknownId");
  });
});

describe("artifact index session: local content", () => {
  const SHA = "c".repeat(64);
  /** A file's object as a computer holds it before Traycer cloud accepted it. */
  const localObject: EpicIndexLocalContentRefs = {
    refs: "object",
    object: {
      sha256: SHA,
      byteLength: 4,
      mediaType: "text/plain",
      status: "unknown",
    },
  };
  /** An HTML head with no capture time, as for references not yet accepted. */
  const localHead: EpicIndexLocalContentRefs = {
    refs: "head",
    head: {
      files: {
        "index.html": {
          sha256: SHA,
          byteLength: 4,
          mediaType: "text/html",
          status: "unknown",
        },
      },
      capturedAt: null,
    },
  };

  const otherHead: EpicIndexLocalContentRefs = {
    refs: "head",
    head: {
      files: {
        "index.html": {
          sha256: "d".repeat(64),
          byteLength: 9,
          mediaType: "text/html",
          status: "unknown",
        },
      },
      capturedAt: null,
    },
  };

  function contentOf(r: Rig, artifactId: string) {
    const view = artifactPinView(
      indexPinOf(r.session.store.getState(), artifactId),
      "content",
    );
    return view.state === "live" ? view.content : null;
  }

  /** What a content holder draws in place of the answer's content. */
  function retainedOf(r: Rig, artifactId: string) {
    const view = artifactPinView(
      indexPinOf(r.session.store.getState(), artifactId),
      "content",
    );
    return view.state === "live" || view.state === "pending"
      ? view.retained
      : null;
  }

  function pendingContentOf(r: Rig, artifactId: string) {
    const view = artifactPinView(
      indexPinOf(r.session.store.getState(), artifactId),
      "content",
    );
    if (view.state !== "pending") return null;
    return view.previous?.state === "live" ? view.previous.content : null;
  }

  function pinnedPage(): Rig {
    // An HTML artifact with no confirmed content: its content pin answers
    // `unavailable` unless the computer holds some of its own.
    const r = openRig([
      entryOf("page", { kind: "html" }),
      entryOf("data", { kind: "file" }),
    ]);
    r.session.acquirePin("page", "content");
    r.session.acquirePin("data", "content");
    r.settle();
    return r;
  }

  it("retains drawable content through held until a definite deletion", () => {
    const original = entryOf("data", { kind: "file" });
    const r = openRig([original]);
    r.session.acquirePin("data", "content");
    r.settle();
    expect(contentOf(r, "data")).toEqual({
      coverage: "confirmed",
      refs: original.content,
    });
    expect(r.session.pinAnswerConfirmed("data")).toBe(true);

    const pin = r.lane.session.sentOfKind("pin").at(-1);
    if (pin === undefined) throw new Error("expected a sent content pin");
    r.lane.session.deliver({
      kind: "pins",
      hasBinaryPayload: false,
      authorityEpoch: r.lane.authorityEpoch,
      generation: pin.generation,
      answers: [
        { artifactId: "data", grade: "content", answer: { state: "held" } },
      ],
    });
    expect(
      currentIndexPinAnswer(
        r.session.store.getState(),
        indexPinOf(r.session.store.getState(), "data"),
      ),
    ).toEqual({ state: "held" });
    expect(r.session.pinAnswerConfirmed("data")).toBe(false);
    expect(pendingContentOf(r, "data")).toEqual({
      coverage: "confirmed",
      refs: original.content,
    });

    const marker = { ...markerOf("data"), kind: "file" as const };
    r.lane.remove([marker]);
    expect(
      artifactPinView(
        indexPinOf(r.session.store.getState(), "data"),
        "content",
      ),
    ).toEqual({ state: "deleted", marker });
    expect(retainedOf(r, "data")).toBeNull();
  });

  it("shows a file's content as confirmed, then local, then confirmed again, an unknown object status included", () => {
    const r = pinnedPage();
    expect(contentOf(r, "data")?.coverage).toBe("confirmed");

    r.lane.setLocalContent("data", localObject);
    expect(contentOf(r, "data")).toEqual({
      coverage: "local",
      refs: localObject,
    });
    r.lane.setLocalContent("data", null);

    expect(contentOf(r, "data")?.coverage).toBe("confirmed");
  });

  it("states an unavailable answer as unavailable, offers the last content with references as retained, and replaces it with the next", () => {
    const r = pinnedPage();
    r.lane.setLocalContent("page", localHead);
    expect(contentOf(r, "page")).toEqual({
      coverage: "local",
      refs: localHead,
    });
    expect(retainedOf(r, "page")).toBeNull();

    r.lane.setLocalContent("page", null);
    expect(contentOf(r, "page")).toEqual({ coverage: "unavailable" });
    expect(retainedOf(r, "page")).toEqual({
      coverage: "local",
      refs: localHead,
    });
    r.lane.setLocalContent("page", otherHead);

    expect(contentOf(r, "page")).toEqual({
      coverage: "local",
      refs: otherHead,
    });
    expect(retainedOf(r, "page")).toBeNull();
  });

  it("offers the last confirmed content as retained when a later answer is unavailable", () => {
    const r = openRig([entryOf("data", { kind: "file" })]);
    r.session.acquirePin("data", "content");
    r.settle();
    r.lane.upsert([{ ...entryOf("data", { kind: "file" }), content: null }]);
    r.settle();

    expect(contentOf(r, "data")).toEqual({ coverage: "unavailable" });
    expect(retainedOf(r, "data")?.coverage).toBe("confirmed");
  });

  it("shows unavailable content as unavailable when nothing with references was held", () => {
    const r = pinnedPage();

    expect(contentOf(r, "page")).toEqual({ coverage: "unavailable" });
  });

  it("clears the retained content on a new authority epoch, so a later unavailable answer offers none", () => {
    const r = pinnedPage();
    r.lane.setLocalContent("page", localHead);
    r.lane.setLocalContent("page", null);
    expect(retainedOf(r, "page")?.coverage).toBe("local");

    r.lane.changeAuthorityEpoch("epoch-2");

    expect(contentOf(r, "page")).toEqual({ coverage: "unavailable" });
    expect(retainedOf(r, "page")).toBeNull();
  });

  it("answers a deleted artifact deleted, then an artifact of the same id with no content unavailable, with no retained content", () => {
    const r = pinnedPage();
    r.lane.setLocalContent("page", localHead);
    expect(contentOf(r, "page")?.coverage).toBe("local");

    r.lane.remove([markerOf("page")]);
    expect(
      artifactPinView(indexPinOf(r.session.store.getState(), "page"), "content")
        .state,
    ).toBe("deleted");
    r.lane.upsert([entryOf("page", { kind: "html" })]);

    expect(contentOf(r, "page")).toEqual({ coverage: "unavailable" });
    expect(retainedOf(r, "page")).toBeNull();
  });

  it("restores a deleted root row and both held pin grades in the same epoch", () => {
    const original = entryOf("file", { kind: "file" });
    const r = openRig([original]);
    const subscription = r.lane.session;
    const hold = r.session.holdLevel(ROOT_LEVEL);
    hold.setWindow({ start: 0, end: 1 });
    r.session.acquirePin("file", "row");
    r.session.acquirePin("file", "content");
    r.settle();

    const rootRow = () => {
      const level = levelOfKey(r, ROOT_LEVEL);
      return level === null ? null : indexLevelRowAt(level, 0);
    };
    const pin = () => indexPinOf(r.session.store.getState(), "file");
    const epoch = r.session.store.getState().authorityEpoch;
    expect(rootRow()).toMatchObject({
      current: true,
      row: { row: "artifact", artifact: original.artifact },
    });
    expect(artifactPinView(pin(), "row")).toMatchObject({ state: "live" });
    expect(contentOf(r, "file")).toEqual({
      coverage: "confirmed",
      refs: original.content,
    });

    const marker: EpicIndexDeletedArtifact = {
      ...markerOf("file"),
      kind: "file",
      createdAt: original.artifact.createdAt,
    };
    r.lane.remove([marker]);
    r.settle();

    expect(levelOfKey(r, ROOT_LEVEL)?.total).toBe(0);
    expect(rootRow()).toBeNull();
    expect(artifactPinView(pin(), "row")).toEqual({ state: "deleted", marker });
    expect(artifactPinView(pin(), "content")).toEqual({
      state: "deleted",
      marker,
    });
    expect(pin()?.retainedContent).toBeNull();

    const restored: FakeIndexEntry = {
      artifact: { ...original.artifact, title: "Restored file", updatedAt: 7 },
      content: {
        refs: "object",
        object: {
          sha256: "b".repeat(64),
          byteLength: 9,
          mediaType: "text/plain",
          status: "published",
        },
      },
    };
    r.lane.upsert([restored]);
    r.settle();

    expect(r.lane.session).toBe(subscription);
    expect(r.session.store.getState()).toMatchObject({
      authorityEpoch: epoch,
      indexConfirmed: true,
    });
    expect(rootRow()).toMatchObject({
      current: true,
      row: { row: "artifact", artifact: restored.artifact },
    });
    expect(artifactPinView(pin(), "row")).toMatchObject({
      state: "live",
      row: { artifact: restored.artifact },
      content: null,
    });
    expect(artifactPinView(pin(), "content")).toMatchObject({
      state: "live",
      row: { artifact: restored.artifact },
      content: { coverage: "confirmed", refs: restored.content },
      retained: null,
    });
  });

  it("clears the retained content when the pin drops to the row grade, and offers none to a content holder re-acquired during the gap", () => {
    const r = openRig([entryOf("page", { kind: "html" })]);
    r.session.acquirePin("page", "row");
    const releaseContent = r.session.acquirePin("page", "content");
    r.settle();
    r.lane.setLocalContent("page", localHead);
    expect(contentOf(r, "page")?.coverage).toBe("local");

    r.lane.session.drop();
    releaseContent();
    r.settle();
    const rowView = artifactPinView(
      indexPinOf(r.session.store.getState(), "page"),
      "row",
    );
    expect(rowView).toMatchObject({ state: "pending", retained: null });
    expect(
      rowView.state === "pending" && rowView.previous?.state === "live"
        ? rowView.previous.content
        : "no previous",
    ).toBeNull();
    r.session.acquirePin("page", "content");

    expect(retainedOf(r, "page")).toBeNull();
    expect(pendingContentOf(r, "page")).toBeNull();
  });

  it("offers a row holder no content from the answers recently cached for an id every holder released", () => {
    const r = openRig([entryOf("data", { kind: "file" })]);
    const releaseContent = r.session.acquirePin("data", "content");
    r.settle();
    expect(contentOf(r, "data")?.coverage).toBe("confirmed");

    releaseContent();
    r.settle();
    r.session.acquirePin("data", "row");

    const view = artifactPinView(
      indexPinOf(r.session.store.getState(), "data"),
      "row",
    );
    let drawn: unknown = "no answer";
    if (view.state === "live") {
      drawn = view.content;
    } else if (view.state === "pending" && view.previous?.state === "live") {
      drawn = view.previous.content;
    }
    expect(drawn).toBeNull();
  });

  it("offers a pending view the retained content when the last answer had none, and none when it carried content", () => {
    const r = openRig([entryOf("data", { kind: "file" })]);
    r.session.acquirePin("data", "content");
    r.settle();
    r.lane.upsert([{ ...entryOf("data", { kind: "file" }), content: null }]);
    r.settle();

    r.lane.session.drop();
    expect(retainedOf(r, "data")?.coverage).toBe("confirmed");

    r.lane.session.connect();
    r.lane.upsert([entryOf("data", { kind: "file" })]);
    r.settle();
    r.lane.session.drop();

    expect(retainedOf(r, "data")).toBeNull();
  });

  it("keeps the last answer's content over a subscription that ends, in the pending view's previous", () => {
    const r = pinnedPage();
    r.lane.setLocalContent("page", localHead);

    r.lane.session.drop();

    expect(pendingContentOf(r, "page")).toEqual({
      coverage: "local",
      refs: localHead,
    });
    expect(retainedOf(r, "page")).toBeNull();
  });

  it("never shows local content from a lane playing Traycer cloud", () => {
    const r = pinnedPage();
    r.lane.playAs("cloud");
    r.lane.setLocalContent("data", localObject);

    expect(contentOf(r, "data")?.coverage).toBe("confirmed");
  });
});
