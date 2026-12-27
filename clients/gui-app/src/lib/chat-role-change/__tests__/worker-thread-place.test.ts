import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { workerThreadPlace } from "@/lib/chat-role-change/worker-thread-place";
import type { TaskChatCensusState } from "@/lib/bots-in-tasks/task-chat-census";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const bot = chatProjection("bot", { chatKind: "bot" });

function thread(
  id: string,
  originThreadId: string | null,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    chatKind: "thread",
    threadOf: "bot",
    parentId: "bot",
    originThreadId,
    ...overrides,
  });
}

function worker(parentId: string): ChatProjection {
  return chatProjection("worker", { chatKind: "agent", parentId });
}

function task(chats: readonly ChatProjection[]): TaskChatCensusState {
  return {
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
  };
}

function under(parentChatId: string) {
  return { kind: "thread", botChatId: "bot", parentChatId };
}

describe("where a worker goes as a thread", () => {
  it.each([
    {
      which: "the next thread above",
      chats: [
        bot,
        thread("upper", null, {}),
        thread("nearest", "upper", { archivedAt: 1 }),
        worker("nearest"),
      ],
      place: under("upper"),
    },
    {
      which: "its bot",
      chats: [
        bot,
        thread("nearest", null, { archivedAt: 1 }),
        worker("nearest"),
      ],
      place: under("bot"),
    },
  ])("is under $which when the nearest thread is archived", (given) => {
    expect(workerThreadPlace(task(given.chats), "worker")).toEqual(given.place);
  });

  it("is nowhere while the bot is on another computer", () => {
    const chats = [{ ...bot, hostId: "host-b" }, worker("bot")];

    expect(workerThreadPlace(task(chats), "worker")).toBeNull();
  });

  it("is found also when the chats above the worker loop", () => {
    const chats = [
      bot,
      thread("looped", "worker", { archivedAt: 1 }),
      worker("looped"),
    ];

    expect(workerThreadPlace(task(chats), "worker")).toEqual(under("bot"));
  });
});
