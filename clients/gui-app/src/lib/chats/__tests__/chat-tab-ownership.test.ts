/**
 * Which computer a moved bot's open tabs follow it to, and what the swap does
 * to the tabs already there.
 */
import { afterEach, describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ListCloudChatsResponseV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  beginChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import {
  patchCachedCloudChatOwnerHost,
  replaceMovedChatTabsInEpic,
  resolveMovedChatOwnerHostId,
  type ResolveMovedChatOwnerInput,
} from "@/lib/chats/chat-tab-ownership";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { cloudRowOwnedBy } from "./cloud-row-fixtures";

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
    Pick<ChatRecordRef, "hostId" | "ownerEpoch" | "pendingMove" | "deltaSeq">
  >,
): Readonly<Record<string, ChatRecordRef>> {
  return Object.fromEntries(
    rows.map((row) => [
      row.hostId,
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
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("resolveMovedChatOwnerHostId", () => {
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

  it("follows the cloud list, but not while it is being read again", () => {
    const cloudChats = [cloudSays(NEW_HOST)];

    expect(ownerFor(OLD_HOST, { cloudChats })).toBe(NEW_HOST);
    expect(
      ownerFor(OLD_HOST, { cloudChats, cloudChatsFetching: true }),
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

  it.each([
    {
      name: "a stale projection against a newer cloud row",
      sources: {
        projectedChat: projectionOn(OLD_HOST, false),
        cloudChats: [cloudSays(NEW_HOST)],
      },
    },
    {
      name: "a live record delta against a stale cloud row",
      sources: {
        projectedChat: projectionOn(NEW_HOST, false),
        chatRecordRefs: recordRefs([
          { hostId: NEW_HOST, ownerEpoch: 1, pendingMove: false, deltaSeq: 4 },
        ]),
        cloudChats: [cloudSays(OLD_HOST)],
      },
    },
  ])(
    "settles in one step and never bounces back, with $name",
    ({ sources }) => {
      expect(ownerFor(OLD_HOST, sources)).toBe(NEW_HOST);
      expect(ownerFor(NEW_HOST, sources)).toBeNull();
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
