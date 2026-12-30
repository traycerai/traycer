/// <reference types="node" />
import { installFakeWebLocks } from "../test-support/fake-web-locks";
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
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
import { DesktopStateAdmissions } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestBridge,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  installFreshIndexedDb,
  rawPut,
} from "@/lib/composer/__tests__/fake-idb";
import {
  installRealDraftImages,
  realDraftImagesMain,
} from "@/lib/composer/__tests__/real-draft-images-main";

// Mock the projection-debounce module so `drainActiveDesktopPerWindowProjection`
// is observable; the real implementation would no-op without an active bridge,
// but the spy lets us assert the `hostClear === null` fallback path.
const drainActiveDesktopPerWindowProjection = vi.fn<() => Promise<void>>(() =>
  Promise.resolve(),
);
const drainDesktopTabsPersistence = vi.fn<() => Promise<void>>(() =>
  Promise.resolve(),
);
const resetTabRecoveryHistory = vi.fn<() => Promise<void>>(() =>
  Promise.resolve(),
);
vi.mock("@/lib/windows/per-window-projection-debounce", () => ({
  drainActiveDesktopPerWindowProjection: () =>
    drainActiveDesktopPerWindowProjection(),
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
import { setWebApp } from "@/lib/mobile-app";
import { persistKey, recordMapStorageKey } from "@/lib/persist/keys";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import { DEVICE_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import type {
  DesktopPreferenceBridge,
  PreferenceStorage,
  PreferenceSnapshot,
} from "@/lib/persist/preference-storage";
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

function imageBytes(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(text));
}

async function sha256Of(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** A connection that never lets go, so a deletion of `name` stays blocked. */
function holdConnection(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () =>
      reject(open.error ?? new Error("the IndexedDB open failed"));
  });
}

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases())
    .map(({ name }) => name ?? "")
    .filter((name) => name.includes("landing-image"))
    .sort();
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
  "traycer-gui-app:consumed-initial-route:w1:/draft/new": "1",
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
  const webLocks = installFakeWebLocks();
  onTestFinished(webLocks.restore);
  drainActiveDesktopPerWindowProjection.mockClear();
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
  it("clears the durable draft and reloads when the browser has no Web Locks API", async () => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const { phoneDraftLifetimeKey, availablePhoneDraftLifetime } =
      await import("../phone-draft-journal");
    const key = recordMapStorageKey(
      persistKey("composer-drafts-by-task"),
      "owner",
    );
    localStorageMock.setItem(key, "unsent");
    locks.remove();
    await clearAllPersistedStores({ hostClear: null });
    expect(localStorageMock.getItem(key)).toBeNull();
    expect(localStorageMock.getItem(phoneDraftLifetimeKey)).toEqual(
      expect.any(String),
    );
    expect(availablePhoneDraftLifetime()).toBe(
      localStorageMock.getItem(phoneDraftLifetimeKey),
    );
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps a save arriving during Clear behind its sweep without Web Locks", async () => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    locks.remove();
    const { withAccountStorageLock } = await import("../account-storage-lock");
    const { phoneDraftLifetimeKey } = await import("../phone-draft-journal");
    const key = persistKey("composer-drafts-by-task");
    localStorageMock.setItem(key, "before");
    const active = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    retireCanvasBrowserStorage.mockImplementationOnce(() => {
      active.resolve();
      return gate.promise;
    });
    const clearing = clearAllPersistedStores({ hostClear: null });
    await Promise.race([active.promise, clearing]);
    const save = withAccountStorageLock(() => {
      const lifetime = localStorageMock.getItem(phoneDraftLifetimeKey);
      localStorageMock.setItem(key, "after");
      return lifetime;
    });
    const held = localStorageMock.getItem(key);
    gate.resolve();
    await clearing;
    expect(held).toBe("before");
    expect(await save).toEqual(expect.any(String));
    expect(localStorageMock.getItem(key)).toBe("after");
  });

  it.each(["denied", "quota"])(
    "leaves the durable draft intact when Clear admission is %s",
    async (failure) => {
      const locks = installFakeWebLocks();
      onTestFinished(locks.restore);
      const key = recordMapStorageKey(
        persistKey("composer-drafts-by-task"),
        "owner",
      );
      localStorageMock.setItem(key, "unsent");
      if (failure === "denied") locks.refuseRequests();
      if (failure === "quota") {
        const write = localStorageMock.setItem.bind(localStorageMock);
        vi.spyOn(localStorageMock, "setItem").mockImplementation(
          (name, value) => {
            if (name === persistKey("phone-draft-lifetime"))
              throw new DOMException("quota", "QuotaExceededError");
            write(name, value);
          },
        );
      }
      await expect(
        clearAllPersistedStores({ hostClear: null }),
      ).rejects.toThrow();
      expect(localStorageMock.getItem(key)).toBe("unsent");
      expect(reloadSpy).not.toHaveBeenCalled();
    },
  );

  it("keeps draft storage closed when Clear cannot publish its final token and recovers on the next Clear", async () => {
    const { phoneDraftLifetimeKey, availablePhoneDraftLifetime } =
      await import("../phone-draft-journal");
    const row = recordMapStorageKey(
      persistKey("composer-drafts-by-task"),
      "owner",
    );
    localStorageMock.setItem(row, "draft before sweep");
    const write = localStorageMock.setItem.bind(localStorageMock);
    let refusedFinalToken = false;
    const refuse = vi
      .spyOn(localStorageMock, "setItem")
      .mockImplementation((key, value) => {
        if (key === phoneDraftLifetimeKey && !value.startsWith("clearing:")) {
          refusedFinalToken = true;
          throw new DOMException("quota", "QuotaExceededError");
        }
        write(key, value);
      });
    await expect(
      clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow();
    expect(refusedFinalToken).toBe(true);
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(localStorageMock.getItem(row)).toBeNull();
    expect(localStorageMock.getItem(phoneDraftLifetimeKey)).toMatch(
      /^clearing:/,
    );
    expect(availablePhoneDraftLifetime()).toBeNull();
    refuse.mockRestore();
    await clearAllPersistedStores({ hostClear: null });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(availablePhoneDraftLifetime()).toEqual(expect.any(String));
    expect(localStorageMock.getItem(row)).toBeNull();
  });

  it("keeps the pre-Clear writer out even when its pending lock request resumes after the sweep", async () => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const { PhoneDraftJournal, phoneDraftChange, phoneDraftRowKey } =
      await import("../phone-draft-journal");
    const name = persistKey("composer-drafts-by-task");
    const owner = "owner";
    const key = "@owner/epic:chat";
    const address = phoneDraftRowKey(name, owner, "drafts", key);
    const journal = new PhoneDraftJournal({
      local: localStorageMock,
      name,
      owner,
      fields: ["drafts"],
      refresh: () => undefined,
      admitted: () => true,
    });
    const row = JSON.stringify({
      state: { drafts: { [key]: { draftId: "prior", content: "old bytes" } } },
    });
    const change = phoneDraftChange({ field: "drafts", key }, row, null, null);
    journal.stage([change]);
    await clearAllPersistedStores({ hostClear: null });
    journal.flush();
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    expect(() => journal.stage([change])).toThrow();
    expect(localStorageMock.getItem(address)).toBeNull();
    expect(
      snapshotKeys(localStorageMock).some((k) =>
        localStorageMock.getItem(k)?.includes("old bytes"),
      ),
    ).toBe(false);
    const fresh = new PhoneDraftJournal({
      local: localStorageMock,
      name,
      owner,
      fields: ["drafts"],
      refresh: () => undefined,
      admitted: () => true,
    });
    const next = JSON.stringify({
      state: {
        drafts: { [key]: { draftId: "current", content: "new bytes" } },
      },
    });
    fresh.stage([phoneDraftChange({ field: "drafts", key }, next, null, null)]);
    fresh.flush();
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    expect(localStorageMock.getItem(address)).toBe(next);
  });

  it("removes only `traycer-gui-app:`-boundary keys from BOTH storages; auth + unrelated + `traycer-gui-appX` survive", async () => {
    for (const owner of ["a", "b"]) {
      for (const record of [
        "composer-drafts-by-task",
        "new-conversation-drafts",
      ]) {
        localStorageMock.setItem(
          recordMapStorageKey(
            recordMapStorageKey(persistKey(record), owner),
            JSON.stringify(["drafts", "row"]),
          ),
          "{}",
        );
      }
    }
    await clearAllPersistedStores({ hostClear: null });

    expect(snapshotKeys(localStorageMock)).toEqual(
      [
        "traycer.token",
        "some-unrelated-key",
        "traycer-gui-appX:foo",
        persistKey("phone-draft-lifetime"),
      ].sort(),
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

  it("also removes a computer pick an older mobile build kept outside the prefix", async () => {
    localStorageMock.setItem(
      "traycer.mobile.preferred-host.account-a",
      "picked-host",
    );

    await clearAllPersistedStores({ hostClear: null });

    expect(
      localStorageMock.getItem("traycer.mobile.preferred-host.account-a"),
    ).toBeNull();
    expect(localStorageMock.getItem("traycer.token")).not.toBeNull();
  });

  it("drains source and tabs projections BEFORE the provided `hostClear`", async () => {
    const order: string[] = [];
    drainActiveDesktopPerWindowProjection.mockImplementation(() => {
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

    expect(drainActiveDesktopPerWindowProjection).toHaveBeenCalledTimes(1);
    expect(drainDesktopTabsPersistence).toHaveBeenCalledTimes(1);
    expect(hostClear).toHaveBeenCalledTimes(1);
    // Drain MUST precede the clear so the unload-time flush can't re-push
    // pre-wipe state and resurrect the snapshot we just cleared.
    expect(order).toEqual(["source-drain", "tabs-drain", "hostClear"]);
  });

  it("falls back to `drainActiveDesktopPerWindowProjection` when `hostClear` is null", async () => {
    await clearAllPersistedStores({ hostClear: null });

    expect(drainActiveDesktopPerWindowProjection).toHaveBeenCalledTimes(1);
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
  it("deletes the website's New bot and thread boxes, one that split off included", async () => {
    installFreshIndexedDb();
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    const drafts = await import("@/stores/task-bots/chat-draft-store");
    const typed = (text: string) => ({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    const draft = await drafts.createChatDraft(
      {
        userId: "user-1",
        epicId: "task-1",
        hostId: "host-1",
        thread: null,
        fork: null,
        anchorTitle: null,
        anchorText: null,
        startMessage: null,
      },
      null,
    );
    await drafts.editChatDraft(draft, { content: typed("one") });
    await drafts.editChatDraft(draft, {
      content: typed("two"),
      seen: draft.content,
    });
    expect(
      await drafts.readReleasedChatDrafts("user-1", "task-1"),
    ).toHaveLength(1);

    await clearAllPersistedStores({ hostClear: null });

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(await drafts.readChatDraft("user-1", draft.id)).toBeUndefined();
    expect(await drafts.readReleasedChatDrafts("user-1", "task-1")).toEqual([]);
  });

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
        "traycer-gui-app:held-body-journal",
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

  describe("the held-body journal", () => {
    const JOURNAL_DB_NAME = "traycer-gui-app:held-body-journal";

    async function journalDatabaseExists(
      factory: IDBFactory,
    ): Promise<boolean> {
      const listed = await factory.databases();
      return listed.some(({ name }) => name === JOURNAL_DB_NAME);
    }

    it("Clear local app state removes the journal", async () => {
      installFreshIndexedDb();
      await rawPut(JOURNAL_DB_NAME, "cuts", "a-record", { version: 1 });
      expect(await journalDatabaseExists(indexedDB)).toBe(true);

      await clearAllPersistedStores({ hostClear: null });

      expect(await journalDatabaseExists(indexedDB)).toBe(false);
    });

    it("Clear local app state removes the journal on an engine that cannot enumerate databases", async () => {
      installFreshIndexedDb();
      const real = indexedDB;
      await rawPut(JOURNAL_DB_NAME, "cuts", "a-record", { version: 1 });
      onTestFinished(() => {
        globalThis.indexedDB = real;
      });
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        writable: true,
        value: { deleteDatabase: (name: string) => real.deleteDatabase(name) },
      });

      await clearAllPersistedStores({ hostClear: null });

      expect(await journalDatabaseExists(real)).toBe(false);
    });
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
type WindowPreferenceBridge = DesktopStateTestBridge;

interface OpenBridge {
  readonly bridge: WindowPreferenceBridge;
  readonly stop: () => void;
  readonly admissions: DesktopStateAdmissions;
}

const openBridges: OpenBridge[] = [];

function connect(service: DesktopStateService): WindowPreferenceBridge {
  const session = new DesktopStateTestAuthSession();
  const admissions = new DesktopStateAdmissions(session);
  const bridge = new DesktopStateTestBridge(
    service,
    admissions,
    `wipe-window-${openBridges.length + 1}`,
    false,
  );
  const stop = service.onChange((change) => {
    if (change.kind === "cleared") admissions.renew(change.revision);
    bridge.receive(change);
  });
  openBridges.push({ bridge, stop, admissions });
  return bridge;
}

function closeBridges(): void {
  for (const entry of openBridges) {
    entry.stop();
    entry.bridge.close();
    entry.admissions.dispose();
  }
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

  mkdir(path: string): Promise<string | undefined> {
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
  private listingsRefused: boolean;
  private ledgerReadsRefused: boolean;

  constructor(failure: "ledger" | "folder" | "after-load") {
    // `folder` refuses load's listing too. `after-load` stays listable until
    // `refuseListings`, so load sees the folder.
    this.listingsRefused = failure === "folder";
    this.ledgerReadsRefused = failure === "ledger";
  }

  /** Fail later listings with EIO. Load's listing already returned. */
  refuseListings(): void {
    this.listingsRefused = true;
  }

  recoverLedgerReads(): void {
    this.ledgerReadsRefused = false;
  }

  mkdir(path: string): Promise<string | undefined> {
    return nodeDesktopStateFs.mkdir(path);
  }

  readdir(path: string): Promise<readonly string[]> {
    if (this.listingsRefused) return Promise.reject(ioError("EIO"));
    return nodeDesktopStateFs.readdir(path);
  }

  readFile(path: string): Promise<string> {
    if (this.ledgerReadsRefused && path.endsWith(this.ledgerSuffix)) {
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

/**
 * `navigator.locks` that grants each name to one holder at a time, in
 * arrival order, calling `onRelease` as each holder lets go. `arrived`
 * settles once `count` requests for `name` came.
 */
function installSerialLocks(onRelease: (name: string) => void): {
  arrived(name: string, count: number): Promise<void>;
  restore(): void;
} {
  const previous = Object.getOwnPropertyDescriptor(navigator, "locks");
  const tails = new Map<string, Promise<void>>();
  const arrivals: string[] = [];
  const watchers: Array<() => void> = [];
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (name: string, run: () => unknown) => {
        arrivals.push(name);
        for (const watcher of watchers.splice(0)) watcher();
        const granted = (tails.get(name) ?? Promise.resolve())
          .then(() => run())
          .finally(() => {
            onRelease(name);
          });
        tails.set(
          name,
          granted.then(
            () => undefined,
            () => undefined,
          ),
        );
        return granted;
      },
    },
  });
  return {
    arrived: (name, count) =>
      new Promise((resolve) => {
        const check = (): void => {
          if (arrivals.filter((item) => item === name).length >= count) {
            resolve();
          } else {
            watchers.push(check);
          }
        };
        check();
      }),
    restore: () => {
      if (previous === undefined) Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", previous);
    },
  };
}

/** A non-ENOENT I/O error. `readEnvelope` treats that as a blocked ledger. */
function ioError(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(code);
  error.code = code;
  return error;
}

const DEV_ORIGIN = "http://localhost:5173";
const DEV_ORIGIN_ADD = {
  kind: "list-add",
  list: "browser-dev-origins",
  item: DEV_ORIGIN,
} as const;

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

/**
 * A refused preference clear keeps the main process's sentence as `cause`.
 * The rejection's own message stays empty, so a toast has nothing to describe.
 */
async function expectPreferenceClearHidesItsReason(
  pending: Promise<unknown>,
  reason: string,
): Promise<void> {
  const error = await pending.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof Error)) {
    throw new Error("preference clear did not reject");
  }
  expect(error.message).toBe("");
  const cause = error.cause;
  if (!(cause instanceof Error)) {
    throw new Error("preference clear hid no cause");
  }
  expect(cause.message).toContain(reason);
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

  it("waits for main's Clear proof without holding the account storage lock", async () => {
    let failSync = false;
    const fs: DesktopStateFs = {
      ...nodeDesktopStateFs,
      syncDirectory: (path) =>
        failSync
          ? Promise.reject(ioError("EIO"))
          : nodeDesktopStateFs.syncDirectory(path),
    };
    const clock = new FakeClock(1_000);
    const { service, gui } = await openWindow(directory, fs, clock);
    const locked: string[] = [];
    const locks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (name: string, run: () => unknown) => {
          locked.push(name);
          return Promise.resolve(run());
        },
      },
    });
    try {
      // The Clear's ledger rename lands; its folder sync fails.
      failSync = true;
      const wiping = gui.clearAllPersistedStores({ hostClear: null });
      await service.flush();
      // A sign-out's retirement in another window can take its lock now.
      expect(locked).toEqual(["traycer-desktop-clear"]);

      failSync = false;
      for (let step = 0; step < 5; step += 1) {
        clock.advance(60_000);
        await service.flush();
      }
      await wiping;
      expect(locked).toEqual([
        "traycer-desktop-clear",
        "traycer-account-retirement",
      ]);
    } finally {
      if (locks === undefined) Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", locks);
    }
  });

  it("asks main for a second window's Clear only after the first window's shared sweep", async () => {
    const service = await loadedService(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    const windowA = await loadWipeWindow();
    await windowA.openDesktopPreferences(connect(service));
    const windowB = await loadWipeWindow();
    const bridgeB = connect(service);
    await windowB.openDesktopPreferences(bridgeB);
    const order: string[] = [];
    const locks = installSerialLocks((name) => {
      if (name === "traycer-desktop-clear") order.push("Clear lock released");
    });
    const heldA = Promise.withResolvers<void>();
    const releaseA = Promise.withResolvers<void>();
    const askedB = Promise.withResolvers<void>();
    const clearB = bridgeB.clear.bind(bridgeB);
    vi.spyOn(bridgeB, "clear").mockImplementation((request) => {
      order.push("B asks main");
      askedB.resolve();
      return clearB(request);
    });
    try {
      const wipingA = windowA.clearAllPersistedStores({
        hostClear: async () => {
          order.push("A host clear");
          heldA.resolve();
          await releaseA.promise;
        },
      });
      await heldA.promise;
      const wipingB = windowB.clearAllPersistedStores({
        hostClear: () => {
          order.push("B host clear");
          return Promise.resolve();
        },
      });
      // B queues behind A's shared Clear instead of asking main for its own.
      const first = await Promise.race([
        locks.arrived("traycer-desktop-clear", 2).then(() => "queued"),
        askedB.promise.then(() => "asked main"),
      ]);
      expect(first).toBe("queued");

      releaseA.resolve();
      await wipingA;
      await wipingB;
      // A's whole shared sweep, its database deletes included, ends before
      // B asks main for its Clear.
      expect(order).toEqual([
        "A host clear",
        "Clear lock released",
        "B asks main",
        "B host clear",
        "Clear lock released",
      ]);
    } finally {
      locks.restore();
    }
  });

  it("shows a window opened under an unproven Clear the records before it, then the Clear at its proof", async () => {
    await writeChoiceFile(directory, SETTINGS_KEY);
    let failSync = false;
    const fs: DesktopStateFs = {
      ...nodeDesktopStateFs,
      syncDirectory: (path) =>
        failSync
          ? Promise.reject(ioError("EIO"))
          : nodeDesktopStateFs.syncDirectory(path),
    };
    const clock = new FakeClock(1_000);
    const { service, gui } = await openWindow(directory, fs, clock);
    const saved = gui.preferenceStorage.getItem(SETTINGS_KEY);
    expect(saved).not.toBeNull();

    // The Clear's ledger rename lands; its folder sync fails.
    failSync = true;
    const wiping = gui.clearAllPersistedStores({ hostClear: null });
    await service.flush();
    vi.resetModules();
    const sibling = await import("@/lib/persist/preference-storage");
    await sibling.openDesktopPreferences(connect(service));
    expect(sibling.preferenceStorage.getItem(SETTINGS_KEY)).toBe(saved);
    expect(sibling.appliedClearCount()).toBe(0);

    failSync = false;
    for (let step = 0; step < 5; step += 1) {
      clock.advance(60_000);
      await service.flush();
    }
    await wiping;
    const proven = service.publishedClearRevision();
    expect(proven).toBeGreaterThan(0);
    expect(sibling.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(sibling.appliedClearCount()).toBe(1);
    expect(sibling.appliedClearRevision()).toBe(proven);
  });

  it.each(["without Clear", "after Clear"] as const)(
    "persists a landing draft written with the index unreadable, then applies the Clear cutoff (%s)",
    async (restart) => {
      const fs = new RefusingFs("ledger");
      const { service, gui, bridge } = await openWindow(
        directory,
        fs,
        new FakeClock(1_000),
      );
      const clear = vi.spyOn(bridge, "clear");
      const { DesktopStateStore } =
        await import("../../../../../desktop/src/electron-main/windows/desktop-state-store");
      const { PerWindowState } =
        await import("../../../../../desktop/src/electron-main/windows/per-window-state");
      const projection = await vi.importActual<
        typeof import("@/lib/windows/per-window-projection-debounce")
      >("@/lib/windows/per-window-projection-debounce");
      const windowsDirectory = await mkdtemp(
        join(tmpdir(), "traycer-windows-"),
      );
      const options = {
        filePath: join(windowsDirectory, "desktop-windows.json"),
        logger: { warn: vi.fn(), error: vi.fn() },
      };
      const disk = new DesktopStateStore(options);
      await disk.load();
      const unbind = disk.bindClearFence(service);
      const windows = new PerWindowState(disk);
      const writer = projection.createDesktopPerWindowProjectionBridge({
        update: (patch) => windows.update("w1", patch),
      });
      projection.setActiveDesktopPerWindowProjectionBridge(writer);
      drainActiveDesktopPerWindowProjection.mockImplementation(() =>
        projection.drainActiveDesktopPerWindowProjection(),
      );
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Saved during the fault" }],
          },
        ],
      };
      try {
        const sent = writer.update({
          landingDraftEdits: [
            {
              kind: "create",
              clearRevision: 0,
              draft: {
                id: "fresh",
                content,
                selection: null,
                lastTouchedAt: 0,
                settings: null,
                workspace: null,
                closed: null,
              },
            },
          ],
        });

        if (restart === "after Clear") {
          // The write can commit while main still refuses a Clear.
          await expectPreferenceClearHidesItsReason(
            gui.clearAllPersistedStores({ hostClear: null }),
            "not cleared",
          );
          expect(clear).toHaveBeenCalledTimes(1);
        }
        await expect(sent).resolves.toBeUndefined();

        // End the first main lifetime without flushing or recovering its index.
        unbind();
        closeBridges();
        if (restart === "after Clear") {
          const clearing = await loadedService(
            directory,
            nodeDesktopStateFs,
            new FakeClock(2_000),
          );
          // Commit Clear before the separate window store has opened its file.
          await clearing.clear({ requestId: "clear-after-acknowledged-write" });
        }
        const reopened = await loadedService(
          directory,
          nodeDesktopStateFs,
          new FakeClock(3_000),
        );
        const reopenedDisk = new DesktopStateStore(options);
        await reopenedDisk.load();
        const stopReopened = reopenedDisk.bindClearFence(reopened);
        try {
          expect(
            new PerWindowState(reopenedDisk)
              .get("w1")
              .landingDrafts.map(({ id, content }) => ({ id, content })),
          ).toEqual(
            restart === "after Clear" ? [] : [{ id: "fresh", content }],
          );
        } finally {
          stopReopened();
          await reopenedDisk.flush();
        }
      } finally {
        projection.setActiveDesktopPerWindowProjectionBridge(null);
        unbind();
        await rm(windowsDirectory, { recursive: true, force: true });
      }
    },
  );

  it("drops every routed file and the next launch reads defaults", async () => {
    const { service, gui, bridge } = await openWindow(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    writeEveryRoutedChoice(gui.preferenceStorage);
    await service.flush();
    expect(await routedFileNames(directory)).not.toEqual([]);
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

  it("deletes every draft image main holds and leaves no clear work owed", async () => {
    const service = await loadedService(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    const images = await realDraftImagesMain(directory, service);
    installRealDraftImages(images, "window-0");
    const pasted = imageBytes("pasted");
    const hash = await sha256Of(pasted);
    await images.bridge.put(hash, pasted, 0);
    const gui = await loadWipeWindow();
    await gui.openDesktopPreferences(connect(service));

    await gui.clearAllPersistedStores({ hostClear: null });
    await service.flush();

    expect(await readdir(images.directory)).toEqual(["cleared.json"]);
    expect(service.unsavedStores()).toEqual([]);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    images.store.dispose();
  });

  it("brings back no pre-Clear image after a sibling kept a legacy partition from being deleted, a reload and a restart", async () => {
    installFreshIndexedDb();
    const before = imageBytes("pasted under an earlier build");
    const beforeHash = await sha256Of(before);
    await rawPut(
      "traycer-gui-app:window-0:landing-images",
      "bytes",
      beforeHash,
      before,
    );
    const service = await loadedService(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    const images = await realDraftImagesMain(directory, service);
    installRealDraftImages(images, "window-0");

    // W0 starts and imports its partition.
    const w0 = await loadWipeWindow();
    await w0.openDesktopPreferences(connect(service));
    const w0Images = await import("@/lib/composer/landing-image-store");
    expect(await w0Images.getImageBytes(beforeHash)).toEqual(before);

    // W1 is open beside it, with a paste of its own and a job not yet stored.
    vi.resetModules();
    const w1Preferences = await import("@/lib/persist/preference-storage");
    await w1Preferences.openDesktopPreferences(connect(service));
    const w1Images = await import("@/lib/composer/landing-image-store");
    await w1Images.awaitLandingImageSizes();
    const siblingPaste = imageBytes("pasted in the sibling before the clear");
    const siblingHash = await putAndEnd(
      w1Images.startImageWrite(),
      siblingPaste,
    );
    const pausedJob = w1Images.startImageWrite();
    // An earlier build's partition the sibling still holds open.
    await rawPut(
      "traycer-gui-app:window-1:landing-images",
      "bytes",
      beforeHash,
      before,
    );
    const siblingHold = await holdConnection(
      "traycer-gui-app:window-1:landing-images",
    );

    await w0.clearAllPersistedStores({ hostClear: null });

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(await readdir(images.directory)).toEqual(["cleared.json"]);
    // The wipe's deletion was blocked: the partition is still there.
    expect(await databaseNames()).toEqual([
      "traycer-gui-app:window-1:landing-images",
    ]);
    // The sibling adopted the clear: what it held is gone, and work it began
    // before stores nothing.
    expect(w1Images.hasLandingImageBytes(siblingHash)).toBe(false);
    await expect(
      pausedJob.put(imageBytes("resumed after the clear")),
    ).rejects.toBeInstanceOf(w1Images.LandingImageWriteSuperseded);
    const afterPaste = imageBytes("pasted in the sibling after the clear");
    const afterHash = await putAndEnd(w1Images.startImageWrite(), afterPaste);

    // W0 reloads while the partition is still there: nothing is imported.
    vi.resetModules();
    const w0Reloaded = await import("@/lib/persist/preference-storage");
    await w0Reloaded.openDesktopPreferences(connect(service));
    const w0ReloadedImages = await import("@/lib/composer/landing-image-store");
    expect(await w0ReloadedImages.getImageBytes(beforeHash)).toBeUndefined();
    expect((await readdir(images.directory)).sort()).toEqual(
      ["cleared.json", afterHash].sort(),
    );

    // And after a restart of main.
    images.store.dispose();
    const restarted = await loadedService(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    const restartedImages = await realDraftImagesMain(directory, restarted);
    expect((await restartedImages.store.list()).images).toEqual([
      { hash: afterHash, size: afterPaste.byteLength },
    ]);
    expect(
      await restarted.importLegacy({
        family: "images",
        scan: { kind: "status" },
      }),
    ).toEqual({ kind: "done" });
    restartedImages.store.dispose();
    siblingHold.close();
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

  it("reports a tab-recovery failure after an accepted clear, and a second Clear finishes", async () => {
    const { service, gui } = await openWindow(
      directory,
      nodeDesktopStateFs,
      systemDesktopStateClock,
    );
    writeEveryRoutedChoice(gui.preferenceStorage);
    await service.flush();
    resetTabRecoveryHistory.mockRejectedValueOnce(
      new Error("tab recovery reset failed"),
    );

    await expect(
      gui.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow("tab recovery reset failed");

    expectDefaultReads(gui.preferenceStorage);
    expect(localStorageMock.getItem("traycer-gui-app:open-epic:u1:e1")).toBe(
      "{}",
    );
    expect(reloadSpy).not.toHaveBeenCalled();

    await gui.clearAllPersistedStores({ hostClear: null });

    expect(
      localStorageMock.getItem("traycer-gui-app:open-epic:u1:e1"),
    ).toBeNull();
    expect(reloadSpy).toHaveBeenCalledOnce();
    await service.flush();
    expectDefaultReads((await launchNext(directory)).preferenceStorage);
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
    const parked = bridgeB.replyParked();
    const pending = windowB.preferenceStorage.saveOperation(
      SETTINGS_KEY,
      CURRENT_PERSIST_VERSION,
      DEV_ORIGIN_ADD,
    );
    await parked;

    await windowA.clearAllPersistedStores({ hostClear: null });

    bridgeB.releaseReplies();
    // Main saved the bytes. The window answers false: the clear is newer,
    // so those bytes are not the record it holds.
    expect((await pending).saved).toBe(false);
    expect(bridgeB.confirmedSaves).toHaveLength(1);
    const answer = bridgeB.confirmedSaves[0];
    // The service committed B's record before the clear. The window still
    // shows defaults because that revision is older than the clear.
    expect(answer.saved).toBe(true);
    expect(JSON.stringify(answer.record.value)).toContain(DEV_ORIGIN);
    expect(answer.record.revision).toBeLessThan(bridgeB.clearedEventRevision);
    expect(windowB.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(await routedFileNames(directory)).toEqual([]);
  });

  it("holds a retired Local Storage preference and delivers the queued edit after ledger recovery", async () => {
    await writeFile(
      join(directory, "import.json"),
      `${JSON.stringify({ formatVersion: 1, body: [SETTINGS_KEY] }, null, 2)}\n`,
    );
    const legacy = JSON.stringify({ version: 1, state: { theme: "system" } });
    localStorageMock.setItem(SETTINGS_KEY, legacy);
    const fs = new RefusingFs("ledger");
    const service = await loadedService(directory, fs, systemDesktopStateClock);
    const windowA = await loadPreferenceWindow();
    const bridgeA = connect(service);
    await windowA.openDesktopPreferences(bridgeA);

    expect(windowA.preferenceStorage.servesFromLocalStorage(SETTINGS_KEY)).toBe(
      false,
    );
    expect(windowA.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    const edit = routedChoice(SETTINGS_KEY);
    windowA.preferenceStorage.setItem(SETTINGS_KEY, edit);
    expect(localStorageMock.getItem(SETTINGS_KEY)).toBe(legacy);

    await service.retireAccount({
      requestId: "retire-account-while-ledger-blocked",
      accountId: "account-a",
      accepted: () => undefined,
    });
    fs.recoverLedgerReads();
    await service.flush();
    expect(await readFile(join(directory, "import.json"), "utf8")).toContain(
      SETTINGS_KEY,
    );

    const windowB = await loadPreferenceWindow();
    const bridgeB = connect(service);
    const snapshots: PreferenceSnapshot[] = [];
    const open = bridgeB.open.bind(bridgeB);
    vi.spyOn(bridgeB, "open").mockImplementation(async (request) => {
      const snapshot = await open(request);
      snapshots.push(snapshot);
      return snapshot;
    });
    await windowB.openDesktopPreferences(bridgeB);

    expect(localStorageMock.getItem(SETTINGS_KEY)).toBeNull();
    expect(windowA.preferenceStorage.getItem(SETTINGS_KEY)).toBe(edit);
    expect(windowB.preferenceStorage.getItem(SETTINGS_KEY)).toBe(edit);
    expect(windowB.preferenceStorage.servesFromLocalStorage(SETTINGS_KEY)).toBe(
      false,
    );
    const secondSnapshot = snapshots.at(0);
    if (secondSnapshot === undefined) {
      throw new Error("window B did not receive a preference snapshot");
    }
    expect(secondSnapshot.localStorageKeys).not.toContain(SETTINGS_KEY);
    expect(secondSnapshot.retiredKeys).toContain(SETTINGS_KEY);
  });

  it("persists a new seen mark that ties the oldest at the cap", async () => {
    const key = "traycer-gui-app:team-host-disclosure-seen";
    const clock = new FakeClock(1_700_000_000_000);
    const { service, gui } = await openWindow(
      directory,
      nodeDesktopStateFs,
      clock,
    );
    const seen = Object.fromEntries(
      Array.from({ length: 500 }, (_, index) => [
        `existing-${index}`,
        index + 1,
      ]),
    );
    gui.preferenceStorage.setItem(
      key,
      JSON.stringify({ version: 1, state: { seen } }),
    );
    await service.flush();
    gui.preferenceStorage.markSeen({
      key,
      version: 1,
      markKey: "new-mark",
      seenAt: 1,
      cap: 500,
    });
    await service.flush();
    const reopened = await launchNext(directory);
    const raw = reopened.preferenceStorage.getItem(key);
    expect(raw).toContain('"new-mark":1');
    expect(raw).not.toContain('"existing-0":1');
  });

  it("sweeps and reloads when an accepted clear still owes a file deletion", async () => {
    const clock = new FakeClock(1_700_000_000_000);
    const fs = new SettingsUnlinkFs();
    const { service, gui } = await openWindow(directory, fs, clock);
    const stored = routedChoice(SETTINGS_KEY);
    gui.preferenceStorage.setItem(SETTINGS_KEY, stored);
    await service.flush();

    await gui.clearAllPersistedStores({ hostClear: null });

    expect(gui.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(await routedFileNames(directory)).toContain("settings.json");
    expect(
      localStorageMock.getItem("traycer-gui-app:open-epic:u1:e1"),
    ).toBeNull();
    expect(sessionStorageMock.getItem("traycer-gui-app:tabs")).toBeNull();
    expect(reloadSpy).toHaveBeenCalledOnce();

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

    const runtime = await import("@/lib/workspace/file-edit-runtime-registry");
    const teardown = vi
      .spyOn(runtime.fileEditRuntimeRegistry, "teardown")
      .mockResolvedValue(undefined);

    await expectPreferenceClearHidesItsReason(
      gui.clearAllPersistedStores({ hostClear: null }),
      "desktop state cannot save retired keys; not cleared",
    );

    expect(teardown).not.toHaveBeenCalled();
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

    await expectPreferenceClearHidesItsReason(
      gui.clearAllPersistedStores({ hostClear: null }),
      "desktop state cannot list its folder; not cleared",
    );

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

  it("keeps the invoking window's tabs and drafts when the preference clear is refused", async () => {
    const { service, gui } = await openWindow(
      directory,
      new RefusingFs("folder"),
      systemDesktopStateClock,
    );
    gui.preferenceStorage.setItem(SETTINGS_KEY, routedChoice(SETTINGS_KEY));
    await service.flush();
    // The window's projection as main holds it; the per-window clear empties it.
    const projection = { landingDrafts: ["draft-1"], epicTabs: ["tab-1"] };
    const hostClear = vi.fn(() => {
      projection.landingDrafts = [];
      projection.epicTabs = [];
      return Promise.resolve();
    });

    await expectPreferenceClearHidesItsReason(
      gui.clearAllPersistedStores({ hostClear }),
      "desktop state cannot list its folder; not cleared",
    );

    expect(projection).toEqual({
      landingDrafts: ["draft-1"],
      epicTabs: ["tab-1"],
    });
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

    await expectPreferenceClearHidesItsReason(
      gui.clearAllPersistedStores({ hostClear: null }),
      "desktop state cannot list its folder; not cleared",
    );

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

  it("keeps the rate-limit read ledger, as Clear always has", async () => {
    const gui = await loadWipeWindow();
    const ledgerKey =
      "traycer.rateLimits.manualRead.host-1:provider-1:profile-1";
    localStorageMock.setItem(ledgerKey, "1");
    sessionStorageMock.setItem(ledgerKey, "1");

    await gui.clearAllPersistedStores({ hostClear: null });

    expect(localStorageMock.getItem(ledgerKey)).toBe("1");
    expect(sessionStorageMock.getItem(ledgerKey)).toBe("1");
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

    const saved = await gui.preferenceStorage.saveOperation(
      SETTINGS_KEY,
      CURRENT_PERSIST_VERSION,
      DEV_ORIGIN_ADD,
    );

    expect(saved).toEqual({ saved: true });
    bridge.releaseCleared();
    expect(gui.preferenceStorage.getItem(SETTINGS_KEY)).toContain(DEV_ORIGIN);
    const onDisk = await readFile(
      join(directory, fileNameForKey(SETTINGS_KEY)),
      "utf8",
    );
    expect(onDisk).toContain(DEV_ORIGIN);
  });
});
