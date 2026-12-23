import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  publishTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  SelectedRestoredChatDraftContext,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";

// The dock's composer reports whether the pane it sits in reads as shown, as a
// message box deciding whether to take a drop would.
vi.mock("@/components/chat/composer/chat-composer", async () => {
  const { usePaneVisible } =
    await import("@/components/epic-tabs/pane-visibility-context");
  return {
    ChatComposer: () => (
      <div
        data-testid="dock-composer"
        data-pane-visible={String(usePaneVisible())}
      />
    ),
  };
});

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

/** A restore whose editor the window may edit until `mayEdit` is turned off. */
function pendingRestore(state: { mayEdit: boolean }): BoundRestoredChatDraft {
  return {
    tile: TILE,
    hostId: TEST_HOST_ID,
    canRetain: () => true,
    mayConfirm: () => false,
    mayEdit: () => state.mayEdit,
  };
}

/** Publishes the chat's slot as in front (`presented`) or behind another tab. */
function publish(presented: boolean): void {
  act(() => {
    publishTileSurfaceEnvironment(
      buildSyntheticTileSurfaceEnvironment(CHAT_ID, {
        canvasActivity: { tabSelected: presented, canvasPaneActive: false },
      }),
    );
  });
}

function mountHost(
  binding: BoundRestoredChatDraft,
  paneVisible: boolean,
): void {
  render(
    <PaneVisibilityContext value={paneVisible}>
      <WindowsBridgeContext
        value={{
          bridge: null,
          hasHydrated: true,
          restoredChat: { tile: TILE, localHostId: TEST_HOST_ID },
        }}
      >
        <SelectedRestoredChatDraftContext value={binding}>
          <StableTileSurfaceHost renderRecordBody={() => null} />
        </SelectedRestoredChatDraftContext>
      </WindowsBridgeContext>
    </PaneVisibilityContext>,
  );
}

function dockReadsShown(): string | undefined {
  return screen.getByTestId("dock-composer").dataset.paneVisible;
}

it("reads a restored chat's dock as shown while its tab is in front", () => {
  const edit = { mayEdit: true };
  publish(true);
  mountHost(pendingRestore(edit), true);
  expect(dockReadsShown()).toBe("true");
});

it("reads the dock as hidden once another tab is in front, though it keeps its editor", () => {
  const edit = { mayEdit: true };
  publish(true);
  mountHost(pendingRestore(edit), true);
  const editor = screen.getByTestId("dock-composer");

  // The person switches to another chat: this one is no longer presented and
  // no longer the window's editable restore, and nothing live replaces it.
  edit.mayEdit = false;
  publish(false);

  expect(screen.getByTestId("dock-composer")).toBe(editor);
  expect(dockReadsShown()).toBe("false");
});

it("reads the dock as hidden in a pane that is not on screen, even while presented", () => {
  const edit = { mayEdit: true };
  publish(true);
  mountHost(pendingRestore(edit), false);
  expect(dockReadsShown()).toBe("false");
});
