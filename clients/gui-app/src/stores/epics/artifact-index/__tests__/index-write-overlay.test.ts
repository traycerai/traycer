/**
 * This device's renames, status changes and moves in flight, as the tree draws
 * them over a real session reading a fake lane: what each row shows, where a
 * move places a row, and how the lane's own offsets map to the drawn ones.
 */
import { afterEach, describe, expect, it } from "vitest";
import type {
  EpicIndexArtifact,
  EpicIndexLevelKey,
  EpicIndexPinnedRow,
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
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "../artifact-index-stream-session";
import type { ArtifactIndexSession } from "../artifact-index-session";
import {
  applyIndexLevelChanged,
  canonicalIndexLevelKey,
} from "../artifact-index-store";
import {
  artifactIndexTreeAnchors,
  artifactIndexTreeIndexOfLevelOffset,
  artifactIndexTreeLevelWindows,
  artifactIndexTreeRowAt,
  layoutArtifactIndexTree,
  type ArtifactIndexTreeLayout,
  TASK_ROOT,
} from "../artifact-index-tree";
import { NO_INDEX_WRITES, type IndexWrites } from "../index-write-overlay";
import { readArtifactPin } from "../use-artifact-pin";
import {
  readSidebarIndexDrop,
  publishSidebarIndexSource,
  withdrawSidebarIndexSource,
} from "@/components/epic-canvas/dnd/sidebar-index-reparent";
import {
  mutationNodeId,
  type PendingMetadataMutation,
  type PendingRename,
  type PendingReparent,
  type PendingArtifactStatus,
} from "@/stores/epics/open-epic/pending-metadata-overlay";

const openedSessions: ArtifactIndexSession[] = [];

interface Rig {
  readonly session: ArtifactIndexSession;
  readonly lane: FakeEpicIndexLane;
  load(key: EpicIndexLevelKey, start: number, end: number): void;
  /** Runs what the session scheduled: reads of what the lane changed. */
  settle(): void;
  /** Pins the artifact's row and settles everything the session scheduled. */
  pin(artifactId: string): EpicIndexPinnedRow;
  /** The answer of a pin held already, with no level read again. */
  pinnedNow(artifactId: string): EpicIndexPinnedRow;
  layout(
    writes: IndexWrites,
    ...expanded: readonly string[]
  ): ArtifactIndexTreeLayout;
}

function openRig(entries: readonly FakeIndexEntry[]): Rig {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(entries);
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-index-writes",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    // A clock that never moves: no reader is read ahead of.
    now: () => 0,
  });
  openedSessions.push(session);
  const flush = (): void => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift())
      task();
  };
  return {
    session,
    lane,
    settle: flush,
    load: (key, start, end) => {
      session.holdLevel(key).setWindow({ start, end });
      flush();
    },
    pin: (artifactId) => {
      session.acquirePin(artifactId, "row");
      flush();
      const view = readArtifactPin(session, artifactId, "row");
      if (view.state !== "live")
        throw new Error(`${artifactId} has no live pin`);
      return view.row;
    },
    pinnedNow: (artifactId) => {
      const view = readArtifactPin(session, artifactId, "row");
      if (view.state !== "live")
        throw new Error(`${artifactId} has no live pin`);
      return view.row;
    },
    layout: (writes, ...expanded) =>
      layoutArtifactIndexTree(
        session.store.getState().levels,
        {
          sort: SORT_BY_NAME,
          expanded: new Set(expanded),
          writes,
        },
        TASK_ROOT,
      ),
  };
}

afterEach(() => {
  for (const session of openedSessions.splice(0)) session.dispose();
});

function under(artifactId: string): EpicIndexLevelKey {
  return levelKey({ kind: "artifact", artifactId }, SORT_BY_NAME);
}

function rename(
  nodeId: string,
  baseline: string,
  title: string,
  landed: boolean,
): PendingRename {
  return {
    kind: "rename",
    requestId: `rename-${nodeId}`,
    nodeId,
    title,
    baseline,
    landed,
  };
}

function status(
  nodeId: string,
  baseline: number,
  to: number,
  landed: boolean,
): PendingArtifactStatus {
  return {
    kind: "status",
    requestId: `status-${nodeId}`,
    nodeId,
    status: to,
    baseline,
    landed,
  };
}

function reparent(
  nodeId: string,
  baseline: string | null,
  parentId: string | null,
  landed: boolean,
): PendingReparent {
  return {
    kind: "reparent",
    requestId: `reparent-${nodeId}`,
    nodeId,
    parentId,
    baseline,
    landed,
  };
}

/** The rows the cases draw on are specs, but for the tickets named here. */
const TICKET_IDS: ReadonlySet<string | null> = new Set(["t1", "t2", "t3"]);

/** The writes as the lane overlay publishes them: each made on the row it names. */
function writesOf(
  mutations: readonly PendingMetadataMutation[],
  pinnedRows: ReadonlyMap<string, EpicIndexPinnedRow>,
): IndexWrites {
  return {
    ...NO_INDEX_WRITES,
    overlay: new Map(
      mutations.map((mutation) => [mutation.requestId, mutation]),
    ),
    identities: new Map(
      mutations.map((mutation) => [
        mutation.requestId,
        {
          kind: TICKET_IDS.has(mutationNodeId(mutation)) ? "ticket" : "spec",
          createdAt: 1,
        },
      ]),
    ),
    pinnedRows,
  };
}

/** An artifact that holds others: a drop may name it as the parent. */
function holder(id: string, parentId: string | null): FakeIndexEntry {
  const entry = entryOf(id, { parentId });
  return { ...entry, artifact: { ...entry.artifact, layout: "folder" } };
}

function ticketEntry(id: string, ticketStatus: 0 | 1 | 2 | 3): FakeIndexEntry {
  const entry = entryOf(id, { kind: "ticket" });
  if (entry.artifact.kind !== "ticket") throw new Error("expected a ticket");
  return { ...entry, artifact: { ...entry.artifact, status: ticketStatus } };
}

/** Every drawn row of the layout, in order, as `id` or `folder:path`. */
function outline(layout: ArtifactIndexTreeLayout): string[] {
  const rows: string[] = [];
  for (let index = 0; index < layout.root.flatSize; index += 1) {
    const row = artifactIndexTreeRowAt(layout, index);
    if (row === null) throw new Error(`no row at ${String(index)}`);
    let text: string = row.kind;
    if (row.kind === "artifact") text = row.row.artifact.id;
    else if (row.kind === "folder") text = `folder:${row.row.path}`;
    rows.push(`${"  ".repeat(row.depth)}${text}`);
  }
  return rows;
}

function artifactAt(
  layout: ArtifactIndexTreeLayout,
  index: number,
): EpicIndexArtifact {
  const row = artifactIndexTreeRowAt(layout, index);
  if (row?.kind !== "artifact")
    throw new Error(`no artifact at ${String(index)}`);
  return row.row.artifact;
}

function drawnTotal(layout: ArtifactIndexTreeLayout, key: EpicIndexLevelKey) {
  return layout.levels.get(canonicalIndexLevelKey(key))?.level.size;
}

const ROOT_KEY = canonicalIndexLevelKey(ROOT_LEVEL);

describe("a rename or a status change in flight, drawn over each source on its own", () => {
  it.each([false, true])(
    "draws a row at the baseline as the target, a row at the landed value as itself, and a row at a third value as that value (landed: %s)",
    (landed) => {
      const rig = openRig([
        entryOf("a", { title: "base" }),
        entryOf("b", { title: "new" }),
        entryOf("c", { title: "other" }),
      ]);
      rig.load(ROOT_LEVEL, 0, 10);
      const writes = writesOf(
        [
          rename("a", "base", "new", landed),
          rename("b", "base", "new", landed),
          rename("c", "base", "new", landed),
        ],
        new Map(),
      );

      const layout = rig.layout(writes);

      expect([0, 1, 2].map((index) => artifactAt(layout, index).title)).toEqual(
        ["new", "new", "other"],
      );
    },
  );

  it("patches the status of a ticket, and of a story, and nothing of a spec", () => {
    const rig = openRig([
      ticketEntry("t1", 0),
      ticketEntry("t2", 2),
      ticketEntry("t3", 3),
      entryOf("t4", { kind: "spec" }),
    ]);
    rig.load(ROOT_LEVEL, 0, 10);
    const writes = writesOf(
      [
        status("t1", 0, 2, true),
        status("t2", 0, 2, true),
        status("t3", 0, 2, true),
        status("t4", 0, 2, true),
      ],
      new Map(),
    );

    const layout = rig.layout(writes);

    const drawn = [0, 1, 2, 3].map((index) => artifactAt(layout, index));
    expect("status" in drawn[3]).toBe(false);
    expect(
      drawn.map((artifact) =>
        artifact.kind === "ticket" ? artifact.status : "none",
      ),
    ).toEqual([2, 2, 3, "none"]);
  });

  it("draws the lane's own rows when no write is in flight", () => {
    const rig = openRig([entryOf("a", { title: "base" })]);
    rig.load(ROOT_LEVEL, 0, 10);

    const layout = rig.layout(NO_INDEX_WRITES);

    expect(artifactAt(layout, 0).title).toBe("base");
  });
});

describe("a move between two whole, current, loaded levels", () => {
  /**
   * The root lists `m1`, `n1`, `p` and `q`; `p` holds `p1`, and `q` its
   * `docs/` folder and `b1`, `z1`. A move takes `m1` (and `n1`) into `q`.
   */
  const ENTRIES = [
    entryOf("m1", {}),
    entryOf("n1", {}),
    entryOf("p", {}),
    entryOf("q", {}),
    entryOf("p1", { parentId: "p" }),
    entryOf("b1", { parentId: "q" }),
    entryOf("z1", { parentId: "q" }),
    entryOf("f1", { parentId: "q", relativePath: "docs/f1.md" }),
  ];

  function opened(): Rig {
    const rig = openRig(ENTRIES);
    rig.load(ROOT_LEVEL, 0, 10);
    rig.load(under("p"), 0, 10);
    rig.load(under("q"), 0, 10);
    return rig;
  }

  function moveOf(rig: Rig, ids: readonly string[]): IndexWrites {
    return writesOf(
      ids.map((id) => reparent(id, null, "q", false)),
      new Map(ids.map((id) => [id, rig.pin(id)])),
    );
  }

  it("hides the row from its level and inserts it into the destination after the folders, at its sort position, drawn from its pin", () => {
    const rig = opened();
    const writes = moveOf(rig, ["m1"]);

    const layout = rig.layout(writes, "p", "q");

    expect(outline(layout)).toEqual([
      "n1",
      "p",
      "  p1",
      "q",
      "  folder:docs",
      "  b1",
      "  m1",
      "  z1",
    ]);
    const moved = artifactAt(layout, 6);
    expect(moved.parentId).toBe("q");
    expect(artifactIndexTreeRowAt(layout, 6)).toMatchObject({ current: true });
  });

  it("moves each level's drawn total by one", () => {
    const rig = opened();
    const writes = moveOf(rig, ["m1"]);

    const layout = rig.layout(writes, "p", "q");

    expect(drawnTotal(layout, ROOT_LEVEL)).toBe(3);
    expect(drawnTotal(layout, under("q"))).toBe(4);
    expect(drawnTotal(layout, under("p"))).toBe(1);
  });

  it("anchors in the lane's own offsets, and maps a window of drawn rows to the lane's rows", () => {
    const rig = opened();
    const writes = moveOf(rig, ["m1"]);

    const layout = rig.layout(writes, "p", "q");

    // Lane order at the root: m1, n1, p, q.
    expect(artifactIndexTreeAnchors(layout).get(ROOT_KEY)).toEqual([2, 3]);
    const windows = artifactIndexTreeLevelWindows(layout, 0, 8);
    expect(windows.get(ROOT_KEY)).toEqual({ start: 1, end: 4 });
    // `q` lists docs, b1, z1 on the lane, and m1 is drawn between b1 and z1.
    expect(windows.get(canonicalIndexLevelKey(under("q")))).toEqual({
      start: 0,
      end: 3,
    });
  });

  it("asks the lane for no row of a window that covers only the inserted row", () => {
    const rig = opened();
    const writes = moveOf(rig, ["m1"]);
    const layout = rig.layout(writes, "p", "q");

    const windows = artifactIndexTreeLevelWindows(layout, 6, 7);

    expect(windows.size).toBe(0);
  });

  it("maps a lane offset to its drawn row, and answers null for the row the move hides", () => {
    const rig = opened();
    const writes = moveOf(rig, ["m1"]);
    const layout = rig.layout(writes, "p", "q");

    // The lane's m1 is hidden, and its n1 is the first row drawn.
    expect(artifactIndexTreeIndexOfLevelOffset(layout, ROOT_KEY, 0)).toBeNull();
    expect(artifactIndexTreeIndexOfLevelOffset(layout, ROOT_KEY, 1)).toBe(0);
    // The lane's z1 is offset 2 of q, drawn after the inserted m1.
    expect(
      artifactIndexTreeIndexOfLevelOffset(
        layout,
        canonicalIndexLevelKey(under("q")),
        2,
      ),
    ).toBe(7);
  });

  it("places a row at an unanswered move's target when the pin already shows it there, though the old level still lists it", () => {
    const rig = opened();
    const live = rig.pin("m1");
    // The host applied the move: the pin shows the destination, the old
    // level still lists the row, and the move has no answer.
    const atDestination = {
      ...live,
      artifact: { ...live.artifact, parentId: "q" },
    };
    const writes = writesOf(
      [reparent("m1", null, "q", false)],
      new Map([["m1", atDestination]]),
    );

    const layout = rig.layout(writes, "p", "q");

    expect(outline(layout)).toEqual([
      "n1",
      "p",
      "  p1",
      "q",
      "  folder:docs",
      "  b1",
      "  m1",
      "  z1",
    ]);
  });

  it("draws rows moved into one gap in the level's own order, whatever order they were written in", () => {
    const rig = opened();
    const writes = moveOf(rig, ["n1", "m1"]);

    const layout = rig.layout(writes, "p", "q");

    expect(outline(layout)).toEqual([
      "p",
      "  p1",
      "q",
      "  folder:docs",
      "  b1",
      "  m1",
      "  n1",
      "  z1",
    ]);
  });

  it("keeps distinct offsets for two moves into one level", () => {
    const rig = opened();
    const writes = moveOf(rig, ["m1", "n1"]);

    const layout = rig.layout(writes, "p", "q");

    expect(outline(layout)).toEqual([
      "p",
      "  p1",
      "q",
      "  folder:docs",
      "  b1",
      "  m1",
      "  n1",
      "  z1",
    ]);
    const keys = new Set<string>();
    for (let index = 0; index < layout.root.flatSize; index += 1) {
      const row = artifactIndexTreeRowAt(layout, index);
      if (row !== null) keys.add(row.key);
    }
    expect(keys.size).toBe(layout.root.flatSize);
  });
});

describe("a write drawn only on the artifact it was made on", () => {
  it("draws a rename on the row of its artifact, and leaves a replacement's row under the same id as the lane serves it", () => {
    const old = openRig([entryOf("a", { title: "base" })]);
    old.load(ROOT_LEVEL, 0, 10);
    const replaced = openRig([entryOf("a", { title: "base", createdAt: 2 })]);
    replaced.load(ROOT_LEVEL, 0, 10);
    const writes = writesOf([rename("a", "base", "A", false)], new Map());

    expect(artifactAt(old.layout(writes), 0).title).toBe("A");
    expect(artifactAt(replaced.layout(writes), 0).title).toBe("base");
  });

  it("draws a write that names no artifact on no row", () => {
    const rig = openRig([entryOf("a", { title: "base" })]);
    rig.load(ROOT_LEVEL, 0, 10);
    const writes: IndexWrites = {
      ...writesOf([rename("a", "base", "A", false)], new Map()),
      identities: new Map(),
    };

    expect(artifactAt(rig.layout(writes), 0).title).toBe("base");
  });

  it("hides a deleted subtree from the drawn offsets without changing the served rows", () => {
    const rig = openRig([
      holder("parent", null),
      entryOf("child", { parentId: "parent" }),
      entryOf("other", {}),
    ]);
    rig.load(ROOT_LEVEL, 0, 10);
    rig.load(under("parent"), 0, 10);
    const shown = rig.layout(
      {
        ...NO_INDEX_WRITES,
        deletedIds: new Map([
          ["parent", 2],
          ["child", 2],
        ]),
      },
      "parent",
    );
    expect(outline(shown)).toEqual(["other"]);
    expect(outline(rig.layout(NO_INDEX_WRITES, "parent")).join(" ")).toContain(
      "child",
    );
  });

  it("hides a moved row from its level, and draws it in the destination, only for the artifact it was made on", () => {
    const outlineWith = (createdAt: number): string[] => {
      const rig = openRig([entryOf("m1", { createdAt }), entryOf("q", {})]);
      rig.load(ROOT_LEVEL, 0, 10);
      rig.load(under("q"), 0, 10);
      const writes = writesOf(
        [reparent("m1", null, "q", false)],
        new Map([["m1", rig.pin("m1")]]),
      );
      return outline(rig.layout(writes, "q"));
    };

    expect(outlineWith(1)).toEqual(["q", "  m1"]);
    expect(outlineWith(2)).toEqual(["m1", "q"]);
  });
});

describe("a move into a level that is not whole and current", () => {
  const ENTRIES = [
    entryOf("m1", {}),
    entryOf("q", {}),
    ...Array.from({ length: 300 }, (_, index) =>
      entryOf(`c${String(index).padStart(3, "0")}`, { parentId: "q" }),
    ),
  ];

  it("inserts nothing into a level read in part, and still hides the row from its source", () => {
    const rig = openRig(ENTRIES);
    rig.load(ROOT_LEVEL, 0, 10);
    rig.load(under("q"), 0, 1);
    const writes = writesOf(
      [reparent("m1", null, "q", false)],
      new Map([["m1", rig.pin("m1")]]),
    );

    const layout = rig.layout(writes, "q");

    expect(outline(layout).filter((row) => row.trim() === "m1")).toEqual([]);
    expect(outline(layout)[0]).toBe("q");
  });

  it("inserts nothing into a level whose ranges are stale, and still hides the row", () => {
    const rig = openRig(ENTRIES);
    rig.load(ROOT_LEVEL, 0, 10);
    rig.load(under("q"), 0, 10);
    const writes = writesOf(
      [reparent("m1", null, "q", false)],
      new Map([["m1", rig.pin("m1")]]),
    );
    rig.session.store.setState(
      applyIndexLevelChanged(
        rig.session.store.getState(),
        canonicalIndexLevelKey(under("q")),
        "r-newer",
        { total: 2, folders: 0 },
      ),
    );

    const layout = rig.layout(writes, "q");

    expect(outline(layout).some((row) => row.trim() === "m1")).toBe(false);
    expect(outline(layout)[0]).toBe("q");
  });
});

describe("childCount drawn with the writes' deltas", () => {
  const ENTRIES = [
    entryOf("p", {}),
    entryOf("q", {}),
    entryOf("m1", { parentId: "p" }),
    entryOf("m2", { parentId: "p" }),
    entryOf("q1", { parentId: "q" }),
  ];

  function counts(layout: ArtifactIndexTreeLayout): Record<string, number> {
    const found: Record<string, number> = {};
    for (let index = 0; index < layout.root.flatSize; index += 1) {
      const row = artifactIndexTreeRowAt(layout, index);
      if (row?.kind === "artifact" && row.depth === 0) {
        found[row.row.artifact.id] = row.row.childCount;
      }
    }
    return found;
  }

  function drawnWith(deltas: ReadonlyMap<string, number>) {
    const rig = openRig(ENTRIES);
    rig.load(ROOT_LEVEL, 0, 10);
    const writes = writesOf([rename("m1", "m1", "m1b", false)], new Map());
    return counts(rig.layout({ ...writes, childDeltas: deltas }));
  }

  it("adds each parent's delta to the count its row was read with", () => {
    expect(
      drawnWith(
        new Map([
          ["p", -1],
          ["q", 1],
        ]),
      ),
    ).toEqual({ p: 1, q: 2 });
  });

  it("draws the counts as read when the writes carry no delta", () => {
    expect(drawnWith(new Map())).toEqual({ p: 2, q: 1 });
  });

  it("never draws a count below none", () => {
    expect(drawnWith(new Map([["q", -5]]))).toEqual({ p: 2, q: 0 });
  });
});

describe("a move into a folder", () => {
  it("places the row in the folder's level, by the folder its path names", () => {
    const rig = openRig([
      entryOf("f1", { relativePath: "docs/f1.md" }),
      entryOf("q", {}),
      entryOf("g1", { parentId: "q", relativePath: "docs/g1.md" }),
      entryOf("z1", { parentId: "q" }),
    ]);
    rig.load(ROOT_LEVEL, 0, 10);
    rig.load(under("q"), 0, 10);
    const docs = levelKey(
      {
        kind: "folder",
        parent: { kind: "artifact", artifactId: "q" },
        path: "docs",
      },
      SORT_BY_NAME,
    );
    rig.load(docs, 0, 10);
    const writes = writesOf(
      [reparent("f1", null, "q", false)],
      new Map([["f1", rig.pin("f1")]]),
    );
    const folderKey = `artifact-index-folder:${JSON.stringify(["artifact", "q", "docs"])}`;

    const layout = rig.layout(writes, "q", folderKey);

    const rows = outline(layout);
    expect(rows.slice(rows.indexOf("q"))).toEqual([
      "q",
      "  folder:docs",
      "    f1",
      "    g1",
      "  z1",
    ]);
  });
});

describe("the drop check over drawn rows", () => {
  const TAB = "tab-index-writes";

  function dropOn(
    rig: Rig,
    layout: ArtifactIndexTreeLayout,
    sourceId: string,
    nextParent: string | null,
  ) {
    publishSidebarIndexSource(TAB, {
      owner: "test-sidebar",
      session: rig.session,
      layout,
    });
    try {
      return readSidebarIndexDrop({
        session: rig.session,
        tabId: TAB,
        panelId: "artifacts",
        sourceId,
        nextParent,
      });
    } finally {
      withdrawSidebarIndexSource(TAB, "test-sidebar");
    }
  }

  it("refuses a drop that closes a cycle through a row the overlay moved", () => {
    // On the lane `c` is a root row with `b` under it, and `a` is a root row.
    const rig = openRig([
      holder("a", null),
      holder("c", null),
      holder("b", "c"),
    ]);
    rig.load(ROOT_LEVEL, 0, 10);
    rig.load(under("a"), 0, 10);
    rig.load(under("c"), 0, 10);
    const moved = writesOf(
      [reparent("c", null, "a", false)],
      new Map([["c", rig.pin("c")]]),
    );

    const served = dropOn(rig, rig.layout(NO_INDEX_WRITES, "a", "c"), "a", "b");
    const drawn = dropOn(rig, rig.layout(moved, "a", "c"), "a", "b");

    expect(served.valid).toBe(true);
    expect(drawn.valid).toBe(false);
  });

  it("judges a drop under the row's drawn parent by the drawn chain", () => {
    const rig = openRig([holder("q", null), entryOf("s", {})]);
    rig.load(ROOT_LEVEL, 0, 10);
    rig.load(under("q"), 0, 10);
    const moved = writesOf(
      [reparent("s", null, "q", false)],
      new Map([["s", rig.pin("s")]]),
    );

    const served = dropOn(rig, rig.layout(NO_INDEX_WRITES, "q"), "s", "q");
    const drawn = dropOn(rig, rig.layout(moved, "q"), "s", "q");

    expect(served.valid).toBe(true);
    // Already drawn under `q`: nothing to move.
    expect(drawn.valid).toBe(false);
  });
});
