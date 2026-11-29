import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

// Mock the projection-debounce module so `flushActiveDesktopPerWindowProjection`
// is observable; the real implementation would no-op without an active bridge,
// but the spy lets us assert the `hostClear === null` fallback path.
const flushActiveDesktopPerWindowProjection = vi.fn<() => Promise<void>>(() =>
  Promise.resolve(),
);
const drainDesktopTabsPersistence = vi.fn<() => Promise<void>>(() =>
  Promise.resolve(),
);
const resetTabRecoveryHistory = vi.fn<() => Promise<void>>(() =>
  Promise.resolve(),
);
vi.mock("@/lib/windows/per-window-projection-debounce", () => ({
  flushActiveDesktopPerWindowProjection: () =>
    flushActiveDesktopPerWindowProjection(),
}));
vi.mock("@/stores/tabs/desktop-tabs-persistence", () => ({
  drainDesktopTabsPersistence: () => drainDesktopTabsPersistence(),
}));
vi.mock("@/lib/tab-recovery/history", () => ({
  resetTabRecoveryHistory: () => resetTabRecoveryHistory(),
}));
// The real adapter reaches idb-keyval on first use; the wipe's own handling of
// it (retiring queued saves, deleting its fixed database) is what runs here.
const { retireCanvasBrowserStorage, CANVAS_BROWSER_DB_NAME } = vi.hoisted(
  () => ({
    retireCanvasBrowserStorage: vi.fn<() => Promise<void>>(() =>
      Promise.resolve(),
    ),
    CANVAS_BROWSER_DB_NAME: "traycer-gui-app:epic-canvas",
  }),
);
vi.mock("@/stores/epics/canvas/canvas-browser-storage", () => ({
  CANVAS_BROWSER_DB_NAME,
  retireCanvasBrowserStorage: () => retireCanvasBrowserStorage(),
}));

// The real module reaches `idb-keyval` on first use, which jsdom has no
// native support for. Mocked wholesale; the wipe's OWN handling of it
// (calling it, tolerating its rejection, and deleting its fixed db name
// unconditionally) is what this file tests.
// `vi.mock` factories run during import resolution - which, for ES modules,
// happens BEFORE any of this file's own top-level `const`s execute (imports
// hoist above regular statements). A factory that closes over a later
// `const` in this same file hits its temporal dead zone; `vi.hoisted` runs
// before the mock factory needs it instead.
const { clearAppearanceCache, APPEARANCE_DB_NAME } = vi.hoisted(() => ({
  clearAppearanceCache: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  APPEARANCE_DB_NAME: "traycer-gui-app:appearance",
}));
vi.mock("@/lib/appearance/appearance-cache", () => ({
  APPEARANCE_DB_NAME,
  clearAppearanceCache: () => clearAppearanceCache(),
}));

import { clearAllPersistedStores } from "@/lib/persist/wipe";
import { persistKey } from "@/lib/persist/keys";
import { DEVICE_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import type {
  DesktopPreferenceBridge,
  PreferenceChange,
  PreferenceImportReport,
  PreferenceJson,
  PreferenceRecord,
  PreferenceSnapshot,
  PreferenceStorage,
} from "@/lib/persist/preference-storage";
import { LEDGER_KEY_PREFIX } from "@/lib/rate-limits/rate-limit-read-ledger";
import { STASH_DB_NAME } from "@/lib/drafts/stash-migration";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";
import { SKELETON_RESUME_DB_NAME } from "@/stores/chats/skeleton-resume-durable-cache";
import { VIEW_REPLICA_DB_NAME } from "@/lib/view-replica/view-replica-store";

const SKELETON_RESUME_PRESENT_KEY = persistKey(
  "chat-skeleton-resume-present-v1",
);

function createMockStorage(seed: Record<string, string>): Storage {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function snapshotKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys.sort();
}

// Seed both storages with: real persisted keys (on the `:` boundary), an auth
// key (`traycer.` prefix), an unrelated key, and the tricky `traycer-gui-appX:`
// key that must survive because it is NOT on the `traycer-gui-app:` boundary.
const LOCAL_SEED: Record<string, string> = {
  "traycer-gui-app:settings": "{}",
  "traycer-gui-app:composer-run-settings:anon": "{}",
  "traycer-gui-app:open-epic:u1:e1": "{}",
  "traycer-gui-app:reading-position:u1:epic-1:view:native:tile-1": "{}",
  [SKELETON_RESUME_PRESENT_KEY]: '["account-scoped-chat-key"]',
  "traycer.token": "secret-auth-token",
  "some-unrelated-key": "keep-me",
  "traycer-gui-appX:foo": "must-not-be-swept",
};

const SESSION_SEED: Record<string, string> = {
  "traycer-gui-app:consumed-initial-route:w1:/home": "1",
  "traycer-gui-app:tabs": "{}",
  "traycer.session": "secret-session",
  "unrelated-session-key": "keep-me-too",
  "traycer-gui-appX:bar": "must-not-be-swept",
};

// A minimal `IDBOpenDBRequest` stand-in: `deleteDatabase` returns it and we
// fire `onsuccess` on the next microtask so the awaited deletion resolves.
function fakeDeleteRequest(): {
  request: {
    onsuccess: (() => void) | null;
    onerror: (() => void) | null;
    onblocked: (() => void) | null;
    error: DOMException | null;
  };
  fire: () => void;
} {
  const request = {
    onsuccess: null as (() => void) | null,
    onerror: null as (() => void) | null,
    onblocked: null as (() => void) | null,
    error: null as DOMException | null,
  };
  return { request, fire: () => request.onsuccess?.() };
}

// Install an `indexedDB` whose `deleteDatabase` records the name and returns a
// request that auto-fires `onsuccess` on the next microtask (after the caller
// has assigned its handlers), so the awaited deletion resolves.
function installIndexedDB(args: {
  databases: () => Promise<{ name: string | undefined }[]>;
}): { deleted: string[] } {
  const deleted: string[] = [];
  const value = {
    databases: vi.fn(args.databases),
    deleteDatabase: vi.fn((name: string) => {
      deleted.push(name);
      const { request, fire } = fakeDeleteRequest();
      queueMicrotask(fire);
      return request;
    }),
  };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value,
  });
  return { deleted };
}

let localStorageMock: Storage;
let sessionStorageMock: Storage;
let reloadSpy: Mock<() => void>;

beforeEach(() => {
  flushActiveDesktopPerWindowProjection.mockClear();
  drainDesktopTabsPersistence.mockClear();
  resetTabRecoveryHistory.mockReset();
  resetTabRecoveryHistory.mockResolvedValue(undefined);
  retireCanvasBrowserStorage.mockReset();
  retireCanvasBrowserStorage.mockResolvedValue(undefined);
  clearAppearanceCache.mockClear();
  clearAppearanceCache.mockResolvedValue(undefined);

  localStorageMock = createMockStorage(LOCAL_SEED);
  sessionStorageMock = createMockStorage(SESSION_SEED);
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    writable: true,
    value: localStorageMock,
  });
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    writable: true,
    value: sessionStorageMock,
  });

  // jsdom's `window.location.reload` is "Not implemented" and throws; replace
  // the whole `location` object with a spy-backed clone so the reload call is
  // observable and lint-clean (no `as any` cast of the native method).
  reloadSpy = vi.fn();
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { ...window.location, reload: reloadSpy },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("clearAllPersistedStores — blanket-prefix sweep", () => {
  it("removes only `traycer-gui-app:`-boundary keys from BOTH storages; auth + unrelated + `traycer-gui-appX` survive", async () => {
    await clearAllPersistedStores({ hostClear: null });

    expect(snapshotKeys(localStorageMock)).toEqual(
      ["traycer.token", "some-unrelated-key", "traycer-gui-appX:foo"].sort(),
    );
    expect(localStorageMock.getItem(SKELETON_RESUME_PRESENT_KEY)).toBeNull();
    expect(snapshotKeys(sessionStorageMock)).toEqual(
      [
        "traycer.session",
        "unrelated-session-key",
        "traycer-gui-appX:bar",
      ].sort(),
    );
  });

  it("drains source and tabs projections BEFORE the provided `hostClear`", async () => {
    const order: string[] = [];
    flushActiveDesktopPerWindowProjection.mockImplementation(() => {
      order.push("source-drain");
      return Promise.resolve();
    });
    drainDesktopTabsPersistence.mockImplementation(() => {
      order.push("tabs-drain");
      return Promise.resolve();
    });
    const hostClear = vi.fn(() => {
      order.push("hostClear");
      return Promise.resolve();
    });

    await clearAllPersistedStores({ hostClear });

    expect(flushActiveDesktopPerWindowProjection).toHaveBeenCalledTimes(1);
    expect(drainDesktopTabsPersistence).toHaveBeenCalledTimes(1);
    expect(hostClear).toHaveBeenCalledTimes(1);
    // Drain MUST precede the clear so the unload-time flush can't re-push
    // pre-wipe state and resurrect the snapshot we just cleared.
    expect(order).toEqual(["source-drain", "tabs-drain", "hostClear"]);
  });

  it("falls back to `flushActiveDesktopPerWindowProjection` when `hostClear` is null", async () => {
    await clearAllPersistedStores({ hostClear: null });

    expect(flushActiveDesktopPerWindowProjection).toHaveBeenCalledTimes(1);
  });

  it("reloads the window LAST — after the awaited clear and the sweep", async () => {
    const order: string[] = [];

    const hostClear = vi.fn(() => {
      order.push("hostClear");
      return Promise.resolve();
    });
    vi.spyOn(localStorageMock, "removeItem").mockImplementation((key) => {
      order.push(`local:removeItem:${key}`);
    });
    vi.spyOn(sessionStorageMock, "removeItem").mockImplementation((key) => {
      order.push(`session:removeItem:${key}`);
    });
    reloadSpy.mockImplementation(() => {
      order.push("reload");
    });

    await clearAllPersistedStores({ hostClear });

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    // reload is the final action.
    expect(order[order.length - 1]).toBe("reload");
    // hostClear precedes every sweep removal.
    expect(order[0]).toBe("hostClear");
    // Seven seeded prefix keys are swept; the resume clear also removes its
    // presence hint after the prefix sweep.
    expect(order.filter((e) => e.includes("removeItem")).length).toBe(8);
  });

  it("awaits `hostClear` BEFORE sweeping (a rejecting clear aborts the sweep + reload)", async () => {
    const order: string[] = [];
    const hostClear = vi.fn(() => {
      order.push("hostClear");
      return Promise.reject(new Error("clear failed"));
    });
    vi.spyOn(localStorageMock, "removeItem").mockImplementation(() => {
      order.push("local:removeItem");
    });

    await expect(clearAllPersistedStores({ hostClear })).rejects.toThrow(
      "clear failed",
    );

    expect(order).toEqual(["hostClear"]);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("does not tear down file-edit runtimes when `hostClear` rejects (mounted editors keep working)", async () => {
    const teardownSpy = vi
      .spyOn(fileEditRuntimeRegistry, "teardown")
      .mockResolvedValue(undefined);
    const hostClear = vi.fn(() => Promise.reject(new Error("clear failed")));

    await expect(clearAllPersistedStores({ hostClear })).rejects.toThrow(
      "clear failed",
    );

    expect(teardownSpy).not.toHaveBeenCalled();
  });

  it("tears down file-edit runtimes AFTER `hostClear` succeeds, before the storage sweep", async () => {
    const order: string[] = [];
    const teardownSpy = vi
      .spyOn(fileEditRuntimeRegistry, "teardown")
      .mockImplementation(() => {
        order.push("teardown");
        return Promise.resolve();
      });
    const hostClear = vi.fn(() => {
      order.push("hostClear");
      return Promise.resolve();
    });
    vi.spyOn(localStorageMock, "removeItem").mockImplementation(() => {
      order.push("local:removeItem");
    });

    await clearAllPersistedStores({ hostClear });

    expect(teardownSpy).toHaveBeenCalledTimes(1);
    const hostClearIndex = order.indexOf("hostClear");
    const teardownIndex = order.indexOf("teardown");
    const sweepIndex = order.indexOf("local:removeItem");
    expect(hostClearIndex).toBeLessThan(teardownIndex);
    expect(teardownIndex).toBeLessThan(sweepIndex);
  });

  it("stops before the sweep and reload when tab-recovery reset fails", async () => {
    resetTabRecoveryHistory.mockRejectedValueOnce(
      new Error("tab recovery reset failed"),
    );

    await expect(clearAllPersistedStores({ hostClear: null })).rejects.toThrow(
      "tab recovery reset failed",
    );

    expect(resetTabRecoveryHistory).toHaveBeenCalledTimes(1);
    expect(localStorageMock.getItem("traycer-gui-app:settings")).toBe("{}");
    expect(reloadSpy).not.toHaveBeenCalled();
  });
});

describe("clearAllPersistedStores — renderer IndexedDB drop", () => {
  // A mix of app-owned per-window partitions, a same-prefix db that is not one
  // of ours, and an unrelated db. Only the known renderer stores are deleted.
  const DB_NAMES = [
    "traycer-gui-app:default:landing-images",
    "traycer-gui-app:window-7:landing-images",
    "traycer-gui-app:default:file-edit-recovery",
    "traycer-gui-app:window-7:file-edit-recovery",
    "traycer-gui-app:anon:transcript-images",
    "traycer-gui-app:user-1:transcript-images",
    "traycer-gui-app:anon:transcript-image-meta",
    "traycer-gui-app:user-1:transcript-image-meta",
    "traycer-gui-app:some-other-store",
    "unrelated-app-db",
  ];

  it("deletes known renderer dbs (including skeleton resume); same-prefix + unrelated dbs survive", async () => {
    const { deleted } = installIndexedDB({
      databases: () => Promise.resolve(DB_NAMES.map((name) => ({ name }))),
    });

    await clearAllPersistedStores({ hostClear: null });

    // Renderer partitions come from enumeration; the legacy stash, fixed
    // appearance, and skeleton resume db are deleted by exact name even when
    // enumeration never lists them.
    expect(deleted.sort()).toEqual(
      [
        "traycer-gui-app:default:landing-images",
        STASH_DB_NAME,
        "traycer-gui-app:appearance",
        "traycer-gui-app:window-7:landing-images",
        "traycer-gui-app:default:file-edit-recovery",
        "traycer-gui-app:window-7:file-edit-recovery",
        "traycer-gui-app:anon:transcript-images",
        "traycer-gui-app:user-1:transcript-images",
        "traycer-gui-app:anon:transcript-image-meta",
        "traycer-gui-app:user-1:transcript-image-meta",
        SKELETON_RESUME_DB_NAME,
        VIEW_REPLICA_DB_NAME,
        "traycer-gui-app:tab-recovery",
        "traycer-gui-app:browser-catalog-v1",
        CANVAS_BROWSER_DB_NAME,
      ].sort(),
    );
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("deletes a partition's landing-image-sizes database with its landing-images database", async () => {
    const { deleted } = installIndexedDB({
      databases: () =>
        Promise.resolve([
          { name: "traycer-gui-app:default:landing-images" },
          { name: "traycer-gui-app:default:landing-image-sizes" },
        ]),
    });

    await clearAllPersistedStores({ hostClear: null });

    expect(deleted).toContain("traycer-gui-app:default:landing-images");
    expect(deleted).toContain("traycer-gui-app:default:landing-image-sizes");
  });

  it("clears the appearance cache during the wipe", async () => {
    installIndexedDB({ databases: () => Promise.resolve([]) });

    await clearAllPersistedStores({ hostClear: null });

    expect(clearAppearanceCache).toHaveBeenCalledTimes(1);
  });

  it("deletes the fixed appearance database by name even when nothing enumerates it", async () => {
    const { deleted } = installIndexedDB({
      databases: () => Promise.resolve([]),
    });

    await clearAllPersistedStores({ hostClear: null });

    expect(deleted).toContain(APPEARANCE_DB_NAME);
  });

  it("deletes the skeleton resume presence hint and fixed database", async () => {
    const { deleted } = installIndexedDB({
      databases: () => Promise.resolve([]),
    });

    await clearAllPersistedStores({ hostClear: null });

    expect(localStorageMock.getItem(SKELETON_RESUME_PRESENT_KEY)).toBeNull();
    expect(deleted).toContain(SKELETON_RESUME_DB_NAME);
  });

  it("still reloads when clearAppearanceCache rejects (best-effort, does not abort the wipe)", async () => {
    installIndexedDB({ databases: () => Promise.resolve([]) });
    clearAppearanceCache.mockRejectedValueOnce(
      new Error("appearance clear failed"),
    );

    await clearAllPersistedStores({ hostClear: null });

    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("clears the appearance cache BEFORE dropping renderer databases and reloading", async () => {
    const order: string[] = [];
    clearAppearanceCache.mockImplementation(() => {
      order.push("appearance-clear");
      return Promise.resolve();
    });
    const value = {
      databases: vi.fn(() => Promise.resolve([])),
      deleteDatabase: vi.fn((name: string) => {
        order.push(`deleteDatabase:${name}`);
        const { request, fire } = fakeDeleteRequest();
        queueMicrotask(fire);
        return request;
      }),
    };
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value,
    });
    reloadSpy.mockImplementation(() => order.push("reload"));

    await clearAllPersistedStores({ hostClear: null });

    expect(order[0]).toBe("appearance-clear");
    expect(order[order.length - 1]).toBe("reload");
  });

  it("drops the dbs AFTER the storage sweep and BEFORE the reload", async () => {
    const order: string[] = [];
    const value = {
      databases: vi.fn(() =>
        Promise.resolve([{ name: "traycer-gui-app:default:landing-images" }]),
      ),
      deleteDatabase: vi.fn((name: string) => {
        order.push(`deleteDatabase:${name}`);
        const { request, fire } = fakeDeleteRequest();
        queueMicrotask(fire);
        return request;
      }),
    };
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value,
    });
    vi.spyOn(localStorageMock, "removeItem").mockImplementation(() => {
      order.push("local:removeItem");
    });
    reloadSpy.mockImplementation(() => order.push("reload"));

    await clearAllPersistedStores({ hostClear: null });

    const sweepIndex = order.indexOf("local:removeItem");
    const deleteIndex = order.indexOf(
      "deleteDatabase:traycer-gui-app:default:landing-images",
    );
    const reloadIndex = order.indexOf("reload");
    expect(sweepIndex).toBeLessThan(deleteIndex);
    expect(deleteIndex).toBeLessThan(reloadIndex);
  });

  it("still reloads when a renderer db deletion errors (best-effort)", async () => {
    // The first partition's delete fires `onerror`; the second succeeds. A single
    // erroring delete must NOT abort the wipe or the reload.
    const value = {
      databases: vi.fn(() =>
        Promise.resolve([
          { name: "traycer-gui-app:default:landing-images" },
          { name: "traycer-gui-app:window-7:landing-images" },
        ]),
      ),
      deleteDatabase: vi.fn((name: string) => {
        const request = {
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
          error: new DOMException("delete failed"),
        };
        queueMicrotask(() =>
          name.includes("default")
            ? request.onerror?.()
            : request.onsuccess?.(),
        );
        return request;
      }),
    };
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value,
    });

    await expect(
      clearAllPersistedStores({ hostClear: null }),
    ).resolves.toBeUndefined();

    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("still deletes the fixed legacy stash db when `indexedDB.databases` is absent", async () => {
    const deleteDatabase = vi.fn((_name: string) => {
      const { request, fire } = fakeDeleteRequest();
      queueMicrotask(fire);
      return request;
    });
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      // A shell IndexedDB with no `databases()` (non-Chromium engine).
      value: { deleteDatabase },
    });

    await expect(
      clearAllPersistedStores({ hostClear: null }),
    ).resolves.toBeUndefined();

    // Without enumeration, landing partitions cannot be found - accepted gap -
    // but the single known legacy stash name is always deleted.
    //
    // Deliberately the LITERAL historical name, not `STASH_DB_NAME`: this is
    // the one assertion that pins what the retired prompt-stash repository
    // actually wrote. Production, the migration reader and every other
    // assertion here share that constant, so a typo in it would leave the real
    // db on disk untouched while all of them still agreed with each other.
    expect(deleteDatabase).toHaveBeenCalledWith("traycer-gui-app:prompt-stash");
    expect(STASH_DB_NAME).toBe("traycer-gui-app:prompt-stash");
    expect(deleteDatabase).toHaveBeenCalledWith(
      "traycer-gui-app:anon:transcript-images",
    );
    expect(deleteDatabase).toHaveBeenCalledWith(
      "traycer-gui-app:anon:transcript-image-meta",
    );
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("still deletes the legacy stash db and reloads when database enumeration rejects", async () => {
    const deleteDatabase = vi.fn((_name: string) => {
      const { request, fire } = fakeDeleteRequest();
      queueMicrotask(fire);
      return request;
    });
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: {
        databases: vi.fn(() => Promise.reject(new Error("enumeration failed"))),
        deleteDatabase,
      },
    });

    await expect(
      clearAllPersistedStores({ hostClear: null }),
    ).resolves.toBeUndefined();

    expect(deleteDatabase).toHaveBeenCalledWith(STASH_DB_NAME);
    expect(deleteDatabase).toHaveBeenCalledWith(
      "traycer-gui-app:anon:transcript-images",
    );
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("no-ops gracefully and still reloads when `indexedDB` itself is absent", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: undefined,
    });

    await expect(
      clearAllPersistedStores({ hostClear: null }),
    ).resolves.toBeUndefined();

    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects and does not reload when tab-recovery deletion is blocked", async () => {
    const value = {
      databases: vi.fn(() =>
        Promise.resolve([{ name: "traycer-gui-app:default:landing-images" }]),
      ),
      deleteDatabase: vi.fn((name: string) => {
        const request = {
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
          error: null as DOMException | null,
        };
        // Other renderer stores remain best effort, while recovery deletion is
        // authoritative: a stuck recovery connection must stop before reload.
        queueMicrotask(() =>
          name === "traycer-gui-app:tab-recovery"
            ? request.onblocked?.()
            : request.onsuccess?.(),
        );
        return request;
      }),
    };
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value,
    });

    await expect(clearAllPersistedStores({ hostClear: null })).rejects.toThrow(
      "blocked",
    );
    expect(reloadSpy).not.toHaveBeenCalled();
  });
  it("deletes the fixed canvas database by name even when nothing enumerates it", async () => {
    const { deleted } = installIndexedDB({
      databases: () => Promise.resolve([]),
    });

    await clearAllPersistedStores({ hostClear: null });

    expect(deleted).toContain(CANVAS_BROWSER_DB_NAME);
  });

  it("deletes the fixed canvas database even when the engine cannot enumerate databases", async () => {
    const deleted: string[] = [];
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: {
        deleteDatabase: vi.fn((name: string) => {
          deleted.push(name);
          const { request, fire } = fakeDeleteRequest();
          queueMicrotask(fire);
          return request;
        }),
      },
    });

    await clearAllPersistedStores({ hostClear: null });

    expect(deleted).toContain(CANVAS_BROWSER_DB_NAME);
  });

  it("retires queued canvas saves before the canvas database is deleted", async () => {
    const order: string[] = [];
    retireCanvasBrowserStorage.mockImplementation(() => {
      order.push("retire-canvas-saves");
      return Promise.resolve();
    });
    const value = {
      databases: vi.fn(() => Promise.resolve([])),
      deleteDatabase: vi.fn((name: string) => {
        order.push(`deleteDatabase:${name}`);
        const { request, fire } = fakeDeleteRequest();
        queueMicrotask(fire);
        return request;
      }),
    };
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value,
    });

    await clearAllPersistedStores({ hostClear: null });

    expect(order.indexOf("retire-canvas-saves")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("retire-canvas-saves")).toBeLessThan(
      order.indexOf(`deleteDatabase:${CANVAS_BROWSER_DB_NAME}`),
    );
  });

  it("stops before the sweep and reload when queued canvas saves cannot be retired", async () => {
    retireCanvasBrowserStorage.mockRejectedValueOnce(
      new Error("canvas retire failed"),
    );

    await expect(clearAllPersistedStores({ hostClear: null })).rejects.toThrow(
      "canvas retire failed",
    );

    expect(localStorageMock.getItem("traycer-gui-app:settings")).toBe("{}");
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("rejects and does not reload when the canvas database deletion is blocked", async () => {
    const value = {
      databases: vi.fn(() => Promise.resolve([])),
      deleteDatabase: vi.fn((name: string) => {
        const request = {
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
          error: null as DOMException | null,
        };
        // Like tab recovery, saved tabs must be gone before the reload or the
        // old layout comes straight back.
        queueMicrotask(() =>
          name === CANVAS_BROWSER_DB_NAME
            ? request.onblocked?.()
            : request.onsuccess?.(),
        );
        return request;
      }),
    };
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value,
    });

    await expect(clearAllPersistedStores({ hostClear: null })).rejects.toThrow(
      "blocked",
    );
    expect(reloadSpy).not.toHaveBeenCalled();
  });
});

const SETTINGS_KEY = "traycer-gui-app:settings";
const CLEAR_DELETE_FAILED = "desktop state clear could not delete a file";

interface RoutedWindow {
  readonly preferenceStorage: PreferenceStorage;
  readonly openDesktopPreferences: (
    bridge: DesktopPreferenceBridge,
  ) => Promise<void>;
  readonly clearAllPersistedStores: (args: {
    hostClear: (() => Promise<void>) | null;
  }) => Promise<void>;
}

interface DelayedSetItemReply {
  readonly key: string;
  readonly result: {
    readonly requestId: string;
    readonly record: PreferenceRecord;
  };
  readonly resolve: (result: {
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }) => void;
}

type ServedKey =
  | { readonly kind: "local" }
  | {
      readonly kind: "record";
      readonly record: PreferenceRecord;
      readonly retired: boolean;
    };

const DEVICE_KEYS: ReadonlySet<string> = new Set(DEVICE_PREFERENCE_KEYS);

/**
 * One revision counter and one set of files, shared by every window's bridge.
 * A larger revision is later. `clear` retires every routed key, drops writes
 * that have not been saved, and deletes the files; a later open reports a
 * Local Storage value for a retired key in `retiredKeys` with a null record.
 */
class FakePreferenceMain implements DesktopPreferenceBridge {
  failDelete = false;
  /**
   * The wiping window applies the clear answer itself. Holding the broadcast
   * is how a test sees that, instead of the broadcast arriving first.
   */
  holdClearedBroadcast = false;
  delaySetItemReplies = false;

  private revisionCounter = 0;
  private clearCount = 0;
  private clearedBroadcasts = 0;
  private readonly memory = new Map<string, PreferenceRecord>();
  private readonly files = new Map<string, PreferenceJson>();
  private readonly retired = new Set<string>();
  private readonly listeners = new Set<(change: PreferenceChange) => void>();
  private readonly delayedSetItems: DelayedSetItemReply[] = [];
  private heldCleared: PreferenceChange | null = null;

  callsToClear(): number {
    return this.clearCount;
  }

  deliveredClearedBroadcasts(): number {
    return this.clearedBroadcasts;
  }

  delayedReplyCount(): number {
    return this.delayedSetItems.length;
  }

  hasFile(key: string): boolean {
    return this.files.has(key);
  }

  isRetired(key: string): boolean {
    return this.retired.has(key);
  }

  onChange(handler: (change: PreferenceChange) => void): { dispose(): void } {
    this.listeners.add(handler);
    return {
      dispose: () => {
        this.listeners.delete(handler);
      },
    };
  }

  open(request: {
    readonly requestId: string;
    readonly importReport: PreferenceImportReport;
  }): Promise<PreferenceSnapshot> {
    const records: Record<string, PreferenceRecord> = {};
    const localStorageKeys: string[] = [];
    const retiredKeys: string[] = [];
    for (const key of DEVICE_PREFERENCE_KEYS) {
      const served = this.serveKey(
        key,
        request.importReport,
        request.requestId,
      );
      if (served.kind === "local") {
        localStorageKeys.push(key);
      } else {
        records[key] = served.record;
        if (served.retired) retiredKeys.push(key);
      }
    }
    return Promise.resolve({
      requestId: request.requestId,
      revision: this.revisionCounter,
      records,
      localStorageKeys,
      retiredKeys,
    });
  }

  setItem(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly value: PreferenceJson;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    this.requireDevice(request.id);
    const record = this.remember(
      request.id.key,
      request.value,
      request.requestId,
    );
    const result = { requestId: request.requestId, record };
    if (!this.delaySetItemReplies) {
      this.saveFile(request.id.key, request.value);
      return Promise.resolve(result);
    }
    return new Promise((resolve) => {
      this.delayedSetItems.push({ key: request.id.key, result, resolve });
    });
  }

  removeItem(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly removeLocalStorage: true;
  }> {
    return Promise.reject(
      new Error(`removeItem is outside the reset fake: ${request.requestId}`),
    );
  }

  saveConfirmed(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly value: PreferenceJson;
    readonly baseRevision: number;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly saved: boolean;
  }> {
    return Promise.reject(
      new Error(
        `saveConfirmed is outside the reset fake: ${request.requestId}`,
      ),
    );
  }

  setClearTime(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly version: number;
    readonly scopeKey: string;
    readonly clearedAt: number;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    return Promise.reject(
      new Error(`setClearTime is outside the reset fake: ${request.requestId}`),
    );
  }

  markSeen(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly version: number;
    readonly markKey: string;
    readonly seenAt: number;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    return Promise.reject(
      new Error(`markSeen is outside the reset fake: ${request.requestId}`),
    );
  }

  clear(request: {
    readonly requestId: string;
  }): Promise<{ readonly requestId: string; readonly revision: number }> {
    this.clearCount += 1;
    if (this.failDelete) return Promise.reject(new Error(CLEAR_DELETE_FAILED));
    const revision = this.nextRevision();
    this.files.clear();
    for (const key of DEVICE_PREFERENCE_KEYS) {
      this.memory.set(key, { value: null, revision });
      this.retired.add(key);
    }
    const change: PreferenceChange = {
      kind: "cleared",
      requestId: request.requestId,
      revision,
    };
    if (this.holdClearedBroadcast) {
      this.heldCleared = change;
    } else {
      this.broadcast(change);
    }
    return Promise.resolve({ requestId: request.requestId, revision });
  }

  releaseClearedBroadcast(): void {
    const change = this.heldCleared;
    this.heldCleared = null;
    if (change !== null) this.broadcast(change);
  }

  /**
   * Deliver each setItem the renderer is waiting on, then a turn that runs
   * after that reply's settle. A key already retired by clear is not saved.
   */
  releaseDelayedSetItemReplies(): Promise<void> {
    const waiting = this.delayedSetItems.splice(0);
    for (const reply of waiting) {
      if (!this.retired.has(reply.key)) {
        const value = reply.result.record.value;
        if (value !== null) this.saveFile(reply.key, value);
      }
      reply.resolve(reply.result);
    }
    return new Promise((resolve) => {
      queueMicrotask(resolve);
    });
  }

  private serveKey(
    key: string,
    report: PreferenceImportReport,
    requestId: string,
  ): ServedKey {
    if (this.retired.has(key)) {
      return { kind: "record", record: this.memoryRecord(key), retired: true };
    }
    if (this.files.has(key)) {
      return { kind: "record", record: this.memoryRecord(key), retired: true };
    }
    const imported = importedValue(report, key);
    if (imported === undefined) {
      if (report.kind === "failed") return { kind: "local" };
      return {
        kind: "record",
        record: this.memoryRecord(key),
        retired: false,
      };
    }
    const record = this.remember(key, imported, requestId);
    this.saveFile(key, imported);
    return { kind: "record", record, retired: true };
  }

  private memoryRecord(key: string): PreferenceRecord {
    return this.memory.get(key) ?? { value: null, revision: 0 };
  }

  private remember(
    key: string,
    value: PreferenceJson | null,
    requestId: string,
  ): PreferenceRecord {
    const revision = this.nextRevision();
    const record: PreferenceRecord = { value, revision };
    this.memory.set(key, record);
    this.broadcast({
      kind: "record",
      requestId,
      id: { key, accountId: null },
      record,
    });
    return record;
  }

  private saveFile(key: string, value: PreferenceJson): void {
    this.files.set(key, value);
    this.retired.add(key);
  }

  private requireDevice(id: {
    readonly key: string;
    readonly accountId: string | null;
  }): void {
    if (id.accountId !== null || !DEVICE_KEYS.has(id.key)) {
      throw new Error(`not a routed device preference: ${id.key}`);
    }
  }

  private nextRevision(): number {
    this.revisionCounter += 1;
    return this.revisionCounter;
  }

  private broadcast(change: PreferenceChange): void {
    if (change.kind === "cleared") this.clearedBroadcasts += 1;
    for (const listener of [...this.listeners]) listener(change);
  }
}

function importedValue(
  report: PreferenceImportReport,
  key: string,
): PreferenceJson | null | undefined {
  if (report.kind !== "complete" || !Object.hasOwn(report.values, key)) {
    return undefined;
  }
  return parseStoredPreference(report.values[key] ?? "");
}

function parseStoredPreference(raw: string): PreferenceJson | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPreferenceJson(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isPreferenceJson(value: unknown): value is PreferenceJson {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isPreferenceJson);
  if (typeof value === "object") return objectIsPreferenceJson(value);
  return false;
}

function objectIsPreferenceJson(value: object): boolean {
  for (const item of Object.values(value)) {
    if (!isPreferenceJson(item)) return false;
  }
  return true;
}

function routedChoice(key: string): string {
  return JSON.stringify({ state: { key }, version: 0 });
}

function writeEveryRoutedChoice(
  storage: PreferenceStorage,
): Map<string, string> {
  const written = new Map<string, string>();
  for (const key of DEVICE_PREFERENCE_KEYS) {
    const stored = routedChoice(key);
    storage.setItem(key, stored);
    written.set(key, stored);
  }
  return written;
}

function expectChoiceReads(
  storage: PreferenceStorage,
  written: ReadonlyMap<string, string>,
): void {
  for (const [key, stored] of written) {
    expect(storage.getItem(key)).toBe(stored);
  }
}

function expectChoiceFiles(
  main: FakePreferenceMain,
  written: ReadonlyMap<string, string>,
): void {
  for (const key of written.keys()) {
    expect(main.hasFile(key)).toBe(true);
  }
}

function expectDefaultReads(storage: PreferenceStorage): void {
  for (const key of DEVICE_PREFERENCE_KEYS) {
    expect(storage.getItem(key)).toBeNull();
  }
}

function expectNoRoutedFiles(main: FakePreferenceMain): void {
  for (const key of DEVICE_PREFERENCE_KEYS) {
    expect(main.hasFile(key)).toBe(false);
    expect(main.isRetired(key)).toBe(true);
  }
}

/** A fresh module pair, so this window's storage is the one its wipe clears. */
async function loadWipeWindow(): Promise<RoutedWindow> {
  vi.resetModules();
  const preferences = await import("@/lib/persist/preference-storage");
  const wipe = await import("@/lib/persist/wipe");
  return {
    preferenceStorage: preferences.preferenceStorage,
    openDesktopPreferences: preferences.openDesktopPreferences,
    clearAllPersistedStores: wipe.clearAllPersistedStores,
  };
}

/** The next launch: a new storage module on the same main process. */
async function loadPreferenceWindow(): Promise<
  Pick<RoutedWindow, "preferenceStorage" | "openDesktopPreferences">
> {
  vi.resetModules();
  const preferences = await import("@/lib/persist/preference-storage");
  return {
    preferenceStorage: preferences.preferenceStorage,
    openDesktopPreferences: preferences.openDesktopPreferences,
  };
}

describe("clearAllPersistedStores — preference files", () => {
  beforeEach(() => {
    // The IndexedDB cases above leave their own factory installed. A wipe that
    // reaches the renderer-database step needs one whose deletes succeed.
    installIndexedDB({ databases: () => Promise.resolve([]) });
  });

  it("drops every routed file and the next launch reads defaults", async () => {
    const gui = await loadWipeWindow();
    const main = new FakePreferenceMain();
    main.holdClearedBroadcast = true;
    await gui.openDesktopPreferences(main);
    const written = writeEveryRoutedChoice(gui.preferenceStorage);
    expectChoiceReads(gui.preferenceStorage, written);

    await gui.clearAllPersistedStores({ hostClear: null });

    // The cleared broadcast has not been delivered. This window's copy follows
    // the clear answer on its own.
    expect(main.deliveredClearedBroadcasts()).toBe(0);
    expect(main.callsToClear()).toBe(1);
    expectDefaultReads(gui.preferenceStorage);
    expectNoRoutedFiles(main);
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    main.releaseClearedBroadcast();
    const next = await loadPreferenceWindow();
    await next.openDesktopPreferences(main);

    expectDefaultReads(next.preferenceStorage);
    expectNoRoutedFiles(main);
  });

  it("never imports a routed Local Storage value an interrupted sweep left behind", async () => {
    const gui = await loadWipeWindow();
    const main = new FakePreferenceMain();
    await gui.openDesktopPreferences(main);
    gui.preferenceStorage.setItem(SETTINGS_KEY, routedChoice(SETTINGS_KEY));
    const leftover = JSON.stringify({
      state: { theme: "leftover" },
      version: 2,
    });
    localStorageMock.setItem(SETTINGS_KEY, leftover);
    const removeItem = localStorageMock.removeItem.bind(localStorageMock);
    vi.spyOn(localStorageMock, "removeItem").mockImplementation(
      (key: string) => {
        if (key === SETTINGS_KEY) throw new Error("sweep interrupted");
        removeItem(key);
      },
    );

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow("sweep interrupted");

    expect(main.callsToClear()).toBe(1);
    expect(main.hasFile(SETTINGS_KEY)).toBe(false);
    expect(main.isRetired(SETTINGS_KEY)).toBe(true);
    expect(localStorageMock.getItem(SETTINGS_KEY)).toBe(leftover);
    expect(reloadSpy).not.toHaveBeenCalled();

    const next = await loadPreferenceWindow();
    await next.openDesktopPreferences(main);

    expect(next.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(main.hasFile(SETTINGS_KEY)).toBe(false);
  });

  it("leaves every routed choice in place when tab-recovery reset fails", async () => {
    const gui = await loadWipeWindow();
    const main = new FakePreferenceMain();
    await gui.openDesktopPreferences(main);
    const written = writeEveryRoutedChoice(gui.preferenceStorage);
    resetTabRecoveryHistory.mockRejectedValueOnce(
      new Error("tab recovery reset failed"),
    );

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow("tab recovery reset failed");

    expect(main.callsToClear()).toBe(0);
    expectChoiceReads(gui.preferenceStorage, written);
    expectChoiceFiles(main, written);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("leaves the other window on defaults when its write reply arrives after the clear", async () => {
    const main = new FakePreferenceMain();
    main.delaySetItemReplies = true;
    const windowA = await loadWipeWindow();
    await windowA.openDesktopPreferences(main);
    const windowB = await loadPreferenceWindow();
    await windowB.openDesktopPreferences(main);
    expect(windowA.preferenceStorage).not.toBe(windowB.preferenceStorage);
    const stored = routedChoice(SETTINGS_KEY);
    windowB.preferenceStorage.setItem(SETTINGS_KEY, stored);
    expect(windowB.preferenceStorage.getItem(SETTINGS_KEY)).toBe(stored);
    expect(main.delayedReplyCount()).toBe(1);

    await windowA.clearAllPersistedStores({ hostClear: null });

    expect(main.delayedReplyCount()).toBe(1);
    expect(windowB.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    await main.releaseDelayedSetItemReplies();

    expect(windowB.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(main.hasFile(SETTINGS_KEY)).toBe(false);
  });

  it("rejects and does not sweep when deleting a preference file fails", async () => {
    const gui = await loadWipeWindow();
    const main = new FakePreferenceMain();
    main.failDelete = true;
    await gui.openDesktopPreferences(main);
    const stored = routedChoice(SETTINGS_KEY);
    gui.preferenceStorage.setItem(SETTINGS_KEY, stored);

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow(CLEAR_DELETE_FAILED);

    expect(main.callsToClear()).toBe(1);
    expect(gui.preferenceStorage.getItem(SETTINGS_KEY)).toBe(stored);
    expect(main.hasFile(SETTINGS_KEY)).toBe(true);
    expect(localStorageMock.getItem("traycer-gui-app:open-epic:u1:e1")).toBe(
      "{}",
    );
    expect(sessionStorageMock.getItem("traycer-gui-app:tabs")).toBe("{}");
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("sweeps the rate-limit read ledger and leaves another traycer key", async () => {
    const gui = await loadWipeWindow();
    const ledgerKey = `${LEDGER_KEY_PREFIX}host-1:provider-1:profile-1`;
    localStorageMock.setItem(ledgerKey, "1");
    sessionStorageMock.setItem(ledgerKey, "1");

    await gui.clearAllPersistedStores({ hostClear: null });

    expect(localStorageMock.getItem(ledgerKey)).toBeNull();
    expect(sessionStorageMock.getItem(ledgerKey)).toBeNull();
    expect(localStorageMock.getItem("traycer.token")).toBe("secret-auth-token");
    expect(sessionStorageMock.getItem("traycer.session")).toBe(
      "secret-session",
    );
  });

  it("skips preference files and still finishes when no desktop bridge is open", async () => {
    const gui = await loadWipeWindow();

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).resolves.toBeUndefined();

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(localStorageMock.getItem(SETTINGS_KEY)).toBeNull();
    expect(localStorageMock.getItem("traycer.token")).toBe("secret-auth-token");
  });
});
