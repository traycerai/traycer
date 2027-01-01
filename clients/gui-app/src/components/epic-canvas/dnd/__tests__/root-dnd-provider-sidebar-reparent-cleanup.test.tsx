/**
 * `handleDragEnd` (`root-dnd-provider.tsx`) wraps `commitSidebarReparentDrop`
 * in try/catch/finally so a throw out of the commit still runs the end-of-drag
 * cleanup, `dragEnded()` included. This file forces that throw and proves the
 * drag still ends. The subject is the provider's cleanup structure.
 *
 * Drives the REAL `RootDndProvider` with a real dnd-kit pointer gesture
 * (mirrors `root-dnd-provider-t9-round4.test.tsx`) - a `sidebar-node` drag
 * released over a `sidebar-reparent-row` target - against a real open-epic
 * store registered in the real session registry, so the collision/preview
 * layer's `canReparentProjected` pre-flight (which reads the live store) is
 * exercised unstubbed.
 */
import { publishMountedSidebarTask } from "./mount-projected-sidebar-task";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import {
  SIDEBAR_NODE_DND_TYPE,
  getSidebarNodeDragId,
  getSidebarReparentRowDropId,
  type EpicCanvasDropTargetData,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const commitSeam = vi.hoisted(() => ({
  commitSidebarReparentDrop: vi.fn(() => {
    throw new Error("commit boom - forces the provider's own catch/finally");
  }),
}));

vi.mock(
  "@/components/epic-canvas/dnd/root-dnd-commits",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/dnd/root-dnd-commits")
      >();
    return {
      ...actual,
      commitSidebarReparentDrop: commitSeam.commitSidebarReparentDrop,
    };
  },
);

const PARENT_ID = "artifact-parent";
const CHILD_ID = "artifact-child";

function newSession(): OpenedStoreForTest {
  const driver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: "epic-1",
        title: "Epic test",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: driver.factories,
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  driver.serve(
    laneTask({
      title: "Epic test",
      artifactRecords: [
        laneArtifactRecord({
          id: CHILD_ID,
          kind: "spec",
          title: "Child",
          parentId: null,
          revision: 1,
        }),
        laneArtifactRecord({
          id: PARENT_ID,
          kind: "spec",
          title: "Parent",
          parentId: null,
          revision: 1,
        }),
      ],
    }),
  );
  return handle;
}

const queryClient = new QueryClient();

function rect(left: number, top: number, right: number, bottom: number) {
  return {
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  };
}

function SidebarNodeDragSource(props: {
  readonly data: EpicCanvasSidebarNodeDragData;
}): ReactNode {
  const { listeners, setNodeRef } = useDraggable({
    id: getSidebarNodeDragId(props.data.nodeId),
    data: props.data,
  });
  return (
    <button ref={setNodeRef} data-testid="sidebar-drag-source" {...listeners}>
      drag
    </button>
  );
}

function SidebarReparentRowDropTarget(props: {
  readonly nodeId: string;
}): ReactNode {
  const data: EpicCanvasDropTargetData = {
    kind: "sidebar-reparent-row",
    epicId: "epic-1",
    viewTabId: "tab-1",
    nodeId: props.nodeId,
    panelId: "artifacts",
  };
  const { setNodeRef } = useDroppable({
    id: getSidebarReparentRowDropId(props.nodeId),
    data,
  });
  return <div ref={setNodeRef} data-testid="sidebar-reparent-row-target" />;
}

function Harness(props: {
  readonly source: EpicCanvasSidebarNodeDragData;
  readonly targetNodeId: string;
}): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RootDndProvider>
        <SidebarNodeDragSource data={props.source} />
        <SidebarReparentRowDropTarget nodeId={props.targetNodeId} />
      </RootDndProvider>
    </QueryClientProvider>
  );
}

function buildRouter(harness: () => ReactNode) {
  const rootRoute = createRootRoute({ component: harness });
  const routeTree = rootRoute.addChildren([]);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

describe("RootDndProvider ends the drag even when commitSidebarReparentDrop throws", () => {
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    useEpicDndStore.setState(useEpicDndStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
  });

  beforeEach(() => {
    commitSeam.commitSidebarReparentDrop.mockClear();
  });

  it("resets the drag store's reparent preview and drops the pending reparent ref through the finally, even though the commit throws", async () => {
    const handle = newSession();
    const child = CHILD_ID;
    const parent = PARENT_ID;
    __getOpenEpicRegistryForTests().acquireMounted("epic-1", () => handle);
    publishMountedSidebarTask("epic-1", "tab-1");

    const source: EpicCanvasSidebarNodeDragData = {
      kind: SIDEBAR_NODE_DND_TYPE,
      epicId: "epic-1",
      viewTabId: "tab-1",
      hostId: "host-1",
      nodeId: child,
      ownerUserId: null,
      mentionOnly: false,
      chatRow: false,
      rowKind: null,
      title: null,
    };

    const router = buildRouter(() => (
      <Harness source={source} targetNodeId={parent} />
    ));
    render(<RouterProvider router={router} />);
    const dragSource = await screen.findByTestId("sidebar-drag-source");
    const dropTarget = await screen.findByTestId("sidebar-reparent-row-target");
    vi.spyOn(dropTarget, "getBoundingClientRect").mockReturnValue(
      rect(200, 0, 400, 50),
    );

    act(() => {
      fireEvent.pointerDown(dragSource, {
        pointerId: 1,
        isPrimary: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      });
    });
    act(() => {
      fireEvent.pointerMove(dragSource, {
        isPrimary: true,
        pointerId: 1,
        clientX: 30,
        clientY: 10,
      });
    });
    act(() => {
      fireEvent.pointerMove(dragSource, {
        isPrimary: true,
        pointerId: 1,
        clientX: 300,
        clientY: 10,
      });
    });

    // The reparent pre-flight (real store, real `canReparentProjected`) passed
    // and lit the row highlight - proof the gesture reached a valid reparent
    // target before the drop.
    expect(useEpicDndStore.getState().reparentTargetNodeId).toBe(parent);

    act(() => {
      fireEvent.pointerUp(dragSource, {
        isPrimary: true,
        pointerId: 1,
        clientX: 300,
        clientY: 10,
      });
    });

    expect(commitSeam.commitSidebarReparentDrop).toHaveBeenCalledTimes(1);
    // The stale highlight is exactly what a skipped `dragEnded()` would leave
    // behind - a dead sidebar reparent preview until the tree remounts.
    expect(useEpicDndStore.getState().reparentTargetNodeId).toBeNull();
    expect(useEpicDndStore.getState().reparentTargetViewTabId).toBeNull();
    expect(useEpicDndStore.getState().activeSource).toBeNull();
  });
});
