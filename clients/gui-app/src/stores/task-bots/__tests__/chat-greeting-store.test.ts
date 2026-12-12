import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CURRENT_PERSIST_VERSION, persistKey, STORE_KEYS } from "@/lib/persist";

const STORAGE_KEY = persistKey(STORE_KEYS.chatGreetings);

async function loadStore(): Promise<
  typeof import("@/stores/task-bots/chat-greeting-store")
> {
  vi.resetModules();
  return import("@/stores/task-bots/chat-greeting-store");
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

function persistedEntry(
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    taskId: "task-1",
    script: "bot",
    at: 1,
    recordedAt: 2,
    opensInTabId: null,
    ...extra,
  };
}

describe("a chat's recorded greeting mode, read from storage", () => {
  it.each([
    ["no mode", {}, "fixed"],
    ["fixed", { mode: "fixed" }, "fixed"],
    ["none", { mode: "none" }, "none"],
    [
      "live whose host started nothing",
      { mode: "live", greetingStarted: false },
      "fixed",
    ],
    [
      "live whose host started it",
      { mode: "live", greetingStarted: true },
      "none",
    ],
    [
      "live whose answer was lost",
      { mode: "live", greetingStarted: null },
      "none",
    ],
    ["live with no answer saved", { mode: "live" }, "none"],
  ] as const)("reads %s as %s", async (_case, extra, expected) => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: { byChatId: { saved: persistedEntry(extra) } },
        version: CURRENT_PERSIST_VERSION,
      }),
    );
    const store = await loadStore();

    expect(store.readChatGreeting("saved")?.mode).toBe(expected);
  });
});

describe("markEmptyBotUngreeted", () => {
  type GreetingStore = typeof import("@/stores/task-bots/chat-greeting-store");

  function record(
    store: GreetingStore,
    input: {
      readonly chatId: string;
      readonly taskId: string;
      readonly script: "bot" | "task";
      readonly mode: "fixed" | "none";
    },
  ): void {
    store.recordChatGreeting({ ...input, at: 1, opensInTabId: null });
  }

  it("turns a bot's fixed greeting of that task to none and keeps the rest of the entry", async () => {
    const store = await loadStore();
    record(store, {
      chatId: "bot-1",
      taskId: "task-1",
      script: "bot",
      mode: "fixed",
    });
    const before = store.readChatGreeting("bot-1");

    store.markEmptyBotUngreeted("task-1", "bot-1");

    expect(store.readChatGreeting("bot-1")).toEqual({
      ...before,
      mode: "none",
    });
  });

  it("leaves the record of another task under the same chat id alone", async () => {
    const store = await loadStore();
    record(store, {
      chatId: "bot-3",
      taskId: "task-1",
      script: "bot",
      mode: "fixed",
    });

    store.markEmptyBotUngreeted("task-2", "bot-3");

    expect(store.readChatGreeting("bot-3")?.mode).toBe("fixed");
  });

  it("leaves a task's greeting and a chat with no entry alone", async () => {
    const store = await loadStore();
    record(store, {
      chatId: "task-chat",
      taskId: "task-1",
      script: "task",
      mode: "fixed",
    });

    store.markEmptyBotUngreeted("task-1", "task-chat");
    store.markEmptyBotUngreeted("task-1", "nobody");

    expect(store.readChatGreeting("task-chat")?.mode).toBe("fixed");
    expect(store.readChatGreeting("nobody")).toBeNull();
  });

  it("keeps a recorded none as it is", async () => {
    const store = await loadStore();
    record(store, {
      chatId: "bot-2",
      taskId: "task-1",
      script: "bot",
      mode: "none",
    });

    store.markEmptyBotUngreeted("task-1", "bot-2");

    expect(store.readChatGreeting("bot-2")?.mode).toBe("none");
  });
});
