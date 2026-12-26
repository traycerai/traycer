/** Going back to a closed artifact tab while the task's index is held. */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import { goBack } from "@/lib/commands/actions/history-navigation";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { queryClient } from "@/lib/query-client";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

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

const WINDOW_ID = "history-nav-held-index-window";

function specTile(id: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "spec",
    name: id,
    hostId: "host-test",
  };
}

const CLOSED = specTile("doc");
const KEPT = specTile("other");

interface ClosedTab {
  readonly tabId: string;
  /** The saved tab the close left behind, or `undefined` once dropped. */
  saved(): EpicCanvasTileRef | undefined;
  /** The canvas's tile for the closed instance, or `undefined` while closed. */
  openTile(): EpicCanvasTileRef | undefined;
  back(): void;
}

/** Opens two artifacts, closes one, and leaves it one history step back. */
function closeOneArtifactTab(): ClosedTab {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(TASK_EPIC_ID, "Task");
  store.openTileInTab(tabId, CLOSED);
  store.openTileInTab(tabId, KEPT);
  const paneId =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId ?? null;
  if (paneId === null) throw new Error("no active pane");
  store.closeCanvasTab(tabId, paneId, CLOSED.instanceId);
  window.localStorage.setItem(
    `traycer-gui-app:last-route:${WINDOW_ID}`,
    JSON.stringify({
      entries: [
        `/epics/${TASK_EPIC_ID}/${tabId}?focusPaneId=${paneId}&focusTileInstanceId=${CLOSED.instanceId}`,
        `/epics/${TASK_EPIC_ID}/${tabId}`,
      ],
      index: 1,
    }),
  );
  const history = createPersistentMemoryHistory(null, WINDOW_ID);
  // The step stays put, so the same back can be taken again.
  vi.spyOn(history, "go").mockImplementation(() => {});
  return {
    tabId,
    saved: () =>
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        CLOSED.instanceId
      ]?.node,
    openTile: () =>
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        CLOSED.instanceId
      ],
    back: () => act(() => goBack({ history })),
  };
}

async function openedTask(): Promise<FakeEpicIndexLane> {
  const lane = indexLaneWith([entryOf("doc", {}), entryOf("other", {})]);
  render(<InIndexLaneTask>{null}</InIndexLaneTask>);
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).not.toBeNull(),
  );
  // The task's projection is loaded, and has no artifact rows.
  await waitFor(() =>
    expect(
      getOpenEpicRegistry().peek(TASK_EPIC_ID)?.store.getState().snapshotLoaded,
    ).toBe(true),
  );
  return lane;
}

async function hold(lane: FakeEpicIndexLane): Promise<void> {
  onTheLane(() => lane.setIndexConfirmed(false));
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).toBeNull(),
  );
  expect(
    getEpicSessionController().readArtifactIndexDisplaySession(TASK_EPIC_ID),
  ).not.toBeNull();
}

async function standAgain(lane: FakeEpicIndexLane): Promise<void> {
  onTheLane(() => lane.setIndexConfirmed(true));
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).not.toBeNull(),
  );
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
  queryClient.clear();
  vi.restoreAllMocks();
});

describe("going back to a closed artifact tab", () => {
  it("reopens a preserved tab when the only deletion answer predates the current confirmation", async () => {
    const lane = await openedTask();
    const tab = closeOneArtifactTab();
    const controller = getEpicSessionController();
    const session = controller.readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("the index has not opened");
    const release = session.acquirePin(CLOSED.id, "row");
    try {
      await waitFor(() =>
        expect(readArtifactPin(session, CLOSED.id, "row").state).toBe("live"),
      );
      onTheLane(() => lane.remove([markerOf(CLOSED.id)]));
      await waitFor(() => {
        expect(readArtifactPin(session, CLOSED.id, "row").state).toBe(
          "deleted",
        );
        expect(session.pinAnswerConfirmed(CLOSED.id)).toBe(true);
      });
      await hold(lane);
      const subscription = lane.session;
      const deliver = subscription.deliver.bind(subscription);
      vi.spyOn(subscription, "deliver").mockImplementation((frame) => {
        if (frame.kind !== "pins") deliver(frame);
      });
      onTheLane(() => lane.upsert([entryOf(CLOSED.id, {})]));
      await standAgain(lane);
      expect(controller.readArtifactIndexSession(TASK_EPIC_ID)).toBe(session);
      expect(session.pinAnswerConfirmed(CLOSED.id)).toBe(false);
      expect(readArtifactPin(session, CLOSED.id, "row").state).toBe("deleted");
      expect(tab.saved()).toEqual(CLOSED);

      tab.back();

      expect(tab.openTile()).toEqual(CLOSED);
    } finally {
      release();
    }
  });

  it("reopens it while the index stands", async () => {
    await openedTask();
    const tab = closeOneArtifactTab();
    expect(tab.saved()).toEqual(CLOSED);

    tab.back();

    expect(tab.openTile()).toEqual(CLOSED);
  });

  it("keeps the saved tab through a hold, and reopens it once the index stands again", async () => {
    const lane = await openedTask();
    const tab = closeOneArtifactTab();
    await hold(lane);
    expect(tab.saved()).toEqual(CLOSED);

    tab.back();

    expect(tab.openTile()).toBeUndefined();
    expect(tab.saved()).toEqual(CLOSED);

    await standAgain(lane);
    tab.back();

    expect(tab.openTile()).toEqual(CLOSED);
  });
});
