/**
 * Moving a sidebar artifact by drag and drop where the task is read through
 * the index lane: the projection holds no artifact rows, so the hover and the
 * release decide from the rows the tab's sidebar draws, and the store's lane
 * admission and real worker queue decide what reaches the host.
 */
import "@vitest/web-worker";
import type { Active } from "@dnd-kit/core";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SORT_BY_NAME,
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type {
  FakeEpicIndexLaneSession,
  FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { EpicIndexSubscribeServerFrameV10 } from "@traycer/protocol/host/epic/index-subscribe";
import { identityOf } from "@/stores/epics/open-epic/lane-write-evidence";
import { confirmedLevelArtifact } from "@/stores/epics/artifact-index/artifact-index-store";
import { listedArtifactsOf } from "@/lib/registries/artifact-record-port";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  SIDEBAR_NODE_DND_TYPE,
  getArtifactTabGroupBodyDropId,
  getSidebarNodeDragId,
  getSidebarReparentRowDropId,
  type EpicCanvasDragSourceData,
  type EpicCanvasDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  clearKeptSidebarNodeDragSource,
  keepSidebarNodeDragSource,
  readActiveDragSource,
} from "@/components/epic-canvas/dnd/root-dnd-collision";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import {
  commitHeaderStripDrop,
  commitResolvedCanvasDrop,
  commitSidebarReparentDrop,
  resolveOverlayTileForSource,
} from "@/components/epic-canvas/dnd/root-dnd-commits";
import {
  clearSidebarReparentPreview,
  clearSpringLoad,
  updateSidebarReparentPreview,
  type ReparentRefs,
  type SidebarReparentTarget,
} from "@/components/epic-canvas/dnd/root-dnd-reparent-preview";
import {
  bindSidebarDrag,
  sidebarDragBinding,
} from "@/components/epic-canvas/dnd/sidebar-index-drag";
import {
  publishSidebarIndexSource,
  readSidebarIndexRow,
  withdrawSidebarIndexSource,
} from "@/components/epic-canvas/dnd/sidebar-index-reparent";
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
import { TASK_ROOT } from "@/stores/epics/artifact-index/artifact-index-tree";
import { useArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";
import type {
  ArtifactProjection,
  TreeNode,
} from "@/stores/epics/open-epic/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  COMMITTED_AT_SEAM,
  openLaneSeam,
  openPoolSeam,
  type LaneSeam,
} from "@/stores/epics/open-epic/__tests__/lane-seam-rig";
import {
  isLaneWriteIntent,
  readWriteCommandIntent,
} from "@/stores/epics/open-epic/runtime/epic-write-command";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

/** The artifact identity the seam's first enqueued lane write was made on. */
function enqueuedIdentity(seam: LaneSeam): LaneArtifactIdentity | null {
  const [request] = seam.enqueued;
  const intent =
    typeof request === "object" && request !== null
      ? readWriteCommandIntent(Reflect.get(request, "intent"))
      : null;
  return intent !== null && isLaneWriteIntent(intent)
    ? (intent.lane?.identity ?? null)
    : null;
}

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

/** What the controller's tab snapshot and the registry answer, as two sources. */
interface Place {
  /** The registry's served handle. */
  handle: OpenEpicStoreHandle | null;
  /** The handle and index session the tab's snapshot pairs. */
  tabHandle: OpenEpicStoreHandle | null;
  session: ArtifactIndexSession | null;
}

const place = vi.hoisted((): Place => ({
  session: null,
  handle: null,
  tabHandle: null,
}));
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

const NO_TAB = getEpicSessionController().readTabSnapshot("none", "none");

const rigs: LaneSeam[] = [];
/** Every gesture's refs: a hover arms a real timer that outlives its case. */
const gestures: ReparentRefs[] = [];
const errors = vi.spyOn(appLogger, "error");

beforeEach(() => {
  view.current = TAB;
  errors.mockClear();
  vi.spyOn(getEpicSessionController(), "readTabSnapshot").mockImplementation(
    () => ({
      ...NO_TAB,
      handle: place.tabHandle,
      artifactIndexSession: place.session,
    }),
  );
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
  for (const refs of gestures.splice(0)) clearSpringLoad(refs.springLoad);
  for (const seam of rigs.splice(0)) seam.dispose();
  place.session = null;
  place.handle = null;
  place.tabHandle = null;
  clearKeptSidebarNodeDragSource();
});

interface Sidebar {
  /** Draws the rows as they stand now and publishes them for the tab, replacing what it drew. */
  draw(window: { readonly start: number; readonly end: number }): void;
  /** The same drawing, with the named rows not among the sidebar's loaded ones. */
  drawWithout(skipped: ReadonlySet<string>): void;
  /** The sidebar leaves the tab. */
  withdraw(): void;
}

const sidebarCount = { next: 0 };

function sidebarOf(seam: LaneSeam): Sidebar {
  const tree = renderHook(() =>
    useArtifactIndexTree(
      seam.records.session,
      {
        sort: SORT_BY_NAME,
        expanded: FOLDERS,
        writes: seam.handle.store.getState().indexWrites,
      },
      TASK_ROOT,
    ),
  );
  sidebarCount.next += 1;
  const owner = `test-sidebar-${sidebarCount.next}`;
  const withdraw = (): void => withdrawSidebarIndexSource(view.current, owner);
  return {
    draw: (window) => {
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
      publishSidebarIndexSource(view.current, {
        owner,
        session: seam.records.session,
        layout: tree.result.current.layout,
      });
    },
    drawWithout: (skipped) => {
      const { layout } = tree.result.current;
      publishSidebarIndexSource(view.current, {
        owner,
        session: seam.records.session,
        layout: {
          ...layout,
          currentArtifacts: new Map(
            [...layout.currentArtifacts].filter(([id]) => !skipped.has(id)),
          ),
        },
      });
    },
    withdraw,
  };
}

const WHOLE = { start: 0, end: 30 };

async function openTask(): Promise<{ seam: LaneSeam; sidebar: Sidebar }> {
  const seam = await openLaneSeam(entries());
  return takeOver(seam);
}

/** The task is served from `seam`, which the registry and the tab both say. */
function serve(seam: LaneSeam, hostId: string): void {
  handleHostIds.set(seam.handle, hostId);
  place.session = seam.records.session;
  place.handle = seam.handle;
  place.tabHandle = seam.handle;
}

function takeOver(seam: LaneSeam): { seam: LaneSeam; sidebar: Sidebar } {
  rigs.push(seam);
  serve(seam, HOST_A);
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
    rowKind: null,
    title: null,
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
  const refs: ReparentRefs = {
    lastResolved: { current: null },
    lastReparent: { current: null },
    springLoad: { current: null },
  };
  gestures.push(refs);
  return refs;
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
    binding: sidebarDragBinding(sourceOf(sourceNodeId)),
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
  async function queueMove(
    seam: LaneSeam,
    artifactId: string,
    parentId: string,
  ) {
    seam.records.pin(artifactId);
    const commandId = await seam.handle.store.getState().enqueueWriteCommand({
      kind: "reparent-artifact",
      artifactId,
      parentId,
    });
    if (commandId === null) throw new Error("the predecessor was not recorded");
    return commandId;
  }

  function drawMovesAfterHold(seam: LaneSeam, sidebar: Sidebar): void {
    const { lane, session } = seam.records;
    const subscription = lane.session;
    const deliver = subscription.deliver.bind(subscription);
    vi.spyOn(subscription, "deliver").mockImplementation((frame) => {
      if (
        frame.kind !== "pins" &&
        frame.kind !== "range" &&
        frame.kind !== "rangeUnchanged"
      )
        deliver(frame);
    });
    act(() => {
      lane.setIndexConfirmed(false);
      seam.records.settle();
      lane.setIndexConfirmed(true);
      seam.records.settle();
    });
    sidebar.draw(WHOLE);
    expect(session.store.getState().indexConfirmed).toBe(true);
    expect(session.pinAnswerConfirmed("p2")).toBe(false);
    expect(confirmedLevelArtifact(session.store.getState(), "p2")).toBeNull();
    expect(readArtifactPin(session, "p2", "row")).toMatchObject({
      state: "live",
      row: { artifact: { parentId: "p1" } },
    });
    expect(
      readSidebarIndexRow({ tabId: TAB, session, artifactId: "p2" }),
    ).toMatchObject({ artifact: { parentId: "k" } });
  }

  it("admits a destination already listed at its new location before the Move receipt", async () => {
    const { seam, sidebar } = await openTask();
    const { session, lane } = seam.records;
    const first = await queueMove(seam, "p2", "k");
    await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
    act(() => {
      lane.upsert([folderOf("p2", "k")]);
      seam.records.settle();
    });
    sidebar.draw(WHOLE);
    expect(session.pinAnswerConfirmed("p2")).toBe(true);
    expect(
      confirmedLevelArtifact(session.store.getState(), "p2")?.parentId,
    ).toBe("k");
    expect(
      readSidebarIndexRow({ tabId: TAB, session, artifactId: "p2" }),
    ).toMatchObject({ artifact: { parentId: "k" } });
    expect(seam.commandOf(first).state).toBe("pending");

    commitSidebarReparentDrop(dropOf("kd", "b"));
    await settled(seam);

    expect(seam.enqueued).toHaveLength(2);
    expect(reparentRequests(seam)).toMatchObject([{ artifactId: "p2" }]);
    seam.requests[0].answer(COMMITTED_AT_SEAM);
    expect(
      await seam.handle.store.getState().waitForWriteCommand(first),
    ).toMatchObject({ state: "committed" });
    await settled(seam);
    expect(reparentRequests(seam)).toMatchObject([
      { artifactId: "p2" },
      { artifactId: "kd", parentId: "b" },
    ]);
  });

  it.each([
    { path: "destination", source: "kd", target: "b" },
    { path: "source", source: "s", target: "e" },
  ])(
    "refuses a pending Move's link at drop admission on the $path path",
    async ({ source, target }) => {
      const { seam, sidebar } = await openTask();
      const { lane } = seam.records;
      const first = await queueMove(seam, "p2", "k");
      await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
      drawMovesAfterHold(seam, sidebar);

      commitSidebarReparentDrop(dropOf(source, target));
      await settled(seam);
      expect(seam.enqueued).toHaveLength(1);

      act(() => {
        lane.setIndexConfirmed(false);
        seam.records.settle();
        lane.setIndexConfirmed(true);
        seam.records.settle();
      });
      seam.requests[0].answer(COMMITTED_AT_SEAM);
      expect(
        await seam.handle.store.getState().waitForWriteCommand(first),
      ).toMatchObject({ state: "committed" });
      await settled(seam);

      expect(reparentRequests(seam)).toMatchObject([{ artifactId: "p2" }]);
      expect(seam.enqueued).toHaveLength(1);
    },
  );

  it("leaves the source free after refusing a path drawn by pending Moves", async () => {
    const { seam, sidebar } = await openTask();
    const first = await queueMove(seam, "p2", "k");
    await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
    await queueMove(seam, "k", "e");
    await settled(seam);
    sidebar.draw(WHOLE);
    drawMovesAfterHold(seam, sidebar);
    expect(
      readSidebarIndexRow({
        tabId: TAB,
        session: seam.records.session,
        artifactId: "k",
      }),
    ).toMatchObject({ artifact: { parentId: "e" } });

    commitSidebarReparentDrop(dropOf("s", "b"));
    expect(
      seam.handle.store.getState().occupiedWriteFields["reparent:s"],
    ).toBeUndefined();
    await settled(seam);
    expect(seam.enqueued).toHaveLength(2);
    seam.requests[0].answer({
      ok: false,
      failure: {
        kind: "rejected",
        resolution: {
          kind: "rejected",
          code: "RPC_ERROR",
          reason: "Earlier move refused",
          retryable: false,
        },
      },
    });
    expect(
      await seam.handle.store.getState().waitForWriteCommand(first),
    ).toMatchObject({ state: "rejected" });
    await settled(seam);
    expect(reparentRequests(seam)).toMatchObject([
      { artifactId: "p2" },
      { artifactId: "k" },
    ]);

    const next = seam.handle.store.getState().submitWriteCommand({
      kind: "reparent-artifact",
      artifactId: "s",
      parentId: null,
    });
    if (next === "busy")
      throw new Error("the refused drop reserved the source");
    expect(await next).not.toBeNull();
    expect(seam.enqueued).toHaveLength(3);
  });

  it("uses the present pin before an independently refreshed level to admit a sidebar Move", async () => {
    const { seam } = await openTask();
    const { lane, session } = seam.records;
    const drop = dropOf("s", "b");
    holdPin(seam, "s");
    const subscription = lane.session;
    const deliver = subscription.deliver.bind(subscription);
    vi.spyOn(subscription, "deliver").mockImplementation((frame) => {
      if (frame.kind !== "pins") deliver(frame);
    });
    act(() => {
      lane.upsert([entryOf("s", { parentId: "p2", createdAt: 2 })]);
      seam.records.settle();
    });

    expect(
      confirmedLevelArtifact(session.store.getState(), "s")?.createdAt,
    ).toBe(2);
    expect(session.pinAnswerConfirmed("s")).toBe(true);
    expect(readArtifactPin(session, "s", "row")).toMatchObject({
      state: "live",
      row: { artifact: { createdAt: 1 } },
    });
    const drawn = readSidebarIndexRow({ tabId: TAB, session, artifactId: "s" });
    if (drawn === null)
      throw new Error("the sidebar no longer draws the source");
    expect(drawn.artifact.createdAt).toBe(1);

    commitSidebarReparentDrop(drop);
    await settled(seam);
    expect(reparentRequests(seam)).toMatchObject([
      { kind: "reparent-artifact", artifactId: "s", parentId: "b" },
    ]);
  });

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

  it("sends a move along the drawn path while only a stale negative answers its destination", async () => {
    const { seam } = await openTask();
    const { lane, session } = seam.records;
    holdPin(seam, "b");
    const subscription = lane.session;
    const deliver = subscription.deliver.bind(subscription);
    let delayPins = false;
    vi.spyOn(subscription, "deliver").mockImplementation((frame) => {
      if (frame.kind === "levelsChanged") return;
      if (frame.kind === "pins" && delayPins) return;
      deliver(frame);
    });
    act(() => {
      lane.remove([markerOf("b")]);
      seam.records.settle();
    });
    expect(session.pinAnswerConfirmed("b")).toBe(true);
    expect(readArtifactPin(session, "b", "row").state).toBe("deleted");

    act(() => {
      lane.setIndexConfirmed(false);
      seam.records.settle();
      delayPins = true;
      lane.upsert([folderOf("b", "p2")]);
      lane.setIndexConfirmed(true);
      seam.records.settle();
    });
    expect(session.store.getState().indexConfirmed).toBe(true);
    expect(session.pinAnswerConfirmed("b")).toBe(false);
    expect(readArtifactPin(session, "b", "row").state).toBe("deleted");

    commitSidebarReparentDrop(dropOf("s", "b"));

    await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
    expect(enqueuedChain(seam)).toEqual(["b", "p2", "p1", "p0"]);
    expect(reparentRequests(seam)).toEqual([
      expect.objectContaining({ artifactId: "s", parentId: "b" }),
    ]);
  });

  it("refuses a move when the destination pin confirms a different creation from the drawn one", async () => {
    const { seam } = await openTask();
    holdPin(seam, "b");
    const subscription = seam.records.lane.session;
    act(() => subscription.deliver(pinFrameAnswering(subscription, "b", 2)));
    expect(seam.records.session.pinAnswerConfirmed("b")).toBe(true);

    commitSidebarReparentDrop(dropOf("s", "b"));

    await settled(seam);
    expect(seam.enqueued).toEqual([]);
    expect(seam.requests).toEqual([]);
  });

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
    serve(next, HOST_A);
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
    serve(computer, HOST_B);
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

const BOX_A = { hostId: HOST_A, chatId: null, mentionRoots: [] };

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

  it("inserts the indexed row's @-menu chip into a box on either computer", async () => {
    await openTask();

    const expected = {
      contextType: "spec",
      path: `spec:${EPIC_ID}/s`,
      artifactId: "s",
      label: "s",
    };
    expect(mentionAttachmentFromDragSource(sourceOf("s"), BOX_A)).toMatchObject(
      expected,
    );
    expect(
      mentionAttachmentFromDragSource(sourceOf("s"), {
        hostId: HOST_B,
        chatId: null,
        mentionRoots: [],
      }),
    ).toMatchObject(expected);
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
});

const DRAG_ID = "drag-s";

function activeOf(data: Record<string, unknown>): Active {
  return {
    id: DRAG_ID,
    data: { current: data },
    rect: { current: { initial: null, translated: null } },
  };
}

/** The gesture's start: its payload is kept, and the drag bound, as the provider does. */
function beginDrag(nodeId: string, hostId: string): RowDrag {
  clearKeptSidebarNodeDragSource();
  const source = sourceOn(nodeId, hostId);
  keepSidebarNodeDragSource(DRAG_ID, source);
  bindSidebarDrag(source);
  return source;
}

/** What every consumer of the gesture reads, whatever the row stamps now. */
function held(restamped: RowDrag): RowDrag {
  const source = readActiveDragSource(activeOf({ ...restamped }));
  if (source?.kind !== SIDEBAR_NODE_DND_TYPE) throw new Error("no kept drag");
  return source;
}

function expectRefusedEverywhere(
  drag: RowDrag,
  canvas: { readonly tabId: string; readonly paneId: string },
): void {
  const tabs = headerTabCount();
  expect(resolveOverlayTileForSource(drag)).toBeNull();
  expect(dropOnCanvas(drag, canvas)).toBe(false);
  expect(openedIds(canvas.tabId)).toEqual(["anchor"]);
  expect(commitHeaderStripDrop(drag, 0)).toBeNull();
  expect(headerTabCount()).toBe(tabs);
  expect(mentionAttachmentFromDragSource(drag, BOX_A)).toBeNull();
}

function artifactOf(id: string): ArtifactProjection {
  return {
    id,
    kind: "spec",
    title: id,
    folderName: id,
    parentId: null,
    artifactRoomId: null,
    createdAt: 1,
    updatedAt: 1,
    status: null,
    createdManually: false,
  };
}

function nodeOf(id: string): TreeNode {
  return {
    id,
    parentId: null,
    title: id,
    type: "spec",
    status: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

/** A task served from its projection, holding `s` and `b` as root artifacts. */
async function projectedTask(): Promise<LaneSeam> {
  const seam = await openLaneSeam(entries());
  rigs.push(seam);
  seam.handle.store.setState((state) => {
    const mode = state.artifactRecordMode;
    if (mode === null) throw new Error("expected a served task");
    return {
      artifactRecordMode: { ...mode, pair: "state1" },
      artifacts: {
        byId: { s: artifactOf("s"), b: artifactOf("b") },
        allIds: ["s", "b"],
      },
      tree: {
        rootIds: ["s", "b"],
        childrenByParent: {},
        nodeById: { s: nodeOf("s"), b: nodeOf("b") },
      },
    };
  });
  handleHostIds.set(seam.handle, HOST_B);
  place.session = null;
  place.handle = seam.handle;
  place.tabHandle = seam.handle;
  return seam;
}

describe("a drag of a drawn row, bound when it began", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicSidebarExpansionStore.setState({
      userExpandedByScope: {},
      userCollapsedByScope: {},
      collapseResetOccasionByScope: {},
    });
  });

  it("keeps the payload it began with when the row is re-stamped for another computer, and refuses every drop on that computer", async () => {
    const canvas = openCanvas();
    const { seam: old } = await openTask();
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");
    const next = await openLaneSeam(entries());
    rigs.push(next);
    serve(next, HOST_B);
    sidebarOf(next).draw(WHOLE);

    const drag = held(sourceOn("s", HOST_B));

    expect(drag).toBe(source);
    expect(drag.hostId).toBe(HOST_A);
    expectRefusedEverywhere(drag, canvas);
    release(refs);
    await settled(next);
    expect(next.enqueued).toEqual([]);
    expect(next.requests).toEqual([]);
    expect(old.requests).toEqual([]);

    const fresh = beginDrag("s", HOST_B);
    expect(resolveOverlayTileForSource(held(fresh))).toMatchObject({
      id: "s",
      hostId: HOST_B,
    });
    const freshRefs = refsOf();
    updateSidebarReparentPreview(held(fresh), rowTarget("b"), freshRefs);
    expect(lit()).toBe("b");
    release(freshRefs);
    await vi.waitFor(() => expect(next.requests).toHaveLength(1));
  });

  it("refuses every drop once the task is served from its projection, whatever that projection holds", async () => {
    const canvas = openCanvas();
    await openTask();
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");
    const projected = await projectedTask();

    expectRefusedEverywhere(held(source), canvas);
    updateSidebarReparentPreview(held(source), rowTarget("b"), refsOf());
    release(refs);
    await settled(projected);
    expect(projected.enqueued).toEqual([]);
    expect(projected.requests).toEqual([]);
  });

  it("keeps deciding from the projected tree for a drag that began on the projection", async () => {
    const projected = await projectedTask();
    const source = beginDrag("s", HOST_B);
    const refs = refsOf();

    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);

    expect(lit()).toBe("b");
    release(refs);
    // The commit passed its re-check on the projected tree: it opens the new
    // parent for the person after submitting the move.
    const scope = `${view.current}::artifacts`;
    expect(
      useEpicSidebarExpansionStore.getState().userExpandedByScope[scope],
    ).toContain("b");
    await settled(projected);
  });

  it.each([
    ["created at another time", entryOf("s", { parentId: "p2", createdAt: 2 })],
    ["another kind", entryOf("s", { parentId: "p2", kind: "ticket" })],
  ])(
    "refuses every drop once the row is redrawn as an artifact %s",
    async (_change, replacement) => {
      const canvas = openCanvas();
      const { seam, sidebar } = await openTask();
      const source = beginDrag("s", HOST_A);
      const refs = refsOf();
      updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
      expect(lit()).toBe("b");

      act(() => seam.records.lane.upsert([replacement]));
      sidebar.draw(WHOLE);

      expectRefusedEverywhere(held(source), canvas);
      release(refs);
      await settled(seam);
      expect(seam.enqueued).toEqual([]);
      expect(seam.requests).toEqual([]);
    },
  );

  it("goes ahead when the row is redrawn with the same identity", async () => {
    const { seam, sidebar } = await openTask();
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");

    act(() =>
      seam.records.lane.upsert([
        entryOf("s", { parentId: "p2", title: "renamed" }),
      ]),
    );
    sidebar.draw(WHOLE);

    expect(resolveOverlayTileForSource(held(source))).toMatchObject({
      id: "s",
    });
    release(refs);
    await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
  });

  it.each([["at drag start"], ["at release"]])(
    "refuses when the registry serves another handle than the one the tab pairs with its session, %s",
    async (moment) => {
      const canvas = openCanvas();
      const { seam } = await openTask();
      const other = await openLaneSeam(entries());
      rigs.push(other);
      const refs = refsOf();
      let source: RowDrag;
      if (moment === "at drag start") {
        place.handle = other.handle;
        source = beginDrag("s", HOST_A);
        updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
        expect(lit()).toBeNull();
        expect(refs.lastReparent.current).toBeNull();
      } else {
        source = beginDrag("s", HOST_A);
        updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
        expect(lit()).toBe("b");
        place.handle = other.handle;
        release(refs);
      }

      expectRefusedEverywhere(held(source), canvas);
      await settled(seam);
      expect(seam.enqueued).toEqual([]);
      expect(seam.requests).toEqual([]);
      expect(other.requests).toEqual([]);
    },
  );

  it("refuses every drop once the same session is paired with another handle", async () => {
    const canvas = openCanvas();
    const { seam } = await openTask();
    const other = await openLaneSeam(entries());
    rigs.push(other);
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");

    place.handle = other.handle;
    place.tabHandle = other.handle;

    expectRefusedEverywhere(held(source), canvas);
    release(refs);
    await settled(seam);
    expect(seam.enqueued).toEqual([]);
    expect(other.enqueued).toEqual([]);
    expect(other.requests).toEqual([]);
  });
});

function GestureRow(props: { readonly data: RowDrag }): ReactNode {
  const { listeners, setNodeRef } = useDraggable({
    id: getSidebarNodeDragId(props.data.nodeId),
    data: props.data,
  });
  return (
    <button ref={setNodeRef} data-testid="gesture-row" {...listeners}>
      drag
    </button>
  );
}

function GestureTarget(): ReactNode {
  const data: EpicCanvasDropTargetData = {
    kind: "sidebar-reparent-row",
    epicId: EPIC_ID,
    viewTabId: view.current,
    nodeId: "b",
    panelId: "artifacts",
  };
  const { setNodeRef } = useDroppable({
    id: getSidebarReparentRowDropId("b"),
    data,
  });
  return <div ref={setNodeRef} data-testid="gesture-target" />;
}

const restamp = { current: (_source: RowDrag): void => undefined };

function GestureCanvasTarget(props: { readonly paneId: string }): ReactNode {
  const data: EpicCanvasDropTargetData = {
    kind: "artifact-tab-group-body",
    viewTabId: view.current,
    groupId: props.paneId,
    tabCount: 1,
  };
  const { setNodeRef } = useDroppable({
    id: getArtifactTabGroupBodyDropId(props.paneId),
    data,
  });
  return <div ref={setNodeRef} data-testid="gesture-canvas-target" />;
}

function GestureHarness(props: {
  readonly first: RowDrag;
  /** The pane a canvas target is drawn for, `null` for none. */
  readonly paneId: string | null;
}): ReactNode {
  const [source, setSource] = useState(props.first);
  useLayoutEffect(() => {
    restamp.current = setSource;
  }, []);
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <RootDndProvider>
        <GestureRow data={source} />
        <GestureTarget />
        {props.paneId === null ? null : (
          <GestureCanvasTarget paneId={props.paneId} />
        )}
      </RootDndProvider>
    </QueryClientProvider>
  );
}

function pointer(
  row: HTMLElement,
  type: "pointerDown" | "pointerMove" | "pointerUp",
  x: number,
): void {
  act(() => {
    fireEvent[type](row, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: x,
      clientY: 10,
    });
  });
}

describe("the real provider's gesture over a row whose payload is re-stamped", () => {
  it("holds the drag to the computer it began on, and moves nothing on the one that replaced it", async () => {
    const { seam: old } = await openTask();
    const next = await openLaneSeam(entries());
    rigs.push(next);
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <GestureHarness first={sourceOn("s", HOST_A)} paneId={null} />
        ),
      }).addChildren([]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    const row = await screen.findByTestId("gesture-row");
    const target = await screen.findByTestId("gesture-target");
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({
      x: 200,
      y: 0,
      left: 200,
      top: 0,
      right: 400,
      bottom: 50,
      width: 200,
      height: 50,
      toJSON: () => ({}),
    });

    pointer(row, "pointerDown", 10);
    pointer(row, "pointerMove", 30);
    pointer(row, "pointerMove", 300);
    expect(lit()).toBe("b");

    serve(next, HOST_B);
    sidebarOf(next).draw(WHOLE);
    act(() => restamp.current(sourceOn("s", HOST_B)));
    pointer(row, "pointerMove", 310);
    pointer(row, "pointerUp", 310);

    await settled(next);
    expect(next.enqueued).toEqual([]);
    expect(next.requests).toEqual([]);
    expect(old.requests).toEqual([]);
  });
});

/**
 * The pin frame the session last delivered for the artifact, answering it
 * created at `createdAt` instead, as a pin's answer arrives apart from the
 * level frames.
 */
function pinFrameAnswering(
  session: FakeEpicIndexLaneSession,
  artifactId: string,
  createdAt: number,
): EpicIndexSubscribeServerFrameV10 {
  for (let index = session.deliveredFrames.length - 1; index >= 0; index -= 1) {
    const frame = session.deliveredFrames[index];
    if (frame.kind !== "pins") continue;
    const entry = frame.answers.find(
      (candidate) => candidate.artifactId === artifactId,
    );
    if (entry === undefined || entry.answer.state !== "live") continue;
    const { answer } = entry;
    return {
      ...frame,
      answers: [
        {
          ...entry,
          answer: {
            ...answer,
            row: {
              ...answer.row,
              artifact: { ...answer.row.artifact, createdAt },
            },
          },
        },
      ],
    };
  }
  throw new Error("the pin was never answered");
}

/** A pin held by a reader of the row, as an open tab's. */
function holdPin(seam: LaneSeam, artifactId: string): void {
  seam.records.pin(artifactId);
}

describe("a drag whose row the session now answers as another artifact, though the sidebar still draws the one it began on", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it.each([
    [
      "another creation time",
      (seam: LaneSeam): void =>
        seam.records.lane.upsert([
          entryOf("s", { parentId: "p2", createdAt: 2 }),
        ]),
    ],
    [
      "another kind",
      (seam: LaneSeam): void =>
        seam.records.lane.upsert([
          entryOf("s", { parentId: "p2", kind: "ticket" }),
        ]),
    ],
    [
      "a deleted row",
      (seam: LaneSeam): void => seam.records.lane.remove([markerOf("s")]),
    ],
    [
      "an unknown id",
      (seam: LaneSeam): void => seam.records.lane.forget(["s"]),
    ],
  ])(
    "refuses every drop while a held pin answers %s, and enqueues and sends nothing",
    async (_answer, change) => {
      const canvas = openCanvas();
      const { seam } = await openTask();
      holdPin(seam, "s");
      const source = beginDrag("s", HOST_A);
      const refs = refsOf();
      updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
      expect(lit()).toBe("b");

      act(() => change(seam));
      act(() => seam.records.settle());

      expectRefusedEverywhere(held(source), canvas);
      release(refs);
      await settled(seam);
      expect(seam.enqueued).toEqual([]);
      expect(seam.requests).toEqual([]);
    },
  );

  it("refuses every drop when only the held pin answers another artifact, while the level still lists the one drawn", async () => {
    const canvas = openCanvas();
    const { seam } = await openTask();
    holdPin(seam, "s");
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");

    // The pin's answer alone arrives: no level frame comes with it.
    act(() =>
      seam.records.lane.session.deliver(
        pinFrameAnswering(seam.records.lane.session, "s", 2),
      ),
    );

    const session = seam.records.session;
    expect(
      listedArtifactsOf(session.store.getState(), "s").map(
        (artifact) => artifact.createdAt,
      ),
    ).toEqual([1]);
    const pinned = readArtifactPin(session, "s", "row");
    expect(pinned.state === "live" && pinned.row.artifact.createdAt).toBe(2);
    expectRefusedEverywhere(held(source), canvas);
    release(refs);
    await settled(seam);
    expect(seam.enqueued).toEqual([]);
    expect(seam.requests).toEqual([]);
  });

  it("goes ahead when the held pin answers the same artifact, renamed", async () => {
    const { seam } = await openTask();
    holdPin(seam, "s");
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");

    act(() =>
      seam.records.lane.upsert([
        entryOf("s", { parentId: "p2", title: "renamed" }),
      ]),
    );
    act(() => seam.records.settle());

    release(refs);
    await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
  });

  it("refuses every drop while a current range lists the id as another artifact, with no pin held", async () => {
    const canvas = openCanvas();
    const { seam } = await openTask();
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");

    act(() =>
      seam.records.lane.upsert([
        entryOf("s", { parentId: "p2", createdAt: 2 }),
      ]),
    );
    act(() => seam.records.settle());

    expectRefusedEverywhere(held(source), canvas);
    release(refs);
    await settled(seam);
    expect(seam.enqueued).toEqual([]);
    expect(seam.requests).toEqual([]);
  });
});

function folderTarget(folderKey: string): SidebarReparentTarget {
  return {
    kind: "sidebar-reparent-folder",
    epicId: EPIC_ID,
    viewTabId: view.current,
    folderKey,
    panelId: "artifacts",
  };
}

function isOpen(key: string): boolean {
  const scope = `${view.current}::artifacts`;
  const { userExpandedByScope } = useEpicSidebarExpansionStore.getState();
  return (
    Object.hasOwn(userExpandedByScope, scope) &&
    userExpandedByScope[scope].has(key)
  );
}

/** The task is replaced by a second computer's, whose sidebar the tab now draws. */
async function replaceTask(): Promise<LaneSeam> {
  const next = await openLaneSeam(entries());
  rigs.push(next);
  serve(next, HOST_B);
  sidebarOf(next).draw(WHOLE);
  return next;
}

describe("the hover effects of an artifact drag that no longer holds", () => {
  beforeEach(() => {
    useEpicSidebarExpansionStore.setState({
      userExpandedByScope: {},
      userCollapsedByScope: {},
      collapseResetOccasionByScope: {},
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("arms no spring-load over a folder once the bound session is replaced, and opens nothing after the delay", async () => {
    await openTask();
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    await replaceTask();
    vi.useFakeTimers();

    updateSidebarReparentPreview(held(source), folderTarget("p0"), refs);

    expect(refs.springLoad.current).toBeNull();
    vi.advanceTimersByTime(SPRING_MS);
    expect(isOpen("p0")).toBe(false);
  });

  it.each([
    [
      "the session is replaced",
      (_seam: LaneSeam, next: LaneSeam): void => {
        serve(next, HOST_B);
        sidebarOf(next).draw(WHOLE);
      },
      false,
    ],
    [
      "the row's identity changes",
      (seam: LaneSeam): void => {
        act(() =>
          seam.records.lane.upsert([
            entryOf("s", { parentId: "p2", createdAt: 2 }),
          ]),
        );
        act(() => seam.records.settle());
      },
      false,
    ],
    ["nothing changes", (): void => undefined, true],
  ])(
    "opens a hovered row after the delay, or not, when %s before the timer fires",
    async (_change, change, opens) => {
      const { seam } = await openTask();
      const next = await openLaneSeam(entries());
      rigs.push(next);
      const source = beginDrag("s", HOST_A);
      const refs = refsOf();
      vi.useFakeTimers();

      updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
      expect(refs.springLoad.current?.nodeId).toBe("b");
      change(seam, next);
      vi.advanceTimersByTime(SPRING_MS);

      expect(isOpen("b")).toBe(opens);
    },
  );

  it("keeps a chat row's spring-load over a folder", () => {
    vi.useFakeTimers();
    const refs = refsOf();
    const chatRow: RowDrag = { ...sourceOf("chat-1"), chatRow: true };

    updateSidebarReparentPreview(chatRow, folderTarget("p0"), refs);
    expect(refs.springLoad.current?.nodeId).toBe("p0");
    vi.advanceTimersByTime(SPRING_MS);
    expect(isOpen("p0")).toBe(true);
  });

  it("offers the canvas no drop of a stale artifact drag, as it did while the drag held", async () => {
    const canvas = openCanvas();
    await openTask();
    const next = await openLaneSeam(entries());
    rigs.push(next);
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <GestureHarness
            first={sourceOn("s", HOST_A)}
            paneId={canvas.paneId}
          />
        ),
      }).addChildren([]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    const row = await screen.findByTestId("gesture-row");
    const body = await screen.findByTestId("gesture-canvas-target");
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue({
      x: 200,
      y: 0,
      left: 200,
      top: 0,
      right: 400,
      bottom: 50,
      width: 200,
      height: 50,
      toJSON: () => ({}),
    });

    pointer(row, "pointerDown", 10);
    pointer(row, "pointerMove", 30);
    pointer(row, "pointerMove", 300);
    expect(useEpicDndStore.getState().dropPreview).not.toBeNull();

    serve(next, HOST_B);
    sidebarOf(next).draw(WHOLE);
    pointer(row, "pointerMove", 310);

    expect(useEpicDndStore.getState().dropPreview).toBeNull();
    expect(useEpicDndStore.getState().headerStripDropIndex).toBeNull();
  });
});

describe("a drop needs positive evidence of the source, and the source pin is held across admission", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("refuses every drop when the pin has no answer and no current range lists the row, though the sidebar still draws it", async () => {
    const canvas = openCanvas();
    const { seam } = await openTask();
    holdPin(seam, "s");
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");

    act(() => {
      seam.records.lane.session.drop();
      seam.records.settle();
    });

    const session = seam.records.session;
    expect(listedArtifactsOf(session.store.getState(), "s")).toEqual([]);
    expect(readArtifactPin(session, "s", "row").state).not.toBe("live");
    expectRefusedEverywhere(held(source), canvas);
    release(refs);
    await settled(seam);
    expect(seam.enqueued).toEqual([]);
    expect(seam.requests).toEqual([]);
  });

  it("takes a listed row alone as evidence, with the pin still unanswered", async () => {
    const { seam } = await openTask();
    holdPin(seam, "s");
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");

    act(() => seam.records.reopenHoldingPins(entries()));

    const session = seam.records.session;
    expect(listedArtifactsOf(session.store.getState(), "s")).toHaveLength(1);
    expect(readArtifactPin(session, "s", "row").state).not.toBe("live");
    release(refs);
    await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
  });

  it("admits the move on the identity the drop was judged on, though a listener releases the only other hold on the pin during the reservation", async () => {
    const { seam } = await openTask();
    const otherHold = seam.records.session.acquirePin("s", "row");
    act(() => seam.records.settle());
    // No current range lists the target's path below either, so its links
    // are proven by their own pins.
    for (const id of ["b", "p2", "p1", "p0"]) holdPin(seam, id);
    const source = beginDrag("s", HOST_A);
    const refs = refsOf();
    updateSidebarReparentPreview(held(source), rowTarget("b"), refs);
    expect(lit()).toBe("b");
    // No current range lists the row now, so only the live pin names it.
    seam.records.lane.mode = "queued";
    act(() =>
      seam.records.lane.upsert([
        entryOf("s", { parentId: "p2", title: "renamed" }),
      ]),
    );
    const session = seam.records.session;
    expect(listedArtifactsOf(session.store.getState(), "s")).toEqual([]);
    expect(readArtifactPin(session, "s", "row").state).toBe("live");
    const released = { once: false };
    const stop = seam.handle.store.subscribe(() => {
      if (released.once) return;
      released.once = true;
      otherHold();
      // The session sends the release on its next flush: run it here, as a
      // flush falling inside the reservation would.
      seam.records.settle();
    });

    release(refs);
    stop();

    await vi.waitFor(() => expect(seam.enqueued).toHaveLength(1));
    expect(released.once).toBe(true);
    expect(enqueuedIdentity(seam)).toEqual(
      identityOf(entryOf("s", { parentId: "p2" }).artifact),
    );
  });
});

async function mountGesture(
  first: RowDrag,
  paneId: string | null,
): Promise<{ readonly row: HTMLElement; readonly over: HTMLElement }> {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <GestureHarness first={first} paneId={paneId} />,
    }).addChildren([]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  const row = await screen.findByTestId("gesture-row");
  const over = await screen.findByTestId(
    paneId === null ? "gesture-target" : "gesture-canvas-target",
  );
  vi.spyOn(over, "getBoundingClientRect").mockReturnValue({
    x: 200,
    y: 0,
    left: 200,
    top: 0,
    right: 400,
    bottom: 50,
    width: 200,
    height: 50,
    toJSON: () => ({}),
  });
  return { row, over };
}

function dragOver(row: HTMLElement): void {
  pointer(row, "pointerDown", 10);
  pointer(row, "pointerMove", 30);
  pointer(row, "pointerMove", 300);
}

/** The held pin answers the replacement alone, with the pointer at rest. */
function pinAnswersReplacement(seam: LaneSeam): void {
  act(() =>
    seam.records.lane.session.deliver(
      pinFrameAnswering(seam.records.lane.session, "s", 2),
    ),
  );
}

describe("a stationary drag that stops holding withdraws its hover at once", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicSidebarExpansionStore.setState({
      userExpandedByScope: {},
      userCollapsedByScope: {},
      collapseResetOccasionByScope: {},
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears the canvas preview and the header index, marks the drag stale, and refuses the release", async () => {
    const canvas = openCanvas();
    const { seam } = await openTask();
    holdPin(seam, "s");
    const { row } = await mountGesture(sourceOn("s", HOST_A), canvas.paneId);
    dragOver(row);
    expect(useEpicDndStore.getState().dropPreview).not.toBeNull();
    act(() => useEpicDndStore.getState().headerStripDropIndexChanged(1));
    expect(useEpicDndStore.getState().headerStripDropIndex).toBe(1);
    expect(useEpicDndStore.getState().activeSourceStale).toBe(false);

    pinAnswersReplacement(seam);

    expect(useEpicDndStore.getState().dropPreview).toBeNull();
    expect(useEpicDndStore.getState().headerStripDropIndex).toBeNull();
    expect(useEpicDndStore.getState().activeSourceStale).toBe(true);
    pointer(row, "pointerUp", 300);
    expect(openedIds(canvas.tabId)).toEqual(["anchor"]);
  });

  it("clears a lit reparent highlight and a pending spring-load", async () => {
    const { seam } = await openTask();
    holdPin(seam, "s");
    const { row } = await mountGesture(sourceOn("s", HOST_A), null);
    vi.useFakeTimers();
    dragOver(row);
    expect(lit()).toBe("b");

    pinAnswersReplacement(seam);
    vi.advanceTimersByTime(SPRING_MS);

    expect(lit()).toBeNull();
    expect(isOpen("b")).toBe(false);
    pointer(row, "pointerUp", 300);
    expect(seam.enqueued).toEqual([]);
  });

  it("marks the drag holding again when the pin answers the artifact it began on", async () => {
    const canvas = openCanvas();
    const { seam } = await openTask();
    holdPin(seam, "s");
    const { row } = await mountGesture(sourceOn("s", HOST_A), canvas.paneId);
    dragOver(row);
    pinAnswersReplacement(seam);
    expect(useEpicDndStore.getState().activeSourceStale).toBe(true);

    act(() =>
      seam.records.lane.session.deliver(
        pinFrameAnswering(seam.records.lane.session, "s", 1),
      ),
    );

    expect(useEpicDndStore.getState().activeSourceStale).toBe(false);
  });

  it("marks the drag stale when the tab's sidebar registers again without its row", async () => {
    const { seam, sidebar } = await openTask();
    const { row } = await mountGesture(sourceOn("s", HOST_A), null);
    dragOver(row);
    expect(useEpicDndStore.getState().activeSourceStale).toBe(false);

    act(() => sidebar.drawWithout(new Set(["s"])));

    expect(useEpicDndStore.getState().activeSourceStale).toBe(true);
    expect(lit()).toBeNull();
    pointer(row, "pointerUp", 300);
    expect(seam.enqueued).toEqual([]);
  });

  it("starts no watch for a chat row", async () => {
    const { seam } = await openTask();
    holdPin(seam, "s");
    const chatRow: RowDrag = { ...sourceOn("s", HOST_A), chatRow: true };
    const { row } = await mountGesture(chatRow, null);
    dragOver(row);

    pinAnswersReplacement(seam);

    expect(useEpicDndStore.getState().activeSourceStale).toBe(false);
    pointer(row, "pointerUp", 300);
  });
});

describe("the sidebar a tab publishes, owned by the sidebar that published it", () => {
  it("is withdrawn only by its latest publisher: an older sidebar's withdraw leaves the newer one's rows", async () => {
    const { seam, sidebar: older } = await openTask();
    const newer = sidebarOf(seam);
    newer.draw(WHOLE);
    const read = () =>
      readSidebarIndexRow({
        session: seam.records.session,
        tabId: view.current,
        artifactId: "s",
      });
    expect(read()).not.toBeNull();

    older.withdraw();
    expect(read()).not.toBeNull();

    newer.withdraw();
    expect(read()).toBeNull();
  });
});
