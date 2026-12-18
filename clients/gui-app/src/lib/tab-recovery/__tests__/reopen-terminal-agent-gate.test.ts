/**
 * Reopening a closed tab through the real record gate, which the two sibling
 * suites mock. A chat tile with no row in the session is left out only once
 * the chat record list is authoritative AND the cloud-chat list has answered
 * without that id. Before either of those, the missing row says nothing
 * about the chat, and dropping the tile would lose a live one.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { queryClient } from "@/lib/query-client";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import {
  CHAT_A,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { seedActiveEpicTabInTabsStore } from "@/stores/tabs/test-support/tabs-store-fixtures";

const EPIC_ID = "epic-reopen-agent";
const HOST_ID = "host-open";
const VIEWER_ID = "viewer-reopen";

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

const closedChat: EpicCanvasTileRef = makeOpenableNodeRef({
  id: "agent-1",
  instanceId: "inst-agent-1",
  type: "chat",
  name: "Closed chat",
  hostId: HOST_ID,
});

/** A pending chat keeps the tab non-empty whatever the gate says of the other. */
const pendingChat: EpicCanvasTileRef = { ...CHAT_A, hostId: HOST_ID };

/**
 * The task's other tab stays open: closing the last one releases the session,
 * and with no session the gate has no record to judge and keeps every tile.
 */
function closeTabHoldingTheChat(): string {
  useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  const tabId = useEpicCanvasStore
    .getState()
    .openEpicTab(EPIC_ID, "Task again");
  const tiles = [closedChat, pendingChat];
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
    pendingCreateArtifactIds: new Set([pendingChat.id]),
  }));
  seedActiveEpicTabInTabsStore(tabId);
  expect(
    tabCommandCoordinator.closeRefAfterConfirmed({ kind: "epic", id: tabId }),
  ).toBe(true);
  return tabId;
}

function restoredTiles(tabId: string): ReadonlyArray<string> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) {
    throw new Error("expected the reopened task to have a canvas");
  }
  return Object.keys(canvas.tilesByInstanceId);
}

function signIn(): void {
  useAuthStore.setState({
    contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
  });
}

function seedEmptyCloudChatList(): void {
  queryClient.setQueryData(
    cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: VIEWER_ID,
      taskId: EPIC_ID,
    }),
    { chats: [] },
  );
}

beforeEach(() => {
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  queryClient.clear();
});

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  queryClient.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("reopening a closed tab holding a chat with no record", () => {
  it("keeps the chat tile while its record list has not answered", async () => {
    signIn();
    newEmptyEpicSession(EPIC_ID, HOST_ID).handle;
    const tabId = closeTabHoldingTheChat();

    await reopenClosedTab(router);

    expect(restoredTiles(tabId)).toEqual([
      closedChat.instanceId,
      pendingChat.instanceId,
    ]);
  });

  it("keeps the chat tile when the record list is authoritative and the cloud list has not answered", async () => {
    signIn();
    const session = newEmptyEpicSession(EPIC_ID, HOST_ID).handle;
    session.store.getState().markChatRecordListAuthoritative();
    const tabId = closeTabHoldingTheChat();

    await reopenClosedTab(router);

    expect(restoredTiles(tabId)).toEqual([
      closedChat.instanceId,
      pendingChat.instanceId,
    ]);
  });

  it("leaves the chat tile out once the record list is authoritative and the cloud list answered without it", async () => {
    signIn();
    const session = newEmptyEpicSession(EPIC_ID, HOST_ID).handle;
    session.store.getState().markChatRecordListAuthoritative();
    seedEmptyCloudChatList();
    const tabId = closeTabHoldingTheChat();

    await reopenClosedTab(router);

    expect(restoredTiles(tabId)).toEqual([pendingChat.instanceId]);
  });
});
