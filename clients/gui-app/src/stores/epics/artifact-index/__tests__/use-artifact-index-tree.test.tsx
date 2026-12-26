/**
 * `useArtifactIndexTree` over a real session and the fake lane: what it holds
 * and covers as a reader scrolls, expands and leaves.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { Profiler, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  type EpicIndexLevelKey,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  SORT_BY_NAME,
  entryOf,
  indexStreamClientFactory,
  levelKey,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { indexLevelOf, canonicalIndexLevelKey } from "../artifact-index-store";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
} from "../artifact-index-session";
import { TASK_ROOT } from "../artifact-index-tree";
import {
  useArtifactIndexTree,
  type ArtifactIndexTree,
} from "../use-artifact-index-tree";
import { NO_INDEX_WRITES } from "../index-write-overlay";

interface Opened {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Runs the flushes the session scheduled, inside `act`. */
  settle(): void;
}

const openedSessions: ArtifactIndexSession[] = [];

function openOn(entries: readonly FakeIndexEntry[]): Opened {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(entries);
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-tree-hook",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    // A clock that never moves: no reader is read ahead of, so the pages a
    // level is read in are exactly its window's.
    now: () => 0,
  });
  openedSessions.push(session);
  return {
    lane,
    session,
    settle: () => {
      act(() => {
        for (
          let task = tasks.shift();
          task !== undefined;
          task = tasks.shift()
        ) {
          task();
        }
      });
    },
  };
}

interface Props {
  readonly opened: Opened | null;
  readonly expanded: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

function mount(opened: Opened, expanded: ReadonlySet<string>) {
  const view = { sort: SORT_BY_NAME, writes: NO_INDEX_WRITES };
  const hook = renderHook(
    (props: Props) =>
      useArtifactIndexTree(
        props.opened?.session ?? null,
        {
          ...view,
          expanded: props.expanded,
          writes: NO_INDEX_WRITES,
        },
        TASK_ROOT,
      ),
    { initialProps: { opened, expanded } },
  );
  opened.settle();
  return hook;
}

function under(artifactId: string): EpicIndexLevelKey {
  return levelKey({ kind: "artifact", artifactId }, SORT_BY_NAME);
}

/** The ranges a level was last declared with, by its key. */
function lastRanges(
  opened: Opened,
  key: EpicIndexLevelKey,
): { start: number; count: number }[] | null {
  const wanted = JSON.stringify(key);
  for (const frame of [...opened.lane.session.sentOfKind("watch")].reverse()) {
    for (const level of frame.levels) {
      if (JSON.stringify(level.key) === wanted) {
        return level.ranges.map((range) => ({
          start: range.start,
          count: range.count,
        }));
      }
    }
  }
  return null;
}

/** The handle a level was covered under. */
function levelIdOf(opened: Opened, key: EpicIndexLevelKey): string | null {
  const wanted = JSON.stringify(key);
  for (const frame of opened.lane.session.sentOfKind("watch")) {
    for (const level of frame.levels) {
      if (JSON.stringify(level.key) === wanted) return level.levelId;
    }
  }
  return null;
}

function unwatched(opened: Opened): string[] {
  return opened.lane.session
    .sentOfKind("unwatch")
    .flatMap((frame) => frame.levelIds);
}

function setWindow(
  opened: Opened,
  tree: ArtifactIndexTree,
  start: number,
  end: number,
): void {
  act(() => {
    tree.setWindow({ start, end });
  });
  opened.settle();
}

/** `a00010` and `a00150` hold children: three and 250. */
function scrollEntries(): FakeIndexEntry[] {
  return [
    ...rootEntries(300),
    ...["x", "y", "z"].map((id) => entryOf(id, { parentId: "a00010" })),
    ...Array.from({ length: 250 }, (_, index) =>
      entryOf(`k${String(index).padStart(3, "0")}`, { parentId: "a00150" }),
    ),
  ];
}

afterEach(() => {
  cleanup();
  for (const session of openedSessions.splice(0)) session.dispose();
});

describe("useArtifactIndexTree: the rows", () => {
  it("counts the root, splices an expanded level in once its row is loaded, and finds a row by level and offset", () => {
    const opened = openOn(scrollEntries());
    const hook = mount(opened, new Set(["a00010"]));
    // Nothing drawn yet: the levels are held for their totals and first page.
    expect(hook.result.current.rootTotal).toBe(300);

    setWindow(opened, hook.result.current, 0, 20);

    const tree = hook.result.current;
    expect(tree.rootTotal).toBe(300);
    expect(tree.count).toBe(300 + 3);
    expect(tree.rowAt(10)).toMatchObject({
      kind: "artifact",
      expansionKey: "a00010",
      depth: 0,
      expanded: true,
    });
    expect(tree.rowAt(11)).toMatchObject({
      kind: "artifact",
      expansionKey: "x",
      depth: 1,
    });
    expect(tree.rowAt(14)).toMatchObject({ expansionKey: "a00011", depth: 0 });
    expect(tree.rowAt(303)).toBeNull();
    expect(tree.indexOf(ROOT_LEVEL, 11)).toBe(14);
    expect(tree.indexOf(under("a00010"), 1)).toBe(12);
    expect(tree.indexOf(under("nowhere"), 0)).toBeNull();
  });
});

describe("useArtifactIndexTree: the levels it holds", () => {
  it("reads each level around its part of the window and holds the others for their totals", () => {
    const opened = openOn(scrollEntries());
    const hook = mount(opened, new Set(["a00010", "a00150"]));
    setWindow(opened, hook.result.current, 0, 20);
    expect(lastRanges(opened, under("a00010"))).toEqual([
      { start: 0, count: 100 },
    ]);

    // The reader scrolls to rows 150..160 of the root, past `a00010`'s rows.
    const at = hook.result.current.indexOf(ROOT_LEVEL, 150);
    expect(at).not.toBeNull();
    if (at === null) return;
    setWindow(opened, hook.result.current, at - 5, at + 5);
    expect(hook.result.current.rowAt(at)).toMatchObject({
      expansionKey: "a00150",
    });
    // `a00150` is loaded now: its level opens under it.
    setWindow(opened, hook.result.current, at - 5, at + 5);

    expect(lastRanges(opened, ROOT_LEVEL)).toEqual([
      { start: 100, count: 100 },
    ]);
    expect(lastRanges(opened, under("a00150"))).toEqual([
      { start: 0, count: 100 },
    ]);
    // Out of the window: held, with no window, reading its first page alone.
    expect(lastRanges(opened, under("a00010"))).toEqual([
      { start: 0, count: 100 },
    ]);
  });

  it("reads a level around the rows of the window that fall in it alone, and the level above for its total", () => {
    const opened = openOn(scrollEntries());
    const hook = mount(opened, new Set(["a00150"]));
    // Row 150 of the root is loaded, so its children follow it from row 151.
    setWindow(opened, hook.result.current, 140, 160);
    expect(lastRanges(opened, ROOT_LEVEL)).toEqual([
      { start: 100, count: 100 },
    ]);

    // Rows 271..281 are the children at offsets 120..130, none of the root's.
    setWindow(opened, hook.result.current, 271, 281);

    expect(lastRanges(opened, under("a00150"))).toEqual([
      { start: 100, count: 100 },
    ]);
    expect(lastRanges(opened, ROOT_LEVEL)).toEqual([{ start: 0, count: 100 }]);

    // Back at the top of the root, the child level has no row in the window:
    // it is held with none, which reads its first page.
    setWindow(opened, hook.result.current, 0, 20);

    expect(lastRanges(opened, under("a00150"))).toEqual([
      { start: 0, count: 100 },
    ]);
  });

  it("releases a level when its row is collapsed, which the lane sees as unwatched", () => {
    const opened = openOn(scrollEntries());
    const hook = mount(opened, new Set(["a00010"]));
    setWindow(opened, hook.result.current, 0, 20);
    const childLevel = levelIdOf(opened, under("a00010"));
    expect(childLevel).not.toBeNull();
    expect(unwatched(opened)).toEqual([]);

    hook.rerender({ opened, expanded: NONE });
    opened.settle();

    expect(unwatched(opened)).toEqual([childLevel]);
  });

  it("releases every level on unmount", () => {
    const opened = openOn(scrollEntries());
    const hook = mount(opened, new Set(["a00010"]));
    setWindow(opened, hook.result.current, 0, 20);
    const levels = [
      levelIdOf(opened, ROOT_LEVEL),
      levelIdOf(opened, under("a00010")),
    ];

    hook.unmount();
    opened.settle();

    expect(unwatched(opened).sort()).toEqual(levels.sort());
  });

  it("releases the levels of one session and holds them on the next when the session changes", () => {
    const first = openOn(scrollEntries());
    const second = openOn(scrollEntries());
    const hook = mount(first, new Set(["a00010"]));
    setWindow(first, hook.result.current, 0, 20);
    const levels = [
      levelIdOf(first, ROOT_LEVEL),
      levelIdOf(first, under("a00010")),
    ];

    hook.rerender({ opened: second, expanded: new Set(["a00010"]) });
    first.settle();
    second.settle();

    expect(unwatched(first).sort()).toEqual(levels.sort());
    expect(lastRanges(second, ROOT_LEVEL)).not.toBeNull();
  });
});

describe("useArtifactIndexTree: while the index is withheld", () => {
  it("draws an expanded level's kept rows and follows the window with no watch, then covers both once it ends", () => {
    const opened = openOn(scrollEntries());
    const session = opened.session;
    const expanded: ReadonlySet<string> = new Set(["a00010"]);
    const hook = renderHook(
      (props: {
        readonly expanded: ReadonlySet<string>;
        readonly withheld: boolean;
      }) =>
        useArtifactIndexTree(
          session,
          { sort: SORT_BY_NAME, writes: NO_INDEX_WRITES, ...props },
          TASK_ROOT,
        ),
      { initialProps: { expanded, withheld: false } },
    );
    opened.settle();
    setWindow(opened, hook.result.current, 0, 20);
    hook.rerender({ expanded: NONE, withheld: false });
    opened.settle();
    const watches = opened.lane.session.sentOfKind("watch").length;

    hook.rerender({ expanded, withheld: true });
    opened.settle();
    setWindow(opened, hook.result.current, 5, 190);

    expect(hook.result.current.rowAt(11)).toMatchObject({ expansionKey: "x" });
    expect(opened.lane.session.sentOfKind("watch")).toHaveLength(watches);

    hook.rerender({ expanded, withheld: false });
    opened.settle();

    expect(opened.lane.session.sentOfKind("watch")).toHaveLength(watches + 1);
    expect(lastRanges(opened, under("a00010"))).toEqual([
      { start: 0, count: 100 },
    ]);
    expect(lastRanges(opened, ROOT_LEVEL)).toEqual([
      { start: 0, count: 100 },
      { start: 100, count: 100 },
    ]);
  });
});

describe("useArtifactIndexTree: a 24,000-row root", () => {
  it("holds at most four ranges of the level, wherever the reader is", () => {
    const opened = openOn(rootEntries(24_000));
    const hook = mount(opened, NONE);

    setWindow(opened, hook.result.current, 20_000, 20_030);

    expect(hook.result.current.count).toBe(24_000);
    for (const frame of opened.lane.session.sentOfKind("watch")) {
      for (const level of frame.levels) {
        expect(level.ranges.length).toBeLessThanOrEqual(
          EPIC_INDEX_MAX_RANGES_PER_LEVEL,
        );
      }
    }
    expect(lastRanges(opened, ROOT_LEVEL)).toContainEqual({
      start: 20_000,
      count: 100,
    });
    expect(hook.result.current.rowAt(20_010)).toMatchObject({
      kind: "artifact",
      expansionKey: "a20010",
    });
    expect(hook.result.current.rowAt(100)).toMatchObject({ kind: "loading" });
  });
});

describe("useArtifactIndexTree: the row an expanded level hangs from", () => {
  /** 300 root rows, the one at offset 150 holding 13,200 children. */
  function bigSubtree(): FakeIndexEntry[] {
    return [
      ...rootEntries(300),
      ...Array.from({ length: 13_200 }, (_, index) =>
        entryOf(`k${String(index).padStart(5, "0")}`, { parentId: "a00150" }),
      ),
    ];
  }

  it("is kept through a scroll past the cache bound inside the subtree, and while the reader goes on to the rows below it", () => {
    const opened = openOn(bigSubtree());
    const hook = mount(opened, new Set(["a00150"]));
    setWindow(opened, hook.result.current, 140, 160);
    setWindow(opened, hook.result.current, 140, 160);
    expect(hook.result.current.count).toBe(13_500);
    expect(hook.result.current.rowAt(150)).toMatchObject({
      expansionKey: "a00150",
    });

    // Row 151 is the first child; read every page of them down to the last.
    for (let child = 0; child < 13_200; child += 100) {
      setWindow(opened, hook.result.current, 151 + child, 151 + child + 30);
    }

    expect(hook.result.current.count).toBe(13_500);
    expect(hook.result.current.rowAt(150)).toMatchObject({
      kind: "artifact",
      expansionKey: "a00150",
      expanded: true,
    });
    expect(unwatched(opened)).toEqual([]);

    // On to the root rows after the subtree: the child level has nothing
    // drawn, and its row stays.
    setWindow(opened, hook.result.current, 13_470, 13_499);

    expect(hook.result.current.count).toBe(13_500);
    expect(hook.result.current.rowAt(150)).toMatchObject({
      kind: "artifact",
      expanded: true,
    });
    expect(hook.result.current.rowAt(13_499)).toMatchObject({
      expansionKey: "a00299",
    });
    expect(unwatched(opened)).toEqual([]);
  });
});

describe("useArtifactIndexTree: one expanded row on every page", () => {
  const PAGES = 140;

  /** 14,000 root rows; the one at offset 50 of every page holds a child. */
  function expandedEveryPage(): FakeIndexEntry[] {
    return [
      ...rootEntries(PAGES * 100),
      ...Array.from({ length: PAGES }, (_, page) =>
        entryOf(`k${String(page).padStart(3, "0")}`, {
          parentId: `a${String(page * 100 + 50).padStart(5, "0")}`,
        }),
      ),
    ];
  }

  it("keeps the 140 anchor rows and their levels through a one-row scroll of every page, holding no whole pages around them", () => {
    const opened = openOn(expandedEveryPage());
    const parents = Array.from(
      { length: PAGES },
      (_, page) => `a${String(page * 100 + 50).padStart(5, "0")}`,
    );
    const hook = mount(opened, new Set(parents));

    for (let page = 0; page < PAGES; page += 1) {
      // Twice: the row is loaded by the first, and its child opens by the second.
      for (let again = 0; again < 2; again += 1) {
        const at = hook.result.current.indexOf(ROOT_LEVEL, page * 100 + 50);
        setWindow(opened, hook.result.current, at ?? 0, (at ?? 0) + 1);
      }
    }

    const tree = hook.result.current;
    expect(tree.count).toBe(PAGES * 100 + PAGES);
    for (const [page, id] of parents.entries()) {
      expect(
        tree.rowAt(tree.indexOf(ROOT_LEVEL, page * 100 + 50) ?? -1),
      ).toMatchObject({
        expansionKey: id,
        expanded: true,
      });
    }
    const held = Object.values(opened.session.store.getState().levels).reduce(
      (rows, level) =>
        rows +
        level.ranges.reduce((total, range) => total + range.rows.length, 0),
      0,
    );
    // The cache bound, the pages being read (a page of the root, one row of
    // each child level) and the anchors: not the 14,000 rows of the root.
    expect(held).toBeLessThanOrEqual(12_800 + 400 + PAGES);
    const root = indexLevelOf(
      opened.session.store.getState(),
      canonicalIndexLevelKey(ROOT_LEVEL),
    );
    expect(root?.ranges.length).toBeGreaterThanOrEqual(PAGES);
  });
});

describe("useArtifactIndexTree: a level whose total went stale", () => {
  /** `p` holds `c` alone; `q` is beside it. */
  function oneChild(): FakeIndexEntry[] {
    return [
      entryOf("p", {}),
      entryOf("q", {}),
      entryOf("c", { parentId: "p" }),
    ];
  }

  it("is held and read again when its row counts children again after the level read none", () => {
    const opened = openOn(oneChild());
    const hook = mount(opened, new Set(["p"]));
    setWindow(opened, hook.result.current, 0, 10);
    expect(hook.result.current.count).toBe(3);

    // `c` leaves `p` for the root: `p`'s level reads total 0 and is let go.
    act(() => {
      opened.lane.upsert([entryOf("c", {})]);
    });
    opened.settle();
    expect(hook.result.current.count).toBe(3);
    expect(hook.result.current.rowAt(1)).toMatchObject({
      expansionKey: "p",
      depth: 0,
    });

    // `c` goes back: `p` counts one child while its level still says none.
    act(() => {
      opened.lane.upsert([entryOf("c", { parentId: "p" })]);
    });
    opened.settle();
    opened.settle();

    expect(hook.result.current.count).toBe(3);
    expect(hook.result.current.rowAt(0)).toMatchObject({
      kind: "artifact",
      expansionKey: "p",
      expanded: true,
    });
    expect(hook.result.current.rowAt(1)).toMatchObject({
      kind: "artifact",
      expansionKey: "c",
      depth: 1,
    });
  });

  it("stays held, with no release and hold again, while a row that counts a child sits over its level's total 0", () => {
    const opened = openOn(oneChild());
    const hook = mount(opened, new Set(["p"]));
    setWindow(opened, hook.result.current, 0, 10);
    const levelId = levelIdOf(opened, under("p"));
    expect(levelId).not.toBeNull();

    // The lane moves `c` away and the re-reads wait: `p`'s level says none
    // while the row held for `p` still says one.
    opened.lane.mode = "queued";
    act(() => {
      opened.lane.upsert([entryOf("c", {})]);
    });
    opened.settle();
    const rows = hook.result.current.count;
    for (const id of ["z1", "z2"]) {
      act(() => {
        opened.lane.upsert([entryOf(id, {})]);
      });
      opened.settle();
    }

    expect(hook.result.current.rowAt(0)).toMatchObject({ expansionKey: "p" });
    expect(rows).toBeGreaterThan(0);
    expect(unwatched(opened)).toEqual([]);
    const ids = new Set(
      opened.lane.session
        .sentOfKind("watch")
        .flatMap((frame) => frame.levels)
        .filter(
          (level) => JSON.stringify(level.key) === JSON.stringify(under("p")),
        )
        .map((level) => level.levelId),
    );
    expect([...ids]).toEqual([levelId]);
  });
});

describe("useArtifactIndexTree: updates that do not touch the levels", () => {
  function profiled(opened: Opened) {
    const commits = { count: 0 };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Profiler
        id="tree"
        onRender={() => {
          commits.count += 1;
        }}
      >
        {children}
      </Profiler>
    );
    const hook = renderHook(
      (props: Props) =>
        useArtifactIndexTree(
          props.opened?.session ?? null,
          {
            sort: SORT_BY_NAME,
            expanded: props.expanded,
            writes: NO_INDEX_WRITES,
          },
          TASK_ROOT,
        ),
      { initialProps: { opened, expanded: NONE }, wrapper },
    );
    opened.settle();
    return { hook, commits };
  }

  it("leave the tree as it was, and render nothing, for a pin answer or a change of what the lane confirms", () => {
    const opened = openOn(rootEntries(5));
    const { hook, commits } = profiled(opened);
    setWindow(opened, hook.result.current, 0, 5);
    const tree = hook.result.current;
    const before = commits.count;
    const state = opened.session.store.getState();

    act(() => {
      opened.session.acquirePin("a00001", "row");
    });
    opened.settle();
    act(() => {
      opened.lane.setIndexConfirmed(false);
    });
    opened.settle();

    const after = opened.session.store.getState();
    expect(Object.keys(after.pins)).toEqual(["a00001"]);
    expect(after.indexConfirmed).toBe(false);
    expect(after.levels).toBe(state.levels);
    expect(hook.result.current).toBe(tree);
    expect(commits.count).toBe(before);
  });
});
