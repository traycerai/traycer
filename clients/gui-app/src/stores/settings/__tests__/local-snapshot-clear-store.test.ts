import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY,
  localSnapshotClearScopeKey,
  localSnapshotsClearedAt,
  useLocalSnapshotClearStore,
} from "@/stores/settings/local-snapshot-clear-store";

function resetLocalSnapshotClearStore(): void {
  window.localStorage.clear();
  useLocalSnapshotClearStore.setState({ clearedAtByScope: {} });
}

describe("useLocalSnapshotClearStore", () => {
  beforeEach(resetLocalSnapshotClearStore);
  afterEach(resetLocalSnapshotClearStore);

  it("scopes clear markers by user and host", () => {
    useLocalSnapshotClearStore
      .getState()
      .markCleared("owner-1", "host-1", 1200, 0);

    const clearedAtByScope =
      useLocalSnapshotClearStore.getState().clearedAtByScope;

    expect(localSnapshotsClearedAt(clearedAtByScope, "owner-1", "host-1")).toBe(
      1200,
    );
    expect(
      localSnapshotsClearedAt(clearedAtByScope, "owner-1", "host-2"),
    ).toBeNull();
    expect(
      localSnapshotsClearedAt(clearedAtByScope, "owner-2", "host-1"),
    ).toBeNull();
  });

  it("persists clear markers across store rehydration", async () => {
    const scopeKey = localSnapshotClearScopeKey("owner-1", "host-1");
    useLocalSnapshotClearStore
      .getState()
      .markCleared("owner-1", "host-1", 1300, 0);
    const persisted = window.localStorage.getItem(
      LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY,
    );
    if (persisted === null) {
      throw new Error("Expected persisted clear marker");
    }

    useLocalSnapshotClearStore.setState({ clearedAtByScope: {} });
    window.localStorage.setItem(LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY, persisted);
    await useLocalSnapshotClearStore.persist.rehydrate();

    expect(
      useLocalSnapshotClearStore.getState().clearedAtByScope[scopeKey],
    ).toBe(1300);
  });

  it("keeps a clear marker in memory when local storage refuses the write", () => {
    const scopeKey = localSnapshotClearScopeKey("owner-1", "host-1");
    const storage = window.localStorage;
    const write = storage.setItem.bind(storage);
    const wrapped = new Proxy(storage, {
      get(target, prop): unknown {
        if (prop === "setItem") {
          return (key: string, value: string): void => {
            if (key === LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY) {
              throw new Error("quota");
            }
            write(key, value);
          };
        }
        if (prop === "getItem") return target.getItem.bind(target);
        if (prop === "removeItem") return target.removeItem.bind(target);
        if (prop === "clear") return target.clear.bind(target);
        if (prop === "key") return target.key.bind(target);
        if (prop === "length") return target.length;
        return undefined;
      },
    });
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: wrapped,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: wrapped,
    });
    try {
      try {
        useLocalSnapshotClearStore
          .getState()
          .markCleared("owner-1", "host-1", 1400, 0);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "quota") throw error;
      }
      expect(
        useLocalSnapshotClearStore.getState().clearedAtByScope[scopeKey],
      ).toBe(1400);
      expect(
        window.localStorage.getItem(LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY),
      ).toBeNull();
    } finally {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        value: storage,
      });
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: storage,
      });
    }
  });
});

it("drops a snapshot clear time that finishes after a preference clear, in the window and after a reopen", async () => {
  const main = await DesktopStateTestMain.create();
  try {
    vi.resetModules();
    const storage = await import("@/lib/persist/preference-storage");
    await storage.openDesktopPreferences(main.openWindow("snapshot-clear"));
    const store = await import("@/stores/settings/local-snapshot-clear-store");
    const startedUnder = storage.preferenceStorage.writeClearRevision();

    await main.service.clear({ requestId: "clear-during-snapshot-rpc" });
    store.useLocalSnapshotClearStore
      .getState()
      .markCleared("owner-1", "host-1", 1500, startedUnder);
    await main.flush();

    expect(
      store.useLocalSnapshotClearStore.getState().clearedAtByScope,
    ).toEqual({});
    const reopened = await main.reopen();
    const snapshot = await reopened.open({
      requestId: "reopen-snapshot-clears",
      importReport: { kind: "failed" },
    });
    expect(
      snapshot.records[store.LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY]?.value ?? null,
    ).toBeNull();
  } finally {
    await main.close();
  }
});
