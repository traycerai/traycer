import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { SideConversation } from "@/lib/bots-in-tasks/start-thread";
import {
  submitCapture,
  createChatCapture,
} from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  queuedPromptItem,
  SIDE_CHAT_CONTENT,
  chatHarness,
  chatIsClassic,
  cleanUpQueueEditTileTest,
  renderChatTile,
  resetQueueEditTileTest,
  toastTitles,
  waitForChatTileLoaded,
} from "./chat-tile-queue-edit-harness";

const BOT_ID = "bot-side-thread";
const EMPTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const startThreadMocks = vi.hoisted(() => ({
  sideConversationOf: vi.fn<() => SideConversation>(),
  startFreshThread: vi.fn(),
  openAskedThread: vi.fn(),
}));

vi.mock("@/lib/bots-in-tasks/start-thread", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/bots-in-tasks/start-thread")>()),
  ...startThreadMocks,
}));

beforeEach(() => {
  resetQueueEditTileTest();
  chatIsClassic(true);
  for (const mock of Object.values(startThreadMocks)) mock.mockReset();
});
afterEach(cleanUpQueueEditTileTest);

async function askSideQuestion(content: JsonContent): Promise<boolean> {
  chatHarness.teardown();
  chatHarness.install("owner", [
    queuedPromptItem("queue-untouched", QUEUED_CONTENT),
  ]);
  renderChatTile();
  await waitForChatTileLoaded();
  await waitFor(() => {
    expect(submitCapture.onSideChat).not.toBeNull();
  });
  const onSideChat = submitCapture.onSideChat;
  if (onSideChat === null)
    throw new Error("expected ChatTile to wire onSideChat");
  let accepted = false;
  act(() => {
    accepted = onSideChat({
      command: "btw",
      content,
      settings: QUEUED_SETTINGS,
    });
  });
  return accepted;
}

describe("chat-tile /btw in a bot's or a thread's chat", () => {
  it("a refused side conversation says why, keeps the draft and creates nothing", async () => {
    startThreadMocks.sideConversationOf.mockReturnValue({
      kind: "refused",
      message: "This bot is read-only for now.",
    });

    expect(await askSideQuestion(SIDE_CHAT_CONTENT)).toBe(false);

    expect(toastTitles()).toEqual(["This bot is read-only for now."]);
    expect(createChatCapture.calls).toEqual([]);
  });

  it("a bare /btw in a bot's chat opens a fresh thread of the bot and creates nothing", async () => {
    startThreadMocks.sideConversationOf.mockReturnValue({
      kind: "thread",
      botChatId: BOT_ID,
    });

    expect(await askSideQuestion(EMPTY_CONTENT)).toBe(true);

    expect(startThreadMocks.startFreshThread).toHaveBeenCalledWith(
      EPIC_ID,
      BOT_ID,
    );
    expect(createChatCapture.calls).toEqual([]);
  });

  it("a question creates one thread of the bot and opens its tab on the tile's host", async () => {
    startThreadMocks.sideConversationOf.mockReturnValue({
      kind: "thread",
      botChatId: BOT_ID,
    });

    expect(await askSideQuestion(SIDE_CHAT_CONTENT)).toBe(true);

    expect(createChatCapture.calls).toHaveLength(1);
    const { request } = createChatCapture.calls[0];
    expect(request.parentId).toBe(BOT_ID);
    expect(request.thread).toEqual({
      botChatId: BOT_ID,
      anchorMessageId: null,
      anchorAt: null,
    });
    expect(startThreadMocks.openAskedThread).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: EPIC_ID,
        chatId: request.chatId,
        hostId: CHAT_ARTIFACT.hostId,
      }),
    );
  });
});
