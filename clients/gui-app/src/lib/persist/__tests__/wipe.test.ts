/// <reference types="node" />
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
  type DesktopStateClock,
  type DesktopStateFs,
  type DesktopStateLogger,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { DESKTOP_STATE_ROUTES } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-routes";
import type {
  DesktopStateChange,
  DesktopStateRecord,
  DesktopStateRecordValue,
  DesktopStateSnapshot,
  JsonValue,
} from "../../../../../desktop/src/ipc-contracts/desktop-state-types";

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
/** A routed key no store in this file writes, so a clear is what first retires it. */
const NUDGE_KEY = "traycer-gui-app:share-on-x-nudge";
/**
 * Shares the ledger prefix up to its trailing dot. Losing that dot sweeps it.
 */
const RATE_LIMIT_NEIGHBOUR = "traycer.rateLimits.manualReadBackup.x";

const ROUTE_STEMS: ReadonlySet<string> = new Set(
  DESKTOP_STATE_ROUTES.map((route) => route.file),
);

interface RoutedWindow {
  readonly preferenceStorage: PreferenceStorage;
  readonly openDesktopPreferences: (
    bridge: DesktopPreferenceBridge,
  ) => Promise<void>;
  readonly clearAllPersistedStores: (args: {
    hostClear: (() => Promise<void>) | null;
  }) => Promise<void>;
}

interface PreferenceWindow {
  readonly preferenceStorage: PreferenceStorage;
  readonly openDesktopPreferences: (
    bridge: DesktopPreferenceBridge,
  ) => Promise<void>;
}

const quietLogger: DesktopStateLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** The service's answer to one confirmed save, delivered onward unchanged. */
interface ConfirmedSaveAnswer {
  readonly requestId: string;
  readonly saved: boolean;
  readonly record: PreferenceRecord;
}

interface ScheduledTimer {
  readonly id: number;
  readonly at: number;
  cancelled: boolean;
  readonly callback: () => void;
}

/**
 * One window's view of the shared service. A reply or a cleared broadcast
 * can wait in transit; what arrives is the service's own result.
 */
class WindowPreferenceBridge implements DesktopPreferenceBridge {
  holdReplies = false;
  holdCleared = false;
  /**
   * Answers already produced by the service, in call order. Delivery to the
   * window may wait; the entry is the service's result, not a stand-in.
   */
  readonly confirmedSaves: ConfirmedSaveAnswer[] = [];
  /** Newest cleared revision the service broadcast, or 0 before the first. */
  clearedEventRevision = 0;
  private admissionId = 1;

  private readonly listeners = new Set<(change: PreferenceChange) => void>();
  private readonly parked: Array<() => void> = [];
  private readonly parkedWaiters: Array<() => void> = [];
  private readonly heldCleared: PreferenceChange[] = [];
  private readonly service: DesktopStateService;
  private readonly stop: () => void;

  constructor(service: DesktopStateService) {
    this.service = service;
    this.stop = service.onChange((change) => {
      const preferenceChange = toPreferenceChange(change);
      if (preferenceChange.kind === "cleared") {
        this.clearedEventRevision = preferenceChange.revision;
        if (this.holdCleared) {
          this.heldCleared.push(preferenceChange);
          return;
        }
      }
      this.emit(preferenceChange);
    });
  }

  close(): void {
    this.stop();
  }

  /**
   * Resolves once a reply is parked. A confirmed save parks only after the
   * service has answered, so the parked value is that answer.
   */
  replyParked(): Promise<void> {
    return new Promise((resolve) => {
      this.parkedWaiters.push(resolve);
    });
  }

  releaseReplies(): void {
    const parked = this.parked.splice(0);
    for (const deliver of parked) deliver();
  }

  releaseCleared(): void {
    const held = this.heldCleared.splice(0);
    for (const change of held) this.emit(change);
  }

  open(request: {
    readonly requestId: string;
    readonly importReport:
      | {
          readonly kind: "complete";
          readonly values: Readonly<Record<string, string>>;
        }
      | { readonly kind: "failed" };
  }): Promise<PreferenceSnapshot> {
    return this.deliver(
      this.service
        .open(request)
        .then((snapshot) => toPreferenceSnapshot(snapshot)),
    );
  }

  setItem(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly value: PreferenceJson;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    return this.answered(
      this.service.setItem({
        requestId: request.requestId,
        id: request.id,
        value: preferenceToRecord(request.value),
      }),
    );
  }

  removeItem(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly removeLocalStorage: true;
  }> {
    return this.deliver(
      this.service.removeItem(request).then((result) => ({
        requestId: result.requestId,
        record: toPreferenceRecord(result.record),
        removeLocalStorage: result.removeLocalStorage,
      })),
    );
  }

  async saveConfirmed(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly value: PreferenceJson;
    readonly baseRevision: number;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly saved: boolean;
  }> {
    const result = await this.service.saveConfirmed({
      requestId: request.requestId,
      id: request.id,
      value: preferenceToRecord(request.value),
      baseRevision: request.baseRevision,
    });
    const answer: ConfirmedSaveAnswer = {
      requestId: result.requestId,
      saved: result.saved,
      record: toPreferenceRecord(result.record),
    };
    this.confirmedSaves.push(answer);
    return this.deliver(Promise.resolve(answer));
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
    return this.answered(this.service.setClearTime(request));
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
    return this.answered(this.service.markSeen(request));
  }

  clear: DesktopPreferenceBridge["clear"] = async (request) => {
    const result = await this.deliver(this.service.clear(request));
    this.admissionId += 1;
    return {
      ...result,
      admission: { admissionId: this.admissionId, accountId: null },
    };
  };

  setPins(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly version: number;
    readonly changes: ReadonlyArray<{
      readonly surfaceKey: string;
      readonly hostId: string | null;
    }>;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    return this.answered(this.service.setPins(request));
  }

  // These windows stay signed out: no account is ever admitted.
  admission(): Promise<{
    readonly admissionId: number;
    readonly accountId: null;
  }> {
    return Promise.resolve({ admissionId: this.admissionId, accountId: null });
  }

  loadAccount(): Promise<never> {
    return Promise.reject(new Error("no account is admitted in this test"));
  }

  retireAccount: DesktopPreferenceBridge["retireAccount"] = () =>
    Promise.resolve();

  onAdmission(): { dispose(): void } {
    return { dispose: () => undefined };
  }

  onChange(handler: (change: PreferenceChange) => void): { dispose(): void } {
    this.listeners.add(handler);
    return {
      dispose: () => {
        this.listeners.delete(handler);
      },
    };
  }

  private answered(
    pending: Promise<{
      readonly requestId: string;
      readonly record: DesktopStateRecord;
    }>,
  ): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    return this.deliver(
      pending.then((result) => ({
        requestId: result.requestId,
        record: toPreferenceRecord(result.record),
      })),
    );
  }

  private deliver<T>(pending: Promise<T>): Promise<T> {
    if (!this.holdReplies) return pending;
    return new Promise((resolve, reject) => {
      this.parked.push(() => {
        pending.then(resolve, reject);
      });
      const waiters = this.parkedWaiters.splice(0);
      for (const waiter of waiters) waiter();
    });
  }

  private emit(change: PreferenceChange): void {
    for (const listener of this.listeners) listener(change);
  }
}

const openBridges: WindowPreferenceBridge[] = [];

function connect(service: DesktopStateService): WindowPreferenceBridge {
  const bridge = new WindowPreferenceBridge(service);
  openBridges.push(bridge);
  return bridge;
}

function closeBridges(): void {
  for (const bridge of openBridges) bridge.close();
  openBridges.length = 0;
}

function freshPreferenceDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), "traycer-wipe-preferences-"));
}

async function loadedService(
  directory: string,
  fs: DesktopStateFs,
  clock: DesktopStateClock,
): Promise<DesktopStateService> {
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock,
    logger: quietLogger,
  });
  await service.load();
  return service;
}

/**
 * Fires timers only when `advance` says so, in due order. A retry the service
 * armed can be driven to its callback without waiting out the delay.
 */
class FakeClock implements DesktopStateClock {
  private timeMs: number;
  private nextId = 1;
  private readonly timers: ScheduledTimer[] = [];

  constructor(startMs: number) {
    this.timeMs = startMs;
  }

  now(): number {
    return this.timeMs;
  }

  schedule(delayMs: number, callback: () => void): { cancel(): void } {
    const id = this.nextId;
    this.nextId += 1;
    const timer: ScheduledTimer = {
      id,
      at: this.timeMs + delayMs,
      cancelled: false,
      callback,
    };
    this.timers.push(timer);
    return {
      cancel: () => {
        timer.cancelled = true;
      },
    };
  }

  /** Whether a timer is armed to fire `delayMs` from now. */
  hasTimerIn(delayMs: number): boolean {
    const at = this.timeMs + delayMs;
    return this.timers.some((timer) => !timer.cancelled && timer.at === at);
  }

  advance(ms: number): void {
    const target = this.timeMs + ms;
    for (;;) {
      const next = this.nextDue(target);
      if (next === null) break;
      this.timeMs = next.at;
      next.cancelled = true;
      next.callback();
    }
    this.timeMs = target;
  }

  private nextDue(target: number): ScheduledTimer | null {
    let next: ScheduledTimer | null = null;
    for (const timer of this.timers) {
      if (!isDueBefore(timer, target, next)) continue;
      next = timer;
    }
    return next;
  }
}

function isDueBefore(
  timer: ScheduledTimer,
  target: number,
  next: ScheduledTimer | null,
): boolean {
  if (timer.cancelled || timer.at > target) return false;
  if (next === null || timer.at < next.at) return true;
  return timer.at === next.at && timer.id < next.id;
}

/**
 * Real filesystem, except `settings.json` unlink fails until `recover`.
 * `deletedAfterRecovery` settles once that file's unlink succeeds, which only
 * a retry the service runs on its own can do.
 */
class SettingsUnlinkFs implements DesktopStateFs {
  readonly deletedAfterRecovery: Promise<void>;
  private failSettingsUnlink = true;
  private markDeleted: () => void = () => undefined;
  private readonly settingsSuffix = `${sep}settings.json`;

  constructor() {
    this.deletedAfterRecovery = new Promise((resolve) => {
      this.markDeleted = resolve;
    });
  }

  recover(): void {
    this.failSettingsUnlink = false;
  }

  mkdir(path: string): Promise<void> {
    return nodeDesktopStateFs.mkdir(path);
  }

  readdir(path: string): Promise<readonly string[]> {
    return nodeDesktopStateFs.readdir(path);
  }

  readFile(path: string): Promise<string> {
    return nodeDesktopStateFs.readFile(path);
  }

  writeFile(path: string, data: string): Promise<void> {
    return nodeDesktopStateFs.writeFile(path, data);
  }

  rename(from: string, to: string): Promise<void> {
    return nodeDesktopStateFs.rename(from, to);
  }

  syncDirectory(path: string): Promise<void> {
    return nodeDesktopStateFs.syncDirectory(path);
  }

  async unlink(path: string): Promise<void> {
    if (!path.endsWith(this.settingsSuffix)) {
      return nodeDesktopStateFs.unlink(path);
    }
    if (this.failSettingsUnlink) {
      throw new Error(`unlink failed: ${path}`);
    }
    await nodeDesktopStateFs.unlink(path);
    this.markDeleted();
  }
}

/**
 * Real filesystem, except one operation `clear` must refuse on.
 * `ledger` fails `import.json` reads with EIO, so the ledger stays blocked.
 * `folder` fails every listing with EIO, so account files stay undiscovered.
 * `after-load` lists for real until `refuseListings`, then fails listings
 * with EIO: load has seen the folder, and the failed listing is `clear`'s.
 */
class RefusingFs implements DesktopStateFs {
  private readonly ledgerSuffix = `${sep}import.json`;
  private readonly failure: "ledger" | "folder" | "after-load";
  private listingsRefused: boolean;

  constructor(failure: "ledger" | "folder" | "after-load") {
    this.failure = failure;
    // `folder` refuses load's listing too. `after-load` stays listable until
    // `refuseListings`, so load sees the folder.
    this.listingsRefused = failure === "folder";
  }

  /** Fail later listings with EIO. Load's listing already returned. */
  refuseListings(): void {
    this.listingsRefused = true;
  }

  mkdir(path: string): Promise<void> {
    return nodeDesktopStateFs.mkdir(path);
  }

  readdir(path: string): Promise<readonly string[]> {
    if (this.listingsRefused) return Promise.reject(ioError("EIO"));
    return nodeDesktopStateFs.readdir(path);
  }

  readFile(path: string): Promise<string> {
    if (this.failure === "ledger" && path.endsWith(this.ledgerSuffix)) {
      return Promise.reject(ioError("EIO"));
    }
    return nodeDesktopStateFs.readFile(path);
  }

  writeFile(path: string, data: string): Promise<void> {
    return nodeDesktopStateFs.writeFile(path, data);
  }

  rename(from: string, to: string): Promise<void> {
    return nodeDesktopStateFs.rename(from, to);
  }

  syncDirectory(path: string): Promise<void> {
    return nodeDesktopStateFs.syncDirectory(path);
  }

  unlink(path: string): Promise<void> {
    return nodeDesktopStateFs.unlink(path);
  }
}

/** A non-ENOENT I/O error. `readEnvelope` treats that as a blocked ledger. */
function ioError(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(code);
  error.code = code;
  return error;
}

function toPreferenceChange(change: DesktopStateChange): PreferenceChange {
  if (change.kind === "retired") {
    return { kind: "retired", keys: change.keys };
  }
  if (change.kind === "cleared") {
    return {
      kind: "cleared",
      requestId: change.requestId,
      revision: change.revision,
    };
  }
  return {
    kind: "record",
    requestId: change.requestId,
    id: { key: change.id.key, accountId: change.id.accountId },
    record: toPreferenceRecord(change.record),
  };
}

function toPreferenceSnapshot(
  snapshot: DesktopStateSnapshot,
): PreferenceSnapshot {
  const records: { [key: string]: PreferenceRecord } = {};
  for (const [key, record] of Object.entries(snapshot.records)) {
    records[key] = toPreferenceRecord(record);
  }
  return {
    requestId: snapshot.requestId,
    revision: snapshot.revision,
    records,
    localStorageKeys: snapshot.localStorageKeys,
    retiredKeys: snapshot.retiredKeys,
  };
}

function toPreferenceRecord(record: DesktopStateRecord): PreferenceRecord {
  return {
    value: record.value === null ? null : jsonToPreference(record.value),
    revision: record.revision,
  };
}

function isJsonList(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function isPreferenceList(
  value: PreferenceJson,
): value is readonly PreferenceJson[] {
  return Array.isArray(value);
}

function jsonToPreference(value: JsonValue): PreferenceJson {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (isJsonList(value)) {
    return value.map((item) => jsonToPreference(item));
  }
  const record: { [key: string]: PreferenceJson } = {};
  for (const [key, item] of Object.entries(value)) {
    record[key] = jsonToPreference(item);
  }
  return record;
}

function preferenceToRecord(value: PreferenceJson): DesktopStateRecordValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("preference value is not a record");
  }
  const record: { [key: string]: JsonValue } = {};
  for (const [key, item] of Object.entries(value)) {
    record[key] = preferenceToJson(item);
  }
  return record;
}

function preferenceToJson(value: PreferenceJson): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (isPreferenceList(value)) {
    return value.map((item) => preferenceToJson(item));
  }
  const record: { [key: string]: JsonValue } = {};
  for (const [key, item] of Object.entries(value)) {
    record[key] = preferenceToJson(item);
  }
  return record;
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

function expectDefaultReads(storage: PreferenceStorage): void {
  for (const key of DEVICE_PREFERENCE_KEYS) {
    expect(storage.getItem(key)).toBeNull();
  }
}

/** A store file's stem, for `settings.json` and `settings.unreadable-<time>.json`. */
function routedStem(name: string): string | null {
  const dot = name.indexOf(".");
  if (dot <= 0) return null;
  const stem = name.slice(0, dot);
  return ROUTE_STEMS.has(stem) ? stem : null;
}

/** Routed stems only. `import.json` is the retirement ledger, not a store file. */
async function routedFileNames(directory: string): Promise<string[]> {
  const names = await readdir(directory);
  return names.filter((name) => routedStem(name) !== null).sort();
}

/**
 * A store file, so the window serves `key` from its record. A blocked ledger
 * never scans, and a missing file would stay on Local Storage instead.
 */
async function writeChoiceFile(directory: string, key: string): Promise<void> {
  const text = `${JSON.stringify(
    {
      formatVersion: 1,
      body: { version: 0, state: { key } },
    },
    null,
    2,
  )}\n`;
  await writeFile(join(directory, fileNameForKey(key)), text);
}

function fileNameForKey(key: string): string {
  const route = DESKTOP_STATE_ROUTES.find((item) => item.key === key);
  if (route === undefined) {
    throw new Error(`not a desktop state route: ${key}`);
  }
  return `${route.file}.json`;
}

async function expectChoiceFiles(
  directory: string,
  written: ReadonlyMap<string, string>,
): Promise<void> {
  const names = new Set(await routedFileNames(directory));
  for (const key of written.keys()) {
    expect(names.has(fileNameForKey(key))).toBe(true);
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

/** The next launch: a new storage module. The caller opens a new service. */
async function loadPreferenceWindow(): Promise<PreferenceWindow> {
  vi.resetModules();
  const preferences = await import("@/lib/persist/preference-storage");
  return {
    preferenceStorage: preferences.preferenceStorage,
    openDesktopPreferences: preferences.openDesktopPreferences,
  };
}

async function launchNext(directory: string): Promise<PreferenceWindow> {
  const service = await loadedService(
    directory,
    nodeDesktopStateFs,
    systemDesktopStateClock,
  );
  const window = await loadPreferenceWindow();
  await window.openDesktopPreferences(connect(service));
  return window;
}

async function openWindow(
  directory: string,
  fs: DesktopStateFs,
  clock: DesktopStateClock,
): Promise<{
  service: DesktopStateService;
  gui: RoutedWindow;
  bridge: WindowPreferenceBridge;
}> {
  const service = await loadedService(directory, fs, clock);
  const gui = await loadWipeWindow();
  const bridge = connect(service);
  await gui.openDesktopPreferences(bridge);
  return { service, gui, bridge };
}

describe("clearAllPersistedStores — preference files", () => {
  let directory = "";

  beforeEach(async () => {
    // The IndexedDB cases above leave their own factory installed. A wipe that
    // reaches the renderer-database step needs one whose deletes succeed.
    installIndexedDB({ databases: () => Promise.resolve([]) });
    directory = await freshPreferenceDirectory();
  });

  afterEach(async () => {
    closeBridges();
    if (directory !== "") {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("drops every routed file and the next launch reads defaults", async () => {
    const { service, gui, bridge } = await openWindow(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    writeEveryRoutedChoice(gui.preferenceStorage);
    await service.flush();
    bridge.holdCleared = true;

    await gui.clearAllPersistedStores({ hostClear: null });

    expectDefaultReads(gui.preferenceStorage);
    expect(await routedFileNames(directory)).toEqual([]);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    bridge.releaseCleared();
    expectDefaultReads(gui.preferenceStorage);

    const next = await launchNext(directory);
    expectDefaultReads(next.preferenceStorage);
    expect(await routedFileNames(directory)).toEqual([]);
  });

  it("never imports a Local Storage value an interrupted sweep left behind", async () => {
    const gui = await loadWipeWindow();
    const service = await loadedService(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    const leftover = JSON.stringify({
      state: { theme: "leftover" },
      version: 2,
    });
    localStorageMock.setItem(SETTINGS_KEY, leftover);
    const getItem = vi
      .spyOn(localStorageMock, "getItem")
      .mockImplementation(() => {
        throw new Error("preference scan failed");
      });
    try {
      await gui.openDesktopPreferences(connect(service));
    } finally {
      getItem.mockRestore();
    }
    expect(gui.preferenceStorage.getItem(SETTINGS_KEY)).toBe(leftover);
    expect(await routedFileNames(directory)).toEqual([]);
    // A failed scan serves this key from Local Storage, so `retired` keeps
    // the copy. The sweep is what reaches it, and the sweep stops here.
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

    expect(localStorageMock.getItem(SETTINGS_KEY)).toBe(leftover);
    expect(reloadSpy).not.toHaveBeenCalled();

    const next = await launchNext(directory);
    expect(next.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(await routedFileNames(directory)).toEqual([]);
  });

  it("removes a copy-served key from Local Storage on retired, before the sweep", async () => {
    const { gui } = await openWindow(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    // Appended after the seed, so the sweep would reach it after `open-epic`.
    // The window serves the key from its copy, and `retired` removes this
    // Local Storage value first.
    const stale = routedChoice(NUDGE_KEY);
    localStorageMock.setItem(NUDGE_KEY, stale);
    const removed: string[] = [];
    const removeItem = localStorageMock.removeItem.bind(localStorageMock);
    vi.spyOn(localStorageMock, "removeItem").mockImplementation(
      (key: string) => {
        removed.push(key);
        removeItem(key);
      },
    );

    await gui.clearAllPersistedStores({ hostClear: null });

    const nudgeIndex = removed.indexOf(NUDGE_KEY);
    const sweepIndex = removed.indexOf("traycer-gui-app:open-epic:u1:e1");
    expect(nudgeIndex).toBeGreaterThanOrEqual(0);
    expect(nudgeIndex).toBeLessThan(sweepIndex);
    expect(localStorageMock.getItem(NUDGE_KEY)).toBeNull();
    expect(localStorageMock.getItem("traycer-gui-app:open-epic:u1:e1")).toBe(
      null,
    );
  });

  it("leaves every routed choice in place when tab-recovery reset fails", async () => {
    const { service, gui } = await openWindow(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    const written = writeEveryRoutedChoice(gui.preferenceStorage);
    await service.flush();
    const clear = vi.spyOn(service, "clear");
    resetTabRecoveryHistory.mockRejectedValueOnce(
      new Error("tab recovery reset failed"),
    );

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow("tab recovery reset failed");

    expect(clear).not.toHaveBeenCalled();
    expectChoiceReads(gui.preferenceStorage, written);
    await expectChoiceFiles(directory, written);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("leaves the other window on defaults when its confirmed save arrives after the clear", async () => {
    const service = await loadedService(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    const windowA = await loadWipeWindow();
    await windowA.openDesktopPreferences(connect(service));
    const windowB = await loadPreferenceWindow();
    const bridgeB = connect(service);
    await windowB.openDesktopPreferences(bridgeB);
    // Open has to finish on the real reply. Only the confirmed save waits.
    bridgeB.holdReplies = true;
    expect(windowA.preferenceStorage).not.toBe(windowB.preferenceStorage);
    const stored = routedChoice(SETTINGS_KEY);
    const parked = bridgeB.replyParked();
    const pending = windowB.preferenceStorage.saveConfirmed(
      SETTINGS_KEY,
      stored,
    );
    await parked;

    await windowA.clearAllPersistedStores({ hostClear: null });

    bridgeB.releaseReplies();
    // Main saved the bytes. The window answers false: the clear is newer,
    // so those bytes are not the record it holds.
    expect(await pending).toBe(false);
    expect(bridgeB.confirmedSaves).toHaveLength(1);
    const answer = bridgeB.confirmedSaves[0];
    // The service committed B's record before the clear. The window still
    // shows defaults because that revision is older than the clear.
    expect(answer.saved).toBe(true);
    expect(answer.record.value).not.toBeNull();
    expect(JSON.stringify(answer.record.value)).toBe(stored);
    expect(answer.record.revision).toBeLessThan(bridgeB.clearedEventRevision);
    expect(windowB.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(await routedFileNames(directory)).toEqual([]);
  });

  it("rejects and does not sweep when deleting a preference file fails", async () => {
    const clock = new FakeClock(1_700_000_000_000);
    const fs = new SettingsUnlinkFs();
    const { service, gui } = await openWindow(directory, fs, clock);
    const stored = routedChoice(SETTINGS_KEY);
    gui.preferenceStorage.setItem(SETTINGS_KEY, stored);
    await service.flush();

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow("desktop state could not finish the clear yet");

    // Accepted in memory at the broadcast, while the file delete is still owed.
    expect(gui.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(await routedFileNames(directory)).toContain("settings.json");
    expect(localStorageMock.getItem("traycer-gui-app:open-epic:u1:e1")).toBe(
      "{}",
    );
    expect(sessionStorageMock.getItem("traycer-gui-app:tabs")).toBe("{}");
    expect(reloadSpy).not.toHaveBeenCalled();

    // The first owed-work delay: main retries the delete on its own.
    expect(clock.hasTimerIn(1_000)).toBe(true);
    fs.recover();
    clock.advance(1_000);
    await fs.deletedAfterRecovery;

    expect(await routedFileNames(directory)).not.toContain("settings.json");
    const next = await launchNext(directory);
    expectDefaultReads(next.preferenceStorage);
  });

  it("rejects and leaves the choice when the retirement ledger cannot be read", async () => {
    const stored = routedChoice(SETTINGS_KEY);
    await writeChoiceFile(directory, SETTINGS_KEY);
    const { service, gui, bridge } = await openWindow(
      directory,
      new RefusingFs("ledger"),
      systemDesktopStateClock,
    );
    gui.preferenceStorage.setItem(SETTINGS_KEY, stored);
    await service.flush();

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow("desktop state cannot save retired keys; not cleared");

    expect(gui.preferenceStorage.getItem(SETTINGS_KEY)).toBe(stored);
    expect(await routedFileNames(directory)).toContain(
      fileNameForKey(SETTINGS_KEY),
    );
    expect(bridge.clearedEventRevision).toBe(0);
    expect(localStorageMock.getItem("traycer-gui-app:open-epic:u1:e1")).toBe(
      "{}",
    );
    expect(sessionStorageMock.getItem("traycer-gui-app:tabs")).toBe("{}");
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("rejects and leaves the choice when the preference folder cannot be listed", async () => {
    const { service, gui, bridge } = await openWindow(
      directory,
      new RefusingFs("folder"),
      systemDesktopStateClock,
    );
    const stored = routedChoice(SETTINGS_KEY);
    gui.preferenceStorage.setItem(SETTINGS_KEY, stored);
    await service.flush();

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow("desktop state cannot list its folder; not cleared");

    expect(gui.preferenceStorage.getItem(SETTINGS_KEY)).toBe(stored);
    expect(await routedFileNames(directory)).toContain(
      fileNameForKey(SETTINGS_KEY),
    );
    expect(bridge.clearedEventRevision).toBe(0);
    expect(localStorageMock.getItem("traycer-gui-app:open-epic:u1:e1")).toBe(
      "{}",
    );
    expect(sessionStorageMock.getItem("traycer-gui-app:tabs")).toBe("{}");
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("rejects and leaves the choice when the folder cannot be listed at clear", async () => {
    const fs = new RefusingFs("after-load");
    const { service, gui, bridge } = await openWindow(
      directory,
      fs,
      systemDesktopStateClock,
    );
    const stored = routedChoice(SETTINGS_KEY);
    gui.preferenceStorage.setItem(SETTINGS_KEY, stored);
    await service.flush();
    // Load listed the folder. This failure is `clear`'s listing.
    fs.refuseListings();

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow("desktop state cannot list its folder; not cleared");

    expect(gui.preferenceStorage.getItem(SETTINGS_KEY)).toBe(stored);
    expect(await routedFileNames(directory)).toContain(
      fileNameForKey(SETTINGS_KEY),
    );
    expect(bridge.clearedEventRevision).toBe(0);
    expect(localStorageMock.getItem("traycer-gui-app:open-epic:u1:e1")).toBe(
      "{}",
    );
    expect(sessionStorageMock.getItem("traycer-gui-app:tabs")).toBe("{}");
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("sweeps the rate-limit read ledger and leaves a near neighbour", async () => {
    const gui = await loadWipeWindow();
    const ledgerKey = `${LEDGER_KEY_PREFIX}host-1:provider-1:profile-1`;
    localStorageMock.setItem(ledgerKey, "1");
    sessionStorageMock.setItem(ledgerKey, "1");
    localStorageMock.setItem(RATE_LIMIT_NEIGHBOUR, "keep");
    sessionStorageMock.setItem(RATE_LIMIT_NEIGHBOUR, "keep");

    await gui.clearAllPersistedStores({ hostClear: null });

    expect(localStorageMock.getItem(ledgerKey)).toBeNull();
    expect(sessionStorageMock.getItem(ledgerKey)).toBeNull();
    expect(localStorageMock.getItem(RATE_LIMIT_NEIGHBOUR)).toBe("keep");
    expect(sessionStorageMock.getItem(RATE_LIMIT_NEIGHBOUR)).toBe("keep");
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

describe("clearAllPersistedStores — a write after the clear", () => {
  let directory = "";

  beforeEach(async () => {
    installIndexedDB({ databases: () => Promise.resolve([]) });
    directory = await freshPreferenceDirectory();
  });

  afterEach(async () => {
    closeBridges();
    if (directory !== "") {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a write landed after the clear when the clear's broadcast arrives", async () => {
    const { gui, bridge } = await openWindow(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    bridge.holdCleared = true;
    await gui.clearAllPersistedStores({ hostClear: null });
    const stored = JSON.stringify({
      state: { marker: "after-clear" },
      version: 3,
    });

    const saved = await gui.preferenceStorage.saveConfirmed(
      SETTINGS_KEY,
      stored,
    );

    expect(saved).toBe(true);
    bridge.releaseCleared();
    expect(gui.preferenceStorage.getItem(SETTINGS_KEY)).toBe(stored);
    const onDisk = await readFile(
      join(directory, fileNameForKey(SETTINGS_KEY)),
      "utf8",
    );
    expect(onDisk).toContain("after-clear");
  });
});
