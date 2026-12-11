import { createContext, use, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RestoredComposerContext } from "../restored-chat-composer-context";
import { RestoredChatLiveVerdict } from "../restored-chat-composer";
import { HostedChatSurfaceContextBridge } from "@/components/epic-canvas/surface-host/hosted-chat-surface-context-bridge";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  publishTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import {
  SelectedRestoredChatDraftContext,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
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

vi.mock("../chat-composer", () => ({ ChatComposer: () => null }));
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
  const owner = use(RestoredComposerContext);
  if (chat === null)
    throw new Error("The hosted verdict requires a chat store");
  return (
    <div
      data-testid="hosted-verdict"
      data-refused={String(owner?.refused ?? null)}
    >
      <RestoredChatLiveVerdict tile={TILE} hostId={TEST_HOST_ID} {...chat} />
    </div>
  );
}

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  resetTileSurfaceMembershipForTesting();
  resetTileSurfaceEnvironmentRegistryForTesting();
  resetTileSurfaceGeometryCoordinatorForTesting();
});

it.each([false, true])(
  "settles the retained record's owner from the hosted chat (readOnly=%s)",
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
    const mayConfirm = vi.fn(() => true);
    const binding: BoundRestoredChatDraft = {
      tile: TILE,
      hostId: TEST_HOST_ID,
      canRetain: () => true,
      mayConfirm,
      mayEdit: () => true,
    };
    publishTileSurfaceEnvironment(
      buildSyntheticTileSurfaceEnvironment(tileInstanceId, {
        identity: {
          instanceId: tileInstanceId,
          tileKind: "chat",
          contentId: TILE.chatId,
          epicId,
          hostId: TEST_HOST_ID,
        },
        placement: {
          epicId,
          viewTabId,
          paneId: "restored-pane",
          hostId: TEST_HOST_ID,
        },
      }),
    );
    const chat = createLegacyChatSessionHarness(IDENTITY);
    try {
      render(
        <SelectedRestoredChatDraftContext value={binding}>
          <HostChat
            value={{
              handle: { ...chat.handle, servingHostId: TEST_HOST_ID },
              isReadOnly,
            }}
          >
            <StableTileSurfaceHost
              renderRecordBody={(environment) => (
                <HostedChatSurfaceContextBridge environment={environment} />
              )}
            />
          </HostChat>
        </SelectedRestoredChatDraftContext>,
      );
      const verdict = await screen.findByTestId("hosted-verdict");
      expect(mayConfirm).not.toHaveBeenCalled();
      expect(verdict.dataset.refused).toBe("false");

      act(() =>
        emitLegacySnapshot(chat.callbacks(), IDENTITY, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        }),
      );
      expect(mayConfirm).toHaveBeenCalledTimes(isReadOnly ? 0 : 1);
      expect(screen.getByTestId("hosted-verdict").dataset.refused).toBe(
        String(isReadOnly),
      );
    } finally {
      chat.handle.dispose();
    }
  },
);
