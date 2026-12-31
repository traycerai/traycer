/**
 * Which computer a moved bot's open tabs follow it to, and what the swap does
 * to the tabs already there.
 */
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ListCloudChatsResponseV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  beginChatLiveMove,
  readNumberedChatMove,
  recordNumberedChatAnswer,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import {
  patchCachedCloudChatOwnerHost,
  replaceMovedChatTabsInEpic,
  resolveCurrentChatOwnerHostId,
  resolveMovedChatOwnerHostId,
  unseenTransferDeltaRefetchKey,
  type ResolveMovedChatOwnerInput,
} from "@/lib/chats/chat-tab-ownership";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  cacheChatSession,
  holdsCachedChatSession,
} from "@/lib/registries/__tests__/cached-chat-session-fixture";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readKeptPicks,
  useKeptPicksStore,
} from "@/stores/composer/kept-picks-store";
import { liveChatFolder } from "@/stores/chats/__tests__/live-chat-folder-fixtures";
import {
  readLastLiveChat,
  useRememberLiveFolders,
  type LiveChatKey,
} from "@/stores/chats/last-live-chat";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  __resetAppLocalNotificationsStoreForTests,
  emitChatStreamErrorNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import { cloudRowOwnedBy } from "./cloud-row-fixtures";
import {
  SAVED_BOT_MARK,
  savedMarkOf,
  tileSavedWithMark,
} from "@/components/task-bots/__tests__/chat-mark-fixture";

const EPIC_ID = "epic-moved-owner";
const CHAT_ID = "chat-moved-owner";
const VIEWER_ID = "viewer-1";
const OLD_HOST = "host-old";
const NEW_HOST = "host-new";

function cloudSays(ownerHostId: string) {
  return cloudRowOwnedBy({
    taskId: EPIC_ID,
    chatId: CHAT_ID,
    ownerUserId: VIEWER_ID,
    isOwnedByViewer: true,
    ownerHostId,
  });
}

function projectionOn(hostId: string, pendingMove: boolean): ChatProjection {
  return {
    id: CHAT_ID,
    title: "Bot",
    parentId: null,
    pendingMove,
    chatKind: "bot",
    createdAt: 1,
    updatedAt: 1,
    userId: VIEWER_ID,
    ownedByViewer: true,
    hostId,
    isTitleEditedByUser: false,
    docResident: false,
    settings: null,
    archivedAt: null,
  };
}

function recordRefs(
  rows: ReadonlyArray<
    Pick<
      ChatRecordRef,
      "hostId" | "ownerEpoch" | "pendingMove" | "deltaSeq"
    > & { readonly publicId?: string | null }
  >,
): Readonly<Record<string, ChatRecordRef>> {
  return Object.fromEntries(
    rows.map((row) => [
      chatRecordKey(VIEWER_ID, row.hostId, CHAT_ID),
      {
        chatId: CHAT_ID,
        ownerUserId: VIEWER_ID,
        title: "Bot",
        publicId: null,
        listedHarnessId: null,
        runSettingsSummary: null,
        ...row,
      },
    ]),
  );
}

/** The owner a tab bound to `tileHostId` should move to, or `null` to stay. */
function ownerFor(
  tileHostId: string,
  sources: Partial<ResolveMovedChatOwnerInput>,
): string | null {
  return resolveMovedChatOwnerHostId({
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    tileHostId,
    tileOwnerUserId: undefined,
    viewerUserId: VIEWER_ID,
    projectedChat: null,
    chatRecordRefs: undefined,
    cloudChats: undefined,
    cloudChatsFetching: false,
    armChats: undefined,
    witnessOwnerHostId: undefined,
    ...sources,
  });
}

afterEach(() => {
  resetChatLiveMovesForTests();
  __getChatSessionRegistryForTests().disposeAll();
  __resetAppLocalNotificationsStoreForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("resolveMovedChatOwnerHostId", () => {
  it("skips conflicting public IDs and still checks the owner", () => {
    const publicId = "claimed-chat";
    const conflicting = { ...cloudSays(NEW_HOST), publicId: "other-chat" };
    const otherOwner = {
      ...cloudSays("other-host"),
      identity: { taskId: EPIC_ID, chatId: CHAT_ID, ownerUserId: "env_team" },
      publicId,
    };
    expect(
      ownerFor(OLD_HOST, {
        publicId,
        tileOwnerUserId: VIEWER_ID,
        cloudChats: [conflicting, otherOwner],
      }),
    ).toBeNull();
  });

  it.each([
    { recordPublicId: "different-chat", expected: null },
    { recordPublicId: null, expected: NEW_HOST },
  ])(
    "places a projected chat at $expected when its exact record states $recordPublicId",
    ({ recordPublicId, expected }) => {
      expect(
        ownerFor(OLD_HOST, {
          publicId: "claimed-chat",
          projectedChat: projectionOn(NEW_HOST, false),
          chatRecordRefs: recordRefs([
            {
              hostId: NEW_HOST,
              ownerEpoch: "unstated",
              pendingMove: false,
              deltaSeq: null,
              publicId: recordPublicId,
            },
          ]),
        }),
      ).toBe(expected);
    },
  );

  it.each(["", UNKNOWN_HOST_PLACEHOLDER, POOL_HOST_ID])(
    "never moves a tab bound to the transitional host %j",
    (tileHostId) => {
      expect(
        ownerFor(tileHostId, { cloudChats: [cloudSays(NEW_HOST)] }),
      ).toBeNull();
    },
  );

  it.each([
    {
      source: "the cloud list",
      value: { cloudChats: [cloudSays(POOL_HOST_ID)] },
    },
    {
      source: "the projection",
      value: { projectedChat: projectionOn("", false) },
    },
    {
      source: "a record ref",
      value: {
        chatRecordRefs: recordRefs([
          {
            hostId: UNKNOWN_HOST_PLACEHOLDER,
            ownerEpoch: 1,
            pendingMove: false,
            deltaSeq: null,
          },
        ]),
      },
    },
    {
      source: "a chat still being converted",
      value: {
        projectedChat: projectionOn(NEW_HOST, true),
        chatRecordRefs: recordRefs([
          { hostId: NEW_HOST, ownerEpoch: 1, pendingMove: true, deltaSeq: 1 },
        ]),
      },
    },
  ])("takes no new owner from $source", ({ value }) => {
    expect(ownerFor(OLD_HOST, value)).toBeNull();
  });

  it("follows the cloud list, and moves nothing while it is being read again", () => {
    const cloudChats = [cloudSays(NEW_HOST)];
    const staleRecords = {
      projectedChat: projectionOn("host-third", false),
      chatRecordRefs: recordRefs([
        {
          hostId: "host-third",
          ownerEpoch: 3,
          pendingMove: false,
          deltaSeq: 9,
        },
      ]),
    };

    expect(ownerFor(OLD_HOST, { ...staleRecords, cloudChats })).toBe(NEW_HOST);
    expect(
      ownerFor(OLD_HOST, {
        ...staleRecords,
        cloudChats,
        cloudChatsFetching: true,
      }),
    ).toBeNull();
  });

  it("leaves the tab alone for a collaborator's chat that shares the id", () => {
    const theirs = cloudRowOwnedBy({
      taskId: EPIC_ID,
      chatId: CHAT_ID,
      ownerUserId: "collaborator",
      isOwnedByViewer: false,
      ownerHostId: NEW_HOST,
    });

    expect(ownerFor(OLD_HOST, { cloudChats: [theirs] })).toBeNull();
  });

  it.each([
    { held: 2, other: 1, expected: null },
    { held: 1, other: 1, expected: null },
    { held: 1, other: 2, expected: NEW_HOST },
  ])(
    "keeps a fork on its own host unless another holds a later transfer (held $held, other $other)",
    ({ held, other, expected }) => {
      const chatRecordRefs = recordRefs([
        {
          hostId: OLD_HOST,
          ownerEpoch: held,
          pendingMove: false,
          deltaSeq: null,
        },
        {
          hostId: NEW_HOST,
          ownerEpoch: other,
          pendingMove: false,
          deltaSeq: null,
        },
      ]);

      expect(ownerFor(OLD_HOST, { chatRecordRefs })).toBe(expected);
    },
  );

  // A host keeps its records of a chat after the chat leaves it, so the cloud
  // list decides, and a dead host's tab is never bounced back to it.
  it.each([
    { move: "A to B", owner: NEW_HOST, left: OLD_HOST, epoch: 0, seq: 4 },
    { move: "back to A", owner: OLD_HOST, left: NEW_HOST, epoch: 1, seq: 5 },
    { move: "to B again", owner: NEW_HOST, left: OLD_HOST, epoch: 2, seq: 7 },
  ])(
    "follows the cloud owner after a move $move, whatever the host it left still records",
    ({ owner, left, epoch, seq }) => {
      const sources = {
        projectedChat: projectionOn(left, false),
        chatRecordRefs: recordRefs([
          {
            hostId: left,
            ownerEpoch: epoch,
            pendingMove: false,
            deltaSeq: seq,
          },
        ]),
        cloudChats: [cloudSays(owner)],
      };

      expect(ownerFor(left, sources)).toBe(owner);
      expect(ownerFor(owner, sources)).toBeNull();
    },
  );

  it("does not send a tab, with no cloud row, to a host that already refused the chat", () => {
    const chatRecordRefs = recordRefs([
      { hostId: NEW_HOST, ownerEpoch: 1, pendingMove: false, deltaSeq: null },
    ]);
    expect(ownerFor(OLD_HOST, { chatRecordRefs })).toBe(NEW_HOST);

    cacheChatSession(
      { epicId: EPIC_ID, chatId: CHAT_ID, hostId: NEW_HOST },
      "CHAT_NOT_VISIBLE",
    );

    expect(ownerFor(OLD_HOST, { chatRecordRefs })).toBeNull();
  });

  it.each([
    {
      outcome: "a compatible record confirms the move",
      matchingHost: "matching-host",
    },
    { outcome: "the conflicting record disappears", matchingHost: null },
  ])(
    "ignores a higher numbered record with a conflicting ID until $outcome",
    ({ matchingHost }) => {
      const publicId = "selected-chat";
      const operationId = "numbered-move";
      const press = beginChatLiveMove({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        sourceHostId: OLD_HOST,
        targetHostId: NEW_HOST,
        targetLabel: null,
        operationId,
        carriedMessages: null,
        carriedTranscriptWindow: null,
        retry: null,
      });
      const pending = {
        ownerHostId: NEW_HOST,
        ownerUserId: VIEWER_ID,
        ownerEpoch: 4,
      };
      expect(
        recordNumberedChatAnswer({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          operationId,
          press,
          stay: pending,
          confirmed: false,
        }),
      ).toBe(true);

      const conflicting = {
        hostId: "conflicting-host",
        ownerEpoch: 5,
        pendingMove: false,
        deltaSeq: null,
        publicId: "other-chat",
      };
      const sources = {
        publicId,
        tileOwnerUserId: VIEWER_ID,
        cloudChats: [{ ...cloudSays(NEW_HOST), publicId }],
      };
      expect(
        ownerFor(OLD_HOST, {
          ...sources,
          chatRecordRefs: recordRefs([conflicting]),
        }),
      ).toBe(NEW_HOST);
      expect(readNumberedChatMove(EPIC_ID, CHAT_ID)).toMatchObject({
        confirmed: null,
        pending,
      });

      if (matchingHost === null) {
        expect(
          ownerFor(OLD_HOST, { ...sources, chatRecordRefs: recordRefs([]) }),
        ).toBe(NEW_HOST);
        expect(readNumberedChatMove(EPIC_ID, CHAT_ID)).toMatchObject({
          confirmed: null,
          pending,
        });
      } else {
        const matching = {
          ...conflicting,
          hostId: matchingHost,
          ownerEpoch: 4,
          publicId: publicId.toUpperCase(),
        };
        expect(
          ownerFor(NEW_HOST, {
            ...sources,
            chatRecordRefs: recordRefs([conflicting, matching]),
          }),
        ).toBe(matchingHost);
        expect(readNumberedChatMove(EPIC_ID, CHAT_ID)).toMatchObject({
          confirmed: { ...pending, ownerHostId: matchingHost },
          pending: null,
        });
      }
    },
  );

  it("puts an in-flight move, then the serving witness, ahead of the lists", () => {
    const sources = {
      cloudChats: [cloudSays(NEW_HOST)],
      witnessOwnerHostId: "host-witness",
    };
    expect(ownerFor(OLD_HOST, sources)).toBe("host-witness");

    beginChatLiveMove({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      sourceHostId: OLD_HOST,
      targetHostId: "host-target",
      targetLabel: null,
      carriedMessages: null,
      carriedTranscriptWindow: null,
      retry: null,
    });

    expect(ownerFor(OLD_HOST, sources)).toBe("host-target");
    expect(ownerFor("host-target", sources)).toBeNull();
  });
});

describe("resolveCurrentChatOwnerHostId", () => {
  it("believes the most recently read of the cached cloud lists", () => {
    const queryClient = new QueryClient();
    const cacheList = (
      readThrough: string,
      ownerHostId: string,
      updatedAt: number,
    ) =>
      queryClient.setQueryData(
        cloudChatListQueryKey({
          hostId: readThrough,
          viewerUserId: VIEWER_ID,
          taskId: EPIC_ID,
        }),
        { chats: [cloudSays(ownerHostId)] },
        { updatedAt },
      );
    cacheList(NEW_HOST, NEW_HOST, 2_000);
    cacheList(OLD_HOST, OLD_HOST, 1_000);

    expect(
      resolveCurrentChatOwnerHostId({
        queryClient,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        staleHostId: OLD_HOST,
        ownerUserId: undefined,
      }),
    ).toBe(NEW_HOST);
  });
});

describe("unseenTransferDeltaRefetchKey", () => {
  it.each([
    {
      record: "a live transfer the cached list has not caught up with",
      hostId: NEW_HOST,
      ownerEpoch: 1,
      deltaSeq: 4,
      refused: false,
      reads: true,
    },
    {
      record: "a chat's creating host, never a transfer",
      hostId: NEW_HOST,
      ownerEpoch: 0,
      deltaSeq: 4,
      refused: false,
      reads: false,
    },
    {
      record: "a snapshot row",
      hostId: NEW_HOST,
      ownerEpoch: 1,
      deltaSeq: null,
      refused: false,
      reads: false,
    },
    {
      record: "a host that has refused the chat",
      hostId: NEW_HOST,
      ownerEpoch: 1,
      deltaSeq: 4,
      refused: true,
      reads: false,
    },
    {
      record: "the host the list already names",
      hostId: OLD_HOST,
      ownerEpoch: 1,
      deltaSeq: 4,
      refused: false,
      reads: false,
    },
  ])(
    "asks for a fresh list: $reads, for $record",
    ({ hostId, ownerEpoch, deltaSeq, refused, reads }) => {
      if (refused) {
        cacheChatSession(
          { epicId: EPIC_ID, chatId: CHAT_ID, hostId },
          "CHAT_NOT_VISIBLE",
        );
      }

      const key = unseenTransferDeltaRefetchKey({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        tileOwnerUserId: undefined,
        viewerUserId: VIEWER_ID,
        chatRecordRefs: recordRefs([
          { hostId, ownerEpoch, pendingMove: false, deltaSeq },
        ]),
        cloudChats: [cloudSays(OLD_HOST)],
      });

      expect(key !== null).toBe(reads);
    },
  );
});

function chatTab(instanceId: string, hostId: string): EpicCanvasTileRef {
  return { id: CHAT_ID, instanceId, type: "chat", name: "Bot", hostId };
}

interface PaneRead {
  readonly tabInstanceIds: readonly string[];
  readonly activeTabId: string | null;
}

/** One task tab holding `tiles` in one pane, with `activeInstanceId` in front. */
function openTaskTab(
  tiles: ReadonlyArray<EpicCanvasTileRef>,
  activeInstanceId: string,
): { readonly pane: () => PaneRead } {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  for (const tile of tiles) store.openTileInTab(tabId, tile);
  const paneId =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId ?? null;
  if (paneId === null) throw new Error("expected a pane");
  store.setActiveTileTab(tabId, paneId, activeInstanceId);
  return {
    pane: () => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      const pane = findPaneById(canvas?.root ?? null, paneId);
      if (pane === null) throw new Error("expected the pane");
      return {
        tabInstanceIds: pane.tabInstanceIds,
        activeTabId: pane.activeTabId,
      };
    },
  };
}

describe("replaceMovedChatTabsInEpic", () => {
  const OTHER_TAB: EpicCanvasTileRef = {
    id: "spec",
    instanceId: "inst-spec",
    type: "spec",
    name: "Spec",
    hostId: OLD_HOST,
  };

  it.each([
    { front: "inst-spec", expectedFront: "inst-spec" },
    { front: "inst-stale", expectedFront: "inst-live" },
  ])(
    "closes a stale duplicate of a tab already on the new host, leaving $expectedFront in front when $front was",
    ({ front, expectedFront }) => {
      const tab = openTaskTab(
        [
          chatTab("inst-stale", OLD_HOST),
          chatTab("inst-live", NEW_HOST),
          OTHER_TAB,
        ],
        front,
      );

      replaceMovedChatTabsInEpic({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        ownerHostId: NEW_HOST,
        sourceHostId: null,
        ownerUserId: undefined,
        name: undefined,
      });

      expect(tab.pane()).toEqual({
        tabInstanceIds: ["inst-live", "inst-spec"],
        activeTabId: expectedFront,
      });
    },
  );

  it.each(["source", "destination"])(
    "keeps the saved destination and its original identity when only the %s states the ID",
    (identified) => {
      const publicId = "claimed-bot";
      const source = {
        ...chatTab("inst-source", OLD_HOST),
        ownerUserId: VIEWER_ID,
        ...(identified === "source" ? { publicId } : {}),
      };
      const destination = {
        ...chatTab("inst-destination", NEW_HOST),
        ownerUserId: VIEWER_ID,
        ...(identified === "destination" ? { publicId } : {}),
      };
      const tab = openTaskTab([source, destination], "inst-source");

      expect(
        replaceMovedChatTabsInEpic({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          publicId,
          ownerHostId: NEW_HOST,
          sourceHostId: OLD_HOST,
          ownerUserId: VIEWER_ID,
          name: undefined,
        }),
      ).toBe(true);

      expect(tab.pane()).toEqual({
        tabInstanceIds: [destination.instanceId],
        activeTabId: destination.instanceId,
      });
      const saved = Object.values(
        useEpicCanvasStore.getState().canvasByTabId,
      ).flatMap((canvas) => Object.values(canvas?.tilesByInstanceId ?? {}));
      expect(saved).toEqual([destination]);
    },
  );

  it("keeps the remembered mark on the tab that replaces a moved bot's", () => {
    const tab = openTaskTab(
      [tileSavedWithMark(chatTab("inst-source", OLD_HOST), SAVED_BOT_MARK)],
      "inst-source",
    );

    replaceMovedChatTabsInEpic({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      ownerHostId: NEW_HOST,
      sourceHostId: OLD_HOST,
      ownerUserId: undefined,
      name: undefined,
    });

    const [swapped] = tab.pane().tabInstanceIds;
    const tiles = Object.values(
      useEpicCanvasStore.getState().canvasByTabId,
    ).flatMap((canvas) => Object.values(canvas?.tilesByInstanceId ?? {}));
    expect(
      savedMarkOf(tiles.find((tile) => tile?.instanceId === swapped)),
    ).toMatchObject({ kind: "bot" });
  });

  function moveTabsBackTo(ownerHostId: string): void {
    replaceMovedChatTabsInEpic({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      ownerHostId,
      sourceHostId: null,
      ownerUserId: undefined,
      name: undefined,
    });
  }

  it("drops the picks kept for the moved chat on its other computers, and no others", () => {
    onTestFinished(() => useKeptPicksStore.setState({ byChat: {} }));
    const moved = {
      userId: VIEWER_ID,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: OLD_HOST,
    };
    const onNewHost = { ...moved, hostId: NEW_HOST };
    const otherChat = { ...moved, chatId: "chat-other" };
    for (const chat of [moved, onNewHost, otherChat]) {
      useKeptPicksStore
        .getState()
        .keep(chat, { agent: null, permissionMode: "full_access" }, null, null);
    }

    moveTabsBackTo(NEW_HOST);

    expect(readKeptPicks(moved)).toBeNull();
    expect(readKeptPicks(onNewHost)?.permissionMode).toBe("full_access");
    expect(readKeptPicks(otherChat)?.permissionMode).toBe("full_access");
  });

  it("ends the destination's stale refusal as tabs move back there, and no other session", () => {
    const destination = {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: NEW_HOST,
    };
    const otherChat = { ...destination, chatId: "chat-other" };
    const otherHost = { ...destination, hostId: "host-third" };
    cacheChatSession(destination, "CHAT_NOT_VISIBLE");
    cacheChatSession(otherChat, "CHAT_NOT_VISIBLE");
    cacheChatSession(otherHost, "CHAT_NOT_VISIBLE");

    moveTabsBackTo(NEW_HOST);

    expect(holdsCachedChatSession(destination)).toBe(false);
    expect(holdsCachedChatSession(otherChat)).toBe(true);
    expect(holdsCachedChatSession(otherHost)).toBe(true);
  });

  it.each([null, "CHAT_STORE_UNUSABLE"])(
    "keeps a destination session that closed as %s",
    (fatalCode) => {
      const destination = {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: NEW_HOST,
      };
      cacheChatSession(destination, fatalCode);

      moveTabsBackTo(NEW_HOST);

      expect(holdsCachedChatSession(destination)).toBe(true);
    },
  );

  it("withdraws the old host's stream failure for the chat as its tabs move", () => {
    useAppLocalNotificationsStore.getState().activateIdentity(VIEWER_ID);
    for (const hostId of [OLD_HOST, NEW_HOST]) {
      emitChatStreamErrorNotification({
        hostId,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        details: {
          code: "CONNECTION_LOST",
          reason: "Connection lost",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
    }

    moveTabsBackTo(NEW_HOST);

    expect(
      Object.values(useAppLocalNotificationsStore.getState().byId).map(
        (failure) => failure.originHostId,
      ),
    ).toEqual([NEW_HOST]);
  });

  /** Keeps a live row for `chat`, as its tile does, for a signed-in viewer. */
  function rememberLiveRow(chat: LiveChatKey): void {
    const folders = [liveChatFolder("/repo/app")];
    renderHook(() => useRememberLiveFolders(chat, folders));
  }

  it("drops the moved bot's remembered row, and no other bot's, only when it changes computer", () => {
    const previous = useAuthStore.getState();
    onTestFinished(() => {
      useAuthStore.setState(previous, true);
    });
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: VIEWER_ID,
          userName: "Viewer",
          email: "viewer@example.com",
        },
        contextMetadata: { userId: VIEWER_ID, username: "Viewer" },
      });
    });
    const moved = { epicId: EPIC_ID, chatId: CHAT_ID, hostId: OLD_HOST };
    const other = { ...moved, chatId: "chat-other" };
    rememberLiveRow(moved);
    rememberLiveRow(other);
    const move = (ownerHostId: string): void => {
      replaceMovedChatTabsInEpic({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        ownerHostId,
        sourceHostId: OLD_HOST,
        ownerUserId: undefined,
        name: undefined,
      });
    };

    move(OLD_HOST);
    expect(readLastLiveChat(VIEWER_ID, moved)).not.toBeNull();

    move(NEW_HOST);

    expect(readLastLiveChat(VIEWER_ID, moved)).toBeNull();
    expect(readLastLiveChat(VIEWER_ID, other)).not.toBeNull();
  });

  it("swaps only the tabs bound to the source host when one is named", () => {
    const tab = openTaskTab(
      [chatTab("inst-source", OLD_HOST), chatTab("inst-third", "host-third")],
      "inst-source",
    );

    replaceMovedChatTabsInEpic({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      ownerHostId: NEW_HOST,
      sourceHostId: OLD_HOST,
      ownerUserId: undefined,
      name: undefined,
    });

    const [swapped, third] = tab.pane().tabInstanceIds;
    expect(swapped).not.toBe("inst-source");
    expect(third).toBe("inst-third");
  });
});

describe("patchCachedCloudChatOwnerHost", () => {
  it("moves only this chat's rows of this task from the source host", () => {
    const queryClient = new QueryClient();
    const key = (taskId: string) =>
      cloudChatListQueryKey({
        hostId: OLD_HOST,
        viewerUserId: VIEWER_ID,
        taskId,
      });
    const elsewhere = cloudSays("host-third");
    queryClient.setQueryData(key(EPIC_ID), {
      chats: [cloudSays(OLD_HOST), elsewhere],
    });
    queryClient.setQueryData(key("epic-other"), {
      chats: [cloudSays(OLD_HOST)],
    });

    patchCachedCloudChatOwnerHost({
      queryClient,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      sourceHostId: OLD_HOST,
      ownerHostId: NEW_HOST,
    });

    const owners = (taskId: string) =>
      queryClient
        .getQueryData<ListCloudChatsResponseV16>(key(taskId))
        ?.chats.map((row) => row.ownerHostId);
    expect(owners(EPIC_ID)).toEqual([NEW_HOST, "host-third"]);
    expect(owners("epic-other")).toEqual([OLD_HOST]);
  });
});
