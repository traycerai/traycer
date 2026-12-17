/**
 * `useArtifactIndexTree` over a real session and the fake lane: what it holds
 * and covers as a reader scrolls, expands and leaves.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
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
  NO_FILTER,
  ROOT_LEVEL,
  SORT_BY_NAME,
  entryOf,
  indexStreamClientFactory,
  levelKey,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
} from "../artifact-index-session";
import {
  useArtifactIndexTree,
  type ArtifactIndexTree,
} from "../use-artifact-index-tree";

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
  const view = { sort: SORT_BY_NAME, filter: NO_FILTER };
  const hook = renderHook(
    (props: Props) =>
      useArtifactIndexTree(props.opened?.session ?? null, {
        ...view,
        expanded: props.expanded,
      }),
    { initialProps: { opened, expanded } },
  );
  opened.settle();
  return hook;
}

function under(artifactId: string): EpicIndexLevelKey {
  return levelKey({ kind: "artifact", artifactId }, SORT_BY_NAME, NO_FILTER);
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
      key: "a00010",
      depth: 0,
      expanded: true,
    });
    expect(tree.rowAt(11)).toMatchObject({
      kind: "artifact",
      key: "x",
      depth: 1,
    });
    expect(tree.rowAt(14)).toMatchObject({ key: "a00011", depth: 0 });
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
    expect(hook.result.current.rowAt(at)).toMatchObject({ key: "a00150" });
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
      key: "a20010",
    });
    expect(hook.result.current.rowAt(100)).toMatchObject({ kind: "loading" });
  });
});
