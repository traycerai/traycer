/**
 * The fake index lane is a third implementation of the contract beside the
 * host's and the pool's, so the rule it must serve is pinned here as the
 * contract states it: `epicIndexLevelKeySchema`'s paragraph on a row's
 * EFFECTIVE parent (protocol/src/host/epic/index-subscribe.ts). Each case
 * reads what the lane serves through the real adapter, which parses every
 * frame against the server schema.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EpicIndexAncestor,
  EpicIndexLevelKey,
  EpicIndexLevelRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import { FakeEpicIndexLane } from "../__testing__/fake-epic-index-lane";
import type { FakeIndexEntry } from "../__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  SORT_BY_NAME,
  entryOf,
  levelKey,
  markerOf,
  wireAdapter,
  type WiredIndexLane,
} from "../__testing__/epic-index-fixtures";

interface Rig extends WiredIndexLane {
  readonly lane: FakeEpicIndexLane;
  /** Covers `key` under a fresh level id and returns that id. */
  cover(key: EpicIndexLevelKey): string;
}

function rig(entries: readonly FakeIndexEntry[]): Rig {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(entries);
  const wired = wireAdapter(lane, { heldRevision: () => null });
  let covered = 0;
  return {
    ...wired,
    lane,
    cover: (key) => {
      covered += 1;
      const levelId = `L${String(covered)}`;
      wired.adapter.watch([
        { levelId, key, ranges: [{ start: 0, count: 50 }] },
      ]);
      return levelId;
    },
  };
}

/** The rows of a level as the lane last read them out, named by id or folder path. */
function rowsOf(r: Rig, levelId: string): string[] {
  const reads = r
    .eventsOfKind("range")
    .filter((event) => event.levelId === levelId);
  const last = reads.at(-1);
  if (last === undefined) throw new Error(`level ${levelId} was not read`);
  return last.rows.map(nameOfRow);
}

function nameOfRow(row: EpicIndexLevelRow): string {
  return row.row === "artifact" ? row.artifact.id : `folder:${row.path}`;
}

function childCountOf(r: Rig, levelId: string, id: string): number | null {
  const last = r
    .eventsOfKind("range")
    .filter((event) => event.levelId === levelId)
    .at(-1);
  const row = last?.rows.find((candidate) => nameOfRow(candidate) === id);
  return row === undefined ? null : row.childCount;
}

function under(artifactId: string): EpicIndexLevelKey {
  return levelKey({ kind: "artifact", artifactId }, SORT_BY_NAME);
}

function folderOf(path: string): EpicIndexLevelKey {
  return levelKey(
    { kind: "folder", parent: { kind: "root" }, path },
    SORT_BY_NAME,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("effective parent (epicIndexLevelKeySchema): a parent that is not a live artifact", () => {
  it("lists a row whose parent is a chat id, a deleted artifact or an unheld id at the root, grouped by relativePath, with its true parentId", () => {
    const r = rig([
      entryOf("gone", {}),
      entryOf("viaChat", { parentId: "chat-1" }),
      entryOf("viaDeleted", { parentId: "gone" }),
      entryOf("viaUnheld", { parentId: "never-held" }),
      entryOf("filed", { parentId: "chat-1", relativePath: "docs/filed.md" }),
    ]);
    r.lane.remove([markerOf("gone")]);

    const root = r.cover(ROOT_LEVEL);
    const docs = r.cover(folderOf("docs"));

    expect(rowsOf(r, root)).toEqual([
      "folder:docs",
      "viaChat",
      "viaDeleted",
      "viaUnheld",
    ]);
    expect(rowsOf(r, docs)).toEqual(["filed"]);
    const parentIds = r
      .eventsOfKind("range")
      .flatMap((event) => event.rows)
      .flatMap((row) => (row.row === "artifact" ? [row.artifact] : []))
      .map((artifact) => [artifact.id, artifact.parentId]);
    expect(parentIds).toEqual(
      expect.arrayContaining([
        ["viaChat", "chat-1"],
        ["viaDeleted", "gone"],
        ["viaUnheld", "never-held"],
        ["filed", "chat-1"],
      ]),
    );
  });
});

describe("effective parent (epicIndexLevelKeySchema): a parent that is deleted and restored", () => {
  it("moves its children to the root, names both levels as changed, and moves them back when it is restored", () => {
    const r = rig([entryOf("p", {}), entryOf("kid", { parentId: "p" })]);
    const root = r.cover(ROOT_LEVEL);
    const parent = r.cover(under("p"));
    expect(rowsOf(r, root)).toEqual(["p"]);
    expect(rowsOf(r, parent)).toEqual(["kid"]);
    const changesBefore = r.eventsOfKind("level-changed").length;

    r.lane.remove([markerOf("p")]);

    const afterDelete = r.eventsOfKind("level-changed").slice(changesBefore);
    expect(new Set(afterDelete.map((event) => event.levelId))).toEqual(
      new Set([root, parent]),
    );
    const rereadRoot = r.cover(ROOT_LEVEL);
    expect(rowsOf(r, rereadRoot)).toEqual(["kid"]);

    const changesAfterDelete = r.eventsOfKind("level-changed").length;
    r.lane.upsert([entryOf("p", {})]);

    const afterRestore = r
      .eventsOfKind("level-changed")
      .slice(changesAfterDelete);
    // The root's key is covered twice now, under L3 as well as `root`.
    expect(afterRestore.map((event) => event.levelId)).toEqual(
      expect.arrayContaining([root, parent]),
    );
    const restoredRoot = r.cover(ROOT_LEVEL);
    const restoredParent = r.cover(under("p"));
    expect(rowsOf(r, restoredRoot)).toEqual(["p"]);
    expect(rowsOf(r, restoredParent)).toEqual(["kid"]);
  });
});

describe("effective parent (epicIndexLevelKeySchema): a loop of live artifacts", () => {
  /**
   * `a` -> `b` -> `c` -> `a` through `parentId`; `s` its own parent; `t` hangs
   * from `b`, a tail that runs into the loop.
   */
  const LOOP: readonly FakeIndexEntry[] = [
    entryOf("a", { parentId: "c" }),
    entryOf("b", { parentId: "a" }),
    entryOf("c", { parentId: "b" }),
    entryOf("s", { parentId: "s" }),
    entryOf("t", { parentId: "b" }),
  ];

  it("puts the member with the smallest id at the root and every other member under its parentId, a self-loop at the root", () => {
    const r = rig(LOOP);

    const root = r.cover(ROOT_LEVEL);
    const underA = r.cover(under("a"));
    const underB = r.cover(under("b"));
    const underC = r.cover(under("c"));
    const underS = r.cover(under("s"));

    expect(rowsOf(r, root)).toEqual(["a", "s"]);
    expect(rowsOf(r, underA)).toEqual(["b"]);
    expect(rowsOf(r, underB)).toEqual(["c", "t"]);
    expect(rowsOf(r, underC)).toEqual([]);
    expect(rowsOf(r, underS)).toEqual([]);
  });

  it("counts children, lists a pin's ancestors and locates by effective parents, ending on the loop", () => {
    const r = rig(LOOP);
    const root = r.cover(ROOT_LEVEL);

    expect(childCountOf(r, root, "a")).toBe(1);
    expect(childCountOf(r, root, "s")).toBe(0);

    r.adapter.pin([{ artifactId: "t", grade: "row" }]);
    const pinned = r.eventsOfKind("pin-answer").at(-1);
    expect(pinned?.answer.state).toBe("live");
    const ancestors =
      pinned?.answer.state === "live" ? pinned.answer.row.ancestors : [];
    expect(
      ancestors.map((step) => (step.step === "artifact" ? step.id : step.path)),
    ).toEqual(["a", "b"]);

    r.adapter.locate({
      requestId: "where",
      artifactId: "t",
      sort: SORT_BY_NAME,
    });
    const located = r.eventsOfKind("located").at(-1);
    expect(located?.answer.result).toBe("found");
    const positions =
      located?.answer.result === "found"
        ? located.answer.steps.map((step) =>
            step.position.kind === "artifact"
              ? step.position.artifactId
              : "root",
          )
        : [];
    expect(positions).toEqual(["root", "a", "b"]);
  });
});

describe("a pin's ancestor artifact steps (epicIndexAncestorSchema)", () => {
  function folderLayout(
    entry: FakeIndexEntry,
    folderName: string,
  ): FakeIndexEntry {
    return {
      ...entry,
      artifact: { ...entry.artifact, folderName, layout: "folder" },
    };
  }

  function chainOf(r: Rig, artifactId: string): readonly EpicIndexAncestor[] {
    const answer = r
      .eventsOfKind("pin-answer")
      .filter((event) => event.artifactId === artifactId)
      .at(-1)?.answer;
    if (answer?.state !== "live") throw new Error("the pin was not live");
    return answer.row.ancestors;
  }

  function plan2(relativePath: string): FakeIndexEntry {
    return folderLayout(entryOf("P2", { relativePath }), "plan-2");
  }

  it("carries each ancestor's own relativePath beside a folderName that differs from it", () => {
    const r = rig([
      folderLayout(entryOf("decoy", { relativePath: "docs/plan-2" }), "decoy"),
      plan2("docs/plan"),
      entryOf("C", { parentId: "P2" }),
    ]);

    r.adapter.pin([
      { artifactId: "decoy", grade: "row" },
      { artifactId: "C", grade: "row" },
    ]);

    const decoy = r
      .eventsOfKind("pin-answer")
      .find((event) => event.artifactId === "decoy")?.answer;
    expect(
      decoy?.state === "live" ? decoy.row.artifact.relativePath : null,
    ).toBe("docs/plan-2");
    expect(chainOf(r, "C")).toEqual([
      { step: "folder", path: "docs", name: "docs" },
      {
        step: "artifact",
        id: "P2",
        kind: "spec",
        title: "P2",
        folderName: "plan-2",
        relativePath: "docs/plan",
      },
    ]);
  });

  it("carries null for an ancestor that has no relativePath", () => {
    const r = rig([entryOf("P", {}), entryOf("C", { parentId: "P" })]);

    r.adapter.pin([{ artifactId: "C", grade: "row" }]);

    expect(chainOf(r, "C")).toEqual([
      {
        step: "artifact",
        id: "P",
        kind: "spec",
        title: "P",
        folderName: "P",
        relativePath: null,
      },
    ]);
  });

  it("answers a held pin again when only an ancestor's relativePath leaf changes", () => {
    const r = rig([plan2("docs/plan"), entryOf("C", { parentId: "P2" })]);
    r.adapter.pin([{ artifactId: "C", grade: "row" }]);
    const before = chainOf(r, "C");
    const answersBefore = r.eventsOfKind("pin-answer").length;

    r.lane.upsert([plan2("docs/plan-b")]);

    expect(r.eventsOfKind("pin-answer").length).toBeGreaterThan(answersBefore);
    const after = chainOf(r, "C");
    expect(after.filter((step) => step.step === "folder")).toEqual(
      before.filter((step) => step.step === "folder"),
    );
    expect(after.at(-1)).toEqual({
      step: "artifact",
      id: "P2",
      kind: "spec",
      title: "P2",
      folderName: "plan-2",
      relativePath: "docs/plan-b",
    });
  });
});

describe("the fake's delayed mode", () => {
  it("answers a frame once its delay has run out", () => {
    vi.useFakeTimers();
    const lane = new FakeEpicIndexLane({
      autoConnect: true,
      mode: { kind: "delayed", ms: 50 },
    });
    lane.upsert([entryOf("one", {})]);
    const wired = wireAdapter(lane, { heldRevision: () => null });

    wired.adapter.watch([
      { levelId: "first", key: ROOT_LEVEL, ranges: [{ start: 0, count: 10 }] },
    ]);
    vi.advanceTimersByTime(49);
    expect(wired.eventsOfKind("range")).toHaveLength(0);

    vi.advanceTimersByTime(1);

    expect(wired.eventsOfKind("range")).toHaveLength(1);
  });

  it("answers frames in the order they were sent, a later one waiting behind an earlier one with a longer delay", () => {
    vi.useFakeTimers();
    const lane = new FakeEpicIndexLane({
      autoConnect: true,
      mode: { kind: "delayed", ms: 100 },
    });
    lane.upsert([entryOf("one", {})]);
    const wired = wireAdapter(lane, { heldRevision: () => null });
    wired.adapter.watch([
      { levelId: "first", key: ROOT_LEVEL, ranges: [{ start: 0, count: 10 }] },
    ]);
    lane.mode = { kind: "delayed", ms: 10 };
    wired.adapter.pin([{ artifactId: "one", grade: "row" }]);

    vi.advanceTimersByTime(10);
    expect(wired.events.map((event) => event.kind)).not.toContain("pin-answer");
    expect(wired.eventsOfKind("range")).toHaveLength(0);

    vi.advanceTimersByTime(90);

    const answered = wired.events
      .map((event) => event.kind)
      .filter((kind) => kind === "range" || kind === "pin-answer");
    expect(answered).toEqual(["range", "pin-answer"]);
  });

  it("never answers a frame of a subscription that was replaced before its delay ran out", () => {
    vi.useFakeTimers();
    const lane = new FakeEpicIndexLane({
      autoConnect: true,
      mode: { kind: "delayed", ms: 50 },
    });
    lane.upsert([entryOf("one", {})]);
    const wired = wireAdapter(lane, { heldRevision: () => null });
    wired.adapter.watch([
      { levelId: "first", key: ROOT_LEVEL, ranges: [{ start: 0, count: 10 }] },
    ]);

    lane.session.drop();
    lane.session.connect();
    vi.advanceTimersByTime(500);

    // Only the coverage the adapter declared again on the new subscription:
    // the frame of the replaced one is not answered on it.
    expect(lane.session.deliveredOfKind("range")).toHaveLength(1);
  });
});

describe("the folder rows a level answers with", () => {
  it("counts a level's folders on its range, folders first", () => {
    const r = rig([
      entryOf("a1", {}),
      entryOf("a2", {}),
      entryOf("a3", {}),
      entryOf("in-docs", { relativePath: "docs/in-docs.md" }),
      entryOf("in-notes", { relativePath: "notes/in-notes.md" }),
    ]);

    const root = r.cover(ROOT_LEVEL);

    const delivered = r.lane.session
      .deliveredOfKind("range")
      .filter((frame) => frame.levelId === root);
    expect(delivered.map((frame) => frame.folders)).toEqual([2]);
    expect(delivered[0].total).toBe(5);
    expect(delivered[0].rows.map((row) => row.row)).toEqual([
      "folder",
      "folder",
      "artifact",
      "artifact",
      "artifact",
    ]);
  });

  it("sends the new folder count with levelsChanged when a write adds a folder", () => {
    const r = rig([entryOf("a1", {})]);
    r.cover(ROOT_LEVEL);
    const before = r.lane.session.deliveredOfKind("levelsChanged").length;

    r.lane.upsert([entryOf("filed", { relativePath: "docs/filed.md" })]);

    const changed = r.lane.session
      .deliveredOfKind("levelsChanged")
      .slice(before)
      .flatMap((frame) => frame.levels);
    expect(changed.map((level) => [level.total, level.folders])).toEqual([
      [2, 1],
    ]);
  });
});
