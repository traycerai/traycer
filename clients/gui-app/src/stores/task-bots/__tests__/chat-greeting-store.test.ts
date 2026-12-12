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

describe("a chat's recorded greeting mode", () => {
  it("reads an entry saved before live greetings as the fixed greeting, and keeps a saved live one", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          byChatId: {
            old: {
              taskId: "task-1",
              script: "bot",
              at: 1,
              recordedAt: 2,
              opensInTabId: null,
            },
            current: {
              taskId: "task-1",
              script: "bot",
              mode: "live",
              at: 1,
              recordedAt: 2,
              opensInTabId: null,
            },
          },
        },
        version: CURRENT_PERSIST_VERSION,
      }),
    );
    const store = await loadStore();

    expect(store.readChatGreeting("old")?.mode).toBe("fixed");
    expect(store.readChatGreeting("current")?.mode).toBe("live");
  });

  it("markChatGreetingFixed turns a live greeting fixed and nothing turns it live again", async () => {
    const store = await loadStore();
    store.recordChatGreeting({
      chatId: "chat-1",
      taskId: "task-1",
      script: "bot",
      mode: "live",
      at: 1,
      opensInTabId: null,
    });

    store.markChatGreetingFixed("chat-1");
    expect(store.readChatGreeting("chat-1")?.mode).toBe("fixed");

    store.markChatGreetingFixed("chat-1");
    expect(store.readChatGreeting("chat-1")?.mode).toBe("fixed");
  });

  it("markChatGreetingFixed records nothing for a chat with no greeting", async () => {
    const store = await loadStore();

    store.markChatGreetingFixed("chat-none");

    expect(store.readChatGreeting("chat-none")).toBeNull();
  });
});
