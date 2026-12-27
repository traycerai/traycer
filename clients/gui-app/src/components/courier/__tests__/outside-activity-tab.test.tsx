import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import type { ActivityLine } from "@/components/courier/outside-activity";
import { useOpenActivityTab } from "@/components/courier/outside-activity-tab";
import { ActivityTabContext } from "@/components/courier/outside-activity-context";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { ChatOwnerContext } from "@/components/chat/chat-transcript-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { CHAT_A } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import {
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings/settings-store";

const EPIC_ID = "activity-tab-epic";
const TAB_NAME = "Activity task";
const CHAT_TILE = { ...CHAT_A, id: "reviewer", name: "Reviewer" };
const mobileViewport = vi.hoisted(() => vi.fn(() => false));

const navigateNested = vi.fn<NavigateNestedFocus>((_epicId, _tabId, prepare) =>
  prepare(),
);

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => navigateNested,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  isMobileViewport: () => mobileViewport(),
}));

const LINE: ActivityLine = {
  id: "line-one",
  day: 0,
  providers: ["slack"],
  name: "#eng",
  counts: [],
  conversations: [],
  answered: 2,
  unanswered: 5,
  count: 7,
  active: 0,
  failed: 0,
  complete: true,
};

function wrapper(tabId: string) {
  return function ActivityTabProviders(props: {
    readonly children: ReactNode;
  }) {
    return (
      <ActivityTabContext
        value={{
          epicId: EPIC_ID,
          chatId: CHAT_TILE.id,
          instanceId: CHAT_TILE.instanceId,
          hostId: CHAT_TILE.hostId,
        }}
      >
        <EpicViewTabContext value={tabId}>
          <ChatOwnerContext value="viewer-a">
            <CourierSkinContext value>{props.children}</CourierSkinContext>
          </ChatOwnerContext>
        </EpicViewTabContext>
      </ActivityTabContext>
    );
  };
}

beforeEach(() => {
  window.localStorage.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useSettingsStore.setState({ tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS });
  navigateNested.mockClear();
  mobileViewport.mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("useOpenActivityTab", () => {
  it("opens beside its chat and restores the same scoped tab with the latest filter", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, TAB_NAME);
    useEpicCanvasStore.getState().openTileInTab(tabId, CHAT_TILE);
    const { result } = renderHook(() => useOpenActivityTab(), {
      wrapper: wrapper(tabId),
    });

    act(() => result.current(LINE, "unanswered"));

    const expected = makeOutsideActivityTileRef({
      epicId: EPIC_ID,
      chatId: "reviewer",
      hostId: CHAT_TILE.hostId,
      ownerUserId: "viewer-a",
      courier: true,
      lineId: LINE.id,
      name: LINE.name,
      filter: "unanswered",
    });
    const firstCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const firstTile = Object.values(firstCanvas?.tilesByInstanceId ?? {}).find(
      (tile) => tile.id === expected.id,
    );
    expect(
      collectPanes(firstCanvas?.root ?? null).map((pane) => pane.activeTabId),
    ).toEqual([CHAT_TILE.instanceId, firstTile?.instanceId]);
    expect(firstTile).toMatchObject({ filter: "unanswered", courier: true });

    act(() => result.current(LINE, "answered"));

    const restoredCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const activityTiles = Object.values(
      restoredCanvas?.tilesByInstanceId ?? {},
    ).filter((tile) => tile.id === expected.id);
    expect(activityTiles).toHaveLength(1);
    expect(activityTiles[0]).toMatchObject({
      id: expected.id,
      filter: "answered",
      ownerUserId: "viewer-a",
      courier: true,
    });
    expect(navigateNested).toHaveBeenCalledTimes(2);
  });

  it("uses a single-tile canvas for the phone activity screen", () => {
    mobileViewport.mockReturnValue(true);
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, TAB_NAME);
    useEpicCanvasStore.getState().openTileInTab(tabId, CHAT_TILE);
    const { result } = renderHook(() => useOpenActivityTab(), {
      wrapper: wrapper(tabId),
    });

    act(() => result.current(LINE, "all"));

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const panes = collectPanes(canvas?.root ?? null);
    expect(panes).toHaveLength(1);
    const active = panes[0].activeTabId;
    if (!active) throw new Error("The phone has no active tab");
    expect(canvas?.tilesByInstanceId[active]).toMatchObject({
      type: "outside-activity",
      chatId: "reviewer",
      lineId: LINE.id,
      filter: "all",
    });
  });
});
