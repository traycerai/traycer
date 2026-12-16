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
  });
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

    it("starts the Deleted list's cue over, so the same token as the old authority's is a change", () => {
      const r = openWithHeldContent();
      expect(r.session.store.getState().deletionsRevision).toBe("d1");

      voidEpoch(r);
      expect(r.session.store.getState().deletionsRevision).toBeNull();
      r.lane.session.deliver({
        kind: "deletionsChanged",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-2",
        revision: "d1",
      });

      expect(r.session.store.getState().deletionsRevision).toBe("d1");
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

  it("issues the first watermark into the device store when a task first opens", () => {
    openRig([entryOf("m1", { activity: "7" })]);

    expect(marksOf()).toEqual({
      history: "history-1",
      watermark: "7",
      marks: {},
    });
  });

  it("records a mark at the activity of the pinned answer, and sends it", () => {
    const r = openWithUnread("m2", "9");

    r.session.markRead("m2");

    expect(marksOf().marks).toEqual({ m2: "9" });
    expect(r.lane.session.sentOfKind("markRead")).toEqual([
      expect.objectContaining({
        history: "history-1",
        artifactId: "m2",
        activity: "9",
      }),
    ]);
  });

  it("marks nothing for an id that is not pinned", () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf("m2", { activity: "9" })]);

    r.session.markRead("m2");

    expect(marksOf().marks).toEqual({});
    expect(r.lane.session.sentOfKind("markRead")).toEqual([]);
  });

  it("marks nothing for an artifact with no activity", () => {
    const r = openWithUnread("m2", null);

    r.session.markRead("m2");

    expect(marksOf().marks).toEqual({});
    expect(r.lane.session.sentOfKind("markRead")).toEqual([]);
  });

  it("marks nothing for an answer given under another read-mark history, until it is answered again under the one in force", () => {
    const r = openWithUnread("m2", "9");
    // The lane moves to another history: its connection holds that history's
    // marks and says so in a `standing`.
    r.lane.session.connection?.setMarks({
      history: "history-2",
      watermark: "0",
      marks: {},
    });
    r.lane.session.deliver({
      kind: "standing",
      hasBinaryPayload: false,
      authorityEpoch: r.lane.authorityEpoch,
      readMarks: { state: "issued", history: "history-2", watermark: "0" },
    });
    const sent = r.lane.session.sentOfKind("markRead").length;

    r.session.markRead("m2");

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
    r.session.markRead("m2");

    expect(marksOf().marks).toEqual({ m2: "9" });
    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(sent + 1);
  });

  it("sends the device's marks again on a reconnect, and the lane applies them", () => {
    const r = openWithUnread("m2", "9");
    r.session.markRead("m2");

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
    const r = openWithUnread("m2", "9");
    r.session.markRead("m2");
    r.lane.upsert([entryOf("m3", { activity: "12" })]);

    r.session.markAllRead();

    expect(marksOf()).toEqual({
      history: "history-1",
      watermark: "12",
      marks: {},
    });
  });

  it("leaves the device's marks untouched while read state is withheld", () => {
    const r = openWithUnread("m2", "9");
    r.session.markRead("m2");
    const before = marksOf();
    const sent = r.lane.session.sentOfKind("markRead").length;

    r.lane.setWithheld("historyNotEstablished");
    r.session.markRead("m2");
    r.session.markAllRead();

    expect(marksOf()).toBe(before);
    expect(r.lane.session.sentOfKind("markRead")).toHaveLength(sent);
    expect(r.lane.session.sentOfKind("markAllRead")).toEqual([]);
  });

  it("sends a mark-all asked for between subscriptions on the next one", () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.upsert([entryOf("m2", { activity: "9" })]);
    r.lane.session.drop();

    r.session.markAllRead();
    expect(r.lane.session.sentOfKind("markAllRead")).toEqual([]);
    r.lane.session.connect();

    expect(r.lane.session.sentOfKind("markAllRead")).toEqual([
      expect.objectContaining({ history: "history-1" }),
    ]);
    expect(marksOf().watermark).toBe("9");
  });

  it("drops a mark-all the lane refused, and does not send it on the next subscription", () => {
    const r = openRig([entryOf("m1", { activity: "5" })]);
    r.lane.mode = "queued";
    r.session.markAllRead();
    r.lane.session.deliver({
      kind: "refused",
      hasBinaryPayload: false,
      authorityEpoch: r.lane.authorityEpoch,
      refusal: { target: "markAllRead" },
      reason: { reason: "historyMismatch" },
    });

    r.lane.mode = "sync";
    r.lane.session.drop();
    r.lane.session.connect();

    expect(r.lane.session.sentOfKind("markAllRead")).toHaveLength(1);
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

      a.session.markRead("m2");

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

    it("opens a new subscription carrying the watermark the other window raised", () => {
      const { lane, a } = twoWindows();
      rig(lane, []);
      lane.upsert([entryOf("m2", { activity: "12" })]);

      a.session.markAllRead();

      expect(lane.sessions).toHaveLength(3);
      expect(lane.sessions[2].deliveredOfKind("standing")[0].readMarks).toEqual(
        { state: "applied", history: "history-1" },
      );
      expect(lane.sessions[2].connection?.marks?.watermark).toBe("12");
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

    it("ignores an answer to a handle the level no longer has", () => {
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
      ).toEqual({ state: "pending", previous: { state: "unknownId" } });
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
        keys.map((_, index) => entryOf(`c${index}`, { parentId: `q${index}` })),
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
