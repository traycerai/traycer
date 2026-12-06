import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { persistKey, STORE_KEYS } from "@/lib/persist";

/**
 * The bot chats this device shows in Detailed view, and when this device first
 * ran a build with bots in tasks (`botsSince`): the time that tells an old
 * bot from a new one. It is written to this device's storage the moment it is
 * first set, never moved later, and moved only earlier by another window's.
 * The person's explicit choice is kept both ways.
 */

const KEY = persistKey(STORE_KEYS.courierDetailedView);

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
