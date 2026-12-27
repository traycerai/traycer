/**
 * A teammate's bot opened from its row over the real tile builders, panes and
 * canvas, in a build where Traycer cloud serves chats.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOpenCloudTaskChat } from "@/components/task-bots/task-panel/use-open-cloud-task-chat";
import {
  CHAT_A,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { queryClient } from "@/lib/query-client";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => TEST_HOST_ID,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));

const TASK_ID = "cloud-open-task";
const UNPUBLISHED_BOT: CloudChatSummaryV13 = {
  identity: {
    taskId: TASK_ID,
    chatId: "their-bot",
    ownerUserId: "teammate",
  },
  ownerHostId: "their-host",
  createdAt: 1,
  visibility: "task",
  title: "Their bot",
  isTitleEditedByUser: false,
  parentChatId: null,
  chatKind: "bot",
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 1,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: false,
};
const PUBLISHED_BOT: CloudChatSummaryV13 = {
  ...UNPUBLISHED_BOT,
  headSha256: "a".repeat(64),
  publishedAt: 2,
};

function pressRow(chat: CloudChatSummaryV13): void {
  const { result } = renderHook(() => useOpenCloudTaskChat(TASK_ID, null));
  act(() => {
    result.current(chat, "Their bot", "bots");
  });
}

function tilesOf(tabId: string): ReadonlyArray<EpicCanvasTileRef | undefined> {
  return Object.values(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  );
}

function selectedInstanceIds(tabId: string): ReadonlyArray<string | null> {
  const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null;
  return collectPanes(root).map((pane) => pane.activeTabId);
}

const SAVED_COPY = makePublishedChatTileRef({
  taskId: TASK_ID,
  chatId: "their-bot",
  ownerUserId: "teammate",
  ownerHostId: "their-host",
  name: "Their bot",
  hostId: TEST_HOST_ID,
});

beforeEach(() => {
  settleProcessHostRpcTierPlan(poolEntry);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("useOpenCloudTaskChat", () => {
  it("keeps one tab for a bot pressed before and after its first copy is published", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    store.openBotsPaneTileInTab(tabId, SAVED_COPY);

    pressRow(UNPUBLISHED_BOT);
    const [opened] = tilesOf(tabId);
    expect(opened).toMatchObject({ type: "chat", id: "their-bot" });
    expect(opened).not.toHaveProperty("ownerUserId");

    store.openBotsPaneTileInTab(tabId, CHAT_A);
    pressRow(PUBLISHED_BOT);

    expect(tilesOf(tabId).filter((tile) => tile?.id === "their-bot")).toEqual([
      { ...opened, ownerUserId: "teammate", chatMark: undefined },
    ]);
  });

  it("keeps the older chat tab of a layout that also holds the bot's copy", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    store.openBotsPaneTileInTab(tabId, SAVED_COPY);
    store.openBotsPaneTileInTab(tabId, {
      id: "their-bot",
      instanceId: "pre-head",
      type: "chat",
      name: "Their bot",
      hostId: "their-host",
    });
    store.openBotsPaneTileInTab(tabId, CHAT_A);
    expect(tilesOf(tabId)).toHaveLength(3);

    pressRow(PUBLISHED_BOT);

    expect(tilesOf(tabId)).toMatchObject([
      { instanceId: "pre-head", ownerUserId: "teammate" },
      { id: CHAT_A.id },
    ]);
    expect(selectedInstanceIds(tabId)).toEqual(["pre-head"]);
  });

  it.each([
    { savedPublicId: "another-public-id", stamped: false },
    { savedPublicId: null, stamped: true },
    { savedPublicId: "claimed-public-id", stamped: true },
  ])(
    "stamps the saved tile with public ID $savedPublicId only when compatible",
    ({ savedPublicId, stamped }) => {
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab(TASK_ID, "Task");
      const instanceId = "saved-before-publication";
      store.openBotsPaneTileInTab(tabId, {
        id: "their-bot",
        instanceId,
        type: "chat",
        name: "Their bot",
        hostId: "their-host",
        ...(savedPublicId === null ? {} : { publicId: savedPublicId }),
      });
      const listed = { ...PUBLISHED_BOT, publicId: "claimed-public-id" };

      pressRow(listed);

      const held = tilesOf(tabId).find(
        (tile) => tile?.instanceId === instanceId,
      );
      expect(held).toBeDefined();
      expect(held).toMatchObject(
        stamped ? { ownerUserId: "teammate" } : { publicId: savedPublicId },
      );
      if (!stamped) expect(held).not.toHaveProperty("ownerUserId");
      expect(held && "publicId" in held ? held.publicId : null).toBe(
        savedPublicId,
      );
    },
  );

  it("keeps the personal and team chats apart at the same storage address", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    const team = {
      ...PUBLISHED_BOT,
      identity: { ...PUBLISHED_BOT.identity, ownerUserId: "env_team" },
      publicId: "team-public-id",
    };
    const personal = { ...PUBLISHED_BOT, publicId: "personal-public-id" };
    const saved = {
      id: personal.identity.chatId,
      instanceId: "personal-tab",
      type: "chat",
      name: "Personal",
      hostId: personal.ownerHostId,
      ownerUserId: personal.identity.ownerUserId,
    } as const;
    store.openBotsPaneTileInTab(tabId, saved);

    pressRow(team);

    expect(tilesOf(tabId)).toMatchObject([
      saved,
      { ownerUserId: "env_team", publicId: "team-public-id" },
    ]);
    expect(tilesOf(tabId)[0]).not.toHaveProperty("publicId");
  });

  it("uses the legacy owner stamp without giving the saved tab a public ID", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    const personal = { ...PUBLISHED_BOT, publicId: "personal-public-id" };
    const team = {
      ...personal,
      identity: { ...personal.identity, ownerUserId: "env_team" },
      publicId: "team-public-id",
    };
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId: personal.ownerHostId,
        viewerUserId: "viewer",
        taskId: TASK_ID,
      }),
      { chats: [personal, team] },
    );
    const saved = {
      id: personal.identity.chatId,
      instanceId: "legacy-tab",
      type: "chat",
      name: "Before publication",
      hostId: personal.ownerHostId,
    } as const;
    store.openBotsPaneTileInTab(tabId, saved);

    pressRow(personal);

    expect(tilesOf(tabId)).toEqual([
      {
        ...saved,
        ownerUserId: personal.identity.ownerUserId,
        chatMark: undefined,
      },
    ]);
    expect(selectedInstanceIds(tabId)).toEqual([saved.instanceId]);
  });

  it("shows the bot's copy, not the tab another owner holds at its address", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    store.openBotsPaneTileInTab(tabId, SAVED_COPY);
    store.openBotsPaneTileInTab(tabId, {
      id: "their-bot",
      instanceId: "other-owner",
      type: "chat",
      name: "Another owner's",
      hostId: "their-host",
      ownerUserId: "someone-else",
      publicId: "other-owner-public-id",
    });

    pressRow(UNPUBLISHED_BOT);

    expect(tilesOf(tabId)).toMatchObject([
      { type: "published-chat", ownerUserId: "teammate" },
      { instanceId: "other-owner", ownerUserId: "someone-else" },
    ]);
    expect(selectedInstanceIds(tabId)).toEqual([SAVED_COPY.instanceId]);
  });
});
