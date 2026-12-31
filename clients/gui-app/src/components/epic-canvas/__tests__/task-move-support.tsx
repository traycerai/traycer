import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { epicPathname } from "@/lib/routes";
import { create } from "zustand";
import { useTabsStore } from "@/stores/tabs/store";
import { createContext, useState, use, type ReactNode } from "react";
import { act, screen } from "@testing-library/react";
import { expect, vi, onTestFinished } from "vitest";
import {
  installHostDirectory,
  CHAT_TILE_TAB_ID,
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
  harness,
} from "./chat-tile-test-support";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { EpicShell } from "../epic-shell";
import {
  SnapshotLoadingProvider,
  SnapshotGate,
} from "../snapshots/snapshot-loading-context";
import {
  useEpicSnapshotFetchError,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";

import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
const Pane = createContext<ReactNode>(null);

// Supply the live chat in place of split layout and geometry measurement.
vi.mock("../canvas/tile-canvas", () => ({
  TileCanvas: () => {
    const [closed, setClosed] = useState(false);
    const pane = use(Pane);
    return (
      <SnapshotGate skeleton="Loading pane">
        <button onClick={() => setClosed(true)}>Close chat</button>
        {closed ? null : pane}
      </SnapshotGate>
    );
  },
}));

const taskPath = epicPathname({ epicId: EPIC_ID, tabId: CHAT_TILE_TAB_ID });
export const useCoordinatorEpoch = create(() => ({ epoch: 0 }));

export function expectTaskTab() {
  expect(useEpicCanvasStore.getState().openTabOrder).toContain(
    CHAT_TILE_TAB_ID,
  );
  expect(useEpicCanvasStore.getState().tabsById[CHAT_TILE_TAB_ID]?.epicId).toBe(
    EPIC_ID,
  );
  expect(screen.getByTestId("task-route").dataset.path).toBe(taskPath);
}

vi.mock("./test-epic-session", async (original) => {
  const { TestEpicSessionWrapper } =
    await original<typeof import("./test-epic-session")>();

  function SidePanel() {
    const snapshotLoaded = useEpicSnapshotLoaded();
    const snapshotFetchError = useEpicSnapshotFetchError();
    return (
      <aside data-testid="side">
        <SnapshotLoadingProvider value={{ snapshotLoaded, snapshotFetchError }}>
          <SnapshotGate skeleton="Loading panel">Files</SnapshotGate>
        </SnapshotLoadingProvider>
      </aside>
    );
  }

  function TaskRoute() {
    const epoch = useCoordinatorEpoch((state) => state.epoch);
    const path = useRouterState({ select: (state) => state.location.pathname });
    return (
      <>
        <output data-testid="task-route" data-path={path} />
        <EpicAccessCoordinator key={epoch} />
      </>
    );
  }

  function TaskRouter() {
    const [router] = useState(() => {
      const root = createRootRoute({ component: TaskRoute });
      const landing = createRoute({ getParentRoute: () => root, path: "/" });
      const task = createRoute({
        getParentRoute: () => root,
        path: "/epics/$epicId/$tabId",
      });
      return createRouter({
        routeTree: root.addChildren([landing, task]),
        history: createMemoryHistory({ initialEntries: [taskPath] }),
      });
    });
    return <RouterProvider router={router} />;
  }

  return {
    TestEpicSessionWrapper: (props: {
      epicId: string;
      children: ReactNode;
    }) => (
      <>
        <TaskRouter />
        <TestEpicSessionWrapper epicId={props.epicId}>
          <Pane value={props.children}>
            <EpicShell epicId={EPIC_ID} tabId={CHAT_TILE_TAB_ID} />
          </Pane>
          <SidePanel />
        </TestEpicSessionWrapper>
      </>
    ),
  };
});

const refusal = "You no longer have access to this task.";
export function rejectStatus(code: "UNAUTHORIZED" | "FORBIDDEN") {
  harness
    .lanes()
    .statusCallbacks()
    .onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code,
          retryable: false,
          reason:
            "Failed to serve epic status for epic=private-id: Task context is unavailable or not authorized",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
}
export async function waitForStatusRequest(finish: () => void) {
  const serve = vi
    .spyOn(harness.lanes(), "serve")
    .mockImplementationOnce(() => undefined);
  finish();
  await advanceLegendListTime(1);
  expect(serve).toHaveBeenCalledTimes(1);
  serve.mockRestore();
}

export function expectRefusal() {
  expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
  expect(screen.queryByTestId("tile-canvas-loading")).toBeNull();
  expect(screen.getByText(refusal).closest('[role="status"]')).toBeTruthy();
  expect(screen.getByTestId("epic-shell").textContent.trim()).toBe(refusal);
  expect(screen.getByTestId("side").textContent).toBe("");
  expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
}

export function publishPersonalHost() {
  installHostDirectory([
    { ...remoteEntry(HOST_ID, null), owner: { kind: "user", id: "owner-1" } },
  ]);
}
export function openTaskTab() {
  const ref = { kind: "epic", id: CHAT_TILE_TAB_ID } as const;
  const id = "tab:epic:" + CHAT_TILE_TAB_ID;
  useTabsStore.setState({
    items: [{ kind: "tab", id, ref }],
    stripOrder: [ref],
    activeItemId: id,
  });
  onTestFinished(() => {
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });
  act(() => {
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(CHAT_TILE_TAB_ID, EPIC_ID, "Task");
    canvas.openTileInTab(CHAT_TILE_TAB_ID, CHAT_ARTIFACT);
  });
  onTestFinished(() => {
    useEpicCanvasStore.getState().discardTabState(CHAT_TILE_TAB_ID);
  });
}
