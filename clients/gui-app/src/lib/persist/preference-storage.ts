// Imports only the leaf key list: the desktop entry loads this module, opens
// the snapshot and installs it before any store module is evaluated.
import { DEVICE_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";

export type PreferenceJson =
  | string
  | number
  | boolean
  | null
  | readonly PreferenceJson[]
  | { readonly [key: string]: PreferenceJson };

/** A routed store's persisted record: zustand's `{ state, version }` object. */
export type PreferenceRecordValue = { readonly [key: string]: PreferenceJson };

export interface PreferenceRecord {
  /** `null` when no record exists: the store uses its defaults. */
  readonly value: PreferenceJson | null;
  /** From one counter in the main process: larger is later, across records. */
  readonly revision: number;
}

interface PreferenceRecordId {
  readonly key: string;
  readonly accountId: string | null;
}

export type PreferenceImportReport =
  | {
      readonly kind: "complete";
      readonly values: Readonly<Record<string, string>>;
    }
  | { readonly kind: "failed" };

export interface PreferenceSnapshot {
  readonly requestId: string;
  readonly revision: number;
  readonly records: Readonly<Record<string, PreferenceRecord>>;
  readonly localStorageKeys: readonly string[];
  readonly retiredKeys: readonly string[];
}

export type PreferenceChange =
  | {
      readonly kind: "record";
      readonly requestId: string | null;
      readonly id: PreferenceRecordId;
      readonly record: PreferenceRecord;
    }
  | {
      readonly kind: "cleared";
      readonly requestId: string;
      readonly revision: number;
    }
  | {
      /** Keys whose move is now on disk, including after `open()` answered. */
      readonly kind: "retired";
      readonly keys: readonly string[];
    };

interface PreferenceWriteResult {
  readonly requestId: string;
  readonly record: PreferenceRecord;
}

/**
 * The desktop main process's preference store, as a window reaches it
 * (`window.runnerHost.desktopState`). Only the operations this module sends.
 */
export interface DesktopPreferenceBridge {
  open(request: {
    readonly requestId: string;
    readonly importReport: PreferenceImportReport;
  }): Promise<PreferenceSnapshot>;
  setItem(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    readonly value: PreferenceRecordValue;
  }): Promise<PreferenceWriteResult>;
  removeItem(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
  }): Promise<PreferenceWriteResult & { readonly removeLocalStorage: true }>;
  saveConfirmed(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    readonly value: PreferenceRecordValue;
    readonly baseRevision: number;
  }): Promise<PreferenceWriteResult & { readonly saved: boolean }>;
  setClearTime(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    readonly version: number;
    readonly scopeKey: string;
    readonly clearedAt: number;
  }): Promise<PreferenceWriteResult>;
  markSeen(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    readonly version: number;
    readonly markKey: string;
    readonly seenAt: number;
  }): Promise<PreferenceWriteResult>;
  clear(request: {
    readonly requestId: string;
  }): Promise<{ readonly requestId: string; readonly revision: number }>;
  onChange(handler: (change: PreferenceChange) => void): {
    dispose(): void;
  };
}

export interface PreferenceSeenMark {
  readonly key: string;
  /** The store's persist version, used only when no record exists yet. */
  readonly version: number;
  readonly markKey: string;
  readonly seenAt: number;
  /** The newest `cap` marks are kept. */
  readonly cap: number;
}

export interface PreferenceClearTime {
  readonly key: string;
  readonly version: number;
  readonly scopeKey: string;
  readonly clearedAt: number;
}

/**
 * The storage the routed preference stores persist through, shaped like
 * Local Storage and covering the routed device-wide keys only.
 *
 * On the desktop it reads the window's snapshot of the main process's files
 * and sends every change there; a key the snapshot leaves in Local Storage
 * (its scan failed) reads and writes Local Storage as before, until another
 * window's import, write or delete shows the main process owns it. On the
 * web and the phone every key is Local Storage.
 */
export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** The routed keys that hold a record. */
  keys(): readonly string[];
  /** Add one mark to `state.seen`, without rewriting the other marks. */
  markSeen(mark: PreferenceSeenMark): void;
  /** Set one time in `state.clearedAtByScope`, without rewriting the others. */
  setClearTime(time: PreferenceClearTime): void;
  /**
   * Save a whole record only if nothing changed it since this window's copy
   * was read, and answer whether it is saved. The copy is unchanged until the
   * answer, which updates it either way.
   */
  saveConfirmed(key: string, value: string): Promise<boolean>;
  /**
   * Hear a change to `key` this window's copy did not already hold: another
   * window's write, or the main process's answer to a confirmed save.
   * Answers the unsubscribe.
   */
  subscribe(
    key: string,
    listener: (notice: PreferenceNotice) => void,
  ): () => void;
  /**
   * Whether this window reads and writes `key` in Local Storage: always on the
   * web and the phone, and on the desktop for a key its scan could not import.
   */
  servesFromLocalStorage(key: string): boolean;
}

/**
 * `changed`: the record holds a new value. `reset`: the record is gone (a
 * delete, or Settings' reset), and the store goes back to its defaults; any
 * write made while a reset is heard is dropped, so a store resetting itself
 * can never write a record back.
 */
export type PreferenceNotice = "changed" | "reset";

interface PreferenceBackend {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
  readonly markSeen: (mark: PreferenceSeenMark) => void;
  readonly setClearTime: (time: PreferenceClearTime) => void;
  readonly saveConfirmed: (key: string, value: string) => Promise<boolean>;
  /** Also whether Local Storage's `storage` event reports another window's change to `key`. */
  readonly servesFromLocalStorage: (key: string) => boolean;
}

const DEVICE_KEYS: ReadonlySet<string> = new Set(DEVICE_PREFERENCE_KEYS);

export function isRoutedPreferenceKey(key: string): boolean {
  return DEVICE_KEYS.has(key);
}

function requireRouted(key: string): void {
  if (!DEVICE_KEYS.has(key)) {
    throw new Error(`not a routed preference key: ${key}`);
  }
}

const localStorageBackend: PreferenceBackend = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => {
    window.localStorage.setItem(key, value);
  },
  removeItem: (key) => {
    window.localStorage.removeItem(key);
  },
  markSeen: (mark) => {
    editLocalStorageRecord(mark.key, (record) => withSeenMark(record, mark));
  },
  setClearTime: (time) => {
    editLocalStorageRecord(time.key, (record) => withClearTime(record, time));
  },
  saveConfirmed: (key, value) => {
    try {
      window.localStorage.setItem(key, value);
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  },
  servesFromLocalStorage: () => true,
};

let backend: PreferenceBackend = localStorageBackend;
/**
 * The main process this window opened its preferences from, kept even when
 * the open failed: its files may still hold records a reset must delete.
 * `null` on the web and the phone.
 */
let desktopBridge: DesktopPreferenceBridge | null = null;
const listeners = new Map<string, Set<(notice: PreferenceNotice) => void>>();
let storageEventsHeard = false;

function notify(key: string, notice: PreferenceNotice): void {
  const keyListeners = listeners.get(key);
  if (keyListeners === undefined) return;
  for (const listener of [...keyListeners]) listener(notice);
}

function hearStorageEvents(): void {
  if (storageEventsHeard || typeof window === "undefined") return;
  storageEventsHeard = true;
  window.addEventListener("storage", (event) => {
    // A `null` key is `localStorage.clear()`, which is every key at once.
    const keys = event.key === null ? DEVICE_PREFERENCE_KEYS : [event.key];
    for (const key of keys) {
      if (DEVICE_KEYS.has(key) && backend.servesFromLocalStorage(key)) {
        notify(key, "changed");
      }
    }
  });
}

export const preferenceStorage: PreferenceStorage = {
  getItem: (key) => {
    requireRouted(key);
    return backend.getItem(key);
  },
  setItem: (key, value) => {
    requireRouted(key);
    backend.setItem(key, value);
  },
  removeItem: (key) => {
    requireRouted(key);
    backend.removeItem(key);
  },
  keys: () =>
    DEVICE_PREFERENCE_KEYS.filter((key) => backend.getItem(key) !== null),
  markSeen: (mark) => {
    requireRouted(mark.key);
    backend.markSeen(mark);
  },
  setClearTime: (time) => {
    requireRouted(time.key);
    backend.setClearTime(time);
  },
  saveConfirmed: (key, value) => {
    requireRouted(key);
    return backend.saveConfirmed(key, value);
  },
  subscribe: (key, listener) => {
    requireRouted(key);
    hearStorageEvents();
    let keyListeners = listeners.get(key);
    if (keyListeners === undefined) {
      keyListeners = new Set();
      listeners.set(key, keyListeners);
    }
    keyListeners.add(listener);
    return () => {
      keyListeners.delete(listener);
    };
  },
  servesFromLocalStorage: (key) => {
    requireRouted(key);
    return backend.servesFromLocalStorage(key);
  },
};

/**
 * For a store written only by member operations: zustand's whole-record
 * write after every `set` is dropped, so it can never overwrite a mark
 * another window added.
 */
export const memberWrittenPreferenceStorage = {
  getItem: (key: string): string | null => preferenceStorage.getItem(key),
  setItem: (): void => {
    // Each change reaches storage through its member operation instead.
  },
  removeItem: (key: string): void => {
    preferenceStorage.removeItem(key);
  },
};

interface PreferenceCopy {
  /** The record as a Local Storage string, or `null` for none. */
  value: string | null;
  revision: number;
  /** This window's own writes the main process has not answered. */
  readonly inFlight: Set<string>;
  /** The newest result heard while own writes were in flight. */
  held: PreferenceRecord | null;
}

/**
 * One window's copy of the main process's records.
 *
 * Writes apply to the copy at once and are sent with a request id. While a
 * record has own writes in flight, results for it are held, newest wins, and
 * the held one applies when the last own write settles, so a window never
 * sees its own edit undone by an answer to an earlier one. A result no newer
 * than the copy (or than the snapshot) is ignored.
 */
class DesktopPreferences implements PreferenceBackend {
  private readonly bridge: DesktopPreferenceBridge;
  private readonly snapshotRevision: number;
  private readonly copies = new Map<string, PreferenceCopy>();
  /**
   * Keys the snapshot left in Local Storage (its scan failed): read and
   * written there until the main process is heard owning one.
   */
  private readonly localKeys = new Set<string>();
  /**
   * Local Storage keys whose record is being read from the main process; the
   * writes made meanwhile wait and are sent to it after the handover.
   */
  private readonly handovers = new Map<string, Array<() => void>>();
  /** A reset is being heard: writes made now are a store resetting itself. */
  private resetting = false;

  constructor(bridge: DesktopPreferenceBridge, snapshot: PreferenceSnapshot) {
    this.bridge = bridge;
    this.snapshotRevision = snapshot.revision;
    for (const key of snapshot.localStorageKeys) {
      if (DEVICE_KEYS.has(key)) this.localKeys.add(key);
    }
    for (const key of DEVICE_PREFERENCE_KEYS) {
      const record = Object.hasOwn(snapshot.records, key)
        ? snapshot.records[key]
        : undefined;
      if (record !== undefined && !this.localKeys.has(key)) {
        this.copies.set(key, newCopy(serialize(record.value), record.revision));
      }
    }
  }

  getItem = (key: string): string | null => {
    if (this.localKeys.has(key)) return window.localStorage.getItem(key);
    return this.copies.get(key)?.value ?? null;
  };

  setItem = (key: string, value: string): void => {
    if (this.resetting) return;
    if (this.deferred(key, () => this.setItem(key, value))) return;
    if (this.localKeys.has(key)) {
      window.localStorage.setItem(key, value);
      return;
    }
    const parsed = parseRecordValue(value);
    if (parsed === null) {
      throw new Error(`preference record is not a JSON object: ${key}`);
    }
    const copy = this.copyOf(key);
    copy.value = value;
    this.send(key, copy, (requestId) =>
      this.bridge
        .setItem({ requestId, id: deviceId(key), value: parsed })
        .then((result) => result.record),
    );
  };

  removeItem = (key: string): void => {
    if (this.resetting) return;
    if (this.deferred(key, () => this.removeItem(key))) return;
    // The delete retires the key wherever it lives, so its Local Storage copy
    // goes now, whatever the main process answers: a refused answer means
    // the delete has not finished, never that it was undone.
    this.localKeys.delete(key);
    removeFromLocalStorage(key);
    const copy = this.copyOf(key);
    copy.value = null;
    this.send(key, copy, (requestId) =>
      this.bridge
        .removeItem({ requestId, id: deviceId(key) })
        .then((result) => result.record),
    );
  };

  markSeen = (mark: PreferenceSeenMark): void => {
    if (this.resetting) return;
    if (this.deferred(mark.key, () => this.markSeen(mark))) return;
    if (this.localKeys.has(mark.key)) {
      localStorageBackend.markSeen(mark);
      return;
    }
    const copy = this.copyOf(mark.key);
    const next = withSeenMark(parseCopy(copy), mark);
    if (next === null) return;
    copy.value = serialize(next);
    this.send(mark.key, copy, (requestId) =>
      this.bridge
        .markSeen({
          requestId,
          id: deviceId(mark.key),
          version: mark.version,
          markKey: mark.markKey,
          seenAt: mark.seenAt,
        })
        .then((result) => result.record),
    );
  };

  setClearTime = (time: PreferenceClearTime): void => {
    if (this.resetting) return;
    if (this.deferred(time.key, () => this.setClearTime(time))) return;
    if (this.localKeys.has(time.key)) {
      localStorageBackend.setClearTime(time);
      return;
    }
    const copy = this.copyOf(time.key);
    const next = withClearTime(parseCopy(copy), time);
    if (next === null) return;
    copy.value = serialize(next);
    this.send(time.key, copy, (requestId) =>
      this.bridge
        .setClearTime({
          requestId,
          id: deviceId(time.key),
          version: time.version,
          scopeKey: time.scopeKey,
          clearedAt: time.clearedAt,
        })
        .then((result) => result.record),
    );
  };

  saveConfirmed = (key: string, value: string): Promise<boolean> => {
    if (this.resetting) return Promise.resolve(false);
    const queue = this.handovers.get(key);
    if (queue !== undefined) {
      return new Promise((resolve) => {
        queue.push(() => {
          resolve(this.saveConfirmed(key, value));
        });
      });
    }
    if (this.localKeys.has(key))
      return localStorageBackend.saveConfirmed(key, value);
    const parsed = parseRecordValue(value);
    if (parsed === null) return Promise.resolve(false);
    const copy = this.copyOf(key);
    const requestId = newRequestId();
    copy.inFlight.add(requestId);
    return this.bridge
      .saveConfirmed({
        requestId,
        id: deviceId(key),
        value: parsed,
        baseRevision: copy.revision,
      })
      .then(
        (result) => {
          this.settle(key, requestId, result.record);
          // A save a later record superseded (another window's write, or a
          // reset) is not what the record holds: answer as not saved.
          const latest = Math.max(copy.revision, copy.held?.revision ?? 0);
          return result.saved && result.record.revision >= latest;
        },
        (error: unknown) => {
          console.warn("[preferences] a confirmed save failed", { key, error });
          this.settle(key, requestId, null);
          return false;
        },
      );
  };

  servesFromLocalStorage = (key: string): boolean => this.localKeys.has(key);

  receive(change: PreferenceChange): void {
    switch (change.kind) {
      case "retired":
        for (const key of change.keys) {
          if (!DEVICE_KEYS.has(key)) continue;
          if (this.localKeys.has(key)) {
            this.readForHandover(key);
          } else {
            removeFromLocalStorage(key);
          }
        }
        return;
      case "cleared":
        this.receiveCleared(change.revision);
        return;
      case "record":
        this.receiveRecord(change.id, change.record);
        return;
      default: {
        const unknownChange: never = change;
        throw new Error(
          `unknown preference change: ${JSON.stringify(unknownChange)}`,
        );
      }
    }
  }

  /**
   * The clearing window hears its clear twice, from the answer and from the
   * broadcast, so a write applied or held between the two is newer than the
   * clear and stays; a repeated clear changes nothing.
   */
  private receiveCleared(revision: number): void {
    if (revision <= this.snapshotRevision) return;
    const advanced: string[] = [];
    for (const key of DEVICE_PREFERENCE_KEYS) {
      // Writes waiting on a handover were made before the clear: dropped.
      const queued = this.handovers.get(key) ?? [];
      this.handovers.delete(key);
      this.whileResetting(() => {
        for (const write of queued) write();
      });
      this.localKeys.delete(key);
      const copy = this.copyOf(key);
      if (copy.held !== null && copy.held.revision <= revision) {
        copy.held = null;
      }
      if (revision > copy.revision) {
        copy.revision = revision;
        copy.value = null;
        advanced.push(key);
      }
    }
    this.heardReset(advanced);
  }

  private receiveRecord(
    id: PreferenceRecordId,
    record: PreferenceRecord,
  ): void {
    if (record.revision <= this.snapshotRevision) return;
    const key = id.key;
    if (id.accountId !== null || !DEVICE_KEYS.has(key)) return;
    // The main process owns the key now (another window imported, wrote or
    // deleted it): no later launch reads this window's Local Storage copy.
    if (this.localKeys.has(key)) {
      this.handOver(key, record);
      return;
    }
    const copy = this.copyOf(key);
    if (copy.inFlight.size > 0) {
      hold(copy, record);
      return;
    }
    this.applyIfNewer(key, copy, record);
  }

  /**
   * A retired key carries no record, so a key this window serves from Local
   * Storage reads it from the main process: `open` with no scan imports
   * nothing and answers what windows are served.
   */
  private readForHandover(key: string): void {
    if (this.handovers.has(key)) return;
    this.handovers.set(key, []);
    this.bridge
      .open({ requestId: newRequestId(), importReport: { kind: "failed" } })
      .then(
        (snapshot) => {
          const record = Object.hasOwn(snapshot.records, key)
            ? snapshot.records[key]
            : undefined;
          if (record === undefined || !this.localKeys.has(key)) {
            this.releaseHandover(key);
            return;
          }
          this.handOver(key, record);
          if (snapshot.retiredKeys.includes(key)) removeFromLocalStorage(key);
        },
        (error: unknown) => {
          console.warn("[preferences] could not read a retired key", {
            key,
            error,
          });
          this.releaseHandover(key);
        },
      );
  }

  /**
   * Serve `key` from the main process's `record` from now on and tell its
   * store, then send the writes made while the record was read.
   */
  private handOver(key: string, record: PreferenceRecord): void {
    this.localKeys.delete(key);
    const copy = newCopy(readLocalStorage(key), 0);
    this.copies.set(key, copy);
    this.apply(key, copy, record);
    const queued = this.handovers.get(key) ?? [];
    this.handovers.delete(key);
    for (const write of queued) write();
    // The store showed the record, then its own waiting edits were sent.
    if (queued.length > 0) notify(key, "changed");
  }

  /** Send the writes that waited on a handover that did not happen. */
  private releaseHandover(key: string): void {
    const queued = this.handovers.get(key) ?? [];
    this.handovers.delete(key);
    for (const write of queued) write();
  }

  /** Hold `write` while `key` is handed over; answers whether it was held. */
  private deferred(key: string, write: () => void): boolean {
    const queue = this.handovers.get(key);
    if (queue === undefined) return false;
    queue.push(write);
    return true;
  }

  /** Every store of `keys` resets; nothing it writes meanwhile is kept. */
  private heardReset(keys: readonly string[]): void {
    this.whileResetting(() => {
      for (const key of keys) notify(key, "reset");
    });
  }

  private whileResetting(work: () => void): void {
    const outer = this.resetting;
    this.resetting = true;
    try {
      work();
    } finally {
      this.resetting = outer;
    }
  }

  private send(
    key: string,
    copy: PreferenceCopy,
    call: (requestId: string) => Promise<PreferenceRecord>,
  ): void {
    const requestId = newRequestId();
    copy.inFlight.add(requestId);
    call(requestId).then(
      (record) => {
        this.settle(key, requestId, record);
      },
      (error: unknown) => {
        console.warn("[preferences] a write failed", { key, error });
        this.settle(key, requestId, null);
      },
    );
  }

  private settle(
    key: string,
    requestId: string,
    record: PreferenceRecord | null,
  ): void {
    const copy = this.copyOf(key);
    if (record !== null) hold(copy, record);
    copy.inFlight.delete(requestId);
    if (copy.inFlight.size > 0) return;
    const held = copy.held;
    copy.held = null;
    if (held !== null) this.applyIfNewer(key, copy, held);
  }

  private applyIfNewer(
    key: string,
    copy: PreferenceCopy,
    record: PreferenceRecord,
  ): void {
    if (record.revision <= Math.max(copy.revision, this.snapshotRevision)) {
      return;
    }
    this.apply(key, copy, record);
  }

  private apply(
    key: string,
    copy: PreferenceCopy,
    record: PreferenceRecord,
  ): void {
    copy.revision = record.revision;
    const value = serialize(record.value);
    if (value === copy.value) return;
    copy.value = value;
    if (value === null) {
      this.heardReset([key]);
    } else {
      notify(key, "changed");
    }
  }

  private copyOf(key: string): PreferenceCopy {
    let copy = this.copies.get(key);
    if (copy === undefined) {
      copy = newCopy(null, 0);
      this.copies.set(key, copy);
    }
    return copy;
  }
}

function newCopy(value: string | null, revision: number): PreferenceCopy {
  return { value, revision, inFlight: new Set(), held: null };
}

function hold(copy: PreferenceCopy, record: PreferenceRecord): void {
  if (copy.held === null || record.revision > copy.held.revision) {
    copy.held = record;
  }
}

function deviceId(key: string): PreferenceRecordId {
  return { key, accountId: null };
}

function newRequestId(): string {
  return crypto.randomUUID();
}

function serialize(value: PreferenceJson | null): string | null {
  return value === null ? null : JSON.stringify(value);
}

function parseCopy(copy: PreferenceCopy): PreferenceJson | null {
  return copy.value === null ? null : (parsePreferenceJson(copy.value) ?? null);
}

function readLocalStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function removeFromLocalStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Unreachable storage holds nothing a later launch would import.
  }
}

/**
 * Open this window's preferences before any store loads: scan the routed keys
 * in Local Storage, hand the scan to the main process, install the snapshot
 * it answers with, then delete from Local Storage the keys whose move is on
 * disk. If the main process cannot be reached, every routed key stays in
 * Local Storage for this launch.
 */
export async function openDesktopPreferences(
  bridge: DesktopPreferenceBridge,
): Promise<void> {
  desktopBridge = bridge;
  const importReport = scanLocalStorage();
  // Changes heard before the snapshot is installed are replayed into it; the
  // snapshot's revision drops the ones it already holds.
  const early: PreferenceChange[] = [];
  let preferences: DesktopPreferences | null = null;
  const subscription = bridge.onChange((change) => {
    if (preferences === null) {
      early.push(change);
    } else {
      preferences.receive(change);
    }
  });
  let snapshot: PreferenceSnapshot;
  try {
    snapshot = await bridge.open({ requestId: newRequestId(), importReport });
  } catch (error) {
    subscription.dispose();
    console.error(
      "[preferences] could not open the desktop preferences; using Local Storage",
      error,
    );
    return;
  }
  const opened = new DesktopPreferences(bridge, snapshot);
  for (const change of early) opened.receive(change);
  early.length = 0;
  preferences = opened;
  backend = opened;
  for (const key of snapshot.retiredKeys) {
    if (DEVICE_KEYS.has(key)) removeFromLocalStorage(key);
  }
}

/**
 * Delete every preference file and retire every routed key, so no Local
 * Storage value is imported afterwards. Rejects when a file could not be
 * deleted. Every window, this one included, then holds no record and drops
 * any answer to a write sent before the clear. Nothing to do where there is
 * no main process.
 */
export async function clearDesktopPreferences(): Promise<void> {
  if (desktopBridge === null) return;
  const requestId = newRequestId();
  const result = await desktopBridge.clear({ requestId });
  // The broadcast says the same, but this window's copy must not wait on it:
  // the steps after this one run before the broadcast need arrive. A window
  // whose open failed has no copy, only Local Storage, which the sweep empties.
  if (backend instanceof DesktopPreferences) {
    backend.receive({ kind: "cleared", requestId, revision: result.revision });
  }
}

function scanLocalStorage(): PreferenceImportReport {
  try {
    const values: Record<string, string> = {};
    for (const key of DEVICE_PREFERENCE_KEYS) {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) values[key] = raw;
    }
    return { kind: "complete", values };
  } catch {
    return { kind: "failed" };
  }
}

function editLocalStorageRecord(
  key: string,
  edit: (record: PreferenceJson | null) => PreferenceJson | null,
): void {
  const raw = window.localStorage.getItem(key);
  const current = raw === null ? null : (parsePreferenceJson(raw) ?? null);
  const next = edit(current);
  if (next !== null) window.localStorage.setItem(key, JSON.stringify(next));
}

/**
 * The record with one more seen mark, keeping the newest `cap`; `null` when
 * the mark is already there. The main process applies the same rule.
 */
function withSeenMark(
  record: PreferenceJson | null,
  mark: PreferenceSeenMark,
): PreferenceJson | null {
  return updateStateMap(record, mark.version, "seen", (map) => {
    if (Object.hasOwn(map, mark.markKey)) return;
    const entries = Object.entries(map).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number",
    );
    const kept =
      entries.length < mark.cap
        ? entries
        : entries
            .toSorted((a, b) => a[1] - b[1])
            .slice(entries.length - mark.cap + 1);
    for (const markKey of Object.keys(map)) delete map[markKey];
    for (const [markKey, at] of kept) map[markKey] = at;
    map[mark.markKey] = mark.seenAt;
  });
}

function withClearTime(
  record: PreferenceJson | null,
  time: PreferenceClearTime,
): PreferenceJson | null {
  return updateStateMap(record, time.version, "clearedAtByScope", (map) => {
    map[time.scopeKey] = time.clearedAt;
  });
}

/**
 * Apply `edit` to the map at `state[field]` of a zustand record, creating the
 * record at `version` when there is none; `null` when nothing changed.
 */
function updateStateMap(
  current: PreferenceJson | null,
  version: number,
  field: string,
  edit: (map: Record<string, PreferenceJson>) => void,
): PreferenceJson | null {
  const record = asObject(current) ?? { version };
  const state = asObject(record.state ?? null) ?? {};
  const before = asObject(state[field] ?? null) ?? {};
  const map: Record<string, PreferenceJson> = { ...before };
  edit(map);
  if (JSON.stringify(map) === JSON.stringify(before)) return null;
  return { ...record, state: { ...state, [field]: map } };
}

function asObject(
  value: PreferenceJson | null,
): { readonly [key: string]: PreferenceJson } | null {
  if (value === null || typeof value !== "object" || isJsonArray(value)) {
    return null;
  }
  return value;
}

function isJsonArray(
  value: PreferenceJson,
): value is readonly PreferenceJson[] {
  return Array.isArray(value);
}

/** A stored string as a record, or `null` when it is not a JSON object. */
function parseRecordValue(raw: string): PreferenceRecordValue | null {
  const parsed = parsePreferenceJson(raw);
  return parsed === undefined ? null : asObject(parsed);
}

/** A stored string as JSON, or `undefined` when it is not JSON. */
function parsePreferenceJson(raw: string): PreferenceJson | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return toPreferenceJson(parsed);
}

function toPreferenceJson(value: unknown): PreferenceJson | undefined {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (Array.isArray(value)) {
    const items: PreferenceJson[] = [];
    for (const item of value) {
      const parsed = toPreferenceJson(item);
      if (parsed === undefined) return undefined;
      items.push(parsed);
    }
    return items;
  }
  if (typeof value === "object") {
    const entries: Record<string, PreferenceJson> = {};
    for (const [key, item] of Object.entries(value)) {
      const parsed = toPreferenceJson(item);
      if (parsed === undefined) return undefined;
      entries[key] = parsed;
    }
    return entries;
  }
  return undefined;
}
