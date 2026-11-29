// Imports only leaves (the key list, key spelling and the legacy-bucket move):
// the desktop entry loads this module, opens the snapshot and installs it
// before any store module is evaluated.
import { scopeBucket } from "@/lib/persist/keys";
import {
  ACCOUNT_PREFERENCE_KEYS,
  DEVICE_PREFERENCE_KEYS,
  EMAIL_BUCKETED_ACCOUNT_KEYS,
} from "@/lib/persist/routed-preference-keys";
import { adoptLegacyPersistedKey } from "@/lib/persist/zustand-persist-lifecycle";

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
 * The account the main process's session holds, under the id it gave that
 * admission; a new id for every change of account, to and from none.
 */
export interface PreferenceAdmission {
  readonly admissionId: number;
  readonly accountId: string | null;
}

type PreferenceAccountLoadResult =
  | {
      readonly kind: "loaded";
      readonly requestId: string;
      readonly admissionId: number;
      readonly accountId: string;
      readonly revision: number;
      /** The newest accepted clear the records reflect; `revision` never stands in for it. */
      readonly clearRevision: number;
      readonly records: Readonly<Record<string, PreferenceRecord>>;
      readonly retiredKeys: readonly string[];
    }
  | {
      readonly kind: "stale";
      readonly requestId: string;
      readonly admission: PreferenceAdmission;
    };

export interface PreferencePinChange {
  readonly surfaceKey: string;
  /** `null` deletes the pin. */
  readonly hostId: string | null;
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
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    /** The newest clear an account copy reflects; `null` for a device record. */
    readonly clearRevision: number | null;
    readonly value: PreferenceRecordValue;
  }): Promise<PreferenceWriteResult>;
  removeItem(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
  }): Promise<PreferenceWriteResult & { readonly removeLocalStorage: true }>;
  saveConfirmed(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    /** The newest clear an account copy reflects; `null` for a device record. */
    readonly clearRevision: number | null;
    readonly value: PreferenceRecordValue;
    readonly baseRevision: number;
  }): Promise<PreferenceWriteResult & { readonly saved: boolean }>;
  setClearTime(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    /** The newest clear an account copy reflects; `null` for a device record. */
    readonly clearRevision: number | null;
    readonly version: number;
    readonly scopeKey: string;
    readonly clearedAt: number;
  }): Promise<PreferenceWriteResult>;
  markSeen(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    /** The newest clear an account copy reflects; `null` for a device record. */
    readonly clearRevision: number | null;
    readonly version: number;
    readonly markKey: string;
    readonly seenAt: number;
  }): Promise<PreferenceWriteResult>;
  setPins(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    /** The newest clear an account copy reflects; `null` for a device record. */
    readonly clearRevision: number | null;
    readonly version: number;
    readonly changes: readonly PreferencePinChange[];
  }): Promise<PreferenceWriteResult>;
  admission(): Promise<PreferenceAdmission>;
  loadAccount(request: {
    readonly requestId: string;
    readonly admissionId: number;
    readonly accountId: string;
    readonly importReport: PreferenceImportReport;
  }): Promise<PreferenceAccountLoadResult>;
  clear(request: {
    readonly requestId: string;
  }): Promise<{ readonly requestId: string; readonly revision: number }>;
  onChange(handler: (change: PreferenceChange) => void): {
    dispose(): void;
  };
  onAdmission(handler: (admission: PreferenceAdmission) => void): {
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
 * (a scan failed this launch) reads and writes Local Storage as before, for
 * the window's life. On the web and the phone every key is Local Storage.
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
/** How a window whose open failed hears its own clear's answer; `null` otherwise. */
let memoryAccountClear: ((revision: number) => void) | null = null;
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

/** A per-account store's name, split into its routed key and its bucket. */
interface AccountName {
  readonly name: string;
  readonly key: string;
  /** The account id, or the anonymous bucket a signed-out store writes to. */
  readonly bucket: string;
}

export interface AccountPreferencePins {
  /** The store's per-account name. */
  readonly name: string;
  /** The store's persist version, used only when no record exists yet. */
  readonly version: number;
  readonly changes: readonly PreferencePinChange[];
}

/** The account a window's per-account stores are bound to. */
export interface AccountPreferenceTarget {
  readonly accountId: string;
  /** Names the account's old email-named buckets; never an identity. */
  readonly legacyEmail: string | null;
}

/**
 * The storage the per-account stores persist through, keyed by their
 * per-account name (`<routed key>:<bucket>`), shaped like Local Storage.
 *
 * On the desktop the main process is the only place an account's records
 * live. Until the current admission's records install, the bound account's
 * stores run in memory: an edit shows at once and is sent nowhere, and the
 * install, however late, replaces it with the saved record. If the device
 * open failed, they run in memory for the window's life. A name for any
 * other account reads nothing and
 * its writes are dropped, so a store never shows or writes another account's
 * picks. `removeItem` always reaches the main process and removes any Local
 * Storage copy: a sign-out deletes the bucket it is leaving after this window
 * has let go of it. Only the signed-out anonymous bucket is Local Storage. On
 * the web and the phone every name is Local Storage.
 */
export interface AccountPreferenceStorage {
  getItem(name: string): string | null;
  setItem(name: string, value: string): void;
  removeItem(name: string): void;
  /** Set or delete pins in `state.selections`, without rewriting the others. */
  setPins(pins: AccountPreferencePins): void;
}

interface AccountPreferenceBackend {
  readonly getItem: (name: AccountName) => string | null;
  readonly setItem: (name: AccountName, value: string) => void;
  readonly removeItem: (name: AccountName) => void;
  readonly setPins: (name: AccountName, pins: AccountPreferencePins) => void;
  readonly bind: (target: AccountPreferenceTarget | null) => void;
  /** The account the stores are bound to now, installed or not. */
  readonly boundTarget: () => AccountPreferenceTarget | null;
  /** The account whose records are installed: the stores may show it. */
  readonly installedAccount: () => string | null;
  /** The account's records live in the main process, not Local Storage. */
  readonly servedByMainProcess: boolean;
}

const ACCOUNT_KEYS: ReadonlySet<string> = new Set(ACCOUNT_PREFERENCE_KEYS);
const EMAIL_BUCKETED_KEYS: ReadonlySet<string> = new Set(
  EMAIL_BUCKETED_ACCOUNT_KEYS,
);
const ANONYMOUS_BUCKET = scopeBucket(null);

function parseAccountName(name: string): AccountName {
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    const prefix = `${key}:`;
    if (name.startsWith(prefix) && name.length > prefix.length) {
      return { name, key, bucket: name.slice(prefix.length) };
    }
  }
  throw new Error(`not an account preference name: ${name}`);
}

function accountNameOf(key: string, bucket: string): AccountName {
  return { name: `${key}:${bucket}`, key, bucket };
}

const accountListeners = new Set<() => void>();

function notifyAccountListeners(): void {
  for (const listener of [...accountListeners]) listener();
}

let localBoundTarget: AccountPreferenceTarget | null = null;

const localStorageAccountBackend: AccountPreferenceBackend = {
  getItem: (name) => window.localStorage.getItem(name.name),
  setItem: (name, value) => {
    window.localStorage.setItem(name.name, value);
  },
  removeItem: (name) => {
    window.localStorage.removeItem(name.name);
  },
  setPins: (name, pins) => {
    editLocalStorageRecord(name.name, (record) => withPins(record, pins));
  },
  bind: (target) => {
    const changed =
      (target?.accountId ?? null) !== (localBoundTarget?.accountId ?? null);
    localBoundTarget = target;
    if (changed) notifyAccountListeners();
  },
  boundTarget: () => localBoundTarget,
  installedAccount: () => localBoundTarget?.accountId ?? null,
  servedByMainProcess: false,
};

let accountBackend: AccountPreferenceBackend = localStorageAccountBackend;

/** Set while the stores are put back to their defaults: that is no edit, so nothing is written. */
let accountWritesHeld = false;

export const accountPreferenceStorage: AccountPreferenceStorage = {
  getItem: (name) => accountBackend.getItem(parseAccountName(name)),
  setItem: (name, value) => {
    const parsed = parseAccountName(name);
    if (accountWritesHeld) return;
    accountBackend.setItem(parsed, value);
  },
  removeItem: (name) => {
    accountBackend.removeItem(parseAccountName(name));
  },
  setPins: (pins) => {
    const parsed = parseAccountName(pins.name);
    if (accountWritesHeld) return;
    accountBackend.setPins(parsed, pins);
  },
};

const accountClearListeners = new Set<() => void>();

/**
 * Hear a reset clearing the bound account's records: the stores then go back
 * to their defaults, through `resetAccountPreferenceStores`. Answers the
 * unsubscribe.
 */
export function subscribeAccountPreferencesCleared(
  listener: () => void,
): () => void {
  accountClearListeners.add(listener);
  return () => {
    accountClearListeners.delete(listener);
  };
}

/** Run `reset` without any per-account write reaching storage. */
export function resetAccountPreferenceStores(reset: () => void): void {
  accountWritesHeld = true;
  try {
    reset();
  } finally {
    accountWritesHeld = false;
  }
}

/**
 * Bind this window's per-account stores to `target`, or to no account. A
 * different account's records are dropped at once, before the new one's load
 * is asked for, so nothing of the old account is served while the new one's
 * records are on their way. On the desktop the account's old email-named
 * buckets move to its own in Local Storage first, as they always have, so the
 * scan carries them.
 */
export function bindAccountPreferences(
  target: AccountPreferenceTarget | null,
): void {
  accountBackend.bind(target);
}

/**
 * A sign-out leaves no old email-named bucket of the account in Local
 * Storage: one the bind could not move (its own bucket already held a value)
 * would otherwise outlive the account's own.
 */
export function removeLegacyAccountBuckets(
  target: AccountPreferenceTarget,
): void {
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    const legacy = legacyBucketOf(key, target.accountId, target.legacyEmail);
    if (legacy !== null) removeFromLocalStorage(legacy.name);
  }
}

/** The account the per-account stores are bound to now, installed or not, or `null`. */
export function boundAccountPreferences(): AccountPreferenceTarget | null {
  return accountBackend.boundTarget();
}

/** The account whose records the per-account stores may show now, or `null`. */
export function installedAccountPreferences(): string | null {
  return accountBackend.installedAccount();
}

/** Hear every install or drop of an account's records; answers the unsubscribe. */
export function subscribeAccountPreferences(listener: () => void): () => void {
  accountListeners.add(listener);
  return () => {
    accountListeners.delete(listener);
  };
}

/**
 * Whether this window's preferences go through the desktop main process: its
 * bridge was handed to `openDesktopPreferences`, whether or not the open
 * succeeded. `false` on the web and the phone.
 */
export function desktopPreferencesBridged(): boolean {
  return desktopBridge !== null;
}

/** Whether the per-account stores' records live in the main process (the desktop); the bind then moves the email-named buckets. */
export function accountPreferencesServedByMainProcess(): boolean {
  return accountBackend.servedByMainProcess;
}

/** The bound account's copies in this window. */
interface BoundAccount {
  readonly accountId: string;
  /**
   * The admission whose records are installed, or `null` while they are on
   * their way: edits then apply in memory only.
   */
  installedUnder: number | null;
  /** The main process's revision when it answered, or a later clear's: no older change applies. */
  revision: number;
  /** The newest clear the copies reflect, sent with every write: main refuses one older than its newest. */
  clearRevision: number;
  /** The newest admission of this account heard while bound: what a rebind must outrun. */
  admittedUnder: number | null;
}

interface AccountLoad {
  readonly admissionId: number;
  readonly accountId: string;
  /** Changes to the account heard before its records arrived, replayed into them. */
  readonly early: PreferenceChange[];
}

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
   * Keys the snapshot left in Local Storage (a scan failed this launch): read
   * and written there for the window's life, like on the web. Only a clear,
   * which empties both places, moves them to the main process.
   */
  private readonly localKeys = new Set<string>();
  /** A reset is being heard: writes made now are a store resetting itself. */
  private resetting = false;
  /** The newest clear's revision: a load answered before it installs as cleared. */
  private clearedRevision = 0;
  /**
   * The newest admission an account this window let go of was admitted
   * under. A later binding loads only under a newer one: the auth store can
   * rebind before the main process has published the admission that goes
   * with it, and the departed one must not stand in.
   */
  private departedAdmission = 0;
  /** The newest admission the main process has told this window about. */
  private admission: PreferenceAdmission | null = null;
  private target: AccountPreferenceTarget | null = null;
  private account: BoundAccount | null = null;
  private loading: AccountLoad | null = null;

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
        .setItem({
          requestId,
          id: deviceId(key),
          admissionId: null,
          clearRevision: null,
          value: parsed,
        })
        .then((result) => result.record),
    );
  };

  removeItem = (key: string): void => {
    if (this.resetting) return;
    if (this.localKeys.has(key)) {
      removeFromLocalStorage(key);
      return;
    }
    // The Local Storage copy goes now, whatever the main process answers: a
    // refused answer means the delete has not finished, never that it was
    // undone.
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
          admissionId: null,
          clearRevision: null,
          version: mark.version,
          markKey: mark.markKey,
          seenAt: mark.seenAt,
        })
        .then((result) => result.record),
    );
  };

  setClearTime = (time: PreferenceClearTime): void => {
    if (this.resetting) return;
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
          admissionId: null,
          clearRevision: null,
          version: time.version,
          scopeKey: time.scopeKey,
          clearedAt: time.clearedAt,
        })
        .then((result) => result.record),
    );
  };

  saveConfirmed = (key: string, value: string): Promise<boolean> => {
    if (this.resetting) return Promise.resolve(false);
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
        admissionId: null,
        clearRevision: null,
        value: parsed,
        baseRevision: copy.revision,
      })
      .then(
        (result) => {
          this.settle(key, copy, requestId, result.record);
          // A save a later record superseded (another window's write, or a
          // reset) is not what the record holds: answer as not saved.
          const latest = Math.max(copy.revision, copy.held?.revision ?? 0);
          return result.saved && result.record.revision >= latest;
        },
        (error: unknown) => {
          console.warn("[preferences] a confirmed save failed", {
            key: storeLabel(key),
            error,
          });
          this.settle(key, copy, requestId, null);
          return false;
        },
      );
  };

  servesFromLocalStorage = (key: string): boolean => this.localKeys.has(key);

  receive(change: PreferenceChange): void {
    switch (change.kind) {
      case "retired":
        // A key this window serves from Local Storage keeps its copy there.
        for (const key of change.keys) {
          if (DEVICE_KEYS.has(key) && !this.localKeys.has(key)) {
            removeFromLocalStorage(key);
          }
        }
        return;
      case "cleared":
        this.receiveCleared(change.revision);
        return;
      case "record":
        if (change.id.accountId !== null) {
          this.receiveAccount(change, change.id.accountId);
        } else {
          this.receiveRecord(change.id, change.record);
        }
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
   * clear and stays; a repeated clear changes nothing. The bound account's
   * copies are cleared the same way, and a load answered before the clear
   * installs as cleared; their Local Storage buckets are not touched, since
   * the clear retired every account's buckets and no later scan imports
   * them.
   */
  private receiveCleared(revision: number): void {
    if (revision <= this.snapshotRevision) return;
    this.clearedRevision = Math.max(this.clearedRevision, revision);
    const advanced: string[] = [];
    for (const key of DEVICE_PREFERENCE_KEYS) {
      // The clear retired every key: one this window served from Local
      // Storage is emptied there, edits made before this notice included, and
      // is the main process's from now on, so later edits outlive the sweep.
      if (this.localKeys.delete(key)) removeFromLocalStorage(key);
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
    const account = this.account;
    let accountAdvanced = false;
    if (account !== null) {
      account.revision = Math.max(account.revision, revision);
      account.clearRevision = Math.max(account.clearRevision, revision);
      for (const key of ACCOUNT_PREFERENCE_KEYS) {
        const name = accountNameOf(key, account.accountId).name;
        if (clearCopy(this.copyOf(name), revision)) accountAdvanced = true;
      }
    }
    this.heardReset(advanced);
    if (accountAdvanced) {
      for (const listener of [...accountClearListeners]) listener();
    }
  }

  private receiveRecord(
    id: PreferenceRecordId,
    record: PreferenceRecord,
  ): void {
    if (record.revision <= this.snapshotRevision) return;
    const key = id.key;
    if (id.accountId !== null || !DEVICE_KEYS.has(key)) return;
    // Served from Local Storage for this window's life: a failed scan froze
    // the import, so the main process takes no such key over this launch.
    if (this.localKeys.has(key)) return;
    const copy = this.copyOf(key);
    if (copy.inFlight.size > 0) {
      hold(copy, record);
      return;
    }
    this.applyIfNewer(key, copy, record);
  }

  /** Every store of `keys` resets; nothing it writes meanwhile is kept. */
  private heardReset(keys: readonly string[]): void {
    const outer = this.resetting;
    this.resetting = true;
    try {
      for (const key of keys) notify(key, "reset");
    } finally {
      this.resetting = outer;
    }
  }

  hearAdmission(admission: PreferenceAdmission): void {
    if (
      this.admission !== null &&
      admission.admissionId <= this.admission.admissionId
    ) {
      return;
    }
    this.admission = admission;
    const bound = this.account;
    if (bound !== null && admission.accountId === bound.accountId) {
      bound.admittedUnder = admission.admissionId;
    }
    // A load asked under an older admission is never installed, whether or
    // not this window's identity has moved yet.
    if (
      this.loading !== null &&
      this.loading.admissionId < admission.admissionId
    ) {
      this.loading = null;
    }
    const account = this.account;
    if (account !== null) this.startAfresh(account, admission);
    this.loadAccountIfDue();
  }

  /**
   * A newer admission ends the copy installed under an older one, a
   * same-account re-entry included: the stores keep what they show, in
   * memory, until the new records install, and the old copy never writes
   * again.
   */
  private startAfresh(
    account: BoundAccount,
    admission: PreferenceAdmission,
  ): void {
    if (account.installedUnder === null) return;
    if (account.installedUnder === admission.admissionId) return;
    account.installedUnder = null;
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      const name = accountNameOf(key, account.accountId).name;
      const copy = this.copies.get(name);
      this.copies.set(
        name,
        newCopy(copy?.value ?? null, copy?.revision ?? account.revision),
      );
    }
  }

  bindAccount(target: AccountPreferenceTarget | null): void {
    const accountId = target?.accountId ?? null;
    this.target = target;
    if (this.loading !== null && this.loading.accountId !== accountId) {
      this.loading = null;
    }
    if ((this.account?.accountId ?? null) !== accountId) {
      this.dropAccount();
      if (target !== null) this.startAccount(target);
      notifyAccountListeners();
    }
    this.loadAccountIfDue();
  }

  boundTarget(): AccountPreferenceTarget | null {
    return this.target;
  }

  installedAccount(): string | null {
    const account = this.account;
    return account === null || account.installedUnder === null
      ? null
      : account.accountId;
  }

  getAccountItem(name: AccountName): string | null {
    if (name.bucket === ANONYMOUS_BUCKET) {
      return window.localStorage.getItem(name.name);
    }
    if (this.account?.accountId !== name.bucket) return null;
    return this.copies.get(name.name)?.value ?? null;
  }

  setAccountItem(name: AccountName, value: string): void {
    if (name.bucket === ANONYMOUS_BUCKET) {
      window.localStorage.setItem(name.name, value);
      return;
    }
    const account = this.account;
    if (account === null || account.accountId !== name.bucket) return;
    const parsed = parseRecordValue(value);
    if (parsed === null) {
      throw new Error(`preference record is not a JSON object: ${name.key}`);
    }
    const copy = this.copyOf(name.name);
    copy.value = value;
    const admissionId = account.installedUnder;
    if (admissionId === null) return;
    const clearRevision = account.clearRevision;
    this.send(name.name, copy, (requestId) =>
      this.bridge
        .setItem({
          requestId,
          id: accountIdOf(name),
          admissionId,
          clearRevision,
          value: parsed,
        })
        .then((result) => result.record),
    );
  }

  removeAccountItem(name: AccountName): void {
    // Gone from Local Storage before anything is sent, whatever main answers.
    removeFromLocalStorage(name.name);
    if (name.bucket === ANONYMOUS_BUCKET) return;
    const account = this.account;
    let copy: PreferenceCopy;
    if (account !== null && account.accountId === name.bucket) {
      copy = this.copyOf(name.name);
      copy.value = null;
    } else {
      // A bucket this window has let go of (a sign-out) is still deleted.
      copy = newCopy(null, 0);
    }
    this.send(name.name, copy, (requestId) =>
      this.bridge
        .removeItem({ requestId, id: accountIdOf(name) })
        .then((result) => result.record),
    );
  }

  setAccountPins(name: AccountName, pins: AccountPreferencePins): void {
    if (name.bucket === ANONYMOUS_BUCKET) {
      localStorageAccountBackend.setPins(name, pins);
      return;
    }
    const account = this.account;
    if (account === null || account.accountId !== name.bucket) return;
    const copy = this.copyOf(name.name);
    const next = withPins(parseCopy(copy), pins);
    if (next === null) return;
    copy.value = serialize(next);
    const admissionId = account.installedUnder;
    if (admissionId === null) return;
    const clearRevision = account.clearRevision;
    this.send(name.name, copy, (requestId) =>
      this.bridge
        .setPins({
          requestId,
          id: accountIdOf(name),
          admissionId,
          clearRevision,
          version: pins.version,
          changes: pins.changes,
        })
        .then((result) => result.record),
    );
  }

  /** Bind `target` with nothing installed: its stores run in memory. */
  private startAccount(target: AccountPreferenceTarget): void {
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      adoptEmailBucket(key, target.accountId, target.legacyEmail);
    }
    const admission = this.admission;
    this.account = {
      accountId: target.accountId,
      installedUnder: null,
      revision: this.clearedRevision,
      clearRevision: this.clearedRevision,
      admittedUnder:
        admission !== null &&
        admission.accountId === target.accountId &&
        admission.admissionId > this.departedAdmission
          ? admission.admissionId
          : null,
    };
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      this.copies.set(
        accountNameOf(key, target.accountId).name,
        newCopy(null, this.clearedRevision),
      );
    }
  }

  /** Ask for the bound account's records once the main process admits it, unless they are installed under this admission. */
  private loadAccountIfDue(): void {
    const target = this.target;
    const admission = this.admission;
    const account = this.account;
    if (target === null || admission === null || account === null) return;
    if (admission.accountId !== target.accountId) return;
    if (admission.admissionId <= this.departedAdmission) return;
    if (account.installedUnder === admission.admissionId) return;
    if (this.loading?.admissionId === admission.admissionId) return;
    const load: AccountLoad = {
      admissionId: admission.admissionId,
      accountId: target.accountId,
      early: [],
    };
    this.loading = load;
    this.bridge
      .loadAccount({
        requestId: newRequestId(),
        admissionId: load.admissionId,
        accountId: load.accountId,
        importReport: scanAccount(load.accountId),
      })
      .then(
        (result) => {
          // A later bind or admission has taken over: its own load decides.
          if (this.loading !== load) return;
          this.loading = null;
          if (result.kind === "stale") {
            // Refused: the edits stay in memory.
            this.hearAdmission(result.admission);
            return;
          }
          this.installAccount(load, result);
        },
        (error: unknown) => {
          if (this.loading === load) this.loading = null;
          console.error("[preferences] could not load the account's records", {
            error,
          });
        },
      );
  }

  /**
   * Install the admission's records, however late: every key takes the saved
   * record, replacing what the stores held in memory meanwhile.
   */
  private installAccount(
    load: AccountLoad,
    result: Extract<PreferenceAccountLoadResult, { kind: "loaded" }>,
  ): void {
    const account = this.account;
    if (account === null || account.accountId !== load.accountId) return;
    // A clear the records already reflect is no later reset of them.
    const clearRevision = Math.max(result.clearRevision, this.clearedRevision);
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      const name = accountNameOf(key, load.accountId).name;
      const record = Object.hasOwn(result.records, key)
        ? result.records[key]
        : undefined;
      if (record === undefined || result.revision < this.clearedRevision) {
        this.copies.set(name, newCopy(null, clearRevision));
      } else {
        this.copies.set(
          name,
          newCopy(serialize(record.value), record.revision),
        );
      }
    }
    account.installedUnder = result.admissionId;
    account.revision = Math.max(result.revision, this.clearedRevision);
    account.clearRevision = clearRevision;
    for (const key of result.retiredKeys) {
      if (ACCOUNT_KEYS.has(key)) {
        removeFromLocalStorage(accountNameOf(key, load.accountId).name);
      }
    }
    for (const change of load.early) this.receive(change);
    notifyAccountListeners();
  }

  private dropAccount(): void {
    const account = this.account;
    if (account === null) return;
    this.departedAdmission = Math.max(
      this.departedAdmission,
      account.admittedUnder ?? 0,
    );
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      this.copies.delete(accountNameOf(key, account.accountId).name);
    }
    this.account = null;
  }

  private receiveAccount(
    change: Extract<PreferenceChange, { kind: "record" }>,
    accountId: string,
  ): void {
    const key = change.id.key;
    if (!ACCOUNT_KEYS.has(key)) return;
    if (this.loading !== null && this.loading.accountId === accountId) {
      this.loading.early.push(change);
      return;
    }
    const account = this.account;
    if (account === null || account.accountId !== accountId) return;
    if (account.installedUnder === null) return;
    if (change.record.revision <= account.revision) return;
    const name = accountNameOf(key, accountId).name;
    const copy = this.copyOf(name);
    if (copy.inFlight.size > 0) {
      hold(copy, change.record);
      return;
    }
    this.applyIfNewer(name, copy, change.record);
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
        this.settle(key, copy, requestId, record);
      },
      (error: unknown) => {
        console.warn("[preferences] a write failed", {
          key: storeLabel(key),
          error,
        });
        this.settle(key, copy, requestId, null);
      },
    );
  }

  // Settles the copy the write was made on: an account's copy dropped since
  // (a switch, a sign-out) takes the answer without anything being shown.
  private settle(
    key: string,
    copy: PreferenceCopy,
    requestId: string,
    record: PreferenceRecord | null,
  ): void {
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
    // A copy dropped since (an account switch or sign-out) shows nothing.
    if (this.copies.get(key) !== copy) return;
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

/** Clear `copy` at `revision`; whether its revision advanced. */
function clearCopy(copy: PreferenceCopy, revision: number): boolean {
  if (copy.held !== null && copy.held.revision <= revision) copy.held = null;
  if (revision <= copy.revision) return false;
  copy.revision = revision;
  copy.value = null;
  return true;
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
  let memory: MemoryAccountPreferences | null = null;
  bridge.onChange((change) => {
    if (preferences !== null) {
      preferences.receive(change);
    } else if (memory === null) {
      early.push(change);
    } else if (change.kind === "cleared") {
      memory.receiveCleared(change.revision);
    }
  });
  let snapshot: PreferenceSnapshot;
  try {
    snapshot = await bridge.open({ requestId: newRequestId(), importReport });
  } catch (error) {
    // Account records live only in the main process on the desktop: without
    // it they run in memory for this window, never from Local Storage, and
    // a clear still reaches them.
    const opened = memoryAccountPreferences(bridge);
    memory = opened;
    memoryAccountClear = opened.receiveCleared;
    accountBackend = opened.backend;
    for (const change of early) {
      if (change.kind === "cleared") opened.receiveCleared(change.revision);
    }
    early.length = 0;
    console.error(
      "[preferences] could not open the desktop preferences; device preferences use Local Storage, account preferences stay in memory",
      error,
    );
    return;
  }
  const opened = new DesktopPreferences(bridge, snapshot);
  for (const change of early) opened.receive(change);
  early.length = 0;
  preferences = opened;
  backend = opened;
  accountBackend = desktopAccountBackend(opened);
  for (const key of snapshot.retiredKeys) {
    if (DEVICE_KEYS.has(key)) removeFromLocalStorage(key);
  }
  // Asked after subscribing, so no admission falls between the two; an older
  // answer than an event already heard is ignored.
  bridge.onAdmission((admission) => {
    opened.hearAdmission(admission);
  });
  bridge.admission().then(
    (admission) => {
      opened.hearAdmission(admission);
    },
    (error: unknown) => {
      console.error("[preferences] could not read the account admission", {
        error,
      });
    },
  );
}

function desktopAccountBackend(
  preferences: DesktopPreferences,
): AccountPreferenceBackend {
  return {
    getItem: (name) => preferences.getAccountItem(name),
    setItem: (name, value) => {
      preferences.setAccountItem(name, value);
    },
    removeItem: (name) => {
      preferences.removeAccountItem(name);
    },
    setPins: (name, pins) => {
      preferences.setAccountPins(name, pins);
    },
    bind: (target) => {
      preferences.bindAccount(target);
    },
    boundTarget: () => preferences.boundTarget(),
    installedAccount: () => preferences.installedAccount(),
    servedByMainProcess: true,
  };
}

/** The desktop account backend when the device open failed, and how it hears a clear. */
interface MemoryAccountPreferences {
  readonly backend: AccountPreferenceBackend;
  /** A clear's revision, from its own answer or its broadcast; each applies once. */
  readonly receiveCleared: (revision: number) => void;
}

/**
 * The bound account's stores run in memory and never install. A delete still
 * removes the Local Storage copy and is sent to the main process, and a clear
 * still empties the memory and resets the stores.
 */
function memoryAccountPreferences(
  bridge: DesktopPreferenceBridge,
): MemoryAccountPreferences {
  let target: AccountPreferenceTarget | null = null;
  let clearedRevision = 0;
  const values = new Map<string, string>();
  const ownsName = (name: AccountName): boolean =>
    target !== null && name.bucket === target.accountId;
  const backend: AccountPreferenceBackend = {
    getItem: (name) => {
      if (name.bucket === ANONYMOUS_BUCKET) {
        return window.localStorage.getItem(name.name);
      }
      return ownsName(name) ? (values.get(name.name) ?? null) : null;
    },
    setItem: (name, value) => {
      if (name.bucket === ANONYMOUS_BUCKET) {
        window.localStorage.setItem(name.name, value);
      } else if (ownsName(name)) {
        values.set(name.name, value);
      }
    },
    removeItem: (name) => {
      removeFromLocalStorage(name.name);
      if (name.bucket === ANONYMOUS_BUCKET) return;
      values.delete(name.name);
      bridge
        .removeItem({ requestId: newRequestId(), id: accountIdOf(name) })
        .catch((error: unknown) => {
          console.warn("[preferences] a write failed", {
            key: name.key,
            error,
          });
        });
    },
    setPins: (name, pins) => {
      if (name.bucket === ANONYMOUS_BUCKET) {
        localStorageAccountBackend.setPins(name, pins);
        return;
      }
      if (!ownsName(name)) return;
      const raw = values.get(name.name);
      const current =
        raw === undefined ? null : (parsePreferenceJson(raw) ?? null);
      const next = withPins(current, pins);
      if (next !== null) values.set(name.name, JSON.stringify(next));
    },
    bind: (next) => {
      const changed = (next?.accountId ?? null) !== (target?.accountId ?? null);
      target = next;
      if (!changed) return;
      values.clear();
      if (next !== null) {
        for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
          adoptEmailBucket(key, next.accountId, next.legacyEmail);
        }
      }
      notifyAccountListeners();
    },
    boundTarget: () => target,
    installedAccount: () => null,
    servedByMainProcess: true,
  };
  return {
    backend,
    receiveCleared: (revision) => {
      // The clearing window hears its clear twice: an edit between the two
      // is newer than the clear and stays.
      if (revision <= clearedRevision) return;
      clearedRevision = revision;
      values.clear();
      if (target === null) return;
      for (const listener of [...accountClearListeners]) listener();
    },
  };
}

/** Move an account's old email-named bucket to its own in Local Storage, as before the move. */
function adoptEmailBucket(
  key: string,
  accountId: string,
  legacyEmail: string | null,
): void {
  const legacy = legacyBucketOf(key, accountId, legacyEmail);
  if (legacy === null) return;
  try {
    adoptLegacyPersistedKey(accountNameOf(key, accountId).name, legacy.name);
  } catch {
    // Unreachable storage: the store starts from its defaults, as before.
  }
}

/** A record's name as logs may carry it: a per-account name without its account. */
function storeLabel(name: string): string {
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    if (name.startsWith(`${key}:`)) return key;
  }
  return name;
}

function accountIdOf(name: AccountName): PreferenceRecordId {
  return { key: name.key, accountId: name.bucket };
}

/** The old email-named bucket of an account's store, or `null` when it has none. */
function legacyBucketOf(
  key: string,
  accountId: string,
  legacyEmail: string | null,
): AccountName | null {
  if (!EMAIL_BUCKETED_KEYS.has(key)) return null;
  if (legacyEmail === null || legacyEmail.length === 0) return null;
  if (legacyEmail === accountId) return null;
  return accountNameOf(key, legacyEmail);
}

/** The account's own buckets, as `scanLocalStorage` reads the device keys. */
function scanAccount(accountId: string): PreferenceImportReport {
  try {
    const values: Record<string, string> = {};
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      const raw = window.localStorage.getItem(
        accountNameOf(key, accountId).name,
      );
      if (raw !== null) values[key] = raw;
    }
    return { kind: "complete", values };
  } catch {
    return { kind: "failed" };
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
  // whose open failed has no device copy, only Local Storage, which the sweep
  // empties; its account memory is emptied here.
  if (backend instanceof DesktopPreferences) {
    backend.receive({ kind: "cleared", requestId, revision: result.revision });
  } else if (memoryAccountClear !== null) {
    memoryAccountClear(result.revision);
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

/**
 * The record with these pins set or deleted; `null` when nothing changed. The
 * main process applies the same rule.
 */
function withPins(
  record: PreferenceJson | null,
  pins: AccountPreferencePins,
): PreferenceJson | null {
  return updateStateMap(record, pins.version, "selections", (map) => {
    for (const change of pins.changes) {
      if (change.hostId === null) {
        delete map[change.surfaceKey];
      } else {
        map[change.surfaceKey] = change.hostId;
      }
    }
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
