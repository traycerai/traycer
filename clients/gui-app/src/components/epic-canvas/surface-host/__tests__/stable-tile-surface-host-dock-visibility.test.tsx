import { afterEach, beforeEach, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  publishTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";

const CHAT_ID = "chat-1";
const VIEW_TAB_ID = "tab-1";
const TILE = {
  epicId: "epic-1",
  chatId: CHAT_ID,
  viewTabId: VIEW_TAB_ID,
  tileInstanceId: CHAT_ID,
};

beforeEach(() => {
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: "epic-1", name: "Epic 1" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: pane("p1", [CHAT_ID]),
        activePaneId: "p1",
        tilesByInstanceId: {
          [CHAT_ID]: {
            id: CHAT_ID,
            instanceId: CHAT_ID,
            type: "chat",
            name: "Chat",
            hostId: TEST_HOST_ID,
          },
        },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [VIEW_TAB_ID],
    activeTabId: VIEW_TAB_ID,
  });
  const ref = { kind: "epic" as const, id: VIEW_TAB_ID };
  useTabsStore.getState().ensurePresent(ref);
  useTabsStore.getState().focusRef(ref);
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  resetTileSurfaceMembershipForTesting();
  resetTileSurfaceEnvironmentRegistryForTesting();
  resetTileSurfaceGeometryCoordinatorForTesting();
});

function publish(presented: boolean): void {
  act(() => {
    publishTileSurfaceEnvironment(
      buildSyntheticTileSurfaceEnvironment(CHAT_ID, {
        canvasActivity: { tabSelected: presented, canvasPaneActive: false },
      }),
    );
  });
}

function mountHost(): void {
  render(
    <WindowsBridgeContext
      value={{
        bridge: null,
        hasHydrated: true,
        restoredChat: { tile: TILE, localHostId: TEST_HOST_ID },
      }}
    >
      <StableTileSurfaceHost
        renderRecordBody={() => <textarea aria-label="Chat editor" />}
      />
    </WindowsBridgeContext>,
  );
}

it("the saved focused tab alone cannot show a chat before its slot presents it", () => {
  publish(false);
  mountHost();
  const record = screen.getByTestId("stable-tile-surface-record-chat-1");
  expect(record.getAttribute("aria-hidden")).toBe("true");
  expect(screen.queryByRole("textbox")).toBeNull();
  publish(true);
  expect(record.getAttribute("aria-hidden")).toBe("false");
  const editor = screen.getByRole("textbox");
  publish(false);
  expect(record.getAttribute("aria-hidden")).toBe("true");
  publish(true);
  expect(screen.getByRole("textbox")).toBe(editor);
});
