import { describe, expect, it, onTestFinished, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import {
  applyCloudChatSharingDefault,
  invalidateCloudChatViewerScope,
  reconcileCloudChatSummary,
} from "@/lib/chats/cloud-chat-visibility-cache";
import { cloudChatQueryKeys } from "@/lib/query-keys/cloud-chat-query-keys";

import { useAuthStore } from "@/stores/auth/auth-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const HOST_ID = "host-1";
const VIEWER = "user-1";
const TASK = "task-1";

function summary(
  chatId: string,
  visibility: "private" | "task",
  ownerUserId: string,
): CloudChatSummaryV16 {
  return {
    identity: { taskId: TASK, chatId, ownerUserId },
    ownerHostId: HOST_ID,
    createdAt: 1,
    visibility,
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: 1,
    throughRecordSeq: null,
    isOwnedByViewer: ownerUserId === VIEWER,
  };
}

function listKey() {
  return cloudChatListQueryKey({
    hostId: HOST_ID,
    viewerUserId: VIEWER,
    taskId: TASK,
  });
}

describe("reconcileCloudChatSummary", () => {
  it("leaves the last read intact while patching a cached row", () => {
    const queryClient = new QueryClient();
    const lastRead = {
      chats: [summary("chat-1", "private", VIEWER)],
      askedIn: 17,
      askedAt: 1234,
      failuresBefore: 3,
    };
    queryClient.setQueryData(listKey(), {
      chats: [summary("chat-1", "private", VIEWER)],
      lastRead,
    });

    reconcileCloudChatSummary(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      chats: [summary("chat-1", "task", VIEWER)],
    });

    expect(queryClient.getQueryData(listKey())).toEqual({
      chats: [summary("chat-1", "task", VIEWER)],
      lastRead,
    });
  });

  it("replaces the matching identity triple in the viewer's list cache", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(listKey(), {
      chats: [
        summary("chat-1", "private", VIEWER),
        summary("chat-2", "task", VIEWER),
      ],
    });

    reconcileCloudChatSummary(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      chats: [summary("chat-1", "task", VIEWER)],
    });

    expect(queryClient.getQueryData(listKey())).toEqual({
      chats: [
        summary("chat-1", "task", VIEWER),
        summary("chat-2", "task", VIEWER),
      ],
    });
  });

  it("folds every returned row in one cache write and keeps list-only keys", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(listKey(), {
      chats: [
        {
          ...summary("bot-1", "task", VIEWER),
          chatKind: "bot",
          ownVisibility: "task",
        },
        {
          ...summary("thread-1", "task", VIEWER),
          chatKind: "thread",
          threadOf: "bot-1",
          ownVisibility: "task",
        },
      ],
    });
    const setQueryData = vi.spyOn(queryClient, "setQueryData");

    reconcileCloudChatSummary(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      chats: [
        summary("thread-1", "private", VIEWER),
        { ...summary("bot-1", "private", VIEWER), ownVisibility: "private" },
      ],
    });

    expect(setQueryData).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(listKey())).toEqual({
      chats: [
        {
          ...summary("bot-1", "private", VIEWER),
          chatKind: "bot",
          ownVisibility: "private",
        },
        {
          ...summary("thread-1", "private", VIEWER),
          chatKind: "thread",
          threadOf: "bot-1",
          ownVisibility: "task",
        },
      ],
    });
  });

  it("stamps inserted rows only from their exact held record", () => {
    const queryClient = new QueryClient();
    const kept = summary("kept", "private", VIEWER);
    const matching = summary("matching", "task", VIEWER);
    const otherHost = summary("other-host", "task", VIEWER);
    const otherOwner = summary("other-owner", "task", VIEWER);
    queryClient.setQueryData(listKey(), {
      chats: [{ ...kept, publicId: "kept-public" }],
    });

    const auth = useAuthStore.getState();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER, username: VIEWER },
    });
    onTestFinished(() => useAuthStore.setState(auth, true));
    const registry = __getOpenEpicRegistryForTests();
    const handle = openStoreForTest({
      epicId: TASK,
      userId: VIEWER,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    registry.acquire(TASK, () => handle);
    onTestFinished(() => {
      registry.disposeAll();
      handle.dispose();
    });
    handle.store.getState().applyChatRecordRefs(
      [
        {
          chatId: matching.identity.chatId,
          originHostId: HOST_ID,
          ownerUserId: VIEWER,
        },
        {
          chatId: otherHost.identity.chatId,
          originHostId: "host-2",
          ownerUserId: VIEWER,
        },
        {
          chatId: otherOwner.identity.chatId,
          originHostId: HOST_ID,
          ownerUserId: "user-2",
        },
      ].map((record) => ({
        ...record,
        title: record.chatId,
        publicId: `${record.chatId}-public`,
        ownerEpoch: 0,
        pendingMove: false,
        runSettingsSummary: null,
      })),
      null,
      true,
      VIEWER,
    );

    reconcileCloudChatSummary(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      chats: [{ ...kept, visibility: "task" }, matching, otherHost, otherOwner],
    });

    expect(queryClient.getQueryData(listKey())).toEqual({
      chats: [
        { ...kept, visibility: "task", publicId: "kept-public" },
        { ...matching, publicId: "matching-public" },
        { ...otherHost, publicId: null },
        { ...otherOwner, publicId: null },
      ],
    });
  });

  it("keeps the list's sharingDefault when it folds rows in", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(listKey(), {
      sharingDefault: "task",
      chats: [summary("chat-1", "private", VIEWER)],
    });

    reconcileCloudChatSummary(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      chats: [summary("chat-1", "task", VIEWER)],
    });

    expect(queryClient.getQueryData(listKey())).toEqual({
      sharingDefault: "task",
      chats: [summary("chat-1", "task", VIEWER)],
    });
  });

  it("does not touch another viewer's cache slot", () => {
    const queryClient = new QueryClient();
    const otherKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "other-user",
      taskId: TASK,
    });
    queryClient.setQueryData(otherKey, {
      chats: [summary("chat-1", "private", VIEWER)],
    });

    reconcileCloudChatSummary(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      chats: [summary("chat-1", "task", VIEWER)],
    });

    expect(queryClient.getQueryData(otherKey)).toEqual({
      chats: [summary("chat-1", "private", VIEWER)],
    });
  });
});

describe("applyCloudChatSharingDefault", () => {
  it("rewrites only the viewer's own rows", () => {
    const queryClient = new QueryClient();
    const foreign = summary("chat-foreign", "task", "someone-else");
    queryClient.setQueryData(listKey(), {
      chats: [summary("chat-1", "private", VIEWER), foreign],
    });

    applyCloudChatSharingDefault(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      visibility: "task",
      applyToExisting: true,
    });

    expect(queryClient.getQueryData(listKey())).toEqual({
      chats: [summary("chat-1", "task", VIEWER), foreign],
    });
  });

  it("states the written default only where the cached list already has one", () => {
    const queryClient = new QueryClient();
    const own = summary("chat-1", "private", VIEWER);
    const withDefault = { sharingDefault: "private", chats: [own] };
    queryClient.setQueryData(listKey(), withDefault);

    applyCloudChatSharingDefault(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      visibility: "task",
      applyToExisting: false,
    });
    expect(queryClient.getQueryData(listKey())).toEqual({
      sharingDefault: "task",
      chats: [own],
    });

    queryClient.setQueryData(listKey(), { chats: [own] });
    applyCloudChatSharingDefault(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      visibility: "task",
      applyToExisting: false,
    });
    expect(queryClient.getQueryData(listKey())).toEqual({ chats: [own] });
  });

  it("patches own rows only when applyToExisting, and keeps the default's list", () => {
    const queryClient = new QueryClient();
    const own = summary("chat-1", "private", VIEWER);
    queryClient.setQueryData(listKey(), {
      sharingDefault: "private",
      chats: [own],
    });

    applyCloudChatSharingDefault(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      visibility: "task",
      applyToExisting: true,
    });

    expect(queryClient.getQueryData(listKey())).toEqual({
      sharingDefault: "task",
      chats: [{ ...own, visibility: "task" }],
    });
  });

  it("moves ownVisibility with the master toggle: Share all clears every row, Make all private only the bots'", () => {
    const queryClient = new QueryClient();
    const rows: CloudChatSummaryV16[] = [
      {
        ...summary("bot-1", "task", VIEWER),
        chatKind: "bot",
        ownVisibility: "task",
      },
      {
        ...summary("thread-1", "task", VIEWER),
        chatKind: "thread",
        threadOf: "bot-1",
        ownVisibility: "task",
      },
      {
        ...summary("thread-2", "private", VIEWER),
        chatKind: "thread",
        threadOf: "bot-1",
        ownVisibility: "private",
      },
      summary("legacy", "task", VIEWER),
    ];
    queryClient.setQueryData(listKey(), { chats: rows });

    applyCloudChatSharingDefault(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      visibility: "private",
      applyToExisting: true,
    });

    expect(queryClient.getQueryData(listKey())).toEqual({
      chats: [
        { ...rows[0], visibility: "private", ownVisibility: "private" },
        { ...rows[1], visibility: "private", ownVisibility: "task" },
        { ...rows[2], visibility: "private", ownVisibility: "private" },
        { ...rows[3], visibility: "private" },
      ],
    });

    applyCloudChatSharingDefault(queryClient, {
      hostId: HOST_ID,
      viewerUserId: VIEWER,
      taskId: TASK,
      visibility: "task",
      applyToExisting: true,
    });

    expect(queryClient.getQueryData(listKey())).toEqual({
      chats: [
        { ...rows[0], visibility: "task", ownVisibility: "task" },
        { ...rows[1], visibility: "task", ownVisibility: "task" },
        { ...rows[2], visibility: "task", ownVisibility: "task" },
        { ...rows[3], visibility: "task" },
      ],
    });
  });
});

describe("invalidateCloudChatViewerScope", () => {
  it("invalidates the viewer-scoped cloud-chat prefix", () => {
    const queryClient = new QueryClient();
    const invalidateQueries = vi
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue();

    invalidateCloudChatViewerScope(queryClient, HOST_ID, VIEWER);

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: cloudChatQueryKeys.scope(HOST_ID, VIEWER),
    });
  });
});
