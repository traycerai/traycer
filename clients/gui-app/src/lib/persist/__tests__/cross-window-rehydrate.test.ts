import { describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { installCrossWindowRehydrate } from "@/lib/persist/cross-window-rehydrate";

function fakeStore(): {
  readonly persist: { rehydrate: () => void };
  readonly getInitialState: () => null;
  readonly setState: (state: null) => void;
  readonly calls: () => number;
  readonly resets: () => number;
} {
  const rehydrate = vi.fn();
  const setState = vi.fn();
  return {
    persist: { rehydrate },
    getInitialState: () => null,
    setState,
    calls: () => rehydrate.mock.calls.length,
    resets: () => setState.mock.calls.length,
  };
}

function written(key: string): StorageEvent {
  return new StorageEvent("storage", { key, newValue: "{}" });
}

describe("installCrossWindowRehydrate", () => {
  it("rehydrates on another window's write to its own key", () => {
    const store = fakeStore();
    installCrossWindowRehydrate(store, "test:own-key");

    window.dispatchEvent(written("test:own-key"));

    expect(store.calls()).toBe(1);
  });

  it("ignores a storage event for another key", () => {
    const store = fakeStore();
    installCrossWindowRehydrate(store, "test:mine");

    window.dispatchEvent(written("test:theirs"));

    expect(store.calls()).toBe(0);
  });

  it("puts the store back on its defaults when another window removes its key, and its next write brings nothing back", () => {
    const key = "test:removed";
    const store = create<{ readonly kept: number; readonly next: number }>()(
      persist(() => ({ kept: 0, next: 0 }), {
        name: key,
        storage: createJSONStorage(() => window.localStorage),
      }),
    );
    installCrossWindowRehydrate(store, key);
    store.setState({ kept: 5 });

    // Another window's Clear sweeps the key.
    window.localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: null }));
    expect(store.getState().kept).toBe(0);

    store.setState({ next: 1 });
    expect(JSON.parse(window.localStorage.getItem(key) ?? "null")).toEqual({
      state: { kept: 0, next: 1 },
      version: 0,
    });
  });

  it("treats a null key (localStorage.clear()) as its own key removed", () => {
    const store = fakeStore();
    installCrossWindowRehydrate(store, "test:cleared");

    window.dispatchEvent(new StorageEvent("storage", { key: null }));

    expect(store.resets()).toBe(1);
    expect(store.calls()).toBe(0);
  });

  it("installs once per key, however many callers ask", () => {
    // Module-load call sites cannot coordinate, so a second import must not
    // leave two listeners rehydrating the store twice per event.
    const first = fakeStore();
    const second = fakeStore();
    installCrossWindowRehydrate(first, "test:once");
    installCrossWindowRehydrate(second, "test:once");

    window.dispatchEvent(written("test:once"));

    expect(first.calls()).toBe(1);
    expect(second.calls()).toBe(0);
  });
});
