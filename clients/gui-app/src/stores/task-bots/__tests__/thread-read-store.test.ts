/**
 * Two windows of one person share `localStorage` and nothing else: each holds
 * its own copy of the read marks and learns of the other's through the
 * `storage` event. A mark one window made must survive the other's older
 * write, and a window must not overwrite what another wrote just by looking.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import { isThreadUnread, useThreadReadStore } from "../thread-read-store";

const STORAGE_KEY = persistKey(STORE_KEYS.taskThreadReads);
const VIEWER = "user-1";

function signIn(userId: string | null): void {
  useAuthStore.setState({
    profile:
      userId === null
        ? null
        : { userId, userName: "Person", email: "person@example.com" },
  });
}

/** What another window left in storage: the viewer's map, by chat id. */
function writeStoredReads(lastSeenAtByChat: Record<string, number>): void {
  const reads: Record<string, { lastSeenAt: number }> = {};
  for (const [chatId, lastSeenAt] of Object.entries(lastSeenAtByChat)) {
    reads[chatId] = { lastSeenAt };
  }
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ state: { byViewer: { [VIEWER]: reads } }, version: 2 }),
  );
}

/** What the viewer's stored entry for a chat holds, whole; `null` for none. */
function storedEntry(chatId: string): unknown {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  const state: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "state")
      : null;
  const byViewer: unknown =
    typeof state === "object" && state !== null
      ? Reflect.get(state, "byViewer")
      : null;
  const reads: unknown =
    typeof byViewer === "object" && byViewer !== null
      ? Reflect.get(byViewer, VIEWER)
      : null;
  return typeof reads === "object" && reads !== null
    ? (Reflect.get(reads, chatId) ?? null)
    : null;
}

function storedLastSeenAt(chatId: string): number | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) return null;
  const state: unknown = Reflect.get(parsed, "state");
  if (typeof state !== "object" || state === null) return null;
  const byViewer: unknown = Reflect.get(state, "byViewer");
  if (typeof byViewer !== "object" || byViewer === null) return null;
  const reads: unknown = Reflect.get(byViewer, VIEWER);
  if (typeof reads !== "object" || reads === null) return null;
  const entry: unknown = Reflect.get(reads, chatId);
  if (typeof entry !== "object" || entry === null) return null;
  const lastSeenAt: unknown = Reflect.get(entry, "lastSeenAt");
  return typeof lastSeenAt === "number" ? lastSeenAt : null;
}

/**
 * Delivers another window's write to this one. A thread only the other window
 * knows (`witness`) shows up once this window has rehydrated, which is what
 * proves the event was handled before anything is asserted about the rest.
 */
async function otherWindowWrites(
  lastSeenAtByChat: Record<string, number>,
  witness: string,
): Promise<void> {
  writeStoredReads({ ...lastSeenAtByChat, [witness]: 1 });
  // A write carries its new value; an event without one is a removal.
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: STORAGE_KEY,
      newValue: localStorage.getItem(STORAGE_KEY),
    }),
  );
  await waitFor(() => {
    expect(Object.hasOwn(useThreadReadStore.getState().byChatId, witness)).toBe(
      true,
    );
  });
}

beforeEach(() => {
  signIn(null);
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  localStorage.clear();
  signIn(VIEWER);
});

afterEach(() => {
  signIn(null);
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  localStorage.clear();
});

describe("thread read marks across two windows", () => {
  it("keeps a thread this window marked seen when another window writes an older read", async () => {
    useThreadReadStore.getState().markThreadSeen("t", 10);

    await otherWindowWrites({ t: 5 }, "only-the-other-window-has-it");

    expect(
      isThreadUnread(useThreadReadStore.getState(), {
        id: "t",
        updatedAt: 10,
      }),
    ).toBe(false);
  });

  it("writes nothing when meeting threads it already knows", () => {
    useThreadReadStore.getState().meetThreads([{ id: "t", updatedAt: 5 }]);
    writeStoredReads({ t: 10 });

    useThreadReadStore.getState().meetThreads([{ id: "t", updatedAt: 10 }]);

    expect(storedLastSeenAt("t")).toBe(10);
  });

  it("puts its newer read back when another window wrote an older one", async () => {
    useThreadReadStore.getState().markThreadSeen("t", 10);

    await otherWindowWrites({ t: 5 }, "only-the-other-window-has-it");

    await waitFor(() => {
      expect(storedLastSeenAt("t")).toBe(10);
    });
  });
});

describe("an entry an earlier version stored with a follow flag", () => {
  function storeFollowed(chatId: string, lastSeenAt: number): void {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          byViewer: { [VIEWER]: { [chatId]: { following: true, lastSeenAt } } },
        },
        version: 2,
      }),
    );
  }

  it("still loads, and its lastSeenAt is honoured", async () => {
    storeFollowed("t", 7);

    await useThreadReadStore.persist.rehydrate();

    const state = useThreadReadStore.getState();
    expect(isThreadUnread(state, { id: "t", updatedAt: 7 })).toBe(false);
    expect(isThreadUnread(state, { id: "t", updatedAt: 8 })).toBe(true);
  });

  it("keeps the flag as opaque data when the thread is marked seen again", async () => {
    storeFollowed("t", 7);
    await useThreadReadStore.persist.rehydrate();

    useThreadReadStore.getState().markThreadSeen("t", 9);

    expect(storedEntry("t")).toEqual({ following: true, lastSeenAt: 9 });
  });
});

describe("an entry the store makes", () => {
  it("never carries a follow flag, whether marked seen or met", () => {
    useThreadReadStore.getState().markThreadSeen("seen", 4);
    useThreadReadStore.getState().meetThreads([{ id: "met", updatedAt: 5 }]);

    expect(storedEntry("seen")).toEqual({ lastSeenAt: 4 });
    expect(storedEntry("met")).toEqual({ lastSeenAt: 5 });
  });

  it("is not moved backwards by a mark of an older time", () => {
    useThreadReadStore.getState().markThreadSeen("t", 10);

    useThreadReadStore.getState().markThreadSeen("t", 3);

    expect(storedEntry("t")).toEqual({ lastSeenAt: 10 });
  });
});

describe("another window writing an entry with a follow flag", () => {
  it("keeps its flag beside this window's newer lastSeenAt, and never moves a read back", async () => {
    useThreadReadStore.getState().markThreadSeen("t", 10);
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          byViewer: {
            [VIEWER]: {
              t: { following: false, lastSeenAt: 5 },
              witness: { lastSeenAt: 1 },
            },
          },
        },
        version: 2,
      }),
    );
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: STORAGE_KEY,
        newValue: localStorage.getItem(STORAGE_KEY),
      }),
    );
    await waitFor(() => {
      expect(
        Object.hasOwn(useThreadReadStore.getState().byChatId, "witness"),
      ).toBe(true);
    });

    expect(
      isThreadUnread(useThreadReadStore.getState(), { id: "t", updatedAt: 10 }),
    ).toBe(false);
    await waitFor(() => {
      expect(storedEntry("t")).toEqual({ following: false, lastSeenAt: 10 });
    });
  });
});
