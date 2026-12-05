/**
 * The keyed seen store's write keeps both what this window remembers and what
 * another window marked.
 *
 * A mark re-reads storage before it writes. Storage that has been emptied
 * (cleared by something else, or a quota drop) must not erase this window's
 * memory; another window's mark is unioned in; and the cap still holds with
 * the union.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createKeyedSeenStore,
  keyedSeen,
} from "@/lib/persist/keyed-seen-store";

// The store writes through the preference storage, which takes routed keys
// only; `beforeEach` empties it, so each test starts from no record.
const STORAGE_KEY = "traycer-gui-app:claim-notices-told";

/**
 * Writes another window's mark straight into storage, in the shape the store
 * itself persisted: read the blob, add the pair, write it back.
 */
function writeForeignMark(
  storageKey: string,
  viewerUserId: string,
  subject: string,
  at: number,
): void {
  const raw = window.localStorage.getItem(storageKey);
  if (raw === null) throw new Error("the store has not persisted yet");
  const parsed: unknown = JSON.parse(raw);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("state" in parsed) ||
    typeof parsed.state !== "object" ||
    parsed.state === null ||
    !("seen" in parsed.state) ||
    typeof parsed.state.seen !== "object" ||
    parsed.state.seen === null
  ) {
    throw new Error("unexpected persisted shape");
  }
  const seen = {
    ...parsed.state.seen,
    [`${viewerUserId}\u0000${subject}`]: at,
  };
  window.localStorage.setItem(
    storageKey,
    JSON.stringify({ ...parsed, state: { ...parsed.state, seen } }),
  );
}

describe("createKeyedSeenStore", () => {
  let clock = 0;

  beforeEach(() => {
    window.localStorage.clear();
    clock = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => {
      clock += 1;
      return clock;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("dismisses a notice in this window when storage is over quota", () => {
    const store = createKeyedSeenStore(STORAGE_KEY, 1);
    store.getState().markSeen("v", "older");
    const saved = window.localStorage.getItem(STORAGE_KEY);
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    try {
      store.getState().markSeen("v", "newer");
      expect(keyedSeen(store.getState().seen, "v", "newer")).toBe(true);
      expect(keyedSeen(store.getState().seen, "v", "older")).toBe(false);
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe(saved);
    } finally {
      write.mockRestore();
    }
  });

  it("keeps a mark taken in the same millisecond as the held one when storage refuses the write", () => {
    vi.mocked(Date.now).mockReturnValue(5000);
    const store = createKeyedSeenStore(STORAGE_KEY, 1);
    store.getState().markSeen("v", "older");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });

    store.getState().markSeen("v", "newer");

    expect(keyedSeen(store.getState().seen, "v", "newer")).toBe(true);
    expect(keyedSeen(store.getState().seen, "v", "older")).toBe(false);
  });

  it("keeps the newer of two same-millisecond marks in the store and after a reopen", () => {
    vi.mocked(Date.now).mockReturnValue(5000);
    const store = createKeyedSeenStore(STORAGE_KEY, 1);
    store.getState().markSeen("v", "older");
    store.getState().markSeen("v", "newer");

    const reopened = createKeyedSeenStore(STORAGE_KEY, 1);

    for (const { seen } of [store.getState(), reopened.getState()]) {
      expect(keyedSeen(seen, "v", "newer")).toBe(true);
      expect(keyedSeen(seen, "v", "older")).toBe(false);
    }
  });

  it("keeps the newest persisted mark when the clock moves backward", () => {
    const store = createKeyedSeenStore(STORAGE_KEY, 1);
    store.getState().markSeen("v", "newest");
    clock = 10;
    store.getState().markSeen("v", "older");
    const reopened = createKeyedSeenStore(STORAGE_KEY, 1);
    expect(keyedSeen(reopened.getState().seen, "v", "newest")).toBe(true);
    expect(keyedSeen(reopened.getState().seen, "v", "older")).toBe(false);
  });

  it("keeps this window's memory when storage has been emptied under it", () => {
    const storageKey = STORAGE_KEY;
    const store = createKeyedSeenStore(storageKey, 10);

    store.getState().markSeen("v", "a");
    window.localStorage.removeItem(storageKey);
    store.getState().markSeen("v", "b");

    const { seen } = store.getState();
    expect(keyedSeen(seen, "v", "a")).toBe(true);
    expect(keyedSeen(seen, "v", "b")).toBe(true);
  });

  it("unions another window's mark with this window's own", () => {
    const storageKey = STORAGE_KEY;
    const store = createKeyedSeenStore(storageKey, 10);

    store.getState().markSeen("v", "a");
    writeForeignMark(storageKey, "w", "x", 1);
    store.getState().markSeen("v", "b");

    const { seen } = store.getState();
    expect(keyedSeen(seen, "v", "a")).toBe(true);
    expect(keyedSeen(seen, "v", "b")).toBe(true);
    expect(keyedSeen(seen, "w", "x")).toBe(true);
  });

  it("holds the cap: three distinct marks under a cap of two keep only the two newest", () => {
    const storageKey = STORAGE_KEY;
    const store = createKeyedSeenStore(storageKey, 2);

    store.getState().markSeen("v", "a");
    store.getState().markSeen("v", "b");
    store.getState().markSeen("v", "c");

    const { seen } = store.getState();
    expect(Object.keys(seen)).toHaveLength(2);
    expect(keyedSeen(seen, "v", "a")).toBe(false);
    expect(keyedSeen(seen, "v", "b")).toBe(true);
    expect(keyedSeen(seen, "v", "c")).toBe(true);
  });

  it("holds the cap with the union: an older foreign mark is the one dropped", () => {
    const storageKey = STORAGE_KEY;
    const store = createKeyedSeenStore(storageKey, 2);

    store.getState().markSeen("v", "a");
    writeForeignMark(storageKey, "w", "x", 1);
    store.getState().markSeen("v", "b");

    const { seen } = store.getState();
    expect(Object.keys(seen)).toHaveLength(2);
    expect(keyedSeen(seen, "w", "x")).toBe(false);
    expect(keyedSeen(seen, "v", "a")).toBe(true);
    expect(keyedSeen(seen, "v", "b")).toBe(true);
  });

  it("holds the cap when storage was emptied between marks: memory is the union's base", () => {
    const storageKey = STORAGE_KEY;
    const store = createKeyedSeenStore(storageKey, 2);

    store.getState().markSeen("v", "a");
    store.getState().markSeen("v", "b");
    window.localStorage.removeItem(storageKey);
    store.getState().markSeen("v", "c");

    const { seen } = store.getState();
    expect(Object.keys(seen)).toHaveLength(2);
    expect(keyedSeen(seen, "v", "a")).toBe(false);
    expect(keyedSeen(seen, "v", "b")).toBe(true);
    expect(keyedSeen(seen, "v", "c")).toBe(true);
  });
});
