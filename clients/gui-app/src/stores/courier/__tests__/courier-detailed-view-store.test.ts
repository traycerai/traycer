import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { refuseChatViewStorage } from "./refuse-view-storage";

/**
 * The bot chats this device shows in Detailed view, and when this device first
 * ran a build with bots in tasks (`botsSince`): the time that tells an old
 * bot from a new one. It is written to this device's storage the moment it is
 * first set, never moved later, and moved only earlier by another window's.
 * The person's explicit choice is kept both ways.
 */

const KEY = persistKey(STORE_KEYS.courierDetailedView);
const NEW_BOTS_KEY = persistKey(STORE_KEYS.courierNewBotsView);

type Stored = {
  readonly detailedChatIds?: Record<string, true>;
  readonly conversationChatIds?: Record<string, true>;
  readonly botsSince?: number | null;
};

type StoreModule = typeof import("../courier-detailed-view-store");

/** What this device's storage holds for the store, or `null`. */
function stored(): Stored | null {
  const raw = localStorage.getItem(KEY);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) return null;
  const state: unknown = Reflect.get(parsed, "state");
  return typeof state === "object" && state !== null ? state : null;
}

function seed(state: Stored): void {
  localStorage.setItem(KEY, JSON.stringify({ state, version: 1 }));
}

/** A reload: a fresh module graph over the same storage, at `at`. */
async function loadAt(at: number): Promise<StoreModule> {
  vi.setSystemTime(at);
  vi.resetModules();
  return import("../courier-detailed-view-store");
}

/** Another window's write reaches this one: its record, as that window wrote it. */
async function anotherWindowWrote(state: Stored): Promise<void> {
  const before = localStorage.getItem(KEY);
  seed(state);
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: KEY,
      oldValue: before,
      newValue: localStorage.getItem(KEY),
    }),
  );
  // The rehydrate is asynchronous; let it finish.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Another window clears this device's record: the key is removed. */
async function anotherWindowCleared(): Promise<void> {
  const before = localStorage.getItem(KEY);
  localStorage.removeItem(KEY);
  window.dispatchEvent(
    new StorageEvent("storage", { key: KEY, oldValue: before, newValue: null }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The `botsSince` this window holds in memory: a toggle writes the whole state out. */
function botsSinceInMemory(store: StoreModule): number | null | undefined {
  store.setCourierDetailedView("probe-chat", true);
  const botsSince = stored()?.botsSince;
  store.setCourierDetailedView("probe-chat", false);
  return botsSince;
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe("courier detailed view store: when this device first ran this build", () => {
  it("sets the time at first load and writes it to storage at once, with no toggle", async () => {
    await loadAt(1_000);

    expect(stored()?.botsSince).toBe(1_000);
  });

  it("keeps the first time across reloads that toggle nothing", async () => {
    await loadAt(1_000);
    await loadAt(2_000);
    await loadAt(3_000);

    expect(stored()?.botsSince).toBe(1_000);
  });

  it("keeps an earlier time held in memory when another window's later one is rehydrated", async () => {
    const store = await loadAt(1_000);

    await anotherWindowWrote({ botsSince: 5_000, detailedChatIds: {} });

    expect(botsSinceInMemory(store)).toBe(1_000);
  });

  it("moves to an earlier time when another window's is earlier", async () => {
    const store = await loadAt(1_000);

    await anotherWindowWrote({ botsSince: 400, detailedChatIds: {} });

    expect(botsSinceInMemory(store)).toBe(400);
  });

  it("reads an older build's record and keeps its Detailed chats, writing the time beside them", async () => {
    seed({ detailedChatIds: { c: true } });

    const store = await loadAt(7_000);
    const { result } = renderHook(() => store.useCourierDetailedView("c"));

    expect(result.current).toBe(true);
    expect(stored()).toMatchObject({
      detailedChatIds: { c: true },
      botsSince: 7_000,
    });
  });
});

describe("courier detailed view store: after the record is cleared", () => {
  it("records a new time at once, as a reload would: the cleared device starts again", async () => {
    await loadAt(1_000);
    expect(stored()?.botsSince).toBe(1_000);

    vi.setSystemTime(9_000);
    await anotherWindowCleared();

    expect(stored()?.botsSince).toBe(9_000);
  });
});

describe("courier detailed view store: the person's choice, both ways", () => {
  it("remembers a conversation choice across a reload, and Detailed puts it back", async () => {
    const store = await loadAt(1_000);

    store.setCourierDetailedView("chat-1", false);
    expect(stored()?.conversationChatIds).toEqual({ "chat-1": true });
    expect(stored()?.detailedChatIds ?? {}).toEqual({});

    const reloaded = await loadAt(2_000);
    expect(stored()?.conversationChatIds).toEqual({ "chat-1": true });

    reloaded.setCourierDetailedView("chat-1", true);
    expect(stored()?.detailedChatIds).toEqual({ "chat-1": true });
    expect(stored()?.conversationChatIds ?? {}).toEqual({});
  });

  it("moves a Detailed choice to conversation, and keeps other chats' choices", async () => {
    const store = await loadAt(1_000);
    store.setCourierDetailedView("chat-1", true);
    store.setCourierDetailedView("chat-2", true);

    store.setCourierDetailedView("chat-1", false);

    expect(stored()?.detailedChatIds).toEqual({ "chat-2": true });
    expect(stored()?.conversationChatIds).toEqual({ "chat-1": true });
  });
});

/** What this device's storage holds for the new-bots default, or `null`. */
function storedNewBotsDefault(): unknown {
  const raw = localStorage.getItem(NEW_BOTS_KEY);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) return null;
  const state: unknown = Reflect.get(parsed, "state");
  return typeof state === "object" && state !== null
    ? Reflect.get(state, "detailed")
    : null;
}

describe("courier detailed view store: the view new bots start in", () => {
  it("keeps a Detailed default across a reload, in its own record", async () => {
    const store = await loadAt(1_000);
    store.setNewBotsDetailedView(true);
    expect(storedNewBotsDefault()).toBe(true);
    expect(stored()).not.toHaveProperty("newBotsDetailed");

    const reloaded = await loadAt(2_000);
    const { result } = renderHook(() => reloaded.useNewBotsDetailedView());

    expect(result.current).toBe(true);
  });

  it("reads a persisted value that is not true as Focused", async () => {
    localStorage.setItem(
      NEW_BOTS_KEY,
      JSON.stringify({ state: { detailed: "yes" }, version: 1 }),
    );

    const store = await loadAt(1_000);
    const { result } = renderHook(() => store.useNewBotsDetailedView());

    expect(result.current).toBe(false);
  });

  it("starts a new bot in Detailed only when asked to, writes nothing for Focused, and keeps a chat's own choice", async () => {
    const store = await loadAt(1_000);

    store.startNewBotInView("focused-bot", false);
    expect(stored()?.detailedChatIds ?? {}).toEqual({});
    expect(stored()?.conversationChatIds ?? {}).toEqual({});

    store.startNewBotInView("detailed-bot", true);
    expect(stored()?.detailedChatIds).toEqual({ "detailed-bot": true });

    store.setCourierDetailedView("chosen-bot", false);
    store.startNewBotInView("chosen-bot", true);
    expect(stored()?.detailedChatIds).toEqual({ "detailed-bot": true });
    expect(stored()?.conversationChatIds).toEqual({ "chosen-bot": true });
  });

  it("sets the chat and the default together from a bot nothing has been written in", async () => {
    const store = await loadAt(1_000);

    store.setUnwrittenBotDetailedView("empty-bot", true);

    expect(stored()?.detailedChatIds).toEqual({ "empty-bot": true });
    expect(storedNewBotsDefault()).toBe(true);
  });
});

/**
 * Two windows of one device write before either has heard of the other's
 * write: no storage event is delivered between them. Each is a module graph of
 * its own over the shared storage, loaded before either writes.
 */
describe("courier detailed view store: two windows writing before they hear of each other", () => {
  async function twoWindows(): Promise<{
    readonly a: StoreModule;
    readonly b: StoreModule;
  }> {
    const a = await loadAt(1_000);
    const b = await loadAt(1_000);
    return { a, b };
  }

  it("keeps a chat's choice made in one window when the other sets the new-bots default", async () => {
    const { a, b } = await twoWindows();

    a.setCourierDetailedView("already-open", true);
    b.setNewBotsDetailedView(true);

    const reloaded = await loadAt(2_000);
    const { result } = renderHook(() => ({
      chat: reloaded.useCourierDetailedView("already-open"),
      newBots: reloaded.useNewBotsDetailedView(),
    }));
    expect(result.current).toEqual({ chat: true, newBots: true });
  });

  it("keeps the new-bots default set in one window when the other writes a chat's choice", async () => {
    const { a, b } = await twoWindows();

    b.setNewBotsDetailedView(true);
    a.setCourierDetailedView("already-open", true);

    const reloaded = await loadAt(2_000);
    const { result } = renderHook(() => ({
      chat: reloaded.useCourierDetailedView("already-open"),
      newBots: reloaded.useNewBotsDetailedView(),
    }));
    expect(result.current).toEqual({ chat: true, newBots: true });
  });
});

/**
 * A chat's view save that storage refused stays this window's pick: a later
 * write for another chat, and a re-read of the stored record, lay it over the
 * older record that is still stored.
 */
describe("courier detailed view store: a view pick storage refused", () => {
  const refuseEveryWrite = (): (() => void) =>
    refuseChatViewStorage(() => true);

  function viewOf(store: StoreModule, chatId: string): boolean {
    return renderHook(() => store.useCourierDetailedView(chatId)).result
      .current;
  }

  /** A chat saved as Detailed, then switched to Focused while storage refuses. */
  async function focusedWhileRefused(): Promise<{
    readonly store: StoreModule;
    readonly allowWrites: () => void;
  }> {
    const store = await loadAt(1_000);
    store.setCourierDetailedView("chat-a", true);
    expect(stored()?.detailedChatIds).toEqual({ "chat-a": true });
    const allowWrites = refuseEveryWrite();
    store.setCourierDetailedView("chat-a", false);
    expect(viewOf(store, "chat-a")).toBe(false);
    return { store, allowWrites };
  }

  it("stays Focused when a new bot is started in Detailed while storage still refuses", async () => {
    const { store, allowWrites } = await focusedWhileRefused();
    try {
      store.startNewBotInView("chat-b", true);
    } finally {
      allowWrites();
    }

    expect(viewOf(store, "chat-a")).toBe(false);
    expect(viewOf(store, "chat-b")).toBe(true);
  });

  it("stays Focused, and is saved, when storage takes the next write", async () => {
    const { store, allowWrites } = await focusedWhileRefused();
    allowWrites();

    store.startNewBotInView("chat-b", true);

    expect(viewOf(store, "chat-a")).toBe(false);
    expect(stored()?.conversationChatIds).toEqual({ "chat-a": true });
    expect(stored()?.detailedChatIds).toEqual({ "chat-b": true });
  });

  it("stays Focused through another window's record, which is still taken in for its other chats", async () => {
    const { store, allowWrites } = await focusedWhileRefused();
    allowWrites();

    await anotherWindowWrote({
      detailedChatIds: { "chat-a": true, "chat-c": true },
      botsSince: 1_000,
    });

    expect(viewOf(store, "chat-a")).toBe(false);
    expect(viewOf(store, "chat-c")).toBe(true);
  });

  it("keeps another window's later choice for the chat through an unrelated new bot, though this window's own pick for it was never saved", async () => {
    const store = await loadAt(1_000);
    const allowWrites = refuseEveryWrite();
    try {
      store.setCourierDetailedView("chat-x", true);
    } finally {
      allowWrites();
    }
    expect(stored()?.detailedChatIds ?? {}).toEqual({});

    // The other window saves Detailed for the chat, then Focused; both
    // records reach this window.
    await anotherWindowWrote({
      detailedChatIds: { "chat-x": true },
      botsSince: 1_000,
    });
    await anotherWindowWrote({
      conversationChatIds: { "chat-x": true },
      botsSince: 1_000,
    });
    store.startNewBotInView("chat-y", true);

    expect(stored()?.conversationChatIds).toEqual({ "chat-x": true });
    expect(viewOf(store, "chat-x")).toBe(false);
    expect(viewOf(store, "chat-y")).toBe(true);
  });
});
