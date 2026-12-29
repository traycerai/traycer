import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  refuseChatViewStorage,
  refuseViewStorage,
} from "./refuse-view-storage";

/**
 * The bot chats this device shows in Detailed view or Focused conversation
 * view, persisted per explicit choice.
 */

const KEY = persistKey(STORE_KEYS.courierDetailedView);
const NEW_BOTS_KEY = persistKey(STORE_KEYS.courierNewBotsView);

type Stored = {
  readonly detailedChatIds?: Record<string, true>;
  readonly conversationChatIds?: Record<string, true>;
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

// These hooks have a large graph of their own, so every reload below shares one
// copy of them. The one module in it that reads the store under test is left
// out: the copy would keep a store of its own.
vi.mock("@/lib/chats/transcript-index-to-open", () => ({
  transcriptIndexToOpen: () => {
    throw new Error("This test opens no transcript");
  },
}));
const historyFact = await vi.hoisted(
  () => import("@/components/courier/chat-history-fact"),
);
vi.mock("@/components/courier/chat-history-fact", () => historyFact);

/** A reload: a fresh copy of the store's modules over the same storage. */
async function loadStore(): Promise<StoreModule> {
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

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe("courier detailed view store: the person's choice, both ways", () => {
  it("reads an older build's record and keeps its Detailed chats", async () => {
    seed({ detailedChatIds: { c: true } });

    const store = await loadStore();
    const { result } = renderHook(() => store.useCourierDetailedView("c"));

    expect(result.current).toBe(true);
  });

  it("remembers a conversation choice across a reload, and Detailed puts it back", async () => {
    const store = await loadStore();

    store.setCourierDetailedView("chat-1", false);
    expect(stored()?.conversationChatIds).toEqual({ "chat-1": true });
    expect(stored()?.detailedChatIds ?? {}).toEqual({});

    const reloaded = await loadStore();
    expect(stored()?.conversationChatIds).toEqual({ "chat-1": true });

    reloaded.setCourierDetailedView("chat-1", true);
    expect(stored()?.detailedChatIds).toEqual({ "chat-1": true });
    expect(stored()?.conversationChatIds ?? {}).toEqual({});
  });

  it("moves a Detailed choice to conversation, and keeps other chats' choices", async () => {
    const store = await loadStore();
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

describe("courier detailed view store: the device default", () => {
  it("applies the default to an unchosen chat, preserves a Focused choice, and stores no chat choice for the default", async () => {
    const store = await loadStore();
    store.setDefaultDetailedView(true);
    store.setCourierDetailedView("focused-chat", false);

    const { result } = renderHook(() => ({
      neverSwitched: store.useCourierDetailedView("never-switched"),
      focused: store.useCourierDetailedView("focused-chat"),
    }));

    expect(result.current).toEqual({ neverSwitched: true, focused: false });
    expect(stored()?.detailedChatIds ?? {}).toEqual({});
    expect(stored()?.conversationChatIds).toEqual({ "focused-chat": true });

    act(() => store.setDefaultDetailedView(false));
    expect(result.current.neverSwitched).toBe(false);
    expect(result.current.focused).toBe(false);
  });

  it("keeps a prior build's per-chat Detailed choice when the default is Focused", async () => {
    seed({ detailedChatIds: { "legacy-chat": true } });
    const store = await loadStore();
    store.setDefaultDetailedView(false);

    const { result } = renderHook(() =>
      store.useCourierDetailedView("legacy-chat"),
    );

    expect(result.current).toBe(true);
  });

  it("keeps eye choices across reloads while an unchosen chat follows default changes", async () => {
    const store = await loadStore();
    store.setDefaultDetailedView(true);
    store.setCourierDetailedView("kept-focused", false);
    let reloaded = await loadStore();
    const { result } = renderHook(() => ({
      focused: reloaded.useCourierDetailedView("kept-focused"),
      defaulted: reloaded.useCourierDetailedView("never-switched"),
    }));

    expect(result.current).toEqual({ focused: false, defaulted: true });
    act(() => reloaded.setDefaultDetailedView(false));
    expect(result.current).toEqual({ focused: false, defaulted: false });
    act(() => reloaded.setDefaultDetailedView(true));
    expect(result.current).toEqual({ focused: false, defaulted: true });

    reloaded.setCourierDetailedView("kept-detailed", true);
    reloaded = await loadStore();
    const afterReload = renderHook(() => ({
      focused: reloaded.useCourierDetailedView("kept-focused"),
      detailed: reloaded.useCourierDetailedView("kept-detailed"),
    }));
    expect(afterReload.result.current).toEqual({
      focused: false,
      detailed: true,
    });
  });

  it("loads the older new-bots key as the default before the first render", async () => {
    localStorage.setItem(
      NEW_BOTS_KEY,
      JSON.stringify({ state: { detailed: true }, version: 1 }),
    );
    const store = await loadStore();

    const { result } = renderHook(() =>
      store.useCourierDetailedView("first-frame"),
    );

    expect(result.current).toBe(true);
  });

  it("applies another window's default live only to chats with no per-chat choice", async () => {
    const store = await loadStore();
    store.setCourierDetailedView("switched-chat", false);
    const { result } = renderHook(() => ({
      neverSwitched: store.useCourierDetailedView("never-switched"),
      switched: store.useCourierDetailedView("switched-chat"),
    }));

    const before = localStorage.getItem(NEW_BOTS_KEY);
    localStorage.setItem(
      NEW_BOTS_KEY,
      JSON.stringify({ state: { detailed: true }, version: 1 }),
    );
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: NEW_BOTS_KEY,
          oldValue: before,
          newValue: localStorage.getItem(NEW_BOTS_KEY),
        }),
      );
    });
    await waitFor(() =>
      expect(result.current).toEqual({ neverSwitched: true, switched: false }),
    );
  });

  it("applies a default in this window when storage refuses the write", async () => {
    const store = await loadStore();
    const allowWrites = refuseViewStorage();
    try {
      store.setDefaultDetailedView(true);
    } finally {
      allowWrites();
    }

    expect(
      renderHook(() => store.useDefaultDetailedView()).result.current,
    ).toBe(true);
  });

  it("keeps a Detailed default across a reload, in its own record", async () => {
    const store = await loadStore();
    store.setDefaultDetailedView(true);
    expect(storedNewBotsDefault()).toBe(true);
    expect(stored()).toBeNull();

    const reloaded = await loadStore();
    const { result } = renderHook(() => reloaded.useDefaultDetailedView());

    expect(result.current).toBe(true);
  });

  it("reads a persisted value that is not true as Focused", async () => {
    localStorage.setItem(
      NEW_BOTS_KEY,
      JSON.stringify({ state: { detailed: "yes" }, version: 1 }),
    );

    const store = await loadStore();
    const { result } = renderHook(() => store.useDefaultDetailedView());

    expect(result.current).toBe(false);
  });

  it("writes a later per-chat choice without changing the default", async () => {
    const store = await loadStore();

    store.setCourierDetailedView("focused-bot", false);
    expect(stored()?.conversationChatIds).toEqual({ "focused-bot": true });

    store.setCourierDetailedView("detailed-bot", true);
    expect(stored()?.detailedChatIds).toEqual({ "detailed-bot": true });

    store.setCourierDetailedView("chosen-bot", false);
    store.setCourierDetailedView("chosen-bot", true);
    expect(stored()?.detailedChatIds).toEqual({
      "detailed-bot": true,
      "chosen-bot": true,
    });
    expect(stored()?.conversationChatIds).toEqual({ "focused-bot": true });
  });

  it("sets the chat and the default together from a bot nothing has been written in", async () => {
    const store = await loadStore();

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
    const a = await loadStore();
    const b = await loadStore();
    return { a, b };
  }

  it("keeps a chat's choice made in one window when the other sets the new-bots default", async () => {
    const { a, b } = await twoWindows();

    a.setCourierDetailedView("already-open", true);
    b.setDefaultDetailedView(true);

    const reloaded = await loadStore();
    const { result } = renderHook(() => ({
      chat: reloaded.useCourierDetailedView("already-open"),
      newBots: reloaded.useDefaultDetailedView(),
    }));
    expect(result.current).toEqual({ chat: true, newBots: true });
  });

  it("keeps the new-bots default set in one window when the other writes a chat's choice", async () => {
    const { a, b } = await twoWindows();

    b.setDefaultDetailedView(true);
    a.setCourierDetailedView("already-open", true);

    const reloaded = await loadStore();
    const { result } = renderHook(() => ({
      chat: reloaded.useCourierDetailedView("already-open"),
      newBots: reloaded.useDefaultDetailedView(),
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
    const store = await loadStore();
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
      store.setCourierDetailedView("chat-b", true);
    } finally {
      allowWrites();
    }

    expect(viewOf(store, "chat-a")).toBe(false);
    expect(viewOf(store, "chat-b")).toBe(true);
  });

  it("stays Focused, and is saved, when storage takes the next write", async () => {
    const { store, allowWrites } = await focusedWhileRefused();
    allowWrites();

    store.setCourierDetailedView("chat-b", true);

    expect(viewOf(store, "chat-a")).toBe(false);
    expect(stored()?.conversationChatIds).toEqual({ "chat-a": true });
    expect(stored()?.detailedChatIds).toEqual({ "chat-b": true });
  });

  it("stays Focused through another window's record, which is still taken in for its other chats", async () => {
    const { store, allowWrites } = await focusedWhileRefused();
    allowWrites();

    await anotherWindowWrote({
      detailedChatIds: { "chat-a": true, "chat-c": true },
    });

    expect(viewOf(store, "chat-a")).toBe(false);
    expect(viewOf(store, "chat-c")).toBe(true);
  });

  it("keeps another window's later choice for the chat through an unrelated new bot, though this window's own pick for it was never saved", async () => {
    const store = await loadStore();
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
    });
    await anotherWindowWrote({
      conversationChatIds: { "chat-x": true },
    });
    store.setCourierDetailedView("chat-y", true);

    expect(stored()?.conversationChatIds).toEqual({ "chat-x": true });
    expect(viewOf(store, "chat-x")).toBe(false);
    expect(viewOf(store, "chat-y")).toBe(true);
  });
});

describe("which change of view actually landed", () => {
  it("leaves the preference stores idle until a chat can switch views", async () => {
    const store = await loadStore();
    const { result, rerender } = renderHook(
      (enabled: boolean) => ({
        key: store.useLandedViewPick("c", false, enabled),
        choice: store.useCourierViewChoiceWhen("c", enabled),
        detailed: store.useDefaultDetailedViewWhen(enabled),
      }),
      { initialProps: false },
    );
    const dormant = result.current;
    act(() => {
      store.setDefaultDetailedView(true);
      store.setCourierDetailedView("c", true);
    });
    expect(result.current).toBe(dormant);
    rerender(true);
    expect(result.current).toEqual({
      key: 0,
      choice: "detailed",
      detailed: true,
    });
    act(() => store.setCourierDetailedView("c", false));
    expect(result.current.choice).toBe("conversation");
  });
  it("waits for the chosen rows, forgets a reversed pick, and ignores rehydration", async () => {
    const store = await loadStore();
    const { result, rerender } = renderHook(
      (focused: boolean) => store.useLandedViewPick("c", focused, true),
      { initialProps: true },
    );
    act(() => store.setCourierDetailedView("c", true));
    expect(result.current).toBe(0);
    act(() => store.setCourierDetailedView("c", false));
    rerender(true);
    expect(result.current).toBe(0);
    await act(() => anotherWindowWrote({ detailedChatIds: { c: true } }));
    rerender(false);
    expect(result.current).toBe(0);
    act(() => store.setCourierDetailedView("c", false));
    expect(result.current).toBe(0);
    rerender(true);
    expect(result.current).toBe(1);
    // Further facts can change the drawn view without another pick.
    rerender(false);
    rerender(true);
    expect(result.current).toBe(1);
    expect(stored()).toEqual({
      detailedChatIds: {},
      conversationChatIds: { c: true },
    });
  });
});
