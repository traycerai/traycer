/** "Reopen closed tab" on a task tab holding an artifact tile, while the task's index is held. */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { queryClient } from "@/lib/query-client";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const router: KeybindingRouter = {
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
};

function specTile(id: string): EpicNodeRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "spec",
    name: id,
    hostId: "host-test",
  };
}

/**
 * Puts every open task tab in the strip, `activeTabId` showing: a tab the strip
 * does not list is closed with its neighbour, and takes the session with it.
 */
function seedStrip(activeTabId: string): void {
  const refs = useEpicCanvasStore
    .getState()
    .openTabOrder.map((id) => ({ kind: "epic", id }) as const);
  useTabsStore.setState({
    version: 2,
    items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
    activeItemId: tabItemId({ kind: "epic", id: activeTabId }),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
}

/**
 * Opens a second tab of the task holding `tiles`, beside one that stays open,
 * then closes it the way the strip does.
 */
function closeSecondTabHolding(tiles: ReadonlyArray<EpicNodeRef>): string {
  useEpicCanvasStore.getState().openEpicTab(TASK_EPIC_ID, "Task");
  const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_EPIC_ID, "Task");
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [tabId]: {
        root: pane(
          "pane-1",
          tiles.map((tile) => tile.instanceId),
        ),
        activePaneId: "pane-1",
        tilesByInstanceId: Object.fromEntries(
          tiles.map((tile) => [tile.instanceId, tile]),
        ),
        sizesByGroupId: {},
      },
    },
  }));
  seedStrip(tabId);
  expect(
    tabCommandCoordinator.closeRefAfterConfirmed({ kind: "epic", id: tabId }),
  ).toBe(true);
  return tabId;
}

function restoredTiles(tabId: string): string[] {
  return Object.keys(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  );
}

/** The task's session, live as it is while another of its tabs is open. */
async function openedTask() {
  render(<InIndexLaneTask>{null}</InIndexLaneTask>);
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).not.toBeNull(),
  );
  await waitFor(() =>
    expect(
      getOpenEpicRegistry().peek(TASK_EPIC_ID)?.store.getState().snapshotLoaded,
    ).toBe(true),
  );
}

beforeEach(() => {
  resetIndexLaneTask();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
  queryClient.clear();
});

describe("reopening a closed task tab through the index lane", () => {
  it("keeps the artifact tile while the index is held", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    await openedTask();
    const tabId = closeSecondTabHolding([specTile("doc")]);
    onTheLane(() => lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).toBeNull();
    // The sibling tab keeps the session: the task is loaded, with no artifact rows.
    expect(
      getOpenEpicRegistry().peek(TASK_EPIC_ID)?.store.getState().snapshotLoaded,
    ).toBe(true);

    await act(() => reopenClosedTab(router));

    expect(useEpicCanvasStore.getState().openTabOrder).toContain(tabId);
    expect(restoredTiles(tabId)).toEqual(["inst-doc"]);
  });

  it("leaves out an artifact whose pin says deleted while the index stands", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    lane.remove([markerOf("gone")]);
    await openedTask();
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");
    const release = session.acquirePin("gone", "row");
    await waitFor(() => expect(session.pinAnswerConfirmed("gone")).toBe(true));
    const tabId = closeSecondTabHolding([specTile("doc"), specTile("gone")]);
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).toBe(session);
    expect(readArtifactPin(session, "gone", "row").state).toBe("deleted");
    expect(getOpenEpicRegistry().peek(TASK_EPIC_ID)).not.toBeNull();

    await act(() => reopenClosedTab(router));

    expect(restoredTiles(tabId)).toEqual(["inst-doc"]);
    release();
  });
});
