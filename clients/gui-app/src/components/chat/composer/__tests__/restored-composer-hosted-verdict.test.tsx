import {
  createContext,
  use,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  RestoredComposerContext,
  type RestoredComposerOwner,
} from "../restored-chat-composer-context";
import { RestoredChatLiveVerdict } from "../restored-chat-composer";
import { HostedChatSurfaceContextBridge } from "@/components/epic-canvas/surface-host/hosted-chat-surface-context-bridge";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import {
  getTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
  subscribeTileSurfaceEnvironment,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
} from "@/stores/chats/__tests__/chat-session-test-support";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useTabsStore } from "@/stores/tabs/store";

const TILE = {
  epicId: "restored-task",
  chatId: "restored-chat",
  viewTabId: "restored-view",
  tileInstanceId: "restored-tile",
};
const IDENTITY = {
  epicId: TILE.epicId,
  chatId: TILE.chatId,
  hostId: TEST_HOST_ID,
  snapshotHostId: TEST_HOST_ID,
  userId: "restored-owner",
};
const NODE = {
  id: TILE.chatId,
  instanceId: TILE.tileInstanceId,
  type: "chat" as const,
  name: "Restored chat",
  hostId: TEST_HOST_ID,
};
const HostChat = createContext<{
  handle: ChatSessionStoreHandle;
  isReadOnly: boolean;
} | null>(null);

vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => "owner",
}));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserSessionsHostProvider: ({
    children,
  }: {
    readonly children: ReactNode;
  }) => children,
  BrowserOpenSessionsProvider: ({
    children,
  }: {
    readonly children: ReactNode;
  }) => children,
}));
vi.mock("@/components/epic-canvas/renderers/tile-render", () => ({
  renderTile: () => <HostedVerdict />,
}));

function HostedVerdict() {
  const chat = use(HostChat);
  if (chat === null)
    throw new Error("The hosted verdict requires a chat store");
  return (
    <div data-testid="hosted-verdict">
      <RestoredChatLiveVerdict tile={TILE} hostId={TEST_HOST_ID} {...chat} />
    </div>
  );
}

function HostedSibling() {
  const environment = useSyncExternalStore(
    (listener) =>
      subscribeTileSurfaceEnvironment(TILE.tileInstanceId, listener),
    () => getTileSurfaceEnvironment(TILE.tileInstanceId),
  );
  return environment === null ? null : (
    <HostedChatSurfaceContextBridge environment={environment} />
  );
}

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  resetTileSurfaceMembershipForTesting();
  resetTileSurfaceEnvironmentRegistryForTesting();
});

it.each([false, true])(
  "settles the restored owner across the hosted tile boundary (readOnly=%s)",
  async (isReadOnly) => {
    const { epicId, viewTabId, tileInstanceId } = TILE;
    useEpicCanvasStore.setState({
      tabsById: {
        [viewTabId]: { tabId: viewTabId, epicId, name: "Restored task" },
      },
      canvasByTabId: {
        [viewTabId]: {
          root: pane("restored-pane", [tileInstanceId]),
          activePaneId: "restored-pane",
          tilesByInstanceId: { [tileInstanceId]: NODE },
          sizesByGroupId: {},
        },
      },
      openTabOrder: [viewTabId],
      activeTabId: viewTabId,
    });
    const ref = { kind: "epic" as const, id: viewTabId };
    useTabsStore.getState().ensurePresent(ref);
    useTabsStore.getState().focusRef(ref);
    const settle = vi.fn();
    const owner: RestoredComposerOwner = {
      binding: {
        tile: TILE,
        hostId: TEST_HOST_ID,
        canRetain: () => true,
        mayConfirm: () => true,
        mayEdit: () => true,
      },
      place: () => () => undefined,
      setFallback: () => undefined,
      update: () => undefined,
      refused: false,
      settle,
    };
    const chat = createLegacyChatSessionHarness(IDENTITY);
    try {
      render(
        <EpicSessionContext value={{} as OpenEpicStoreHandle}>
          <RestoredComposerContext value={owner}>
            <TileSurfaceSlot
              node={NODE}
              epicId={epicId}
              paneId="restored-pane"
              viewTabId={viewTabId}
              tabSelected
              canvasPaneActive
            />
          </RestoredComposerContext>
          <HostChat
            value={{
              handle: { ...chat.handle, servingHostId: TEST_HOST_ID },
              isReadOnly,
            }}
          >
            <HostedSibling />
          </HostChat>
        </EpicSessionContext>,
      );
      await screen.findByTestId("hosted-verdict");
      expect(settle).not.toHaveBeenCalled();

      act(() =>
        emitLegacySnapshot(chat.callbacks(), IDENTITY, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        }),
      );
      expect(settle).toHaveBeenCalledExactlyOnceWith(!isReadOnly);
    } finally {
      chat.handle.dispose();
    }
  },
);
