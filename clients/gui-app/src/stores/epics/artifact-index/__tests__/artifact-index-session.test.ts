import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PINS,
  type EpicIndexFilter,
  type EpicIndexLevelKey,
  type EpicIndexReadStanding,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { EpicIndexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import {
  NO_FILTER,
  ROOT_LEVEL,
  SORT_BY_NAME,
  UNREAD_ROOT_LEVEL,
  entryOf,
  indexStreamClientFactory,
  levelKey,
  markerOf,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  artifactReadMarksPort,
  useArtifactReadMarksStore,
} from "@/stores/epics/artifact-read-marks-store";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
  type IndexLocateOutcome,
} from "../artifact-index-session";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
  indexLevelRowAt,
  indexPinOf,
  type ArtifactReadToken,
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

/** Every session a test opened, disposed after it so none keeps listening to the shared marks store. */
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
    readMarks: artifactReadMarksPort(EPIC_ID),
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
    readMarks: { state: "applied", history: "history-1" },
    indexConfirmed: true,
  });
}

/** A `standing` of the current epoch arrives, as the lane would send it. */
function deliverStanding(r: Rig, readMarks: EpicIndexReadStanding): void {
  r.lane.session.deliver({
    kind: "standing",
    hasBinaryPayload: false,
    authorityEpoch: r.lane.authorityEpoch,
    readMarks,
    indexConfirmed: true,
  });
}

/** The lane's answer to the mark-all sent as `requestId`, as it would send it. */
function deliverMarkAllAnswer(
  r: Rig,
  requestId: string,
  outcome: "issued" | "withheld" | "historyMismatch",
): void {
  r.lane.session.deliver({
    kind: "markAllAnswered",
    hasBinaryPayload: false,
    authorityEpoch: r.lane.authorityEpoch,
    requestId,
    outcome,
  });
}

/** The token a viewer drawing the pin's live answer would mark read with. */
function readTokenOf(r: Rig, artifactId: string): ArtifactReadToken {
  const view = artifactPinView(
    indexPinOf(r.session.store.getState(), artifactId),
    "row",
  );
  if (view.state !== "live" || view.readToken === null) {
    throw new Error(`No read token for ${artifactId}.`);
  }
  return view.readToken;
}

/** Levels of an artifact position each, `q0`, `q1`, ... */
function artifactLevelKeys(count: number): EpicIndexLevelKey[] {
  return Array.from({ length: count }, (_, index) =>
    levelKey(
      { kind: "artifact", artifactId: `q${index}` },
      SORT_BY_NAME,
      NO_FILTER,
    ),
  );
}

beforeEach(() => {
  localStorage.clear();
  useArtifactReadMarksStore.setState({ marksByEpic: {} });
});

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
      NO_FILTER,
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
        levelKey(
          { kind: "artifact", artifactId: `q${index}` },
          SORT_BY_NAME,
          NO_FILTER,
        ),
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
        NO_FILTER,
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
        levelKey(
          { kind: "artifact", artifactId: "p0" },
          SORT_BY_NAME,
          NO_FILTER,
        ),
      );
      hold.setWindow({ start: 0, end: 10 });
      const keys = holdLevels(r, EPIC_INDEX_MAX_LEVELS);
      r.settle();

      hold.setWindow({ start: 0, end: 11 });
      r.settle();

      expect(
        levelOfKey(
          r,
          levelKey(
            { kind: "artifact", artifactId: "p0" },
            SORT_BY_NAME,
            NO_FILTER,
          ),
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
  const cases: ReadonlyArray<[string, string, EpicIndexFilter, string]> = [
    ["found", "a00001", NO_FILTER, "found"],
    ["filteredOut", "a00001", { ...NO_FILTER, kinds: ["file"] }, "filteredOut"],
    ["deleted", "gone", NO_FILTER, "deleted"],
    ["unknownId", "nope", NO_FILTER, "unknownId"],
  ];

  it.each(cases)("resolves %s", async (_label, artifactId, filter, result) => {
    const r = openRig(rootEntries(3));
    r.lane.remove([markerOf("gone")]);

    const outcome = await r.session.locate("goto", artifactId, SORT, filter);

    expect(outcome.kind).toBe("answer");
    expect(outcome.kind === "answer" ? outcome.answer.result : null).toBe(
      result,
    );
  });

  it("cancels an older locate with the same purpose when a newer one is asked", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    const r = rig(lane, rootEntries(3));
    const older = r.session.locate("goto", "a00000", SORT, NO_FILTER);
    const newer = r.session.locate("goto", "a00001", SORT, NO_FILTER);
    const other = r.session.locate("reveal", "a00002", SORT, NO_FILTER);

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

  it("resolves refused when read state is withheld for a read-filtered locate", async () => {
    const r = openRig(rootEntries(3));
    r.lane.setWithheld("cutNotPublished");

    const outcome = await r.session.locate("goto", "a00001", SORT, {
      ...NO_FILTER,
      read: "unread",
    });

    expect(outcome).toEqual({
      kind: "refused",
      reason: { reason: "readStateUnavailable" },
    });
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

describe("artifact index session: read marks", () => {
  function marksOf() {
    return useArtifactReadMarksStore.getState().marksByEpic[EPIC_ID];
  }

  /** An open task with `m1` read at open, and `id` unread above the watermark and pinned. */
  function openWithUnread(id: string, activity: string | null): Rig {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf(id, { activity })]);
    r.session.acquirePin(id, "row");
    r.settle();
    return r;
  }

  function refuseMark(r: Rig, artifactId: string): void {
    r.lane.session.deliver({
      kind: "refused",
      hasBinaryPayload: false,
      authorityEpoch: r.lane.authorityEpoch,
      refusal: { target: "markRead", artifactId },
      reason: { reason: "readStateUnavailable" },
    });
  }

  it("issues the first watermark into the device store when a task first opens", () => {
    openRig([entryOf("m1", { activity: "7" })]);

    expect(marksOf()).toEqual({
      history: "history-1",
      watermark: "7",
      marks: {},
    });
  });

  it("records a mark at the token's activity, and sends it", () => {
    const r = openWithUnread("m2", "9");

    r.session.markRead("m2", readTokenOf(r, "m2"));

    expect(marksOf().marks).toEqual({ m2: "9" });
    expect(r.lane.session.sentOfKind("markRead")).toEqual([
      expect.objectContaining({
        history: "history-1",
        artifactId: "m2",
        activity: "9",
      }),
    ]);
  });

  it("marks the activity the reader saw, not the one the pin has advanced to", () => {
    const r = openWithUnread("m2", "9");
    const seen = readTokenOf(r, "m2");
    r.lane.upsert([entryOf("m2", { activity: "12" })]);
    expect(readTokenOf(r, "m2").activity).toBe("12");

    r.session.markRead("m2", seen);

    expect(marksOf().marks).toEqual({ m2: "9" });
    expect(r.lane.session.sentOfKind("markRead")).toEqual([
      expect.objectContaining({ artifactId: "m2", activity: "9" }),
    ]);
  });

  it("marks nothing for a token of another history than the one in force", () => {
    const r = openWithUnread("m2", "9");

    r.session.markRead("m2", { history: "other-history", activity: "9" });

    expect(marksOf().marks).toEqual({});
    expect(r.lane.session.sentOfKind("markRead")).toEqual([]);
  });

  it("marks nothing at a token of an answer given under another history, until the artifact is answered again under the one in force", () => {
    const r = openWithUnread("m2", "9");
    const stale = readTokenOf(r, "m2");
    // The lane moves to another history: its connection holds that history's
    // marks and says so in a `standing`.
    r.lane.session.connection?.setMarks({
      history: "history-2",
      watermark: "0",
      marks: {},
    });
    deliverStanding(r, {
      state: "issued",
      history: "history-2",
      watermark: "0",
    });
    const sent = r.lane.session.sentOfKind("markRead").length;

    r.session.markRead("m2", stale);

    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(sent);
    expect(marksOf().history).toBe("history-2");
    expect(marksOf().marks).toEqual({});

    r.lane.session.deliver({
      kind: "pins",
      hasBinaryPayload: false,
      authorityEpoch: r.lane.authorityEpoch,
      generation: r.lane.session.connection?.latestGeneration ?? 1,
      answers: [
        {
          artifactId: "m2",
          grade: "row",
          answer: {
            state: "live",
            row: {
              artifact: entryOf("m2", { activity: "9" }).artifact,
              childCount: 0,
              unread: "self",
              activity: "9",
              ancestors: [],
            },
          },
        },
      ],
    });
    r.session.markRead("m2", readTokenOf(r, "m2"));

    expect(marksOf().marks).toEqual({ m2: "9" });
    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(sent + 1);
  });

  it("sends the device's marks again on a reconnect, and the lane applies them", () => {
    const r = openWithUnread("m2", "9");
    r.session.markRead("m2", readTokenOf(r, "m2"));

    r.lane.session.drop();
    r.lane.session.connect();

    const standings = r.lane.session.deliveredOfKind("standing");
    expect(standings.at(-1)?.readMarks).toEqual({
      state: "applied",
      history: "history-1",
    });
    expect(r.lane.session.connection?.marks?.marks).toEqual({ m2: "9" });
  });

  it("owes a mark the lane refused, and the lane ends up holding it", () => {
    const r = openWithUnread("doc", "9");
    r.lane.mode = "queued";
    r.session.markRead("doc", readTokenOf(r, "doc"));
    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(1);
    // The lane refused the mark: it never takes the frame.
    r.lane.session.queued.splice(0);

    refuseMark(r, "doc");
    r.settle();
    r.lane.flush();

    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(2);
    expect(r.lane.session.connection?.marks?.marks).toEqual({ doc: "9" });
  });

  it("sends a mark again when read state was withheld in between, because no marks were in force", () => {
    const r = openWithUnread("doc", "9");
    // A new subscription, so the open request carried the device's marks.
    r.lane.session.drop();
    r.lane.session.connect();
    r.settle();
    r.session.markRead("doc", readTokenOf(r, "doc"));
    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(1);
    // The lane holds only what the open request carried.
    r.lane.session.connection?.setMarks({
      history: "history-1",
      watermark: "5",
      marks: {},
    });

    deliverStanding(r, { state: "withheld", reason: "historyNotEstablished" });
    deliverStanding(r, { state: "applied", history: "history-1" });

    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(2);
    expect(r.lane.session.connection?.marks?.marks).toEqual({ doc: "9" });
  });

  it("sends a refused mark again at most three times per standing, and again once the next standing arrives", () => {
    const r = openWithUnread("doc", "9");
    r.lane.mode = "queued";
    r.session.markRead("doc", readTokenOf(r, "doc"));
    deliverStanding(r, { state: "applied", history: "history-1" });

    for (let refusal = 0; refusal < 5; refusal += 1) {
      refuseMark(r, "doc");
      r.settle();
    }
    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(4);

    deliverStanding(r, { state: "applied", history: "history-1" });

    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(5);
  });

  it("raises the watermark and drops the marks when everything is marked read", async () => {
    const r = openWithUnread("m2", "9");
    r.session.markRead("m2", readTokenOf(r, "m2"));
    r.lane.upsert([entryOf("m3", { activity: "12" })]);

    const outcome = await r.session.markAllRead();

    expect(outcome).toEqual({ kind: "issued" });
    expect(marksOf()).toEqual({
      history: "history-1",
      watermark: "12",
      marks: {},
    });
  });

  it("leaves the device's marks untouched while read state is withheld", async () => {
    const r = openWithUnread("m2", "9");
    const token = readTokenOf(r, "m2");
    r.session.markRead("m2", token);
    const before = marksOf();
    const sent = r.lane.session.sentOfKind("markRead").length;

    r.lane.setWithheld("historyNotEstablished");
    r.session.markRead("m2", token);
    const outcome = await r.session.markAllRead();

    expect(outcome).toEqual({ kind: "withheld" });
    expect(marksOf()).toBe(before);
    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(sent);
    expect(r.lane.session.sentOfKind("markAllRead")).toEqual([]);
  });

  it("sends a mark-all asked for between subscriptions on the next one, and answers it issued", async () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf("m2", { activity: "9" })]);
    r.lane.session.drop();

    const outcome = r.session.markAllRead();
    expect(r.lane.session.sentOfKind("markAllRead")).toEqual([]);
    r.lane.session.connect();

    expect(r.lane.session.sentOfKind("markAllRead")).toEqual([
      expect.objectContaining({ history: "history-1" }),
    ]);
    await expect(outcome).resolves.toEqual({ kind: "issued" });
    expect(marksOf().watermark).toBe("9");
  });

  it("joins a mark-all asked for again in the same history to the pending one", async () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.session.drop();

    const first = r.session.markAllRead();
    const second = r.session.markAllRead();
    r.lane.session.connect();

    expect(second).toBe(first);
    await first;
    expect(r.lane.session.sentOfKind("markAllRead")).toHaveLength(1);
  });

  it("resolves a mark-all the lane answers historyMismatch as refused, and does not send it again", async () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.mode = "queued";
    const outcome = r.session.markAllRead();
    const [frame] = r.lane.session.sentOfKind("markAllRead");

    deliverMarkAllAnswer(r, frame.requestId, "historyMismatch");

    await expect(outcome).resolves.toEqual({
      kind: "refused",
      reason: "historyMismatch",
    });
    r.lane.mode = "sync";
    r.lane.session.drop();
    r.lane.session.connect();

    expect(r.lane.session.sentOfKind("markAllRead")).toHaveLength(1);
  });

  it("resolves a mark-all the lane answers withheld as withheld, whatever the standing says", async () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.mode = "queued";
    const outcome = r.session.markAllRead();
    const [frame] = r.lane.session.sentOfKind("markAllRead");

    deliverMarkAllAnswer(r, frame.requestId, "withheld");

    await expect(outcome).resolves.toEqual({ kind: "withheld" });
  });

  it("ignores an answer carrying another request's id", async () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.mode = "queued";
    let settled = false;
    const outcome = r.session.markAllRead().then((result) => {
      settled = true;
      return result;
    });
    const [frame] = r.lane.session.sentOfKind("markAllRead");

    deliverMarkAllAnswer(r, "mark-all-999", "issued");
    await Promise.resolve();
    expect(settled).toBe(false);
    deliverMarkAllAnswer(r, frame.requestId, "issued");

    await expect(outcome).resolves.toEqual({ kind: "issued" });
  });

  it("reports a mark-all whose reply was lost as unconfirmed, and never sends it again, so later edits stay unread", async () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf("m2", { activity: "9" })]);
    r.lane.mode = "queued";
    const outcome = r.session.markAllRead();
    // The lane takes the frame and issues cut 9; its reply is lost with the connection.
    r.lane.session.hold();
    const [frame] = r.lane.session.queued.splice(0);
    r.lane.answer(r.lane.session, frame);
    r.lane.session.drop();
    r.lane.mode = "sync";
    r.lane.upsert([entryOf("m3", { activity: "12" })]);

    r.lane.session.connect();

    await expect(outcome).resolves.toEqual({ kind: "unconfirmed" });
    expect(r.lane.session.sentOfKind("markAllRead")).toHaveLength(1);
    expect(marksOf().watermark).toBe("5");
  });

  describe("two windows over one device store", () => {
    function twoWindows() {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const a = rig(lane, [entryOf("m1", { activity: "5" })]);
      return { lane, a };
    }

    it("sends a mark one window recorded on the other window's subscription", () => {
      const { lane, a } = twoWindows();
      rig(lane, []);
      lane.upsert([entryOf("m2", { activity: "9" })]);
      a.session.acquirePin("m2", "row");
      a.settle();

      a.session.markRead("m2", readTokenOf(a, "m2"));

      expect(lane.sessions[1].sentOfKind("markRead")).toEqual([
        expect.objectContaining({
          history: "history-1",
          artifactId: "m2",
          activity: "9",
        }),
      ]);
    });

    it("sends a mark recorded between building the open request and the standing once the lane declares", () => {
      const { lane } = twoWindows();
      const base = indexStreamClientFactory(lane);
      const recordingDuringOpen: EpicIndexStreamClientFactory = (
        epicId,
        callbacks,
        readMarksProvider,
      ) =>
        base(epicId, callbacks, () => {
          const wire = readMarksProvider();
          useArtifactReadMarksStore
            .getState()
            .recordRead(EPIC_ID, "history-1", "late", "50");
          return wire;
        });

      rigWith(lane, [], recordingDuringOpen);

      expect(lane.sessions[1].sentOfKind("markRead")).toEqual([
        expect.objectContaining({ artifactId: "late", activity: "50" }),
      ]);
    });

    it("opens a new subscription carrying the watermark the other window raised, once the scheduler runs", async () => {
      const { lane, a } = twoWindows();
      const b = rig(lane, []);
      lane.upsert([entryOf("m2", { activity: "12" })]);

      await a.session.markAllRead();
      expect(lane.sessions).toHaveLength(2);
      b.settle();

      expect(lane.sessions).toHaveLength(3);
      expect(lane.sessions[2].deliveredOfKind("standing")[0].readMarks).toEqual(
        { state: "applied", history: "history-1" },
      );
      expect(lane.sessions[2].connection?.marks?.watermark).toBe("12");
    });

    it("replaces a subscription for a cut another window saved only after its own standing callback returned, and declares coverage on the replacement", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.setWithheld("cutNotPublished");
      const r = rig(lane, [entryOf("m1", { activity: "5" })]);
      r.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 5 });
      r.session.acquirePin("m1", "row");
      r.settle();
      // Another window saves cut 9 while this one is withheld.
      useArtifactReadMarksStore
        .getState()
        .issueWatermark(EPIC_ID, "history-1", "9");

      lane.setWithheld(null);

      expect(lane.sessions).toHaveLength(1);
      r.settle();
      expect(lane.sessions).toHaveLength(2);
      const fresh = lane.session;
      expect(
        fresh
          .sentOfKind("watch")
          .map((frame) => frame.levels.map((level) => level.levelId)),
      ).toEqual([["L1"]]);
      expect(fresh.sentOfKind("pin")).toHaveLength(1);
      expect(levelOfKey(r, ROOT_LEVEL)?.coverage).toEqual({ state: "covered" });
      expect(levelOfKey(r, ROOT_LEVEL)?.ranges.length).toBeGreaterThan(0);
      expect(
        artifactPinView(indexPinOf(r.session.store.getState(), "m1"), "row"),
      ).toMatchObject({ state: "live" });
    });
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
        start: 0,
        rows: [],
      });

      expect(settled).not.toBeNull();
      expect(levelOfKey(r, ROOT_LEVEL)?.revision).toBe(settled);
    });
  });

  describe("read-filtered levels while read state is withheld", () => {
    it("covers the plain level and refuses the read-filtered one without sending it", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.setWithheld("cutNotPublished");
      const r = rig(lane, rootEntries(3));

      r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
      r.session.holdLevel(UNREAD_ROOT_LEVEL).setWindow(PAGE);
      r.settle();

      expect(levelOfKey(r, ROOT_LEVEL)?.coverage).toEqual({ state: "covered" });
      expect(levelOfKey(r, UNREAD_ROOT_LEVEL)?.coverage).toEqual({
        state: "refused",
        reason: { reason: "readStateUnavailable" },
      });
      expect(
        lane.session
          .sentOfKind("watch")
          .flatMap((frame) => frame.levels.map((level) => level.levelId)),
      ).toHaveLength(1);
      expect(lane.session.deliveredOfKind("refused")).toEqual([]);
    });

    it("covers a read-filtered level held again after read state recovers", () => {
      const r = openRig(rootEntries(3));
      const hold = r.session.holdLevel(UNREAD_ROOT_LEVEL);
      hold.setWindow(PAGE);
      r.settle();
      expect(levelOfKey(r, UNREAD_ROOT_LEVEL)?.coverage).toEqual({
        state: "covered",
      });

      r.lane.setWithheld("cutNotPublished");
      hold.release();
      r.settle();
      r.lane.setWithheld(null);
      r.session.holdLevel(UNREAD_ROOT_LEVEL).setWindow(PAGE);
      r.settle();

      expect(levelOfKey(r, UNREAD_ROOT_LEVEL)?.coverage).toEqual({
        state: "covered",
      });
      expect(levelOfKey(r, UNREAD_ROOT_LEVEL)?.total).toBe(0);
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
        NO_FILTER,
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
    it("drops the rows of the oldest held but uncovered levels past the cache budget, and keeps their entries", () => {
      const count = 230;
      const keys = artifactLevelKeys(count);
      const r = openRig(
        keys.flatMap((_, index) => [
          entryOf(`q${index}`, {}),
          entryOf(`c${index}`, { parentId: `q${index}` }),
        ]),
      );
      for (const key of keys) {
        r.session.holdLevel(key).setWindow(PAGE);
        r.settle();
      }

      const rowsOf = keys.map(
        (key) => levelOfKey(r, key)?.ranges.length ?? null,
      );

      expect(rowsOf.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
      expect(rowsOf.slice(6).every((held) => held === 1)).toBe(true);
      expect(levelOfKey(r, keys[count - 1])?.coverage).toEqual({
        state: "covered",
      });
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
        NO_FILTER,
      );
      const second = levelKey(
        {
          kind: "folder",
          parent: { kind: "artifact", artifactId: "a" },
          path: "b:c",
        },
        SORT_BY_NAME,
        NO_FILTER,
      );

      r.session.holdLevel(first).setWindow(PAGE);
      r.session.holdLevel(second).setWindow(PAGE);
      r.settle();

      expect(Object.keys(r.session.store.getState().levels)).toHaveLength(2);
      expect(levelOfKey(r, first)?.coverage).toEqual({ state: "covered" });
      expect(levelOfKey(r, second)?.coverage).toEqual({ state: "covered" });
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

  it("follows a standing sent again within a subscription and holds what it held", () => {
    const r = openRig(rootEntries(3));
    r.session.holdLevel(ROOT_LEVEL).setWindow(PAGE);
    r.session.acquirePin("a00001", "row");
    r.settle();
    const level = levelOfKey(r, ROOT_LEVEL);
    const pin = indexPinOf(r.session.store.getState(), "a00001");
    const watches = r.lane.session.sentOfKind("watch").length;
    const pins = r.lane.session.sentOfKind("pin").length;

    r.lane.setIndexConfirmed(false);
    expect(r.session.store.getState().indexConfirmed).toBe(false);
    r.lane.setIndexConfirmed(true);
    r.settle();

    const state = r.session.store.getState();
    expect(state.indexConfirmed).toBe(true);
    expect(state.standing).toEqual(r.lane.session.connection?.standing);
    expect(r.lane.session.sentOfKind("watch")).toHaveLength(watches);
    expect(r.lane.session.sentOfKind("pin")).toHaveLength(pins);
    expect(levelOfKey(r, ROOT_LEVEL)).toBe(level);
    expect(indexPinOf(state, "a00001")).toBe(pin);
  });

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

describe("artifact index session: a mark-all and the lane's standing", () => {
  function marksOf() {
    return useArtifactReadMarksStore.getState().marksByEpic[EPIC_ID];
  }

  /** Open at `issued` 5 with a row at 9 served and the lane's published cut still 5. */
  function openWithServedRowAboveCut(): Rig {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.publishCut("5");
    r.lane.upsert([entryOf("m2", { activity: "9" })]);
    r.session.acquirePin("m2", "row");
    r.settle();
    return r;
  }

  it("keeps a held mark-all pending when the index stops being confirmed, infers nothing from the standing, and answers it once a cut covers it", async () => {
    const r = openWithServedRowAboveCut();
    let settled = false;
    const outcome = r.session.markAllRead().then((result) => {
      settled = true;
      return result;
    });
    expect(r.lane.session.sentOfKind("markAllRead")).toHaveLength(1);

    r.lane.setIndexConfirmed(false);
    await Promise.resolve();

    expect(settled).toBe(false);
    expect(marksOf().watermark).toBe("5");
    expect(r.lane.sessions).toHaveLength(1);
    r.lane.publishCut("9");

    await expect(outcome).resolves.toEqual({ kind: "issued" });
    expect(marksOf().watermark).toBe("9");
  });

  it("settles a mark-all issued by its answer when the watermark does not move", async () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.publishCut("5");

    const outcome = await r.session.markAllRead();

    expect(outcome).toEqual({ kind: "issued" });
    expect(r.lane.sessions).toHaveLength(1);
  });

  it("settles a mark-all issued when the consumer withholds read state from the callback for the advancing standing", async () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf("m2", { activity: "9" })]);
    let withheld = false;
    const stop = r.session.store.subscribe((state) => {
      const standing = state.standing;
      if (
        withheld ||
        standing?.state !== "issued" ||
        standing.watermark !== "9"
      ) {
        return;
      }
      withheld = true;
      r.lane.setWithheld("historyNotEstablished");
    });

    const outcome = await r.session.markAllRead();
    stop();

    expect(withheld).toBe(true);
    expect(outcome).toEqual({ kind: "issued" });
  });

  it("settles a held mark-all issued on the live subscription when an epoch change is provoked from the callback for its advancing standing as a held outage resumes", async () => {
    const r = openWithServedRowAboveCut();
    const outcome = r.session.markAllRead();
    r.lane.session.hold();
    r.lane.publishCut("9");
    let changed = false;
    const stop = r.session.store.subscribe((state) => {
      const standing = state.standing;
      if (
        changed ||
        standing?.state !== "issued" ||
        standing.watermark !== "9"
      ) {
        return;
      }
      changed = true;
      r.lane.changeAuthorityEpoch("epoch-2");
    });

    r.lane.session.resume();
    stop();

    expect(changed).toBe(true);
    await expect(outcome).resolves.toEqual({ kind: "issued" });
    expect(r.lane.sessions).toHaveLength(1);
  });

  it("cancels a mark-all asked for in the gap of a subscription the consumer ended from a buffered standing's callback, and sends nothing under the old history", async () => {
    const r = openWithServedRowAboveCut();
    void r.session.markAllRead();
    r.lane.session.hold();
    r.lane.publishCut("9");
    let second: Promise<unknown> | null = null;
    const stop = r.session.store.subscribe((state) => {
      const standing = state.standing;
      if (
        second !== null ||
        standing?.state !== "issued" ||
        standing.watermark !== "9"
      ) {
        return;
      }
      r.lane.session.drop();
      second = r.session.markAllRead();
      r.lane.history = "history-2";
      r.lane.publishCut("9");
      r.lane.session.connect();
    });

    r.lane.session.resume();
    stop();

    expect(second).not.toBeNull();
    await expect(second).resolves.toEqual({ kind: "cancelled" });
    expect(
      r.lane.session.sentOfKind("markAllRead").map((frame) => frame.history),
    ).toEqual(["history-1"]);
  });

  describe("a mark-all and a newer history", () => {
    it("settles a sent mark-all unconfirmed when a mark-all under a newer history is asked, sends the second at once with a new id, and ignores the first's late answer", async () => {
      const r = openRig([entryOf("m1", { activity: "5" })]);
      r.lane.mode = "queued";
      const first = r.session.markAllRead();
      r.lane.history = "history-2";
      deliverStanding(r, {
        state: "issued",
        history: "history-2",
        watermark: "3",
      });

      const second = r.session.markAllRead();

      await expect(first).resolves.toEqual({ kind: "unconfirmed" });
      const sent = r.lane.session.sentOfKind("markAllRead");
      expect(sent.map((frame) => frame.history)).toEqual([
        "history-1",
        "history-2",
      ]);
      expect(new Set(sent.map((frame) => frame.requestId)).size).toBe(2);
      let settled = false;
      void second.then(() => {
        settled = true;
      });
      deliverMarkAllAnswer(r, sent[0].requestId, "issued");
      await Promise.resolve();
      expect(settled).toBe(false);
      deliverMarkAllAnswer(r, sent[1].requestId, "issued");
      await expect(second).resolves.toEqual({ kind: "issued" });
      expect(r.lane.sessions).toHaveLength(1);
    });

    it("cancels a mark-all not yet sent when the next subscription leads with another history", async () => {
      const r = openRig([entryOf("m1", { activity: "5" })]);
      r.lane.session.drop();
      const pending = r.session.markAllRead();
      r.lane.history = "history-2";

      r.lane.session.connect();

      await expect(pending).resolves.toEqual({ kind: "cancelled" });
      expect(r.lane.session.sentOfKind("markAllRead")).toEqual([]);
    });

    it("settles a mark-all not yet sent withheld when the next subscription leads withheld", async () => {
      const r = openRig([entryOf("m1", { activity: "5" })]);
      r.lane.session.drop();
      const pending = r.session.markAllRead();
      r.lane.setWithheld("historyNotEstablished");

      r.lane.session.connect();

      await expect(pending).resolves.toEqual({ kind: "withheld" });
      expect(r.lane.session.sentOfKind("markAllRead")).toEqual([]);
    });
  });

  describe("a stream that closes", () => {
    it("settles a mark-all asked for in the gap cancelled, and every later one at once", async () => {
      const r = openRig([entryOf("m1", { activity: "5" })]);
      r.lane.session.drop();
      const pending = r.session.markAllRead();

      r.lane.session.closeFatally();

      await expect(pending).resolves.toEqual({ kind: "cancelled" });
      await expect(r.session.markAllRead()).resolves.toEqual({
        kind: "cancelled",
      });
      expect(r.lane.session.sentOfKind("markAllRead")).toEqual([]);
    });

    it("settles a sent mark-all whose answer never came unconfirmed", async () => {
      const r = openRig([entryOf("m1", { activity: "5" })]);
      r.lane.mode = "queued";
      const sent = r.session.markAllRead();

      r.lane.session.closeFatally();

      await expect(sent).resolves.toEqual({ kind: "unconfirmed" });
    });
  });

  describe("a stream that closes and then reconnects", () => {
    it("cancels a mark-all while closed, and syncs again after the fresh standing", async () => {
      const r = openRig([entryOf("m1", { activity: "5" })]);
      r.lane.upsert([entryOf("m2", { activity: "9" })]);
      r.session.acquirePin("m2", "row");
      r.settle();

      r.lane.session.closeFatally();
      await expect(r.session.markAllRead()).resolves.toEqual({
        kind: "cancelled",
      });
      expect(r.lane.session.sentOfKind("markAllRead")).toEqual([]);
      r.lane.session.connect();
      r.settle();

      r.session.markRead("m2", readTokenOf(r, "m2"));
      expect(r.lane.session.sentOfKind("markRead")).toEqual([
        expect.objectContaining({ artifactId: "m2", activity: "9" }),
      ]);
      r.lane.upsert([entryOf("m3", { activity: "12" })]);
      await expect(r.session.markAllRead()).resolves.toEqual({
        kind: "issued",
      });
      expect(r.lane.session.sentOfKind("markAllRead")).toHaveLength(1);
    });
  });

  describe("a cut held back by a row the lane served again", () => {
    it("holds a mark-all after a reconnect that answers the held range unchanged, until a cut covers the row", async () => {
      const r = openRig([entryOf("m1", { activity: "5" })]);
      r.lane.publishCut("5");
      r.lane.upsert([entryOf("m2", { activity: "9" })]);
      const hold = r.session.holdLevel(ROOT_LEVEL);
      hold.setWindow({ start: 0, end: 5 });
      r.settle();
      const unreadOfM2 = () => {
        const level = levelOfKey(r, ROOT_LEVEL);
        const shown = level === null ? null : indexLevelRowAt(level, 1);
        return shown?.row.row === "artifact" ? shown.row.unread : null;
      };
      expect(unreadOfM2()).toBe("self");

      r.lane.session.drop();
      r.lane.session.connect();
      r.settle();
      expect(r.lane.session.deliveredOfKind("rangeUnchanged")).toHaveLength(1);
      let outcome: string | null = null;
      const pending = r.session.markAllRead().then((result) => {
        outcome = result.kind;
        return result;
      });
      await Promise.resolve();

      expect(outcome).toBeNull();
      expect(unreadOfM2()).toBe("self");
      r.lane.publishCut("9");

      await expect(pending).resolves.toEqual({ kind: "issued" });
      r.settle();
      expect(unreadOfM2()).toBe("none");
    });
  });

  describe("a read state recovered after it was withheld", () => {
    it("applies the marks the open request carried, so a row below the device cut reads read", () => {
      useArtifactReadMarksStore
        .getState()
        .issueWatermark(EPIC_ID, "history-1", "20");
      const r = openRig([entryOf("m1", { activity: "15" })]);
      r.session.acquirePin("m1", "row");
      r.settle();

      r.lane.setWithheld("cutNotPublished");
      r.lane.setWithheld(null);

      expect(r.session.store.getState().standing).toEqual({
        state: "applied",
        history: "history-1",
      });
      expect(r.lane.session.connection?.marks?.watermark).toBe("20");
      const view = artifactPinView(
        indexPinOf(r.session.store.getState(), "m1"),
        "row",
      );
      expect(view.state === "live" ? view.row.unread : null).toBe("none");
    });

    it("replaces the subscription for the device cut when the lane issues a lower one after withheld", () => {
      useArtifactReadMarksStore
        .getState()
        .issueWatermark(EPIC_ID, "history-1", "20");
      const r = openRig([entryOf("m1", { activity: "15" })]);

      deliverStanding(r, { state: "withheld", reason: "cutNotPublished" });
      deliverStanding(r, {
        state: "issued",
        history: "history-1",
        watermark: "12",
      });
      r.settle();

      expect(r.lane.sessions).toHaveLength(2);
      expect(r.lane.session.connection?.marks?.watermark).toBe("20");
    });
  });

  describe("an index not held as confirmed", () => {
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

      expect(
        artifactPinView(indexPinOf(r.session.store.getState(), "ghost"), "row")
          .state,
      ).toBe("unknownId");
    });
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
    expect(retainedOf(r, "page")?.content).toEqual({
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

  it("marks a retained content read at the activity of the answer that carried it, not the later one's", () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.publishCut("5");
    const r = rig(lane, [entryOf("data", { kind: "file", activity: "7" })]);
    r.session.acquirePin("data", "content");
    r.settle();
    lane.upsert([
      { ...entryOf("data", { kind: "file", activity: "8" }), content: null },
    ]);
    r.settle();

    const view = artifactPinView(
      indexPinOf(r.session.store.getState(), "data"),
      "content",
    );
    if (view.state !== "live") throw new Error("expected a live answer");
    expect(view.content).toEqual({ coverage: "unavailable" });
    expect(view.readToken).toEqual({ history: "history-1", activity: "8" });
    expect(view.retained?.content.coverage).toBe("confirmed");
    expect(view.retained?.readToken).toEqual({
      history: "history-1",
      activity: "7",
    });
    const retainedToken = view.retained?.readToken ?? null;
    if (retainedToken === null) throw new Error("expected a token");

    r.session.markRead("data", retainedToken);

    expect(lane.session.sentOfKind("markRead")).toEqual([
      expect.objectContaining({ artifactId: "data", activity: "7" }),
    ]);
  });

  it("shows unavailable content as unavailable when nothing with references was held", () => {
    const r = pinnedPage();

    expect(contentOf(r, "page")).toEqual({ coverage: "unavailable" });
  });

  it("clears the retained content on a new authority epoch, so a later unavailable answer offers none", () => {
    const r = pinnedPage();
    r.lane.setLocalContent("page", localHead);
    r.lane.setLocalContent("page", null);
    expect(retainedOf(r, "page")?.content.coverage).toBe("local");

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

  it("offers a pending view's retained content no read token, whether the last answer had no content or carried it", () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.publishCut("5");
    const r = rig(lane, [entryOf("data", { kind: "file", activity: "7" })]);
    r.session.acquirePin("data", "content");
    r.settle();
    lane.upsert([
      { ...entryOf("data", { kind: "file", activity: "8" }), content: null },
    ]);
    r.settle();

    lane.session.drop();
    const afterUnavailable = artifactPinView(
      indexPinOf(r.session.store.getState(), "data"),
      "content",
    );
    expect(afterUnavailable.state).toBe("pending");
    if (afterUnavailable.state !== "pending") return;
    expect(afterUnavailable.retained?.content.coverage).toBe("confirmed");
    expect(afterUnavailable.retained?.readToken).toBeNull();

    lane.session.connect();
    lane.upsert([entryOf("data", { kind: "file", activity: "9" })]);
    r.settle();
    lane.session.drop();
    const afterContent = artifactPinView(
      indexPinOf(r.session.store.getState(), "data"),
      "content",
    );
    expect(afterContent.state).toBe("pending");
    if (afterContent.state !== "pending") return;
    expect(afterContent.retained?.readToken ?? null).toBeNull();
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
