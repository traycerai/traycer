/**
 * A task this window just sent keeps its opening mark while its handoff is
 * unconsumed, as when the first chat's tile was closed before the message
 * went. Once the task's records are in, its canvas is drawn from them alone:
 * the task's own empty canvas, not nothing and not a skeleton held by the
 * mark. Real controller, registry and session; only the lane edge is
 * controlled.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useStore } from "zustand";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  serveTestLaneEpicTask,
  installTestEpicSessionEnvironment,
  installTestLaneEpicSessions,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { LaneSessionDriver } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { SnapshotLoadingContext } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

// The canvas's modules extend dnd-kit's sensors when they load, so the
// module keeps its real exports and only the hooks are replaced.
vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  useDroppable: () => ({ setNodeRef: () => undefined }),
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));

vi.mock("@/lib/commands/registry", () => ({
  getOpenerItems: () => [],
}));

vi.mock("@/lib/commands/sources/open/deleted-artifacts-leaf", () => ({
  deletedArtifactsOpenerItem: () => null,
}));

vi.mock("@/components/command-palette/command-palette-context", () => ({
  useCommandPaletteRouter: () => ({
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  }),
}));

vi.mock("@/components/sandboxes/rested-task-message-line", () => ({
  RestedTaskMessageLine: () => null,
}));

import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";

const EPIC_ID = "epic-new-task-canvas";
const TAB_ID = "tab-new-task-canvas";
const USER_ID = "user-new-task-canvas";
const queryClient = new QueryClient();

/** The canvas over the session's own snapshot flag, as the epic surface provides it. */
function SessionCanvas(props: {
  readonly handle: OpenEpicStoreHandle;
}): ReactNode {
  const snapshotLoaded = useStore(
    props.handle.store,
    (state) => state.snapshotLoaded,
  );
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={props.handle}>
        <SnapshotLoadingContext
          value={{ snapshotLoaded, snapshotFetchError: null }}
        >
          <TileCanvas epicId={EPIC_ID} tabId={TAB_ID} />
        </SnapshotLoadingContext>
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

describe("the canvas of a just-sent task whose first chat has no tile", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useInitialChatHandoffStore.getState().resetForTests();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useInitialChatHandoffStore.getState().resetForTests();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
  });

  it("draws the task's empty canvas once its snapshot is in, and nothing before", async () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: USER_ID,
        userName: "Canvas User",
        email: "canvas@example.invalid",
      },
      { userId: USER_ID, username: "Canvas User" },
      [],
    );
    expect(
      registerInitialChatHandoff({
        hostId: "host-a",
        userId: USER_ID,
        epicId: EPIC_ID,
        chatId: "chat-new-task-canvas",
        content: { type: "doc", content: [] },
        settings: PICKED_SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: true,
        messageId: "message-new-task-canvas",
        clientActionId: "action-new-task-canvas",
        createdAt: 1,
      }),
    ).toBe(true);
    mountTestSelectionAuthority({
      hosts: [
        { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
      ],
      readyComputers: ["host-a"],
      pool: "disabled",
    });
    const sessions: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(sessions);
    openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task");
    getEpicSessionController().attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() =>
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull(),
    );
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected the session");
    expect(handle.store.getState().snapshotLoaded).toBe(false);

    const view = render(<SessionCanvas handle={handle} />);
    expect(view.container.textContent).toBe("");
    expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
    expect(screen.queryByTestId("pane-opener")).toBeNull();

    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => {
      serveTestLaneEpicTask(sessions[0]);
    });

    await waitFor(() =>
      expect(screen.getByTestId("pane-opener")).not.toBeNull(),
    );
    expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
  });
});
