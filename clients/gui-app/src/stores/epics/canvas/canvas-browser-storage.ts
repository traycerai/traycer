import {
  createStore,
  del,
  get,
  promisifyRequest,
  set,
  type UseStore,
} from "idb-keyval";
import { z } from "zod";
import type { StateStorage } from "zustand/middleware";
import {
  draftViewWindowKey,
  epicCanvasKey,
  epicCanvasWindowKey,
  persistKey,
  tabsWindowKey,
} from "@/lib/persist/keys";
import {
  sanitizePersistedCanvasState,
  type PersistedCanvasStatePatch,
} from "@/stores/epics/canvas/canvas-persistence";
import { deleteTabRecoveryHistories } from "@/lib/tab-recovery/history";
import { appLogger, describeLogError } from "@/lib/logger";
import { toastFromRunnerError } from "@/lib/runner-error-toast";

export const CANVAS_BROWSER_DB_NAME = persistKey("epic-canvas");

let connection: UseStore | null = null;
let retired = false;
let operations: Promise<void> = Promise.resolve();
const pendingWrites = new Map<string, string | null>();
const scheduledWrites = new Set<string>();
let writeFailureReported = false;

/*
 * A page in the back/forward cache is handed no answers, so a transaction still
 * waiting for one keeps the store locked for every other tab of the site. The
 * page aborts it on the way out and runs it again when it is shown.
 */
let running: IDBTransaction | null = null;
let interrupted: IDBTransaction | null = null;
let away: PromiseWithResolvers<void> | null = null;

window.addEventListener("pagehide", (event) => {
  if (!event.persisted) return;
  away ??= Promise.withResolvers<void>();
  if (running === null) return;
  try {
    running.abort();
    interrupted = running;
  } catch {
    // Already committing, which needs nothing more from this page.
  }
});
window.addEventListener("pageshow", () => {
  away?.resolve();
  away = null;
});

async function runWhileShown<T>(
  store: UseStore,
  mode: IDBTransactionMode,
  callback: (objectStore: IDBObjectStore) => T | PromiseLike<T>,
): Promise<T> {
  while (away !== null) await away.promise;
  try {
    return await store(mode, (objectStore) => {
      running = objectStore.transaction;
      return callback(objectStore);
    });
  } catch (error) {
    if (running === null || running !== interrupted) throw error;
  } finally {
    running = null;
  }
  return runWhileShown(store, mode, callback);
}

function database(): UseStore {
  if (connection !== null) return connection;
  const opened = createStore(CANVAS_BROWSER_DB_NAME, "canvases");
  const store: UseStore = (mode, callback) =>
    runWhileShown(opened, mode, (objectStore) => {
      const db = objectStore.transaction.db;
      db.onversionchange = () => {
        db.close();
        connection = null;
        retired = true;
        pendingWrites.clear();
      };
      return callback(objectStore);
    });
  connection = store;
  return store;
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = operations.then(() => {
    if (retired) throw new Error("Saved tab storage is being cleared.");
    return operation();
  });
  // One failed transaction must not poison future writes, and Zustand does
  // not await or handle promises returned from its storage's setItem.
  operations = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function scheduleWrite(name: string, value: string | null): void {
  if (retired) return;
  pendingWrites.set(name, value);
  if (scheduledWrites.has(name)) return;
  scheduledWrites.add(name);
  void enqueue(async () => {
    const next = pendingWrites.get(name);
    pendingWrites.delete(name);
    scheduledWrites.delete(name);
    if (next === undefined) return;
    if (next === null) {
      await del(name, database());
    } else {
      await set(name, next, database());
    }
    if (!retired) window.localStorage.removeItem(name);
    writeFailureReported = false;
  }).catch(reportSaveFailure);
}

function reportSaveFailure(error: unknown): void {
  if (retired) return;
  appLogger.warn("[epic-canvas] browser save failed", {
    error: describeLogError(error),
  });
  if (!writeFailureReported) {
    writeFailureReported = true;
    toastFromRunnerError(
      error,
      "Could not save your tabs. Reloading may lose recent tab changes.",
    );
  }
}

/** Waits for writes already accepted; new changes are coalesced per account. */
export async function drainCanvasBrowserStorage(): Promise<void> {
  let pending: Promise<void>;
  do {
    pending = operations;
    await pending;
  } while (pending !== operations);
}

/** The wipe calls this before removing either the legacy keys or the database. */
export async function retireCanvasBrowserStorage(): Promise<void> {
  retired = true;
  pendingWrites.clear();
  await drainCanvasBrowserStorage();
}

interface RestoredCanvas {
  readonly value: string | null;
  readonly legacyKey: string | null;
  readonly legacyValue: string | null;
}

function readCanvas(
  name: string,
  legacyName: string | null,
): Promise<RestoredCanvas> {
  return database()(
    "readwrite",
    (store) =>
      new Promise<RestoredCanvas>((resolve, reject) => {
        let restored: RestoredCanvas = {
          value: null,
          legacyKey: null,
          legacyValue: null,
        };
        const transaction = store.transaction;
        transaction.oncomplete = () => resolve(restored);
        transaction.onabort = transaction.onerror = () =>
          reject(
            transaction.error ??
              new Error("Saved tab storage could not be read."),
          );
        const fail = (error: unknown): void => {
          transaction.abort();
          reject(
            error instanceof Error
              ? error
              : new Error("Saved tab storage could not be read."),
          );
        };
        const adopt = (key: string, claim: IDBValidKey | null): void => {
          const value = window.localStorage.getItem(key);
          if (value === null) return;
          store.put(value, name);
          if (claim !== null) store.put(name, claim);
          restored = { value, legacyKey: key, legacyValue: value };
        };
        const request = store.get(name);
        request.onsuccess = () => {
          try {
            const current: unknown = request.result;
            if (typeof current === "string") {
              restored = {
                value: current,
                legacyKey: name,
                legacyValue: window.localStorage.getItem(name),
              };
            } else if (current !== undefined) {
              throw new Error(
                "Saved tab storage contains an unreadable layout.",
              );
            } else if (window.localStorage.getItem(name) !== null) {
              adopt(name, null);
            } else if (legacyName !== null && legacyName !== name) {
              // Claim an old email bucket in the same transaction as adoption.
              // Two accounts sharing an email cannot both take that old layout,
              // even when different windows begin migration at the same time.
              const claim: IDBValidKey = ["legacy", legacyName];
              const claimed = store.get(claim);
              claimed.onsuccess = () => {
                try {
                  if (claimed.result === undefined) adopt(legacyName, claim);
                } catch (error) {
                  fail(error);
                }
              };
            }
          } catch (error) {
            fail(error);
          }
        };
      }),
  );
}

/**
 * The complete canvas envelope lives in IndexedDB. HTML selections keep all
 * their immutable hashes; no localStorage quota can turn a pin into Latest.
 * The factory captures the legacy key for this hydration, not a mutable user.
 */
export function createCanvasBrowserStorage(
  legacyName: string | null,
): StateStorage {
  return {
    getItem: (name) => {
      // Anonymous state is never restored into an account or after sign-out.
      if (name === epicCanvasKey(null)) return null;
      return enqueue(async () => {
        const restored = await readCanvas(name, legacyName);
        if (retired) throw new Error("Saved tab storage is being cleared.");
        // Retire only the bytes we considered, and only after the transaction
        // committed. A failed migration leaves the sole old copy untouched.
        if (
          restored.legacyKey !== null &&
          restored.legacyValue !== null &&
          window.localStorage.getItem(restored.legacyKey) ===
            restored.legacyValue
        ) {
          window.localStorage.removeItem(restored.legacyKey);
        }
        return restored.value;
      });
    },
    setItem: (name, value) => {
      if (name !== epicCanvasKey(null)) scheduleWrite(name, value);
    },
    removeItem: (name) => {
      scheduleWrite(name, null);
    },
  };
}

/*
 * On the website each browser tab is a window with rows of its own: its tab
 * strip, the panes of its tasks and which drafts are open. A new tab copies the rows of the window
 * used last; a reload finds its own.
 *
 * Settings, Layout, panel sizes and filters are NOT window rows. They are
 * shared by all tabs on purpose and follow each other live, as in desktop's
 * windows. The start page's picked computer is per tab but is not copied.
 */
const WINDOW_ROW_KEYS = [
  epicCanvasWindowKey,
  tabsWindowKey,
  draftViewWindowKey,
];
const UNUSED_WINDOW_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

const savedCanvasSchema = z.object({ state: z.unknown() });

/** The account's windows: window id to the time it was last used. */
const windowIndexKey = (userId: string): IDBValidKey => ["windows", userId];

interface WindowRows {
  readonly userId: string;
  readonly windowId: string;
  readonly pending: Map<string, string>;
  /** False until the saved rows are on screen, so none is replaced unread. */
  saving: boolean;
  queued: boolean;
}

/**
 * The one window this page reads and writes. Work for another one, begun
 * before the account or the tab id changed, finds itself replaced and is
 * dropped.
 */
let openWindow: WindowRows | null = null;

/** Opens the rows of one window. Nothing is saved until `startSavingWindowRows`. */
export function openWindowRows(userId: string, windowId: string): StateStorage {
  const rows: WindowRows = {
    userId,
    windowId,
    pending: new Map(),
    saving: false,
    queued: false,
  };
  openWindow = rows;
  return {
    getItem: (name) =>
      enqueue(async () => {
        const value: unknown = await get(name, database());
        if (openWindow !== rows)
          throw new Error("These saved tabs are not this window's any more.");
        if (value === undefined) return null;
        if (typeof value !== "string")
          throw new Error("Saved tab storage contains an unreadable layout.");
        return value;
      }),
    setItem: (name, value) => {
      if (openWindow !== rows || !rows.saving) return;
      rows.pending.set(name, value);
      queueWindowSave(rows);
    },
    removeItem: (name) => {
      scheduleWrite(name, null);
    },
  };
}

export function closeWindowRows(): void {
  openWindow = null;
}

export function startSavingWindowRows(): void {
  if (openWindow !== null) openWindow.saving = true;
}

/** The account of the open window, and whether its saved rows are on screen. */
export function readOpenWindowRows(): Pick<
  WindowRows,
  "userId" | "saving"
> | null {
  return openWindow;
}

/** Every row that waits goes in one transaction; a failed save waits for the next. */
function queueWindowSave(rows: WindowRows): void {
  if (rows.queued) return;
  rows.queued = true;
  void enqueue(async () => {
    rows.queued = false;
    const saves = [...rows.pending];
    await inWindowTransaction("readwrite", (store) => {
      if (openWindow !== rows) return Promise.resolve();
      for (const [name, value] of saves) store.put(value, name);
      return Promise.resolve();
    });
    for (const [name, value] of saves) {
      if (rows.pending.get(name) === value) rows.pending.delete(name);
    }
    writeFailureReported = false;
  }).catch(reportSaveFailure);
}

function inWindowTransaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  return database()(mode, async (store) => {
    const [result] = await Promise.all([
      run(store).then((ran) => {
        // Without this it stays open until its last answer is handed out.
        store.transaction.commit();
        return ran;
      }),
      promisifyRequest(store.transaction),
    ]);
    return result;
  });
}

async function readWindowIndex(
  store: IDBObjectStore,
  userId: string,
): Promise<Map<string, number>> {
  const saved = await promisifyRequest<unknown>(
    store.get(windowIndexKey(userId)),
  );
  return saved instanceof Map
    ? new Map(
        [...saved].filter(
          (entry): entry is [string, number] =>
            typeof entry[0] === "string" && typeof entry[1] === "number",
        ),
      )
    : new Map();
}

/**
 * Makes this window's rows ready to read: its own if it has been here, else a
 * copy of the account's window used last. Then files it as the one used last,
 * and drops windows nobody used for 30 days. There is no other limit: a tab
 * can be frozen, or waiting to be reopened.
 *
 * A window whose own rows are gone does not show that its drafts were closed: a
 * sign-out can delete the rows and end before the drafts are released. So
 * `releaseDrafts` saves that first, for the window or, with no window left,
 * for all (`null`). Once the window is filed, its drafts can be swept.
 */
export async function prepareWindowRows(
  userId: string,
  windowId: string,
  releaseDrafts: (windowId: string | null) => Promise<void>,
): Promise<void> {
  const opened = openWindow;
  const lost = await fileWindowRows(userId, windowId, {
    opened,
    released: false,
  });
  if (lost === null) return;
  await releaseDrafts(lost.everyWindow ? null : windowId);
  await fileWindowRows(userId, windowId, { opened, released: true });
}

/** Files nothing, and says so, while rows are gone whose drafts are not `released`. */
async function fileWindowRows(
  userId: string,
  windowId: string,
  { opened, released }: { opened: WindowRows | null; released: boolean },
): Promise<{ readonly everyWindow: boolean } | null> {
  const { lost, dropped } = await enqueue(() =>
    inWindowTransaction("readwrite", async (store) => {
      const index = await readWindowIndex(store, userId);
      const own = await Promise.all(
        WINDOW_ROW_KEYS.map((rowKey) =>
          promisifyRequest(store.getKey(rowKey(userId, windowId))),
        ),
      );
      const last = [...index].sort((left, right) => right[1] - left[1]).at(0);
      const known = index.has(windowId) || own.some((key) => key !== undefined);
      if (!known && !released)
        return { lost: { everyWindow: last === undefined }, dropped: [] };
      const copied =
        known || last === undefined
          ? []
          : await Promise.all(
              WINDOW_ROW_KEYS.map(async (rowKey) => ({
                name: rowKey(userId, windowId),
                value: await promisifyRequest<unknown>(
                  store.get(rowKey(userId, last[0])),
                ),
              })),
            );
      if (openWindow !== opened) return { lost: null, dropped: [] };
      for (const { name, value } of copied) {
        if (value !== undefined) store.put(value, name);
      }
      const now = Date.now();
      index.set(windowId, now);
      const unused = [...index.keys()].filter(
        (id) => now - (index.get(id) ?? now) > UNUSED_WINDOW_LIFETIME_MS,
      );
      for (const id of unused) {
        index.delete(id);
        for (const rowKey of WINDOW_ROW_KEYS) store.delete(rowKey(userId, id));
      }
      store.put(index, windowIndexKey(userId));
      return { lost: null, dropped: unused };
    }),
  );
  for (const id of dropped)
    void deleteTabRecoveryHistories(userId, id).catch(() => undefined);
  return lost;
}

/**
 * Files the open window as the one used last. `false` when the account did
 * not know it: its rows were deleted, and only the screen still has them.
 */
export function markWindowRowsUsed(): Promise<boolean> {
  const rows = openWindow;
  if (rows === null) return Promise.resolve(true);
  return enqueue(() =>
    inWindowTransaction("readwrite", async (store) => {
      const index = await readWindowIndex(store, rows.userId);
      if (openWindow !== rows) return true;
      const known = index.has(rows.windowId);
      index.set(rows.windowId, Date.now());
      store.put(index, windowIndexKey(rows.userId));
      return known;
    }),
  );
}

/** The tasks open in the account's other windows, or `null` when unknown. */
export async function epicsOpenInOtherWindowRows(
  userId: string,
  windowId: string,
): Promise<ReadonlySet<string> | null> {
  const canvases = await readWindowCanvases(userId, (id) => id !== windowId);
  return canvases === null
    ? null
    : new Set(
        canvases.flatMap(({ openTabOrder, tabsById }) =>
          openTabOrder.flatMap((id) => tabsById[id]?.epicId ?? []),
        ),
      );
}

/** Whether another window of the account shows tile `id`; `null` when unknown. */
export async function tileOpenInOtherWindowRows(
  userId: string,
  windowId: string,
  id: string,
): Promise<boolean | null> {
  const canvases = await readWindowCanvases(
    userId,
    (window) => window !== windowId,
  );
  return canvases === null
    ? null
    : canvases.some((canvas) => showsTile(canvas, id));
}

/**
 * Whether the window's own layout is saved with tile `id`. Saves are made in
 * order, so it answers for every change before the call.
 */
export async function tileInWindowRows(
  userId: string,
  windowId: string,
  id: string,
): Promise<boolean> {
  const canvases = await readWindowCanvases(
    userId,
    (window) => window === windowId,
  );
  return canvases?.some((canvas) => showsTile(canvas, id)) === true;
}

function showsTile(
  { openTabOrder, canvasByTabId }: PersistedCanvasStatePatch,
  id: string,
): boolean {
  return openTabOrder.some((tabId) =>
    Object.values(canvasByTabId[tabId]?.tilesByInstanceId ?? {}).some(
      (tile) => tile?.id === id,
    ),
  );
}

/**
 * The canvases of the account's windows that `reads` picks, as they last saved
 * them, or `null` when one of them cannot be read.
 */
async function readWindowCanvases(
  userId: string,
  reads: (windowId: string) => boolean,
): Promise<ReadonlyArray<PersistedCanvasStatePatch> | null> {
  try {
    const canvases = await enqueue(() =>
      inWindowTransaction("readonly", async (store) => {
        const index = await readWindowIndex(store, userId);
        return Promise.all(
          [...index.keys()]
            .filter(reads)
            .map((id) =>
              promisifyRequest<unknown>(
                store.get(epicCanvasWindowKey(userId, id)),
              ),
            ),
        );
      }),
    );
    return canvases.flatMap((canvas) => {
      if (canvas === undefined) return [];
      if (typeof canvas !== "string")
        throw new Error("Saved tab storage contains an unreadable layout.");
      const saved = savedCanvasSchema.parse(JSON.parse(canvas));
      return [sanitizePersistedCanvasState(saved.state)];
    });
  } catch (error) {
    if (!retired)
      appLogger.warn("[epic-canvas] saved windows could not be read", {
        error: describeLogError(error),
      });
    return null;
  }
}

/**
 * Deletes what every window of the account had open, with the closed tabs each
 * could reopen. This page stops saving for the account first. Safe to repeat,
 * and from several tabs.
 */
export async function deleteAccountRows(userId: string): Promise<void> {
  if (openWindow?.userId === userId) openWindow = null;
  await enqueue(() =>
    inWindowTransaction("readwrite", (store) => {
      for (const rowKey of WINDOW_ROW_KEYS) {
        const everyWindow = rowKey(userId, "");
        store.delete(IDBKeyRange.bound(everyWindow, `${everyWindow}\uffff`));
      }
      store.delete(windowIndexKey(userId));
      return Promise.resolve();
    }),
  );
  await deleteTabRecoveryHistories(userId, null);
}
