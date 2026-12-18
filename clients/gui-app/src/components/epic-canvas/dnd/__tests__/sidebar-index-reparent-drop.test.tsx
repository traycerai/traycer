/**
 * Moving a sidebar artifact by drag and drop where the task is read through
 * the index lane: the projection holds no artifact rows, so the hover and the
 * release decide from the rows the tab's sidebar draws, and the store's lane
 * admission and real worker queue decide what reaches the host.
 */
import "@vitest/web-worker";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SORT_BY_NAME,
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  SIDEBAR_NODE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import {
  commitHeaderStripDrop,
  commitResolvedCanvasDrop,
  commitSidebarReparentDrop,
  resolveOverlayTileForSource,
} from "@/components/epic-canvas/dnd/root-dnd-commits";
import {
  clearSidebarReparentPreview,
  updateSidebarReparentPreview,
  type LastReparentDrop,
  type ReparentRefs,
  type SidebarReparentTarget,
  type SpringLoadEntry,
} from "@/components/epic-canvas/dnd/root-dnd-reparent-preview";
import type { ResolvedEpicCanvasDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { registerSidebarIndexSource } from "@/components/epic-canvas/dnd/sidebar-index-reparent";
import { appLogger } from "@/lib/logger";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { mentionAttachmentFromDragSource } from "@/components/chat/composer/composer-drag-attachment";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  openLaneSeam,
  openPoolSeam,
  type LaneSeam,
} from "@/stores/epics/open-epic/__tests__/lane-seam-rig";
import { readWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";

/** The destination path the seam's first enqueued move carried, by id. */
function enqueuedChain(seam: LaneSeam): readonly string[] | null {
  const [request] = seam.enqueued;
  const intent =
    typeof request === "object" && request !== null
      ? readWriteCommandIntent(Reflect.get(request, "intent"))
      : null;
  if (intent?.kind !== "reparent-artifact") return null;
  return intent.lane?.destinationChain?.map((link) => link.artifactId) ?? null;
}

interface Place {
  session: ArtifactIndexSession | null;
  handle: OpenEpicStoreHandle | null;
}

const place = vi.hoisted((): Place => ({ session: null, handle: null }));
const noticed = vi.hoisted(() => ({
  resolve: (): void => undefined,
  once: Promise.resolve(),
}));

vi.mock("@/lib/registries/notice-write-ended-with-replaced-session", () => ({
  noticeWriteEndedWithReplacedSession: () => noticed.resolve(),
}));

const EPIC_ID = "epic-lane-writes";
const TAB = "tab-dnd-index";
const HOST_A = "host-a";
const HOST_B = "host-b";
const SPRING_MS = 450;
/** The canvas tab the sidebar is drawn for, which a drag names as its own. */
const view = { current: TAB };

function folderOf(id: string, parentId: string | null): FakeIndexEntry {
  const entry = entryOf(id, { parentId });
  return { ...entry, artifact: { ...entry.artifact, layout: "folder" } };
}

/**
 * p0 > p1 > p2 > b (b holds c1), p2 > s; k > kd; an empty folder e; a root
 * file m. `s` is the dragged row in most cases.
 */
function entries(): FakeIndexEntry[] {
  return [
    folderOf("p0", null),
    folderOf("p1", "p0"),
    folderOf("p2", "p1"),
    folderOf("b", "p2"),
    entryOf("c1", { parentId: "b" }),
    entryOf("s", { parentId: "p2" }),
    folderOf("k", null),
    folderOf("kd", "k"),
    folderOf("e", null),
    entryOf("m", {}),
  ];
}

const FOLDERS = new Set(["p0", "p1", "p2", "b", "k", "kd", "e"]);

const rigs: LaneSeam[] = [];
const errors = vi.spyOn(appLogger, "error");

beforeEach(() => {
  view.current = TAB;
  errors.mockClear();
  vi.spyOn(
    getEpicSessionController(),
    "readArtifactIndexSession",
  ).mockImplementation(() => place.session);
  vi.spyOn(getOpenEpicRegistry(), "peek").mockImplementation(
    () => place.handle,
  );
  useEpicDndStore.getState().dragEnded();
  noticed.once = new Promise<void>((resolve) => {
    noticed.resolve = resolve;
  });
});

afterEach(() => {
  cleanup();
  for (const seam of rigs.splice(0)) seam.dispose();
  place.session = null;
  place.handle = null;
});

interface Sidebar {
  /** Draws the rows as they stand now and registers them for the tab. */
  draw(window: { readonly start: number; readonly end: number }): void;
  /** The same drawing, with the named rows not among the sidebar's loaded ones. */
  drawWithout(skipped: ReadonlySet<string>): void;
  unregister(): void;
}

function sidebarOf(seam: LaneSeam): Sidebar {
  const tree = renderHook(() =>
    useArtifactIndexTree(seam.records.session, {
      sort: SORT_BY_NAME,
      expanded: FOLDERS,
      writes: seam.handle.store.getState().indexWrites,
    }),
  );
  const registered: { current: (() => void) | null } = { current: null };
  const unregister = (): void => {
    registered.current?.();
    registered.current = null;
  };
  return {
    draw: (window) => {
      unregister();
      // Each level's rows load once the level above has answered: pump until
      // the drawn rows stop changing.
      for (
        let loaded = -1;
        loaded !== tree.result.current.layout.currentArtifacts.size;
      ) {
        loaded = tree.result.current.layout.currentArtifacts.size;
        tree.rerender();
        act(() => tree.result.current.setWindow(window));
        act(() => seam.records.settle());
      }
      registered.current = registerSidebarIndexSource(view.current, {
        session: seam.records.session,
        layout: tree.result.current.layout,
      });
    },
    drawWithout: (skipped) => {
      unregister();
      const { layout } = tree.result.current;
      registered.current = registerSidebarIndexSource(view.current, {
        session: seam.records.session,
        layout: {
          ...layout,
          currentArtifacts: new Map(
            [...layout.currentArtifacts].filter(([id]) => !skipped.has(id)),
          ),
        },
      });
    },
    unregister,
  };
}

const WHOLE = { start: 0, end: 30 };

async function openTask(): Promise<{ seam: LaneSeam; sidebar: Sidebar }> {
  const seam = await openLaneSeam(entries());
  return takeOver(seam);
}

function takeOver(seam: LaneSeam): { seam: LaneSeam; sidebar: Sidebar } {
  rigs.push(seam);
  handleHostIds.set(seam.handle, HOST_A);
  place.session = seam.records.session;
  place.handle = seam.handle;
  const sidebar = sidebarOf(seam);
  sidebar.draw(WHOLE);
  return { seam, sidebar };
}

type RowDrag = Extract<
  EpicCanvasDragSourceData,
  { readonly kind: typeof SIDEBAR_NODE_DND_TYPE }
>;

function sourceOn(nodeId: string, hostId: string): RowDrag {
  return {
    kind: SIDEBAR_NODE_DND_TYPE,
    epicId: EPIC_ID,
    viewTabId: view.current,
    hostId,
    nodeId,
    ownerUserId: null,
    chatRow: false,
    mentionOnly: false,
  };
}

function sourceOf(nodeId: string): RowDrag {
  return sourceOn(nodeId, HOST_A);
}

function rowTarget(nodeId: string): SidebarReparentTarget {
  return {
    kind: "sidebar-reparent-row",
    epicId: EPIC_ID,
    viewTabId: view.current,
    nodeId,
    panelId: "artifacts",
  };
}

const PANEL_TARGET: SidebarReparentTarget = {
  kind: "sidebar-reparent-panel",
  epicId: EPIC_ID,
  viewTabId: view.current,
  panelId: "artifacts",
};

function refsOf(): ReparentRefs {
  return {
    lastResolved: { current: null as ResolvedEpicCanvasDrop | null },
    lastReparent: { current: null as LastReparentDrop | null },
    springLoad: { current: null as SpringLoadEntry | null },
  };
}

function lit(): string | null {
  return useEpicDndStore.getState().reparentTargetNodeId;
}

function release(refs: ReparentRefs): void {
  const drop = refs.lastReparent.current;
  if (drop === null) throw new Error("the hover recorded no drop");
  commitSidebarReparentDrop(drop);
}

function dropOf(
  sourceNodeId: string,
  newParentId: string | null,
): Parameters<typeof commitSidebarReparentDrop>[0] {
  return {
    epicId: EPIC_ID,
    sourceNodeId,
    newParentId,
    panelId: "artifacts",
    viewTabId: view.current,
    hostId: HOST_A,
  };
}

function reparentRequests(seam: LaneSeam): unknown[] {
  return seam.requests.map((request) => request.intent);
}

/** The commit's submission is async: let the worker take what it will. */
async function settled(seam: LaneSeam): Promise<void> {
  await seam.worker.settle();
  await seam.worker.settle();
}

describe("a sidebar move on a task read through the index lane", () => {
  it("lights the row, records the drop and sends one reparent request, with the projection empty", async () => {
    const { seam } = await openTask();
    expect(seam.handle.store.getState().artifacts.byId).toEqual({});
    const refs = refsOf();

    updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);

    expect(lit()).toBe("b");
    expect(refs.lastReparent.current).toMatchObject({
      sourceNodeId: "s",
      newParentId: "b",
    });
    release(refs);
    await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
    await settled(seam);
    expect(reparentRequests(seam)).toEqual([
      expect.objectContaining({
        kind: "reparent-artifact",
        artifactId: "s",
        parentId: "b",
      }),
    ]);
    expect(seam.enqueued).toHaveLength(1);
    expect(enqueuedChain(seam)).toEqual(["b", "p2", "p1", "p0"]);
    expect(seam.handle.store.getState().artifacts.byId).toEqual({});
    expect(errors).not.toHaveBeenCalled();
  });

  it("moves a row to the top level when it is dropped on the panel", async () => {
    const { seam } = await openTask();
    const refs = refsOf();

    updateSidebarReparentPreview(sourceOf("s"), PANEL_TARGET, refs);

    expect(useEpicDndStore.getState().reparentRootPanelId).toBe("artifacts");
    release(refs);
    await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
    expect(reparentRequests(seam)).toEqual([
      expect.objectContaining({
        kind: "reparent-artifact",
        artifactId: "s",
        parentId: null,
      }),
    ]);
  });

  it("opens a target that holds children after the hover, and not one that holds none", async () => {
    vi.useFakeTimers();
    try {
      await openTask();
      const refs = refsOf();

      updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
      expect(refs.springLoad.current?.nodeId).toBe("b");

      updateSidebarReparentPreview(sourceOf("s"), rowTarget("e"), refs);
      expect(lit()).toBe("e");
      expect(refs.springLoad.current).toBeNull();
      vi.advanceTimersByTime(SPRING_MS);
      clearSidebarReparentPreview(refs);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a target whose parent chain has a link the sidebar has not loaded, at hover and at release", async () => {
    const { seam, sidebar } = await openTask();
    const refs = refsOf();
    // p1 is not among the loaded rows; b, its parent p2 and s still are.
    sidebar.drawWithout(new Set(["p1"]));

    updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
    commitSidebarReparentDrop(dropOf("s", "b"));

    expect(lit()).toBeNull();
    expect(refs.lastReparent.current).toBeNull();
    await settled(seam);
    expect(seam.enqueued).toEqual([]);
    expect(seam.requests).toEqual([]);
  });

  it("refuses a drop on a descendant, on the current parent, and on a file", async () => {
    const { seam } = await openTask();
    const refs = refsOf();

    updateSidebarReparentPreview(sourceOf("k"), rowTarget("kd"), refs);
    expect(lit()).toBeNull();
    updateSidebarReparentPreview(sourceOf("kd"), rowTarget("k"), refs);
    expect(lit()).toBeNull();
    commitSidebarReparentDrop(dropOf("k", "kd"));
    commitSidebarReparentDrop(dropOf("kd", "k"));
    updateSidebarReparentPreview(sourceOf("s"), rowTarget("m"), refs);
    expect(lit()).toBeNull();
    commitSidebarReparentDrop(dropOf("s", "m"));

    expect(refs.lastReparent.current).toBeNull();
    await settled(seam);
    expect(seam.enqueued).toEqual([]);
    expect(seam.requests).toEqual([]);
  });

  it.each([
    [
      "a peer moves the target under the dragged row",
      (seam: LaneSeam): void => {
        seam.records.lane.upsert([folderOf("b", "s")]);
      },
    ],
    [
      "a peer deletes the target",
      (seam: LaneSeam): void => {
        seam.records.lane.remove([markerOf("b")]);
      },
    ],
  ])(
    "refuses at release when, after a valid hover, %s",
    async (_name, change) => {
      const { seam, sidebar } = await openTask();
      const refs = refsOf();
      updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
      expect(lit()).toBe("b");

      act(() => change(seam));
      sidebar.draw(WHOLE);
      release(refs);

      await settled(seam);
      expect(seam.enqueued).toEqual([]);
      expect(seam.requests).toEqual([]);
    },
  );

  it("sends nothing, and logs nothing, when an earlier move of a link of the path is still queued", async () => {
    const { seam, sidebar } = await openTask();
    const refs = refsOf();
    seam.records.pin("p2");
    const earlier = await seam.handle.store.getState().enqueueWriteCommand({
      kind: "reparent-artifact",
      artifactId: "p2",
      parentId: "e",
    });
    expect(earlier).not.toBeNull();
    await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
    sidebar.draw(WHOLE);
    const queued = seam.enqueued.length;

    updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
    expect(lit()).toBe("b");
    release(refs);

    await settled(seam);
    expect(seam.enqueued).toHaveLength(queued);
    expect(seam.requests).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("a change of serving computer", () => {
  it("decides from the session the panel has registered, and sends on the new one", async () => {
    const { seam: old } = await openTask();
    const next = await openLaneSeam(entries());
    rigs.push(next);
    handleHostIds.set(next.handle, HOST_A);
    place.session = next.records.session;
    place.handle = next.handle;
    const refs = refsOf();

    updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
    commitSidebarReparentDrop(dropOf("s", "b"));
    expect(lit()).toBeNull();
    await settled(next);
    expect(next.requests).toEqual([]);
    expect(old.requests).toEqual([]);

    sidebarOf(next).draw(WHOLE);
    updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
    expect(lit()).toBe("b");
    release(refs);
    await vi.waitFor(() => expect(next.requests).toHaveLength(1));
    expect(old.requests).toEqual([]);
  });

  it("ends the wait of a move queued on the pool session, and the computer sends nothing for it", async () => {
    const pool = await openPoolSeam(entries(), "epoch-pool", "viewer-1");
    const { seam } = takeOver(pool);
    expect(seam.handle.hostId).toBe(POOL_HOST_ID);
    const refs = refsOf();
    updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
    release(refs);
    await vi.waitFor(() => expect(pool.requests).toHaveLength(1));

    const computer = await openLaneSeam(entries());
    rigs.push(computer);
    place.session = computer.records.session;
    place.handle = computer.handle;
    pool.handle.dispose();

    await noticed.once;
    await settled(computer);
    expect(computer.requests).toEqual([]);
    expect(computer.enqueued).toEqual([]);
  });
});

describe("a task with no index session", () => {
  it("decides from the projected tree, which an index sidebar registered for the tab does not change", async () => {
    const { seam } = await openTask();
    place.session = null;
    const refs = refsOf();

    updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
    commitSidebarReparentDrop(dropOf("s", "b"));
    updateSidebarReparentPreview(sourceOf("s"), PANEL_TARGET, refs);
    commitSidebarReparentDrop(dropOf("s", null));

    expect(lit()).toBeNull();
    expect(useEpicDndStore.getState().reparentRootPanelId).toBeNull();
    expect(refs.lastReparent.current).toBeNull();
    await settled(seam);
    expect(seam.enqueued).toEqual([]);
    expect(seam.requests).toEqual([]);
  });
});

const rawNestedFocus: NavigateNestedFocus = (_epicId, _tabId, prepare) =>
  prepare();

const BOX_A = { hostId: HOST_A, chatId: null };

/** The task's canvas, one tile open in its one pane. */
function openCanvas(): { readonly tabId: string; readonly paneId: string } {
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(EPIC_ID, "Task");
  canvas.openTileInTab(tabId, {
    id: "anchor",
    instanceId: "instance-anchor",
    type: "spec",
    name: "anchor",
    hostId: HOST_A,
  });
  const pane = collectPanes(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ??
      (() => {
        throw new Error("no canvas");
      })(),
  ).at(0);
  if (pane === undefined) throw new Error("no pane");
  view.current = tabId;
  return { tabId, paneId: pane.id };
}

function openedIds(tabId: string): string[] {
  const refs =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId;
  return Object.values(refs ?? {}).flatMap((ref) =>
    ref === undefined ? [] : [ref.id],
  );
}

function dropOnCanvas(
  source: RowDrag,
  canvas: { readonly tabId: string; readonly paneId: string },
): boolean {
  return commitResolvedCanvasDrop(
    {
      source,
      target: {
        kind: "artifact-tab-group-body",
        viewTabId: canvas.tabId,
        groupId: canvas.paneId,
        tabCount: 1,
      },
      preview: {
        kind: "artifact-tab-group-body",
        groupId: canvas.paneId,
        position: "center",
      },
    },
    rawNestedFocus,
  );
}

function headerTabCount(): number {
  return Object.keys(useEpicCanvasStore.getState().tabsById).length;
}

describe("a drag of a drawn row of a task read through the index lane, on the canvas, the header and a message box", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("draws the overlay chip from the row, with the drag's host", async () => {
    await openTask();

    expect(resolveOverlayTileForSource(sourceOf("s"))).toMatchObject({
      id: "s",
      type: "spec",
      name: "s",
      hostId: HOST_A,
    });
  });

  it("opens the row's tile in the pane on a canvas drop, and in a new header tab on a header drop", async () => {
    const canvas = openCanvas();
    await openTask();

    expect(dropOnCanvas(sourceOf("s"), canvas)).toBe(true);
    expect(openedIds(canvas.tabId)).toEqual(["anchor", "s"]);

    const before = headerTabCount();
    const opened = commitHeaderStripDrop(sourceOf("m"), 0);
    expect(opened).not.toBeNull();
    expect(headerTabCount()).toBe(before + 1);
    expect(openedIds(opened?.tabId ?? "")).toEqual(["m"]);
  });

  it("inserts the @-menu's chip for the row into a box of the same host, and refuses one of another host", async () => {
    await openTask();

    expect(mentionAttachmentFromDragSource(sourceOf("s"), BOX_A)).toMatchObject(
      {
        contextType: "spec",
        path: `spec:${EPIC_ID}/s`,
        artifactId: "s",
        label: "s",
      },
    );
    expect(
      mentionAttachmentFromDragSource(sourceOf("s"), {
        hostId: HOST_B,
        chatId: null,
      }),
    ).toBeNull();
  });

  describe.each([
    [
      "a peer deletes the row",
      async (seam: LaneSeam, sidebar: Sidebar): Promise<void> => {
        act(() => seam.records.lane.remove([markerOf("s")]));
        sidebar.draw(WHOLE);
        await Promise.resolve();
      },
    ],
    [
      "the tab's sidebar draws another session",
      async (): Promise<void> => {
        const other = await openLaneSeam(entries());
        rigs.push(other);
        sidebarOf(other).draw(WHOLE);
      },
    ],
  ])("after a valid hover, when %s", (_name, change) => {
    it("refuses the canvas drop, the header drop, the mention and the move, and puts nothing out", async () => {
      const canvas = openCanvas();
      const { seam, sidebar } = await openTask();
      const refs = refsOf();
      updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
      expect(lit()).toBe("b");
      const tabs = headerTabCount();

      await change(seam, sidebar);

      expect(resolveOverlayTileForSource(sourceOf("s"))).toBeNull();
      expect(dropOnCanvas(sourceOf("s"), canvas)).toBe(false);
      expect(openedIds(canvas.tabId)).toEqual(["anchor"]);
      expect(commitHeaderStripDrop(sourceOf("s"), 0)).toBeNull();
      expect(headerTabCount()).toBe(tabs);
      expect(mentionAttachmentFromDragSource(sourceOf("s"), BOX_A)).toBeNull();
      release(refs);
      await settled(seam);
      expect(seam.enqueued).toEqual([]);
      expect(seam.requests).toEqual([]);
    });
  });

  it("refuses a drag begun on one computer after the task is served by another, and takes a fresh drag on it", async () => {
    const canvas = openCanvas();
    const { seam: old } = await openTask();
    const refs = refsOf();
    updateSidebarReparentPreview(sourceOf("s"), rowTarget("b"), refs);
    const next = await openLaneSeam(entries());
    rigs.push(next);
    handleHostIds.set(next.handle, HOST_B);
    place.session = next.records.session;
    place.handle = next.handle;
    sidebarOf(next).draw(WHOLE);
    const tabs = headerTabCount();

    expect(resolveOverlayTileForSource(sourceOf("s"))).toBeNull();
    expect(dropOnCanvas(sourceOf("s"), canvas)).toBe(false);
    expect(commitHeaderStripDrop(sourceOf("s"), 0)).toBeNull();
    expect(headerTabCount()).toBe(tabs);
    expect(mentionAttachmentFromDragSource(sourceOf("s"), BOX_A)).toBeNull();
    release(refs);
    await settled(next);
    expect(next.enqueued).toEqual([]);
    expect(next.requests).toEqual([]);
    expect(old.requests).toEqual([]);

    const fresh = sourceOn("s", HOST_B);
    expect(resolveOverlayTileForSource(fresh)).toMatchObject({
      id: "s",
      hostId: HOST_B,
    });
    const freshRefs = refsOf();
    updateSidebarReparentPreview(fresh, rowTarget("b"), freshRefs);
    expect(lit()).toBe("b");
    release(freshRefs);
    await vi.waitFor(() => expect(next.requests).toHaveLength(1));
  });
});
