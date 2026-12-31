import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createStore,
  entries,
  get,
  set,
  setMany,
  type UseStore,
} from "idb-keyval";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  draftViewWindowKey,
  epicCanvasKey,
  epicCanvasWindowKey,
  persistKey,
  tabRecoveryKey,
  tabsWindowKey,
} from "@/lib/persist/keys";

const mocks = vi.hoisted(() => ({
  failSaves: false,
  warn: vi.fn<(message: string) => void>(),
  toast: vi.fn<(error: unknown, fallback: string) => void>(),
}));

// Injects a failing save; every other call is the real IndexedDB.
vi.mock("idb-keyval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("idb-keyval")>();
  return {
    ...actual,
    set: (key: IDBValidKey, value: unknown, store: UseStore | undefined) =>
      mocks.failSaves
        ? Promise.reject(new Error("QuotaExceededError"))
        : actual.set(key, value, store),
  };
});

vi.mock("@/lib/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logger")>();
  return {
    ...actual,
    appLogger: { ...actual.appLogger, warn: mocks.warn },
  };
});

vi.mock("@/lib/runner-error-toast", () => ({
  toastFromRunnerError: mocks.toast,
}));

const ACCOUNT_A = epicCanvasKey("user-a");
const ACCOUNT_B = epicCanvasKey("user-b");
const ANONYMOUS = epicCanvasKey(null);
const EMAIL_BUCKET = epicCanvasKey("person@example.com");
const DATABASE = "traycer-gui-app:epic-canvas";

/** The module keeps its connection and wipe flag at module scope, so each test loads its own. */
async function loadStorage() {
  vi.resetModules();
  return import("@/stores/epics/canvas/canvas-browser-storage");
}

function peerStore(): UseStore {
  return createStore(DATABASE, "canvases");
}

beforeEach(() => {
  installFreshIndexedDb();
  window.localStorage.clear();
  mocks.failSaves = false;
  mocks.warn.mockClear();
  mocks.toast.mockClear();
});

afterEach(() => {
  // A spy left on IndexedDB would fail every later test's own seeding.
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("the browser canvas storage", () => {
  it("keeps a canvas larger than localStorage allows, byte for byte across a reload", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [
        `pages/p${index}.html`,
        { sha256: "a".repeat(64), byteLength: index, mediaType: "text/html" },
      ]),
    );
    const canvas = JSON.stringify({
      state: {
        tiles: Array.from({ length: 1500 }, (_, index) => ({
          id: index,
          htmlVersion: { manifest: { files, capturedAt: index } },
        })),
      },
    });
    expect(canvas.length).toBeGreaterThan(5_000_000);
    const first = await loadStorage();
    first.createCanvasBrowserStorage(null).setItem(ACCOUNT_A, canvas);
    await first.drainCanvasBrowserStorage();

    const second = await loadStorage();
    const restored = await second
      .createCanvasBrowserStorage(null)
      .getItem(ACCOUNT_A);

    expect(restored === canvas).toBe(true);
    expect(window.localStorage.getItem(ACCOUNT_A)).toBeNull();
  });

  it("keeps each account's canvas under its own key, even when writes queue across an account change", async () => {
    const storage = await loadStorage();
    const writer = storage.createCanvasBrowserStorage(null);

    writer.setItem(ACCOUNT_A, "canvas of a");
    writer.setItem(ACCOUNT_B, "canvas of b");
    await storage.drainCanvasBrowserStorage();

    expect(await get(ACCOUNT_A, peerStore())).toBe("canvas of a");
    expect(await get(ACCOUNT_B, peerStore())).toBe("canvas of b");
  });

  it("never restores or saves the anonymous bucket", async () => {
    window.localStorage.setItem(ANONYMOUS, "signed-out leftovers");
    const storage = await loadStorage();
    const accountStorage = storage.createCanvasBrowserStorage(null);

    expect(await accountStorage.getItem(ANONYMOUS)).toBeNull();
    accountStorage.setItem(ANONYMOUS, "must not persist");
    await storage.drainCanvasBrowserStorage();

    expect(await get(ANONYMOUS, peerStore())).toBeUndefined();
  });

  describe("adopting canvases saved before this storage existed", () => {
    it("moves the canonical localStorage copy into IndexedDB and drops it only afterwards", async () => {
      window.localStorage.setItem(ACCOUNT_A, "old canonical");
      const first = await loadStorage();

      expect(
        await first.createCanvasBrowserStorage(null).getItem(ACCOUNT_A),
      ).toBe("old canonical");

      expect(window.localStorage.getItem(ACCOUNT_A)).toBeNull();
      expect(await get(ACCOUNT_A, peerStore())).toBe("old canonical");
    });

    it("adopts the email-keyed copy when the account has none, and retires it after the commit", async () => {
      window.localStorage.setItem(EMAIL_BUCKET, "saved under the email");
      const storage = await loadStorage();

      const restored = await storage
        .createCanvasBrowserStorage(EMAIL_BUCKET)
        .getItem(ACCOUNT_A);

      expect(restored).toBe("saved under the email");
      expect(window.localStorage.getItem(EMAIL_BUCKET)).toBeNull();
      expect(await get(ACCOUNT_A, peerStore())).toBe("saved under the email");
    });

    it("hands an old email-keyed layout to only one account when two windows migrate at once", async () => {
      window.localStorage.setItem(EMAIL_BUCKET, "shared old layout");
      const firstWindow = await loadStorage();
      const secondWindow = await loadStorage();

      const results = await Promise.all([
        firstWindow.createCanvasBrowserStorage(EMAIL_BUCKET).getItem(ACCOUNT_A),
        secondWindow
          .createCanvasBrowserStorage(EMAIL_BUCKET)
          .getItem(ACCOUNT_B),
      ]);

      expect(results.filter((result) => result !== null)).toEqual([
        "shared old layout",
      ]);
      expect(window.localStorage.getItem(EMAIL_BUCKET)).toBeNull();
    });

    it("prefers a copy another window already saved over a stale localStorage one", async () => {
      await set(ACCOUNT_A, "peer window's newer canvas", peerStore());
      window.localStorage.setItem(ACCOUNT_A, "stale");
      const storage = await loadStorage();

      expect(
        await storage.createCanvasBrowserStorage(null).getItem(ACCOUNT_A),
      ).toBe("peer window's newer canvas");
    });
  });

  describe("when storage fails", () => {
    it("leaves the only localStorage copy in place, and stores nothing, when the migration's transaction fails", async () => {
      window.localStorage.setItem(ACCOUNT_A, "only copy");
      const storage = await loadStorage();
      const put = vi
        .spyOn(IDBObjectStore.prototype, "put")
        .mockImplementation(() => {
          throw new DOMException("quota", "QuotaExceededError");
        });

      try {
        // The read fails; which error carries the cause depends on the engine's
        // event order, and the data assertions below are what must hold.
        await expect(
          storage.createCanvasBrowserStorage(null).getItem(ACCOUNT_A),
        ).rejects.toThrow();
      } finally {
        put.mockRestore();
      }

      expect(window.localStorage.getItem(ACCOUNT_A)).toBe("only copy");
      expect(await get(ACCOUNT_A, peerStore())).toBeUndefined();
    });

    it("refuses to guess at a stored layout it cannot read, rather than falling back to the old copy", async () => {
      await set(ACCOUNT_A, 12345, peerStore());
      window.localStorage.setItem(ACCOUNT_A, "older copy");
      const storage = await loadStorage();

      await expect(
        storage.createCanvasBrowserStorage(null).getItem(ACCOUNT_A),
      ).rejects.toThrow(/unreadable/);

      expect(window.localStorage.getItem(ACCOUNT_A)).toBe("older copy");
      expect(await get(ACCOUNT_A, peerStore())).toBe(12345);
    });

    it("absorbs a failed save, warns on each, tells the person once, and keeps the last good canvas", async () => {
      await set(ACCOUNT_A, "last good", peerStore());
      const storage = await loadStorage();
      const writer = storage.createCanvasBrowserStorage(null);
      mocks.failSaves = true;

      writer.setItem(ACCOUNT_A, "first failing save");
      await storage.drainCanvasBrowserStorage();
      writer.setItem(ACCOUNT_A, "second failing save");
      await storage.drainCanvasBrowserStorage();

      expect(mocks.warn).toHaveBeenCalledTimes(2);
      expect(mocks.toast).toHaveBeenCalledTimes(1);
      expect(await get(ACCOUNT_A, peerStore())).toBe("last good");
    });
  });

  describe("when the saved tabs are wiped", () => {
    it("drops queued saves and accepts no later ones, so nothing is written back after the wipe", async () => {
      const storage = await loadStorage();
      const writer = storage.createCanvasBrowserStorage(null);

      writer.setItem(ACCOUNT_A, "queued before the wipe");
      await storage.retireCanvasBrowserStorage();
      writer.setItem(ACCOUNT_A, "saved after the wipe");
      await storage.drainCanvasBrowserStorage();

      expect(await get(ACCOUNT_A, peerStore())).toBeUndefined();
      await expect(writer.getItem(ACCOUNT_A)).rejects.toThrow(/cleared/);
    });
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;

function historyStore(): UseStore {
  return createStore(persistKey("tab-recovery"), "history");
}

/** One window's saved rows, and its "reopen closed tab" history. */
async function seedWindow(userId: string, windowId: string): Promise<void> {
  await setMany(
    [
      [epicCanvasWindowKey(userId, windowId), `canvas of ${windowId}`],
      [tabsWindowKey(userId, windowId), `strip of ${windowId}`],
      [draftViewWindowKey(userId, windowId), `drafts of ${windowId}`],
    ],
    peerStore(),
  );
  await set(tabRecoveryKey(userId, windowId), "history", historyStore());
}

async function seedIndex(
  userId: string,
  ages: ReadonlyArray<readonly [string, number]>,
): Promise<void> {
  const now = Date.now();
  await set(
    ["windows", userId],
    new Map(ages.map(([id, days]) => [id, now - days * DAY_MS])),
    peerStore(),
  );
}

async function rowsOf(userId: string, windowId: string): Promise<unknown[]> {
  return [
    await get<unknown>(epicCanvasWindowKey(userId, windowId), peerStore()),
    await get<unknown>(tabsWindowKey(userId, windowId), peerStore()),
    await get<unknown>(draftViewWindowKey(userId, windowId), peerStore()),
  ];
}

const releaseNone = (): Promise<void> => Promise.resolve();

describe("the website's window rows", () => {
  it("copies every row of the window used last into a new one, in one transaction", async () => {
    await seedWindow("u", "older");
    await seedWindow("u", "last");
    await seedIndex("u", [
      ["older", 2],
      ["last", 1],
    ]);
    const storage = await loadStorage();
    const puts = vi.spyOn(IDBObjectStore.prototype, "put");

    await storage.prepareWindowRows("u", "new", releaseNone);

    expect(
      new Set(
        puts.mock.contexts.map((store) =>
          store instanceof IDBObjectStore ? store.transaction : null,
        ),
      ).size,
    ).toBe(1);
    expect(await rowsOf("u", "new")).toEqual([
      "canvas of last",
      "strip of last",
      "drafts of last",
    ]);
  });

  it("leaves a window that has been here its own rows, even when it had none", async () => {
    await seedWindow("u", "mine");
    await seedWindow("u", "last");
    await seedIndex("u", [
      ["mine", 3],
      ["empty", 2],
      ["last", 1],
    ]);
    const storage = await loadStorage();

    await storage.prepareWindowRows("u", "mine", releaseNone);
    await storage.prepareWindowRows("u", "empty", releaseNone);

    expect(await rowsOf("u", "mine")).toEqual([
      "canvas of mine",
      "strip of mine",
      "drafts of mine",
    ]);
    expect(await rowsOf("u", "empty")).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("starts empty for an account with no window, whatever the old site-wide places hold", async () => {
    window.localStorage.setItem(persistKey("tabs"), "someone's strip");
    await set(epicCanvasKey("u"), "the one-window canvas", peerStore());
    const storage = await loadStorage();

    await storage.prepareWindowRows("u", "new", releaseNone);

    expect(await rowsOf("u", "new")).toEqual([undefined, undefined, undefined]);
    expect(window.localStorage.getItem(persistKey("tabs"))).toBe(
      "someone's strip",
    );
  });

  it("drops only windows unused for 30 days, with their history, however many there are", async () => {
    const recent = Array.from({ length: 25 }, (_, index) => `w${index}`);
    for (const id of [...recent, "stale"]) await seedWindow("u", id);
    await seedIndex("u", [
      ...recent.map((id) => [id, 29] as const),
      ["stale", 31],
    ]);
    const storage = await loadStorage();
    const history = await import("@/lib/tab-recovery/history");

    await storage.prepareWindowRows("u", "w0", releaseNone);
    await history.flushTabRecoveryHistory();

    expect(await rowsOf("u", "stale")).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(
      await get(tabRecoveryKey("u", "stale"), historyStore()),
    ).toBeUndefined();
    for (const id of recent)
      expect(await rowsOf("u", id)).toEqual([
        `canvas of ${id}`,
        `strip of ${id}`,
        `drafts of ${id}`,
      ]);
  });

  it("deletes all of one account's windows and histories, and no other account's", async () => {
    await seedWindow("u", "w1");
    await seedWindow("u", "w2");
    await seedWindow("u2", "w1");
    await seedIndex("u", [
      ["w1", 1],
      ["w2", 1],
    ]);
    await seedIndex("u2", [["w1", 1]]);
    const storage = await loadStorage();
    const rows = storage.openWindowRows("u", "w1");
    storage.startSavingWindowRows();
    rows.setItem(tabsWindowKey("u", "w1"), "waiting to be saved");

    await storage.deleteAccountRows("u");
    rows.setItem(tabsWindowKey("u", "w1"), "saved after");
    await storage.drainCanvasBrowserStorage();
    expect(await get(tabsWindowKey("u", "w1"), peerStore())).toBeUndefined();
    await storage.deleteAccountRows("u");

    expect((await entries(peerStore())).map(([key]) => key)).toEqual([
      draftViewWindowKey("u2", "w1"),
      epicCanvasWindowKey("u2", "w1"),
      tabsWindowKey("u2", "w1"),
      ["windows", "u2"],
    ]);
    expect((await entries(historyStore())).map(([key]) => key)).toEqual([
      tabRecoveryKey("u2", "w1"),
    ]);
  });

  it("saves nothing before the saved rows are on screen", async () => {
    await seedWindow("u", "w1");
    const storage = await loadStorage();
    const rows = storage.openWindowRows("u", "w1");

    rows.setItem(tabsWindowKey("u", "w1"), "empty screen");
    await storage.drainCanvasBrowserStorage();

    expect(await rowsOf("u", "w1")).toEqual([
      "canvas of w1",
      "strip of w1",
      "drafts of w1",
    ]);
  });

  it("saves a failed change with the next one", async () => {
    const storage = await loadStorage();
    const rows = storage.openWindowRows("u", "w1");
    storage.startSavingWindowRows();
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });

    rows.setItem(tabsWindowKey("u", "w1"), "strip");
    await storage.drainCanvasBrowserStorage();
    rows.setItem(epicCanvasWindowKey("u", "w1"), "canvas");
    await storage.drainCanvasBrowserStorage();

    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(await rowsOf("u", "w1")).toEqual(["canvas", "strip", undefined]);
  });

  it("answers what other windows have open, or null when one cannot be read", async () => {
    const canvas = (epicId: string): string =>
      JSON.stringify({
        state: {
          tabsById: { t: { tabId: "t", epicId, name: epicId } },
          openTabOrder: ["t"],
        },
      });
    await set(epicCanvasWindowKey("u", "mine"), canvas("mine"), peerStore());
    await set(epicCanvasWindowKey("u", "other"), canvas("theirs"), peerStore());
    await seedIndex("u", [
      ["mine", 1],
      ["other", 1],
    ]);
    const storage = await loadStorage();

    expect(await storage.epicsOpenInOtherWindowRows("u", "mine")).toEqual(
      new Set(["theirs"]),
    );

    await set(epicCanvasWindowKey("u", "other"), "{not json", peerStore());

    expect(await storage.epicsOpenInOtherWindowRows("u", "mine")).toBeNull();
  });
});

function leavePage(persisted: boolean): void {
  window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted }));
}

function returnToPage(): void {
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true }),
  );
}

describe("a page left for the back/forward cache", () => {
  it("lets go of the store at once, and finishes its work when shown again", async () => {
    await seedWindow("u", "last");
    await seedIndex("u", [["last", 1]]);
    const storage = await loadStorage();
    const started = Promise.withResolvers<void>();
    vi.spyOn(IDBObjectStore.prototype, "getKey").mockImplementationOnce(
      function (this: IDBObjectStore, key) {
        started.resolve();
        return this.getKey(key);
      },
    );
    const prepared = storage.prepareWindowRows("u", "new", releaseNone);
    await started.promise;

    leavePage(true);

    expect(await rowsOf("u", "new")).toEqual([undefined, undefined, undefined]);

    returnToPage();
    await prepared;
    expect(await rowsOf("u", "new")).toEqual([
      "canvas of last",
      "strip of last",
      "drafts of last",
    ]);
  });

  it("starts nothing new until it is shown again", async () => {
    const storage = await loadStorage();
    const rows = storage.openWindowRows("u", "w1");
    storage.startSavingWindowRows();

    leavePage(true);
    void rows.setItem(epicCanvasWindowKey("u", "w1"), "late");
    // A save not held back would be in by the second read.
    await rowsOf("u", "w1");
    expect((await rowsOf("u", "w1"))[0]).toBeUndefined();

    returnToPage();
    await storage.drainCanvasBrowserStorage();
    expect((await rowsOf("u", "w1"))[0]).toBe("late");
  });

  it("lets a save finish that is already on its way", async () => {
    const storage = await loadStorage();
    const rows = storage.openWindowRows("u", "w1");
    storage.startSavingWindowRows();
    const committed = Promise.withResolvers<void>();
    vi.spyOn(IDBTransaction.prototype, "commit").mockImplementationOnce(
      function (this: IDBTransaction) {
        this.commit();
        committed.resolve();
      },
    );

    void rows.setItem(epicCanvasWindowKey("u", "w1"), "kept");
    await committed.promise;
    leavePage(true);

    expect((await rowsOf("u", "w1"))[0]).toBe("kept");
  });

  it("changes nothing for a page that leaves for good", async () => {
    await seedWindow("u", "last");
    await seedIndex("u", [["last", 1]]);
    const storage = await loadStorage();

    const prepared = storage.prepareWindowRows("u", "new", releaseNone);
    leavePage(false);
    await prepared;

    expect((await rowsOf("u", "new"))[0]).toBe("canvas of last");
  });
});
