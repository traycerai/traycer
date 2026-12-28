import { postedJumpForChat } from "@/__tests__/posted-transcript-jump";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { NotificationNavigate } from "@/lib/notifications";
import { openChatSearchResult } from "@/lib/chat-search/open-chat-search-result";
import { hostLocatorForJumpTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";

/**
 * `openChatSearchResult` reuses the chat-notification route: an Epic chat
 * result opens bound to the host that answered the search and, when the
 * result has a message id, parks a `message` transcript jump keyed by that
 * host for the chat tile to consume. These cases cover Epic chat results only:
 * the happy path (jump parked, and placeable by
 * `hostLocatorForJumpTarget` for a cold assistant row), the no-anchor case
 * (`messageId: null`), and a result answered by a host the window is not
 * addressing (the chat opens on the answering host, and only that host's tile
 * can take the jump).
 */

function skeletonEntry(rowId: string, ordinal: number): RowSkeletonEntry {
  return {
    rowId,
    createdAt: 1000 + ordinal,
    role: "user",
    byteLength: 64,
    bodyDigest: `d-${rowId}`,
  };
}

function windowNaming(rowIds: readonly string[]): TranscriptWindow {
  return {
    ...emptyTranscriptWindow(),
    epoch: 1,
    rowCount: rowIds.length,
    skeleton: rowIds.map((rowId, ordinal) => skeletonEntry(rowId, ordinal)),
    skeletonComplete: true,
    skeletonStreamCoveredThrough: rowIds.length,
  };
}

describe("openChatSearchResult", () => {
  beforeEach(async () => {
    __resetTabNavigationControllerForTesting();
    __resetTabSyncCoordinatorForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    await Promise.resolve();
    await Promise.resolve();
    useEpicCanvasStore.setState({
      tabsById: {},
      canvasByTabId: {},
      openTabOrder: [],
    });
    useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
  });

  it.each([
    { firstId: "agt-wrong", receiver: "agt-picked" },
    { firstId: undefined, receiver: "first" },
  ])(
    "keeps the search hit's stated public ID when $receiver is focused",
    async ({ firstId, receiver }) => {
      const { openEpicTab, openTileInTab } = useEpicCanvasStore.getState();
      const tabId = openEpicTab("epic-1", "Search");
      openTileInTab(tabId, {
        type: "chat",
        id: "chat-1",
        instanceId: "first",
        hostId: "host-a",
        name: "First",
        ...(firstId === undefined ? {} : { publicId: firstId }),
      });
      if (firstId !== undefined) {
        openTileInTab(tabId, {
          type: "chat",
          id: "chat-1",
          instanceId: "agt-picked",
          hostId: "host-a",
          name: "The hit",
          publicId: "agt-picked",
        });
      }
      const navigate: NotificationNavigate = vi
        .fn()
        .mockResolvedValue(undefined);
      openChatSearchResult(
        navigate,
        {
          hostId: "host-a",
          epicId: "epic-1",
          chatId: "chat-1",
          publicId: "agt-picked",
          messageId: "m-turn",
        },
        { effectiveHostId: "host-a", now: 1000 },
      );

      await vi.mocked(navigate).mock.results[0]?.value;
      const jumps = useChatTranscriptJumpStore.getState().requestsByTileId;
      expect(Object.keys(jumps)).toEqual([receiver]);
      expect(jumps[receiver]).toMatchObject({
        chatId: "chat-1",
        publicId: "agt-picked",
        target: { kind: "message", messageId: "m-turn" },
      });
    },
  );

  it("the parked target asks the host to locate a cold assistant row", () => {
    const navigate: NotificationNavigate = vi.fn().mockResolvedValue(undefined);

    openChatSearchResult(
      navigate,
      {
        hostId: "host-a",
        epicId: "epic-1",
        chatId: "chat-1",
        messageId: "m-turn",
      },
      { effectiveHostId: "host-a", now: 1_000 },
    );
    const parked = postedJumpForChat("chat-1", "host-a");
    expect(parked).toBeDefined();
    if (parked === undefined) return;

    // A cold assistant record: the skeleton names only the turn-keyed rows,
    // and nothing is hydrated, so both client reads miss and the host is
    // asked - exactly the shape `chat-tile-jump-locator.test.ts` exercises.
    const locator = hostLocatorForJumpTarget({
      target: parked.target,
      transcriptWindow: windowNaming(["m-1", "assistant:turn-1"]),
      messages: [],
      pendingInterviewBlockId: null,
    });

    expect(locator).toEqual({ kind: "message", messageId: "m-turn" });
  });

  it("navigates but parks no jump when messageId is null", () => {
    const navigate: NotificationNavigate = vi.fn().mockResolvedValue(undefined);

    openChatSearchResult(
      navigate,
      {
        hostId: "host-a",
        epicId: "epic-1",
        chatId: "chat-1",
        messageId: null,
      },
      { effectiveHostId: "host-a", now: 1_000 },
    );

    expect(navigate).toHaveBeenCalled();
    expect(useChatTranscriptJumpStore.getState().requestsByTileId).toEqual({});
  });

  it("opens the chat on the search host and parks its jump there when the effective host differs", () => {
    const navigate: NotificationNavigate = vi.fn().mockResolvedValue(undefined);

    openChatSearchResult(
      navigate,
      {
        hostId: "host-a",
        epicId: "epic-1",
        chatId: "chat-1",
        messageId: "m-turn",
      },
      { effectiveHostId: "host-b", now: 1_000 },
    );

    const state = useEpicCanvasStore.getState();
    const tabId = state.activeTabId;
    if (tabId === null) throw new Error("expected the task tab");
    const chatTiles = Object.values(
      state.canvasByTabId[tabId]?.tilesByInstanceId ?? {},
    ).filter((tile) => tile?.id === "chat-1");
    expect(chatTiles).toHaveLength(1);
    expect(chatTiles[0]).toMatchObject({ type: "chat", hostId: "host-a" });
    expect(
      Object.keys(useChatTranscriptJumpStore.getState().requestsByTileId),
    ).toEqual([chatTiles[0]?.instanceId]);
  });
});
