import { beforeEach, describe, expect, it } from "vitest";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PINS,
  type EpicIndexFilter,
  type EpicIndexLevelKey,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  NO_FILTER,
  ROOT_LEVEL,
  SORT_BY_NAME,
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
  heldRangeRevision,
  indexLevelOf,
  indexLevelRowAt,
  indexPinOf,
} from "../artifact-index-store";
import { artifactPinView } from "../use-artifact-pin";

const EPIC_ID = "epic-1";

interface Rig {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Runs the coverage work the session scheduled, until none is left. */
  settle(): void;
}

function rig(lane: FakeEpicIndexLane, entries: readonly FakeIndexEntry[]): Rig {
  lane.upsert(entries);
  const tasks: (() => void)[] = [];
  let clock = 0;
  const session = createArtifactIndexSession({
    epicId: EPIC_ID,
    streamClientFactory: indexStreamClientFactory(lane),
    readMarks: artifactReadMarksPort(EPIC_ID),
    schedule: (task) => tasks.push(task),
    now: () => {
      clock += 1;
      return clock;
    },
  });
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

beforeEach(() => {
  localStorage.clear();
  useArtifactReadMarksStore.setState({ marksByEpic: {} });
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
    function voidEpoch(r: Rig): void {
      // Only the `standing` arrives: the fresh answers are still on their way.
      r.lane.authorityEpoch = "epoch-2";
      r.lane.session.deliver({
        kind: "standing",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-2",
        readMarks: { state: "applied", history: "history-1" },
      });
    }

    function openWithHeldContent(): Rig {
      const r = openRig(rootEntries(5));
      r.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 5 });
      r.session.acquirePin("a00001", "row");
      r.settle();
      return r;
    }

    it("makes held ranges undeclarable while still drawing their rows", () => {
      const r = openWithHeldContent();
      const level = levelOfKey(r, ROOT_LEVEL);
      expect(
        level === null
          ? null
          : heldRangeRevision(level, { start: 0, count: 100 }),
      ).not.toBeNull();

      voidEpoch(r);

      const voided = levelOfKey(r, ROOT_LEVEL);
      expect(
        voided === null
          ? null
          : heldRangeRevision(voided, { start: 0, count: 100 }),
      ).toBeNull();
      const drawn = voided === null ? null : indexLevelRowAt(voided, 0);
      expect(drawn).not.toBeNull();
      expect(drawn?.current).toBe(false);
    });

    it("makes pins pending, with their last answer as previous", () => {
      const r = openWithHeldContent();
      const answered = indexPinOf(r.session.store.getState(), "a00001")?.answer;

      voidEpoch(r);

      const pin = indexPinOf(r.session.store.getState(), "a00001");
      expect(pin?.answer).toBeNull();
      expect(pin?.previous).toEqual(answered);
      expect(artifactPinView(pin, "row")).toEqual({
        state: "pending",
        previous: answered,
      });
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

describe("artifact index session: read marks", () => {
  function marksOf() {
    return useArtifactReadMarksStore.getState().marksByEpic[EPIC_ID];
  }

  it("issues the first watermark into the device store when a task first opens", () => {
    openRig([entryOf("m1", { activity: "7" })]);

    expect(marksOf()).toEqual({
      history: "history-1",
      watermark: "7",
      marks: {},
    });
  });

  it("records a mark on the device and sends it", () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf("m2", { activity: "9" })]);

    r.session.markRead("m2", "9");

    expect(marksOf().marks).toEqual({ m2: "9" });
    expect(r.lane.session.sentOfKind("markRead")).toEqual([
      expect.objectContaining({
        history: "history-1",
        artifactId: "m2",
        activity: "9",
      }),
    ]);
  });

  it("records and sends no mark for an artifact with no activity", () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);

    r.session.markRead("m1", null);

    expect(marksOf().marks).toEqual({});
    expect(r.lane.session.sentOfKind("markRead")).toEqual([]);
  });

  it("sends the device's marks again on a reconnect, and the lane applies them", () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf("m2", { activity: "9" })]);
    r.session.markRead("m2", "9");

    r.lane.session.drop();
    r.lane.session.connect();

    const standings = r.lane.session.deliveredOfKind("standing");
    expect(standings.at(-1)?.readMarks).toEqual({
      state: "applied",
      history: "history-1",
    });
    expect(r.lane.session.connection?.marks?.marks).toEqual({ m2: "9" });
  });

  it("raises the watermark and drops the marks when everything is marked read", () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf("m2", { activity: "9" })]);
    r.session.markRead("m2", "9");
    r.lane.upsert([entryOf("m3", { activity: "12" })]);

    r.session.markAllRead();

    expect(marksOf()).toEqual({
      history: "history-1",
      watermark: "12",
      marks: {},
    });
  });

  it("leaves the device's marks untouched while read state is withheld", () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf("m2", { activity: "9" })]);
    r.session.markRead("m2", "9");
    const before = marksOf();
    const sent = r.lane.session.sentOfKind("markRead").length;

    r.lane.setWithheld("historyNotEstablished");
    r.session.markRead("m2", "10");
    r.session.markAllRead();

    expect(marksOf()).toBe(before);
    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(sent);
    expect(r.lane.session.sentOfKind("markAllRead")).toEqual([]);
  });
});
