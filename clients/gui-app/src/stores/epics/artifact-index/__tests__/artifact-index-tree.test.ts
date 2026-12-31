/**
 * The flattened tree over the index lane's levels, laid out from what a real
 * session holds after reading a fake lane. Level keys are named as the layout
 * names them: the canonical string of the key.
 */
import { afterEach, describe, expect, it } from "vitest";
import type {
  EpicIndexFolderParent,
  EpicIndexLevelRow,
  EpicIndexLevelKey,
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
import { createArtifactIndexSession } from "../artifact-index-stream-session";
import type { ArtifactIndexSession } from "../artifact-index-session";
import {
  INITIAL_ARTIFACT_INDEX_STATE,
  applyIndexLevelChanged,
  applyIndexRange,
  canonicalIndexLevelKey,
  ensureIndexLevel,
  type ArtifactIndexState,
} from "../artifact-index-store";
import {
  artifactIndexFolderKey,
  artifactIndexTreeAnchors,
  artifactIndexTreeIndexOf,
  artifactIndexTreeLevelWindows,
  artifactIndexTreeRowAt,
  layoutArtifactIndexTree,
  type ArtifactIndexTreeLayout,
  type ArtifactIndexTreeRow,
  type ArtifactIndexTreeStart,
  TASK_ROOT,
} from "../artifact-index-tree";
import { NO_INDEX_WRITES } from "../index-write-overlay";

interface Rig {
  readonly session: ArtifactIndexSession;
  /** Reads `key` over `start..end` and keeps it held. */
  load(key: EpicIndexLevelKey, start: number, end: number): void;
  /** The tree as laid out now, with `expanded` drawn open. */
  layout(...expanded: readonly string[]): ArtifactIndexTreeLayout;
}

const openedSessions: ArtifactIndexSession[] = [];

function openRig(entries: readonly FakeIndexEntry[]): Rig {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(entries);
  const tasks: (() => void)[] = [];
  let clock = 0;
  const session = createArtifactIndexSession({
    epicId: "epic-tree",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => {
      clock += 1;
      return clock;
    },
  });
  openedSessions.push(session);
  return {
    session,
    load: (key, start, end) => {
      session.holdLevel(key).setWindow({ start, end });
      for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
        task();
      }
    },
    layout: (...expanded) =>
      layoutArtifactIndexTree(
        session.store.getState().levels,
        {
          sort: SORT_BY_NAME,
          expanded: new Set(expanded),
          writes: NO_INDEX_WRITES,
        },
        TASK_ROOT,
      ),
  };
}

function under(artifactId: string): EpicIndexLevelKey {
  return levelKey({ kind: "artifact", artifactId }, SORT_BY_NAME);
}

function folderLevel(
  parent: EpicIndexFolderParent,
  path: string,
): EpicIndexLevelKey {
  return levelKey({ kind: "folder", parent, path }, SORT_BY_NAME);
}

function rowsOf(layout: ArtifactIndexTreeLayout): ArtifactIndexTreeRow[] {
  const rows: ArtifactIndexTreeRow[] = [];
  for (let index = 0; index < layout.root.flatSize; index += 1) {
    const row = artifactIndexTreeRowAt(layout, index);
    if (row === null) throw new Error(`no row at ${String(index)}`);
    rows.push(row);
  }
  return rows;
}

/** A row by its key and depth: `p`, `  c1`, `  loading`. */
function outline(layout: ArtifactIndexTreeLayout): string[] {
  return rowsOf(layout).map(
    (row) =>
      `${"  ".repeat(row.depth)}${row.kind === "loading" || row.kind === "pending" ? row.kind : row.expansionKey}`,
  );
}

/**
 * `docs/` and `p` at the root, `p` holding `c1`, `c2` and a file in its own
 * `sub/` folder, and `c1` holding `g1`.
 */
const TREE: readonly FakeIndexEntry[] = [
  entryOf("fa", { relativePath: "docs/a.md" }),
  entryOf("fb", { relativePath: "docs/b.md" }),
  entryOf("p", {}),
  entryOf("q", {}),
  entryOf("c1", { parentId: "p" }),
  entryOf("c2", { parentId: "p" }),
  entryOf("k", { parentId: "p", relativePath: "sub/k.md" }),
  entryOf("g1", { parentId: "c1" }),
];

afterEach(() => {
  for (const session of openedSessions.splice(0)) session.dispose();
});

describe("the layout's row count", () => {
  it("is the root's total plus the flattened size of each expanded, loaded row's level", () => {
    const r = openRig(TREE);
    r.load(ROOT_LEVEL, 0, 10);
    r.load(under("p"), 0, 10);
    r.load(under("c1"), 0, 10);

    expect(r.layout().root.flatSize).toBe(3);
    expect(r.layout("p").root.flatSize).toBe(3 + 3);
    expect(r.layout("p", "c1").root.flatSize).toBe(3 + 3 + 1);
    expect(r.layout("p", "c1").rootTotal).toBe(3);
  });

  it("draws an expanded row whose row is not loaded collapsed", () => {
    const r = openRig([
      ...rootEntries(300),
      entryOf("below", { parentId: "a00250" }),
    ]);
    r.load(ROOT_LEVEL, 0, 10);

    // Only the first page is held: `a00250` is an offset with no row yet.
    const layout = r.layout("a00250");

    expect(layout.root.flatSize).toBe(300);
    expect(layout.root.anchors).toEqual([]);
  });

  it("takes a child level's size from its parent row's childCount until the level is held", () => {
    const r = openRig(TREE);
    r.load(ROOT_LEVEL, 0, 10);

    const before = r.layout("p");

    // `p` has three children: its folder `sub` and `c1`, `c2`.
    expect(before.root.flatSize).toBe(3 + 3);
    expect(
      rowsOf(before)
        .slice(2, 5)
        .map((row) => [row.kind, row.depth, row.offset]),
    ).toEqual([
      ["loading", 1, 0],
      ["loading", 1, 1],
      ["loading", 1, 2],
    ]);

    r.load(under("p"), 0, 10);
    const after = r.layout("p");

    expect(after.root.flatSize).toBe(before.root.flatSize);
    expect(rowsOf(after).filter((row) => row.kind === "loading")).toEqual([]);
  });

  it("leaves a row with no children collapsed even when the view expands it", () => {
    const r = openRig(TREE);
    r.load(ROOT_LEVEL, 0, 10);

    const layout = r.layout("q");

    expect(layout.root.flatSize).toBe(3);
    const rows = rowsOf(layout);
    expect(
      rows.every(
        (row) =>
          row.kind === "loading" || row.kind === "pending" || !row.expanded,
      ),
    ).toBe(true);
  });
});

describe("the rows of the layout", () => {
  it("are artifact, folder and loading rows with their depth, level and offset", () => {
    const r = openRig(TREE);
    r.load(ROOT_LEVEL, 0, 10);
    r.load(under("p"), 0, 2);

    const rows = rowsOf(r.layout("p"));

    expect(outline(r.layout("p"))).toEqual([
      "artifact-index-folder:" + JSON.stringify(["root", "docs"]),
      "p",
      "  artifact-index-folder:" + JSON.stringify(["artifact", "p", "sub"]),
      "  c1",
      "  c2",
      "q",
    ]);
    const rootCanonical = canonicalIndexLevelKey(ROOT_LEVEL);
    const pCanonical = canonicalIndexLevelKey(under("p"));
    expect(
      rows.map((row) => [row.kind, row.depth, row.level, row.offset]),
    ).toEqual([
      ["folder", 0, rootCanonical, 0],
      ["artifact", 0, rootCanonical, 1],
      ["folder", 1, pCanonical, 0],
      ["artifact", 1, pCanonical, 1],
      ["artifact", 1, pCanonical, 2],
      ["artifact", 0, rootCanonical, 2],
    ]);
  });

  it("are drawn expanded only where a level is spliced in under them", () => {
    const r = openRig(TREE);
    r.load(ROOT_LEVEL, 0, 10);
    r.load(under("p"), 0, 10);

    const rows = rowsOf(r.layout("p", "q", "c2"));

    expect(
      rows.map((row) => [
        row.kind === "loading" || row.kind === "pending"
          ? row.kind
          : row.expansionKey,
        row.kind !== "loading" && row.kind !== "pending" && row.expanded,
      ]),
    ).toEqual([
      [artifactIndexFolderKey({ kind: "root" }, "docs"), false],
      ["p", true],
      [
        artifactIndexFolderKey({ kind: "artifact", artifactId: "p" }, "sub"),
        false,
      ],
      ["c1", false],
      ["c2", false],
      ["q", false],
    ]);
  });

  it("name a folder row's own position, its parent taken from the level it is in", () => {
    const r = openRig(TREE);
    r.load(ROOT_LEVEL, 0, 10);
    r.load(under("p"), 0, 10);

    const folders = rowsOf(r.layout("p")).flatMap((row) =>
      row.kind === "folder" ? [row.position] : [],
    );

    expect(folders).toEqual([
      { kind: "folder", parent: { kind: "root" }, path: "docs" },
      {
        kind: "folder",
        parent: { kind: "artifact", artifactId: "p" },
        path: "sub",
      },
    ]);
  });

  it("nest: an expanded folder opens its files, an expanded child its own children", () => {
    const r = openRig(TREE);
    const docsKey = artifactIndexFolderKey({ kind: "root" }, "docs");
    r.load(ROOT_LEVEL, 0, 10);
    r.load(under("p"), 0, 10);
    r.load(under("c1"), 0, 10);
    r.load(folderLevel({ kind: "root" }, "docs"), 0, 10);

    const layout = r.layout("p", "c1", docsKey);

    expect(outline(layout)).toEqual([
      docsKey,
      "  fa",
      "  fb",
      "p",
      "  " +
        artifactIndexFolderKey({ kind: "artifact", artifactId: "p" }, "sub"),
      "  c1",
      "    g1",
      "  c2",
      "q",
    ]);
  });

  it("are found again by their level and offset", () => {
    const r = openRig(TREE);
    const docsKey = artifactIndexFolderKey({ kind: "root" }, "docs");
    r.load(ROOT_LEVEL, 0, 10);
    r.load(under("p"), 0, 10);
    r.load(under("c1"), 0, 10);

    const layout = r.layout("p", "c1", docsKey);

    for (let index = 0; index < layout.root.flatSize; index += 1) {
      const row = artifactIndexTreeRowAt(layout, index);
      expect(row).not.toBeNull();
      if (row === null) continue;
      expect(artifactIndexTreeIndexOf(layout, row.level, row.offset)).toBe(
        index,
      );
    }
    expect(artifactIndexTreeRowAt(layout, layout.root.flatSize)).toBeNull();
    expect(
      artifactIndexTreeIndexOf(layout, canonicalIndexLevelKey(under("zzz")), 0),
    ).toBeNull();
  });
});

describe("the windows of the levels laid out", () => {
  it("give each level the first and last offsets a window of rows draws in it", () => {
    const r = openRig(TREE);
    r.load(ROOT_LEVEL, 0, 10);
    r.load(under("p"), 0, 10);
    const layout = r.layout("p");

    // Rows: docs, p, sub, c1, c2, q. Indexes 2..4 are p's level.
    const windows = artifactIndexTreeLevelWindows(layout, 1, 5);

    expect(windows.get(canonicalIndexLevelKey(ROOT_LEVEL))).toEqual({
      start: 1,
      end: 2,
    });
    expect(windows.get(canonicalIndexLevelKey(under("p")))).toEqual({
      start: 0,
      end: 3,
    });
    expect(
      artifactIndexTreeLevelWindows(layout, 5, 6).has(
        canonicalIndexLevelKey(under("p")),
      ),
    ).toBe(false);
  });
});

describe("the key of a folder row in a reader's expansion", () => {
  it("names the owner and the path, and is not an old sidebar folder key", () => {
    const rootDocs = artifactIndexFolderKey({ kind: "root" }, "docs");
    const pDocs = artifactIndexFolderKey(
      { kind: "artifact", artifactId: "p" },
      "docs",
    );

    expect(rootDocs).not.toBe(pDocs);
    expect(rootDocs).not.toBe(artifactIndexFolderKey({ kind: "root" }, "src"));
    expect(rootDocs).not.toBe("artifact-folder:docs");
    expect(pDocs).not.toBe("artifact-folder:docs");
    expect(rootDocs.startsWith("artifact-folder:")).toBe(false);
    // A path that spells the other owner's key does not collide with it.
    expect(artifactIndexFolderKey({ kind: "root" }, 'p","docs')).not.toBe(
      pDocs,
    );
  });
});

/** A row of a level, as the lane read it. */
function artifactRow(id: string, childCount: number): EpicIndexLevelRow {
  return { row: "artifact", artifact: entryOf(id, {}).artifact, childCount };
}

/** `rows` read as `key`'s whole level at `revision`, total as many. */
function readLevel(
  state: ArtifactIndexState,
  key: EpicIndexLevelKey,
  revision: string,
  rows: readonly EpicIndexLevelRow[],
): ArtifactIndexState {
  const canonicalKey = canonicalIndexLevelKey(key);
  return applyIndexRange(ensureIndexLevel(state, key, 0), canonicalKey, {
    start: 0,
    count: 100,
    revision,
    total: rows.length,
    folders: rows.filter((row) => row.row === "folder").length,
    rows,
    readAt: 1,
  });
}

describe("the layout of a level whose total went stale", () => {
  it("lays out and anchors the level of an expanded row that still counts children, though its cached total is 0", () => {
    let state = readLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, "r1", [
      artifactRow("p", 1),
    ]);
    state = readLevel(state, under("p"), "r1", []);

    const layout = layoutArtifactIndexTree(
      state.levels,
      {
        sort: SORT_BY_NAME,
        expanded: new Set(["p"]),
        writes: NO_INDEX_WRITES,
      },
      TASK_ROOT,
    );

    expect(layout.levels.has(canonicalIndexLevelKey(under("p")))).toBe(true);
    expect(layout.root.flatSize).toBe(1);
    expect(
      artifactIndexTreeAnchors(layout).get(canonicalIndexLevelKey(ROOT_LEVEL)),
    ).toEqual([0]);
  });

  it("lets a level go when its row counts no children and the level has none", () => {
    let state = readLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, "r1", [
      artifactRow("p", 0),
    ]);
    state = readLevel(state, under("p"), "r1", []);

    const layout = layoutArtifactIndexTree(
      state.levels,
      {
        sort: SORT_BY_NAME,
        expanded: new Set(["p"]),
        writes: NO_INDEX_WRITES,
      },
      TASK_ROOT,
    );

    expect(layout.levels.has(canonicalIndexLevelKey(under("p")))).toBe(false);
  });
});

describe("the layout of an artifact two levels both list", () => {
  /**
   * `C` moved from `A` to `B`: `A`'s level still lists it, read before the
   * move (stale), and `B`'s lists it at the level's latest revision.
   */
  function movedState(): ArtifactIndexState {
    let state = readLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, "r1", [
      artifactRow("A", 1),
      artifactRow("B", 1),
    ]);
    state = readLevel(state, under("A"), "r1", [artifactRow("C", 1)]);
    state = applyIndexLevelChanged(
      state,
      canonicalIndexLevelKey(under("A")),
      "r2",
      { total: 1, folders: 0 },
    );
    state = readLevel(state, under("B"), "r1", [artifactRow("C", 1)]);
    return readLevel(state, under("C"), "r1", [artifactRow("c1", 0)]);
  }

  const VIEW = {
    sort: SORT_BY_NAME,
    expanded: new Set(["A", "B", "C"]),
    writes: NO_INDEX_WRITES,
  };

  it("lays the level of the artifact out once, under the level that lists it at its latest revision", () => {
    const layout = layoutArtifactIndexTree(
      movedState().levels,
      VIEW,
      TASK_ROOT,
    );

    expect(outline(layout)).toEqual(["A", "  C", "B", "  C", "    c1"]);
    const rows = rowsOf(layout);
    expect(rows.map((row) => row.kind === "artifact" && row.expanded)).toEqual([
      true,
      false,
      true,
      true,
      false,
    ]);
    expect(
      [...layout.levels.keys()].filter(
        (key) => key === canonicalIndexLevelKey(under("C")),
      ),
    ).toHaveLength(1);
  });

  it("gives every row one index and every level window a start before its end", () => {
    const layout = layoutArtifactIndexTree(
      movedState().levels,
      VIEW,
      TASK_ROOT,
    );

    for (let index = 0; index < layout.root.flatSize; index += 1) {
      const row = artifactIndexTreeRowAt(layout, index);
      expect(row).not.toBeNull();
      if (row === null) continue;
      expect(artifactIndexTreeIndexOf(layout, row.level, row.offset)).toBe(
        index,
      );
    }
    const windows = artifactIndexTreeLevelWindows(
      layout,
      0,
      layout.root.flatSize,
    );
    expect(windows.size).toBeGreaterThan(0);
    for (const window of windows.values()) {
      expect(window.start).toBeLessThan(window.end);
    }
  });

  it("takes the first row in tree order when none is current", () => {
    const state = applyIndexLevelChanged(
      movedState(),
      canonicalIndexLevelKey(under("B")),
      "r2",
      { total: 1, folders: 0 },
    );

    const layout = layoutArtifactIndexTree(state.levels, VIEW, TASK_ROOT);

    expect(outline(layout)).toEqual(["A", "  C", "    c1", "B", "  C"]);
  });
});

describe("the placement of an expanded artifact two levels list", () => {
  const VIEW = {
    sort: SORT_BY_NAME,
    expanded: new Set(["A", "B", "C"]),
    writes: NO_INDEX_WRITES,
  };

  it("draws a moved artifact under the level that lists it within its total, and expanded, when the other level's stale page lists it past its total", () => {
    // `C` moved from `A` to `B`. `A`'s page, stale, still lists it at offset 1,
    // but `A` is one row long now. Then `B`'s page goes stale too.
    let state = readLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, "r1", [
      artifactRow("A", 2),
      artifactRow("B", 1),
    ]);
    state = readLevel(state, under("A"), "r1", [
      artifactRow("X", 0),
      artifactRow("C", 1),
    ]);
    state = applyIndexLevelChanged(
      state,
      canonicalIndexLevelKey(under("A")),
      "r2",
      { total: 1, folders: 0 },
    );
    state = readLevel(state, under("B"), "r1", [artifactRow("C", 1)]);
    state = applyIndexLevelChanged(
      state,
      canonicalIndexLevelKey(under("B")),
      "r2",
      { total: 1, folders: 0 },
    );
    state = readLevel(state, under("C"), "r1", [artifactRow("c1", 0)]);

    const layout = layoutArtifactIndexTree(state.levels, VIEW, TASK_ROOT);

    expect(outline(layout)).toEqual(["A", "  X", "B", "  C", "    c1"]);
    expect(layout.levels.has(canonicalIndexLevelKey(under("C")))).toBe(true);
    const placed = rowsOf(layout)[3];
    expect(placed.kind === "artifact" && placed.expanded).toBe(true);
  });

  it("places each level once, under the root, when two levels list each other", () => {
    // The root lists `A` (stale), `A` lists `B`, and `B` lists `A` (current).
    let state = readLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, "r1", [
      artifactRow("A", 1),
    ]);
    state = applyIndexLevelChanged(
      state,
      canonicalIndexLevelKey(ROOT_LEVEL),
      "r2",
      { total: 1, folders: 0 },
    );
    state = readLevel(state, under("A"), "r1", [artifactRow("B", 1)]);
    state = readLevel(state, under("B"), "r1", [artifactRow("A", 1)]);

    const layout = layoutArtifactIndexTree(state.levels, VIEW, TASK_ROOT);

    expect(outline(layout)).toEqual(["A", "  B", "    A"]);
    const rows = rowsOf(layout);
    expect(rows.map((row) => row.kind === "artifact" && row.expanded)).toEqual([
      true,
      true,
      false,
    ]);
    expect(layout.levels.has(canonicalIndexLevelKey(under("A")))).toBe(true);
    expect(layout.levels.has(canonicalIndexLevelKey(under("B")))).toBe(true);
  });
});

describe("the keys of the rows of the layout", () => {
  function keysOf(layout: ArtifactIndexTreeLayout): string[] {
    return rowsOf(layout).map((row) => row.key);
  }

  it("are unique over every index when one artifact is listed by two levels", () => {
    const state = readLevel(
      readLevel(
        readLevel(
          readLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, "r1", [
            artifactRow("A", 1),
            artifactRow("B", 1),
          ]),
          under("A"),
          "r1",
          [artifactRow("C", 1)],
        ),
        under("B"),
        "r1",
        [artifactRow("C", 1)],
      ),
      under("C"),
      "r1",
      [artifactRow("c1", 0)],
    );
    const stale = applyIndexLevelChanged(
      state,
      canonicalIndexLevelKey(under("A")),
      "r2",
      { total: 1, folders: 0 },
    );

    const keys = keysOf(
      layoutArtifactIndexTree(
        stale.levels,
        {
          sort: SORT_BY_NAME,
          expanded: new Set(["A", "B", "C"]),
          writes: NO_INDEX_WRITES,
        },
        TASK_ROOT,
      ),
    );

    expect(keys).toHaveLength(5);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("are unique when two levels both list one artifact at their latest revision", () => {
    let state = readLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, "r1", [
      artifactRow("A", 1),
      artifactRow("B", 1),
    ]);
    state = readLevel(state, under("A"), "r1", [artifactRow("C", 0)]);
    state = readLevel(state, under("B"), "r1", [artifactRow("C", 0)]);

    const keys = keysOf(
      layoutArtifactIndexTree(
        state.levels,
        {
          sort: SORT_BY_NAME,
          expanded: new Set(["A", "B"]),
          writes: NO_INDEX_WRITES,
        },
        TASK_ROOT,
      ),
    );

    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
  });

  it("are unique when one level draws an artifact at two offsets, one of them stale", () => {
    let state = ensureIndexLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, 0);
    const key = canonicalIndexLevelKey(ROOT_LEVEL);
    state = applyIndexRange(state, key, {
      start: 0,
      count: 1,
      revision: "r1",
      total: 2,
      folders: 0,
      rows: [artifactRow("C", 0)],
      readAt: 1,
    });
    state = applyIndexRange(state, key, {
      start: 1,
      count: 1,
      revision: "r2",
      total: 2,
      folders: 0,
      rows: [artifactRow("C", 0)],
      readAt: 2,
    });

    const rows = rowsOf(
      layoutArtifactIndexTree(
        state.levels,
        {
          sort: SORT_BY_NAME,
          expanded: new Set(),
          writes: NO_INDEX_WRITES,
        },
        TASK_ROOT,
      ),
    );

    expect(rows.map((row) => row.kind === "artifact" && row.current)).toEqual([
      false,
      true,
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(2);
  });

  it("keeps the key of a current row that moves within its level", () => {
    const at = (rows: readonly EpicIndexLevelRow[]): string[] => {
      const state = readLevel(
        INITIAL_ARTIFACT_INDEX_STATE,
        ROOT_LEVEL,
        "r1",
        rows,
      );
      return keysOf(
        layoutArtifactIndexTree(
          state.levels,
          {
            sort: SORT_BY_NAME,
            expanded: new Set(),
            writes: NO_INDEX_WRITES,
          },
          TASK_ROOT,
        ),
      );
    };

    const before = at([artifactRow("X", 0), artifactRow("C", 0)]);
    const after = at([artifactRow("C", 0), artifactRow("X", 0)]);

    expect(before[1]).toBe(after[0]);
    expect(before[0]).not.toBe(before[1]);
  });

  it("name the artifact id or the folder key as the expansion key", () => {
    const r = openRig(TREE);
    r.load(ROOT_LEVEL, 0, 10);
    r.load(under("p"), 0, 10);

    const rows = rowsOf(r.layout("p"));

    expect(
      rows.map((row) =>
        row.kind === "loading" || row.kind === "pending"
          ? row.kind
          : row.expansionKey,
      ),
    ).toEqual([
      artifactIndexFolderKey({ kind: "root" }, "docs"),
      "p",
      artifactIndexFolderKey({ kind: "artifact", artifactId: "p" }, "sub"),
      "c1",
      "c2",
      "q",
    ]);
  });
});

describe("the layout of a tree that starts at an artifact's level", () => {
  const FROM_P: ArtifactIndexTreeStart = {
    position: { kind: "artifact", artifactId: "p" },
    rowCount: 3,
  };
  const subKey = artifactIndexFolderKey(
    { kind: "artifact", artifactId: "p" },
    "sub",
  );

  function layoutFromP(
    r: Rig,
    ...expanded: readonly string[]
  ): ArtifactIndexTreeLayout {
    return layoutArtifactIndexTree(
      r.session.store.getState().levels,
      {
        sort: SORT_BY_NAME,
        expanded: new Set(expanded),
        writes: NO_INDEX_WRITES,
      },
      FROM_P,
    );
  }

  it("lays out the start's rowCount loading rows at depth 0 before the lane states a total, then the stated total", () => {
    const r = openRig(TREE);

    const before = layoutFromP(r);

    expect(before.rootTotal).toBeNull();
    expect(before.root.flatSize).toBe(3);
    expect(
      rowsOf(before).map((row) => [row.kind, row.depth, row.offset]),
    ).toEqual([
      ["loading", 0, 0],
      ["loading", 0, 1],
      ["loading", 0, 2],
    ]);

    r.load(under("p"), 0, 10);
    const after = layoutFromP(r);

    expect(after.rootTotal).toBe(3);
    expect(outline(after)).toEqual([subKey, "c1", "c2"]);
    expect(rowsOf(after).every((row) => row.depth === 0)).toBe(true);
  });

  it("opens a folder expanded in it at depth 1", () => {
    const r = openRig(TREE);
    r.load(under("p"), 0, 10);
    r.load(folderLevel({ kind: "artifact", artifactId: "p" }, "sub"), 0, 10);

    expect(outline(layoutFromP(r, subKey))).toEqual([
      subKey,
      "  k",
      "c1",
      "c2",
    ]);
  });
});
