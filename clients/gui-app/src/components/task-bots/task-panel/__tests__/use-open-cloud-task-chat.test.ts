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
  act(() => result.current(chat, "Their bot", "bots"));
}

function tilesOf(tabId: string): ReadonlyArray<EpicCanvasTileRef | undefined> {
  return Object.values(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  );
}

beforeEach(() => {
  settleProcessHostRpcTierPlan(poolEntry);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(cleanup);

describe("useOpenCloudTaskChat", () => {
  it("keeps one tab for a bot pressed before and after its first copy is published", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    store.openBotsPaneTileInTab(
      tabId,
      makePublishedChatTileRef({
        taskId: TASK_ID,
        chatId: "their-bot",
        ownerUserId: "teammate",
        ownerHostId: "their-host",
        name: "Their bot",
        hostId: TEST_HOST_ID,
      }),
    );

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
});
