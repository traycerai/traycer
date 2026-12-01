import {
  accountPreferenceOperationRoute,
  type AccountPreferenceOperation,
} from "@traycer-clients/shared/account-preference-operations";
import { applyAccountPreferenceOperation } from "./apply-account-preference-operation";
// Imports only leaves (the key list, key spelling and the legacy-bucket move):
// the desktop entry loads this module, opens the snapshot and installs it
// before any store module is evaluated.
import { scopeBucket } from "@/lib/persist/keys";
import {
  ACCOUNT_PREFERENCE_KEYS,
  DEVICE_PREFERENCE_KEYS,
  EMAIL_BUCKETED_ACCOUNT_KEYS,
} from "@/lib/persist/routed-preference-keys";

import { worktreeStagingGeneration } from "@/lib/worktree/worktree-staging-lifetime";
import {
  applyPreferenceEdit,
  isFieldRecord,
  preferenceFieldEdits,
  type PreferenceEdit,
  type StagingCutoffs,
} from "@traycer-clients/shared/preference-field-edits";

let routeBaseline: {
  readonly name: string;
  readonly before: string | undefined;
} | null = null;
let accountOperation: AccountPreferenceOperation | undefined;

export function withAccountPreferenceOperation(
  operation: AccountPreferenceOperation,
  write: () => void,
): void {
  const previous = accountOperation;
  accountOperation = operation;
  try {
    write();
  } finally {
    accountOperation = previous;
  }
}

export function withPreferenceBaseline<T>(
  name: string,
  before: string | undefined,
  write: () => T,
): T {
  const previous = routeBaseline;
  routeBaseline = { name, before };
  try {
    return write();
  } finally {
    routeBaseline = previous;
  }
}

function preferenceBaseline(name: string): PreferenceRecordValue | null {
  const before =
    routeBaseline?.name === name ? routeBaseline.before : undefined;
  return before === undefined ? null : parseRecordValue(before);
}

const compoundValues = new Set([
  "legacyGlobalLastRunSettings",
  "globalLastRunSettingsByHostId",
  "epicRunSettingsByEpicHost",
  "legacyEpicRunSettingsByEpicId",
  "filtersByKey",
  "legacyFolderIntentByPath",
  "legacyEpicIntentByEpicId",
  "folderIntentByPath",
  "epicIntentByEpicId",
]);

function projectedEdit(
  name: string,
  value: PreferenceRecordValue,
): PreferenceEdit | undefined {
  if (
    routeBaseline?.name !== name ||
    !isFieldRecord(value.state) ||
    typeof value.version !== "number"
  )
    return undefined;
  if (
    accountOperation !== undefined &&
    name.startsWith(
      `traycer-gui-app:${accountPreferenceOperationRoute(accountOperation)}:`,
    )
  )
    return { version: value.version, fields: [], operation: accountOperation };
  const before = preferenceBaseline(name) ?? {};
  return {
    version: value.version,
    fields: preferenceFieldEdits(before, value.state, (path) => {
      const field = path.at(-1);
      if (field === "legacyGlobalLastRunSettings") return false;
      return !path.slice(0, -1).some((segment) => compoundValues.has(segment));
    }),
  };
}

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

/** An account's old email-named buckets, read beside its own and left in place. */
interface PreferenceEmailImport {
  readonly email: string;
  readonly values: Readonly<Record<string, string>>;
}

export interface PreferenceSnapshot {
  readonly requestId: string;
  readonly revision: number;
  readonly clearRevision?: number;
  readonly ledgerHeld?: boolean;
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
    }
  | {
      readonly kind: "ledger-ready";
    };

interface PreferenceWriteResult {
  readonly requestId: string;
  readonly outcome?: "applied" | "unchanged" | "refused" | "held";
  readonly record: PreferenceRecord;
}

/**
 * The account the main process's session holds and the id of its admission.
 * The id advances on an account change, retirement, or clear.
 */
export interface PreferenceAdmission {
  readonly admissionId: number;
  readonly accountId: string | null;
  readonly writeAdmissionId?: number;
  readonly clearRevision?: number;
  readonly retirementReceipt?: string | null;
  readonly stagingCutoffs?: StagingCutoffs | null;
}

type PreferenceAccountLoadResult =
  | {
      readonly kind: "loaded";
      readonly requestId: string;
      readonly admissionId: number;
      readonly accountId: string;
      readonly revision: number;
      readonly records: Readonly<Record<string, PreferenceRecord>>;
      readonly retiredKeys: readonly string[];
      readonly retiredEmailKeys: readonly string[];
      readonly held?: boolean;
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
    readonly value: PreferenceRecordValue;
    readonly edit?: PreferenceEdit;
    readonly clearRevision?: number;
  }): Promise<PreferenceWriteResult>;
  removeItem(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    /** The clear this delete follows; one from before a later clear deletes nothing. */
    readonly clearRevision: number;
  }): Promise<PreferenceWriteResult & { readonly removeLocalStorage: true }>;
  saveConfirmed(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    readonly value: PreferenceRecordValue;
    readonly baseRevision: number;
  }): Promise<
    PreferenceWriteResult & {
      readonly saved: boolean;
      readonly revisionConflict?: true;
    }
  >;
  setClearTime(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    readonly version: number;
    readonly scopeKey: string;
    readonly clearedAt: number;
    readonly clearRevision: number;
  }): Promise<PreferenceWriteResult>;
  markSeen(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    readonly version: number;
    readonly markKey: string;
    readonly seenAt: number;
    readonly clearRevision: number;
  }): Promise<PreferenceWriteResult>;
  setPins(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    readonly version: number;
    readonly changes: readonly PreferencePinChange[];
    readonly clearRevision: number;
  }): Promise<PreferenceWriteResult>;
  admission(): Promise<PreferenceAdmission>;
  loadAccount(request: {
    readonly requestId: string;
    readonly admissionId: number;
    readonly accountId: string;
    readonly importReport: PreferenceImportReport;
    readonly emailImport: PreferenceEmailImport | null;
  }): Promise<PreferenceAccountLoadResult>;
  clear(request: { readonly requestId: string }): Promise<{
    readonly requestId: string;
    readonly revision: number;
    /** The admission current once the clear was accepted. */
    readonly admission: PreferenceAdmission;
  }>;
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
  /**
   * `writeClearRevision()` when the action that minted the time began. A time
   * from before a later clear is dropped.
   */
  readonly clearRevision: number;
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
   * The clear this window's writes follow. An action that writes when it
   * finishes captures it when it starts, so a clear in between drops the write.
   */
  writeClearRevision(): number;
  /**
   * Save a whole record only if nothing changed it since this window's copy
   * was read, and answer whether it is saved. The copy is unchanged until the
   * answer, which updates it either way.
   */
  saveConfirmed(key: string, value: string): Promise<boolean>;
  /** Distinguish a newer record from a refusal when replaying an edit. */
  saveConfirmedWithConflict(
    key: string,
    value: string,
  ): Promise<ConfirmedSaveStatus>;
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
type ConfirmedSaveStatus = "saved" | "conflict" | "refused";

interface PreferenceBackend {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
  readonly markSeen: (mark: PreferenceSeenMark) => void;
  readonly setClearTime: (time: PreferenceClearTime) => void;
  readonly writeClearRevision: () => number;
  readonly saveConfirmed: (
    key: string,
    value: string,
  ) => Promise<ConfirmedSaveStatus>;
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
  // Local Storage is cleared in place, with no revision to follow.
  writeClearRevision: () => 0,
  saveConfirmed: (key, value) => {
    try {
      window.localStorage.setItem(key, value);
      return Promise.resolve("saved");
    } catch {
      return Promise.resolve("refused");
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
let desktopPreferences: DesktopPreferences | null = null;
let observedDesktopAdmission: PreferenceAdmission | null = null;
const desktopAccountClearListeners = new Set<() => void>();
const receiptFenceListeners = new Set<(accountId: string) => void>();

export function onDesktopReceiptFence(
  listener: (accountId: string) => void,
): () => void {
  receiptFenceListeners.add(listener);
  return () => {
    receiptFenceListeners.delete(listener);
  };
}

export function onDesktopAccountClear(listener: () => void): () => void {
  desktopAccountClearListeners.add(listener);
  return () => {
    desktopAccountClearListeners.delete(listener);
  };
}

function observeDesktopAdmission(admission: PreferenceAdmission): void {
  const previous = observedDesktopAdmission;
  if (previous !== null && previous.admissionId >= admission.admissionId)
    return;
  observedDesktopAdmission = admission;
  if (
    previous !== null &&
    admission.accountId !== null &&
    previous.accountId === admission.accountId &&
    typeof admission.retirementReceipt === "string" &&
    previous.retirementReceipt !== admission.retirementReceipt
  ) {
    for (const listener of receiptFenceListeners) listener(admission.accountId);
  }
  if (
    previous !== null &&
    (admission.clearRevision ?? 0) > (previous.clearRevision ?? 0)
  ) {
    for (const listener of desktopAccountClearListeners) listener();
  }
}

export function desktopWriteAdmission(): PreferenceAdmission | null {
  return observedDesktopAdmission;
}

export function readDesktopWriteAdmission(): Promise<PreferenceAdmission | null> {
  return desktopBridge?.admission() ?? Promise.resolve(null);
}
/** The account backend of a window whose open failed; `null` otherwise. */
let memoryAccount: MemoryAccountPreferences | null = null;
const listeners = new Map<string, Set<(notice: PreferenceNotice) => void>>();
const ledgerReadyListeners = new Set<() => void>();
let storageEventsHeard = false;

export function preferenceLedgerHeld(): boolean {
  return desktopPreferences?.ledgerHeld() ?? false;
}

export function onPreferenceLedgerReady(listener: () => void): () => void {
  ledgerReadyListeners.add(listener);
  return () => {
    ledgerReadyListeners.delete(listener);
  };
}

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
  writeClearRevision: () => backend.writeClearRevision(),
  saveConfirmed: (key, value) => {
    requireRouted(key);
    return backend
      .saveConfirmed(key, value)
      .then((status) => status === "saved");
  },
  saveConfirmedWithConflict: (key, value) => {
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
 * live. Until the records of the admission the main process and this window
 * agree on install, the window's account's stores run in memory: an edit
 * shows at once and is sent nowhere, and the install, however late, replaces
 * it with the saved record. If the device open failed, they run in memory
 * for the window's life. A name for any other account reads nothing and its
 * writes are dropped, so a store never shows or writes another account's
 * picks. `removeItem` always reaches the main process and removes any Local
 * Storage copy. Only the signed-out anonymous bucket is Local Storage. On the
 * web and the phone every name is Local Storage.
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
  readonly writeScope: (kind: AccountWriteKind) => object;
  readonly folderSeedClearRevision: () => number;
  readonly placementReadyFor: (accountId: string | null) => boolean;
  readonly placementUnavailable?: (accountId: string) => void;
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
let localWriteScope = {};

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
    if (changed) {
      localWriteScope = {};
      notifyAccountListeners();
    }
  },
  boundTarget: () => localBoundTarget,
  writeScope: () => localWriteScope,
  folderSeedClearRevision: () => 0,
  installedAccount: () => localBoundTarget?.accountId ?? null,
  placementReadyFor: () => true,
  servedByMainProcess: false,
};

let accountBackend: AccountPreferenceBackend = localStorageAccountBackend;

type AccountWriteKind = "edit" | "folder-seed";

export interface AccountWriteLifetime {
  readonly kind: AccountWriteKind;
  readonly accountId: string | null;
  readonly scope: object;
  readonly clearRevision: number;
  readonly stagingGeneration: number;
}

/** Capture when work starts, before a request, effect, or queue can outlive admission. */
export function captureAccountWriteLifetime(): AccountWriteLifetime {
  return captureLifetime("edit");
}

/** A restored folder can start resolving while its account awaits admission. */
export function captureRestoredFolderSeedLifetime(): AccountWriteLifetime {
  return captureLifetime("folder-seed");
}

function captureLifetime(kind: AccountWriteKind): AccountWriteLifetime {
  const accountId = accountBackend.boundTarget()?.accountId ?? null;
  return {
    kind,
    accountId,
    scope: accountBackend.writeScope(kind),
    clearRevision: accountBackend.folderSeedClearRevision(),
    stagingGeneration: worktreeStagingGeneration(accountId),
  };
}

export function accountWriteLifetimeCurrent(
  lifetime: AccountWriteLifetime,
): boolean {
  const current = captureLifetime(lifetime.kind);
  return (
    lifetime.scope === current.scope &&
    lifetime.accountId === current.accountId &&
    lifetime.clearRevision === current.clearRevision &&
    lifetime.stagingGeneration === current.stagingGeneration
  );
}

/** Apply a synchronous store action only while the work's account still owns it. */
export function applyAccountWrite(
  lifetime: AccountWriteLifetime,
  write: () => void,
): boolean {
  if (!accountWriteLifetimeCurrent(lifetime)) return false;
  write();
  return true;
}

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

const accountResetListeners = new Set<() => void>();
const accountRecordListeners = new Set<(name: string) => void>();

export function subscribeAccountPreferenceRecord(
  listener: (name: string) => void,
): () => void {
  accountRecordListeners.add(listener);
  return () => {
    accountRecordListeners.delete(listener);
  };
}

function notifyAccountReset(): void {
  for (const listener of [...accountResetListeners]) listener();
}

/**
 * Hear the account stores' records go back to their defaults in memory: the
 * window's account and the main process's admission stopped agreeing, or now
 * agree on an admission not installed yet. The stores then go back to their
 * defaults, through `resetAccountPreferenceStores`. Answers the unsubscribe.
 */
export function subscribeAccountPreferencesReset(
  listener: () => void,
): () => void {
  accountResetListeners.add(listener);
  return () => {
    accountResetListeners.delete(listener);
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
 * different account's records are dropped at once, so nothing of the old
 * account is served while the new one's records are on their way.
 */
export function bindAccountPreferences(
  target: AccountPreferenceTarget | null,
): void {
  accountBackend.bind(target);
}

/** Drop this window's Local Storage copies of `target`. Does not ask main. */
export function forgetAccountPreferenceBuckets(
  target: AccountPreferenceTarget,
): void {
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    removeFromLocalStorage(accountNameOf(key, target.accountId).name);
  }
  removeLegacyAccountBuckets(target);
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

/** Whether main owns the saved account records, including during memory fallback. */
export function accountPreferencesServedByMainProcess(): boolean {
  return accountBackend.servedByMainProcess;
}

const accountPlacementListeners = new Set<() => void>();

export function subscribeAccountPlacement(listener: () => void): () => void {
  accountPlacementListeners.add(listener);
  return () => {
    accountPlacementListeners.delete(listener);
  };
}

function notifyAccountPlacement(): void {
  for (const listener of [...accountPlacementListeners]) listener();
}

/** Whether the account's saved placement has finished loading or is unavailable. */
export function accountPlacementReady(accountId: string | null): boolean {
  return accountBackend.placementReadyFor(accountId);
}

/** A terminal local restore result means this binding may use fallback placement. */
export function accountPlacementUnavailable(accountId: string): void {
  accountBackend.placementUnavailable?.(accountId);
}

const ACCOUNT_LOAD_RETRY_DELAYS_MS = [250, 500, 1_000];

/** The account load whose records are installed in this window. */
interface InstalledAccount {
  readonly admissionId: number;
  readonly accountId: string;
  /** The main process's revision when it answered: no older change applies. */
  readonly revision: number;
}

/**
 * Whose the account copies are: the window's account (`null` for none) and
 * the admission both sides agree on (`null` while they disagree). Edits made
 * meanwhile stay in memory for as long as this does not change.
 */
interface AccountCopiesOwner {
  readonly accountId: string | null;
  readonly admissionId: number | null;
  readonly writeAdmissionId: number | null;
  readonly writeScope: object;
  readonly awaitingFirstAdmission: boolean;
  readonly folderSeedScope: object;
}

/** Continue restored folder work only across this binding's first matching admission. */
function nextAccountCopiesOwner(
  previous: AccountCopiesOwner | null,
  accountId: string | null,
  admissionId: number | null,
  writeAdmissionId: number | null,
): AccountCopiesOwner {
  const sameAccount = previous !== null && previous.accountId === accountId;
  const sameWriteAdmission =
    sameAccount && previous.writeAdmissionId === writeAdmissionId;
  return {
    accountId,
    admissionId,
    writeAdmissionId,
    writeScope: sameWriteAdmission ? previous.writeScope : {},
    awaitingFirstAdmission:
      accountId !== null && admissionId === null && !sameAccount,
    folderSeedScope:
      sameAccount && (previous.awaitingFirstAdmission || sameWriteAdmission)
        ? previous.folderSeedScope
        : {},
  };
}

interface AccountLoad {
  readonly admissionId: number;
  readonly accountId: string;
  /** What the load reported: only a bucket still holding it is removed once decided. */
  readonly scan: AccountScan;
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
  private latestClearRevision: number;
  private readonly copies = new Map<string, PreferenceCopy>();
  /**
   * Keys the snapshot left in Local Storage (a scan failed this launch): read
   * and written there for the window's life, like on the web. Only a clear,
   * which empties both places, moves them to the main process.
   */
  private readonly localKeys = new Set<string>();
  /** A reset is being heard: writes made now are a store resetting itself. */
  private resetting = false;
  /** The newest admission the main process has told this window about. */
  private admission: PreferenceAdmission | null = null;
  private admissionReadUnavailable = false;
  private unavailablePlacementOwner: AccountCopiesOwner | null = null;
  /** The account the auth store holds in this window. */
  private target: AccountPreferenceTarget | null = null;
  private owner = nextAccountCopiesOwner(null, null, null, null);
  /** Always the owner's admission and account, or `null`. */
  private installed: InstalledAccount | null = null;
  private writerAdmission: PreferenceAdmission | null = null;
  /** Always under the owner's admission and account, or `null`. */
  private loading: AccountLoad | null = null;
  private accountRetryTimer: number | null = null;
  private accountLoadRetries = 0;
  private accountLoadDelayed = false;
  private pendingAccountEdits: Array<{
    readonly clearRevision: number;
    readonly run: () => void;
  }> = [];
  /** A failed read keeps edits until this write lifetime can install a record. */
  private replayPendingAccountEdits = false;
  private clearRevision = 0;
  private heldLedger: boolean;

  constructor(
    bridge: DesktopPreferenceBridge,
    snapshot: PreferenceSnapshot,
    private readonly startupScan: PreferenceImportReport,
  ) {
    this.bridge = bridge;
    this.snapshotRevision = snapshot.revision;
    this.latestClearRevision = snapshot.revision;
    this.clearRevision = snapshot.clearRevision ?? 0;
    this.heldLedger = snapshot.ledgerHeld ?? false;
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
    let edit = projectedEdit(key, parsed);
    if (edit?.fields.length === 0 && edit.operation === undefined) {
      if (
        this.heldLedger ||
        copy.value !== null ||
        !isFieldRecord(parsed.state)
      )
        return;
      edit = { ...edit, initialize: parsed.state };
    }
    copy.value =
      edit === undefined
        ? value
        : serialize(applyPreferenceEdit(asObject(parseCopy(copy)), edit));
    this.send(key, copy, (requestId) =>
      this.bridge
        .setItem({
          requestId,
          id: deviceId(key),
          admissionId: null,
          value: parsed,
          ...(edit === undefined ? {} : { edit }),
          clearRevision: this.clearRevision,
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
        .removeItem({
          requestId,
          id: deviceId(key),
          admissionId: null,
          clearRevision: this.writeClearRevision(),
        })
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
    if (next !== null) copy.value = serialize(next);
    this.send(mark.key, copy, (requestId) =>
      this.bridge
        .markSeen({
          requestId,
          id: deviceId(mark.key),
          admissionId: null,
          version: mark.version,
          markKey: mark.markKey,
          seenAt: mark.seenAt,
          clearRevision: this.writeClearRevision(),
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
    // The clear this time's action began before already removed what it
    // cleared, and the record it would join was written after.
    if (time.clearRevision < this.writeClearRevision()) return;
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
          version: time.version,
          scopeKey: time.scopeKey,
          clearedAt: time.clearedAt,
          clearRevision: time.clearRevision,
        })
        .then((result) => result.record),
    );
  };

  saveConfirmed = (
    key: string,
    value: string,
  ): Promise<ConfirmedSaveStatus> => {
    if (this.resetting) return Promise.resolve("refused");
    if (this.localKeys.has(key))
      return localStorageBackend.saveConfirmed(key, value);
    const parsed = parseRecordValue(value);
    if (parsed === null) return Promise.resolve("refused");
    const copy = this.copyOf(key);
    const clearRevision = this.clearRevision;
    const requestId = newRequestId();
    copy.inFlight.add(requestId);
    return this.bridge
      .saveConfirmed({
        requestId,
        id: deviceId(key),
        admissionId: null,
        value: parsed,
        baseRevision: copy.revision,
      })
      .then(
        (result) => {
          this.settle(key, copy, requestId, result.record);
          // A save a later record superseded (another window's write, or a
          // reset) is not what the record holds: answer as not saved.
          const latest = Math.max(copy.revision, copy.held?.revision ?? 0);
          if (result.saved && result.record.revision >= latest) return "saved";
          if (result.revisionConflict && clearRevision === this.clearRevision)
            return "conflict";
          return "refused";
        },
        (error: unknown) => {
          console.warn("[preferences] a confirmed save failed", {
            key: storeLabel(key),
            error,
          });
          this.settle(key, copy, requestId, null);
          return "refused";
        },
      );
  };

  servesFromLocalStorage = (key: string): boolean => this.localKeys.has(key);

  ledgerHeld(): boolean {
    return this.heldLedger;
  }

  private releaseLedger(): void {
    if (!this.heldLedger) return;
    this.heldLedger = false;
    for (const listener of ledgerReadyListeners) listener();
  }

  receive(change: PreferenceChange): void {
    switch (change.kind) {
      case "ledger-ready":
        this.releaseLedger();
        return;
      case "retired":
        // A key this window serves from Local Storage keeps its copy there.
        for (const key of change.keys) {
          if (
            this.startupScan.kind === "complete" &&
            DEVICE_KEYS.has(key) &&
            !this.localKeys.has(key)
          ) {
            removeIfUnchanged(key, this.startupScan.values, key);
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
   * clear and stays; a repeated clear changes nothing. The account copies
   * are not touched: the clear's admission, through `hearAdmission`, is what
   * ends the records the window holds, so a late notice cannot reset a load
   * the clear's admission already answered.
   */
  private receiveCleared(revision: number): void {
    if (revision <= this.latestClearRevision) return;
    this.latestClearRevision = revision;
    this.clearRevision = revision;
    this.pendingAccountEdits = this.pendingAccountEdits.filter(
      (edit) => edit.clearRevision >= revision,
    );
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
    this.heardReset(advanced);
    this.releaseLedger();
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

  /**
   * Hear the main process's admission; one no newer than the last heard
   * changes nothing, so the clearing window hearing its clear's admission
   * twice applies it once.
   */
  hearAdmission(admission: PreferenceAdmission): void {
    if (
      this.admission !== null &&
      admission.admissionId <= this.admission.admissionId
    ) {
      return;
    }
    this.admission = admission;
    this.reconcile();
  }

  admissionReadFailed(): void {
    this.admissionReadUnavailable = true;
    notifyAccountPlacement();
  }

  placementReadyFor(accountId: string | null): boolean {
    // The auth projection can render before the gate binds its account.
    return (
      accountId !== null &&
      this.target?.accountId === accountId &&
      (this.owner.admissionId !== null ||
        this.unavailablePlacementOwner === this.owner ||
        (this.admission === null && this.admissionReadUnavailable)) &&
      this.loading === null &&
      (this.accountRetryTimer === null || this.accountLoadDelayed)
    );
  }

  placementUnavailable(accountId: string): void {
    if (this.owner.accountId !== accountId || this.owner.admissionId !== null)
      return;
    this.unavailablePlacementOwner = this.owner;
    notifyAccountPlacement();
  }

  bindAccount(target: AccountPreferenceTarget | null): void {
    this.target = target;
    this.reconcile();
  }

  /**
   * The copies belong to the window's account under the admission both sides
   * agree on, or under none while they disagree. When that changes, whatever
   * the copies held goes at once, in this call: the stores go back to their
   * defaults, nothing is written, and a load asked for the old owner is never
   * installed, even one under the same admission (A to B to A asks again).
   * While both agree on an admission not installed, its records are asked
   * for.
   */
  private reconcile(): void {
    const accountId = this.target?.accountId ?? null;
    const admission = this.admission;
    const admissionId =
      accountId !== null &&
      admission !== null &&
      admission.accountId === accountId
        ? admission.admissionId
        : null;
    const owner = this.owner;
    if (owner.accountId !== accountId || owner.admissionId !== admissionId) {
      if (owner.accountId !== null) {
        for (const key of ACCOUNT_PREFERENCE_KEYS) {
          this.copies.delete(accountNameOf(key, owner.accountId).name);
        }
      }
      this.owner = nextAccountCopiesOwner(
        owner,
        accountId,
        admissionId,
        admissionId === null
          ? null
          : (admission?.writeAdmissionId ?? admissionId),
      );
      this.movePendingAccountEdits(owner);
      if (this.accountRetryTimer !== null) {
        window.clearTimeout(this.accountRetryTimer);
        this.accountRetryTimer = null;
      }
      this.accountLoadRetries = 0;
      this.accountLoadDelayed = false;
      this.installed = null;
      this.loading = null;
      notifyAccountReset();
      notifyAccountListeners();
    }
    this.loadIfDue();
    notifyAccountPlacement();
  }

  private movePendingAccountEdits(previous: AccountCopiesOwner): void {
    const owner = this.owner;
    if (previous.writeScope === owner.writeScope) return;
    const attaches =
      previous.accountId === owner.accountId &&
      previous.awaitingFirstAdmission &&
      owner.admissionId !== null;
    this.pendingAccountEdits = attaches
      ? this.pendingAccountEdits.filter(
          (edit) => edit.clearRevision === this.writeClearRevision(),
        )
      : [];
    this.replayPendingAccountEdits = attaches && this.admissionReadUnavailable;
  }

  private loadIfDue(): void {
    const target = this.target;
    const { accountId, admissionId } = this.owner;
    if (target === null || accountId === null || admissionId === null) return;
    if (
      this.installed !== null ||
      this.loading !== null ||
      this.accountRetryTimer !== null
    )
      return;
    // The old email-named buckets are reported as themselves and stay where
    // they are until the main process's decision is on disk, so a window that
    // stops first leaves a later one the same report.
    const scan = scanAccount(accountId, target.legacyEmail);
    const load: AccountLoad = { admissionId, accountId, scan, early: [] };
    this.loading = load;
    this.bridge
      .loadAccount({
        requestId: newRequestId(),
        admissionId,
        accountId,
        importReport: scan.importReport,
        emailImport: scan.emailImport,
      })
      .then(
        (result) => {
          // A change of owner since has dropped this load.
          if (this.loading !== load) return;
          this.loading = null;
          if (result.kind === "stale") {
            this.hearAdmission(result.admission);
            notifyAccountPlacement();
            return;
          }
          this.install(load, result);
          notifyAccountPlacement();
        },
        () => {
          if (this.loading !== load) return;
          this.loading = null;
          console.error("[preferences] could not load the account's records");
          const last = ACCOUNT_LOAD_RETRY_DELAYS_MS.length - 1;
          this.accountLoadDelayed = this.accountLoadRetries > last;
          const delay =
            ACCOUNT_LOAD_RETRY_DELAYS_MS[
              Math.min(this.accountLoadRetries, last)
            ] ?? 1_000;
          this.accountLoadRetries += 1;
          this.replayPendingAccountEdits = true;
          this.accountRetryTimer = window.setTimeout(() => {
            this.accountRetryTimer = null;
            this.loadIfDue();
          }, delay);
          notifyAccountPlacement();
        },
      );
  }

  /**
   * Install the owner's records, however late: every key takes the saved
   * record, replacing what the stores held in memory meanwhile.
   */
  private install(
    load: AccountLoad,
    result: Extract<PreferenceAccountLoadResult, { kind: "loaded" }>,
  ): void {
    this.writerAdmission = this.admission;
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      const record = Object.hasOwn(result.records, key)
        ? result.records[key]
        : undefined;
      this.copies.set(
        accountNameOf(key, load.accountId).name,
        record === undefined
          ? newCopy(null, result.revision)
          : newCopy(serialize(record.value), record.revision),
      );
    }
    this.installed = {
      admissionId: load.admissionId,
      accountId: load.accountId,
      revision: result.revision,
    };
    const { importReport, emailImport } = load.scan;
    if (importReport.kind === "complete") {
      for (const key of result.retiredKeys) {
        if (ACCOUNT_KEYS.has(key)) {
          removeIfUnchanged(
            accountNameOf(key, load.accountId).name,
            importReport.values,
            key,
          );
        }
      }
    }
    if (emailImport !== null) {
      for (const key of result.retiredEmailKeys) {
        if (EMAIL_BUCKETED_KEYS.has(key)) {
          removeIfUnchanged(
            accountNameOf(key, emailImport.email).name,
            emailImport.values,
            key,
          );
        }
      }
    }
    for (const change of load.early) this.receive(change);
    const replayPending =
      result.held === true || this.replayPendingAccountEdits;
    this.replayPendingAccountEdits = false;
    this.accountLoadRetries = 0;
    this.accountLoadDelayed = false;
    const pending = this.pendingAccountEdits.splice(0);
    if (replayPending) {
      for (const edit of pending) {
        if (edit.clearRevision === this.writeClearRevision()) edit.run();
      }
    }
    notifyAccountListeners();
  }

  writeScope(kind: AccountWriteKind): object {
    return kind === "folder-seed"
      ? this.owner.folderSeedScope
      : this.owner.writeScope;
  }

  folderSeedClearRevision(): number {
    // Main renews the admission before the clear notice reaches this window.
    return Math.max(
      this.latestClearRevision,
      this.admission?.clearRevision ?? 0,
    );
  }

  boundTarget(): AccountPreferenceTarget | null {
    return this.target;
  }

  installedAccount(): string | null {
    return this.installed?.accountId ?? null;
  }

  getAccountItem(name: AccountName): string | null {
    if (name.bucket === ANONYMOUS_BUCKET) return readAnonymousBucket(name);
    if (this.owner.accountId !== name.bucket) return null;
    return this.copies.get(name.name)?.value ?? null;
  }

  /** The admission an edit of `name` is written under, or `null` when it stays in memory. */
  private writableUnder(name: AccountName): number | null {
    const bound = this.writerAdmission;
    const current = this.admission;
    return bound !== null &&
      current !== null &&
      bound.accountId === name.bucket &&
      current.accountId === name.bucket &&
      (bound.writeAdmissionId ?? bound.admissionId) ===
        (current.writeAdmissionId ?? current.admissionId)
      ? bound.admissionId
      : null;
  }

  /** The latest clear this window knows of, from its notice or its admission. */
  writeClearRevision(): number {
    return Math.max(this.clearRevision, this.admission?.clearRevision ?? 0);
  }

  private holdAccountEdit(run: () => void): void {
    this.pendingAccountEdits.push({
      clearRevision: this.writeClearRevision(),
      run,
    });
  }

  setAccountItem(
    name: AccountName,
    value: string,
    queuedEdit: PreferenceEdit | undefined,
  ): void {
    if (name.bucket === ANONYMOUS_BUCKET) {
      window.localStorage.setItem(name.name, value);
      return;
    }
    if (this.owner.accountId !== name.bucket) return;
    const parsed = parseRecordValue(value);
    if (parsed === null) {
      throw new Error(`preference record is not a JSON object: ${name.key}`);
    }
    const edit = queuedEdit ?? projectedEdit(name.name, parsed);
    if (edit?.fields.length === 0 && edit.operation === undefined) return;
    const copy = this.copyOf(name.name);
    copy.value =
      edit === undefined
        ? value
        : serialize(
            applyAccountPreferenceOperation(asObject(parseCopy(copy)), edit),
          );
    const admissionId = this.writableUnder(name);
    if (admissionId === null) {
      this.holdAccountEdit(() => this.setAccountItem(name, value, edit));
      return;
    }
    this.send(name.name, copy, (requestId) =>
      this.bridge
        .setItem({
          requestId,
          id: accountIdOf(name),
          admissionId,
          value: parsed,
          ...(edit === undefined ? {} : { edit }),
          clearRevision: this.writeClearRevision(),
        })
        .then((result) =>
          edit?.operation?.kind.startsWith("pin-") === true &&
          result.outcome === "held"
            ? null
            : result.record,
        ),
    );
  }

  removeAccountItem(name: AccountName): void {
    // Gone from Local Storage before anything is sent, whatever main answers.
    removeFromLocalStorage(name.name);
    // Another account's file is only ever deleted by its retirement, which
    // the main process owns: an outside switch keeps the old account's picks.
    if (
      name.bucket === ANONYMOUS_BUCKET ||
      this.owner.accountId !== name.bucket
    )
      return;
    const admissionId = this.writableUnder(name);
    if (admissionId === null) {
      this.holdAccountEdit(() => this.removeAccountItem(name));
      return;
    }
    const copy = this.copyOf(name.name);
    copy.value = null;
    this.send(name.name, copy, (requestId) =>
      this.bridge
        .removeItem({
          requestId,
          id: accountIdOf(name),
          admissionId,
          clearRevision: this.writeClearRevision(),
        })
        .then((result) => result.record),
    );
  }

  setAccountPins(name: AccountName, pins: AccountPreferencePins): void {
    if (name.bucket === ANONYMOUS_BUCKET) {
      localStorageAccountBackend.setPins(name, pins);
      return;
    }
    if (this.owner.accountId !== name.bucket) return;
    const copy = this.copyOf(name.name);
    const next = withPins(parseCopy(copy), pins);
    if (next !== null) copy.value = serialize(next);
    const admissionId = this.writableUnder(name);
    if (admissionId === null) {
      this.holdAccountEdit(() => this.setAccountPins(name, pins));
      return;
    }
    this.send(name.name, copy, (requestId) =>
      this.bridge
        .setPins({
          requestId,
          id: accountIdOf(name),
          admissionId,
          version: pins.version,
          changes: pins.changes,
          clearRevision: this.writeClearRevision(),
        })
        .then((result) => result.record),
    );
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
    const installed = this.installed;
    if (installed === null || installed.accountId !== accountId) return;
    if (change.record.revision <= installed.revision) return;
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
    call: (requestId: string) => Promise<PreferenceRecord | null>,
  ): void {
    const requestId = newRequestId();
    copy.inFlight.add(requestId);
    call(requestId).then(
      (record) => {
        this.settle(key, copy, requestId, record);
      },
      (error: unknown) => {
        // Account IPC errors can include the record's full identity.
        console.warn(
          "[preferences] a write failed",
          DEVICE_KEYS.has(key) ? { key, error } : { key: storeLabel(key) },
        );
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
    if (held === null) return;
    // An adjudicated pin edit can leave the durable revision unchanged.
    if (
      record !== null &&
      held.revision === copy.revision &&
      storeLabel(key) === "traycer-gui-app:surface-host-selection"
    ) {
      this.apply(key, copy, held);
    } else {
      this.applyIfNewer(key, copy, held);
    }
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
    if (!DEVICE_KEYS.has(key)) {
      for (const listener of [...accountRecordListeners]) listener(key);
    } else if (value === null) {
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

/**
 * The signed-out bucket, read from Local Storage on the desktop: unreachable
 * storage reads as no record, so moving the stores there at a sign-out
 * cannot throw into the auth update.
 */
function readAnonymousBucket(name: AccountName): string | null {
  try {
    return window.localStorage.getItem(name.name);
  } catch {
    return null;
  }
}

/**
 * Remove `name` only while it holds the value scanned for `key`: a bucket
 * written since was never decided.
 */
function removeIfUnchanged(
  name: string,
  scanned: Readonly<Record<string, string>>,
  key: string,
): void {
  if (!Object.hasOwn(scanned, key)) return;
  try {
    if (window.localStorage.getItem(name) === scanned[key]) {
      window.localStorage.removeItem(name);
    }
  } catch {
    // Unreachable storage: a later load reports the bucket again.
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
  desktopPreferences = null;
  observedDesktopAdmission = null;
  const importReport = scanLocalStorage();
  // Changes heard before the snapshot is installed are replayed into it; the
  // snapshot's revision drops the ones it already holds.
  const early: PreferenceChange[] = [];
  let receiveChange = (change: PreferenceChange): void => {
    early.push(change);
  };
  bridge.onChange((change) => receiveChange(change));
  let snapshot: PreferenceSnapshot;
  try {
    snapshot = await bridge.open({ requestId: newRequestId(), importReport });
  } catch (error) {
    // Account records live only in the main process on the desktop: without
    // it they run in memory for this window, never from Local Storage, and
    // follow its admissions like any window.
    const opened = memoryAccountPreferences();
    receiveChange = (change) => {
      if (change.kind === "cleared") opened.hearClear(change.revision);
    };
    for (const change of early) receiveChange(change);
    early.length = 0;
    memoryAccount = opened;
    accountBackend = opened.backend;
    hearAdmissions(bridge, opened);
    console.error(
      "[preferences] could not open the desktop preferences; device preferences use Local Storage, account preferences stay in memory",
      error,
    );
    return;
  }
  const opened = new DesktopPreferences(bridge, snapshot, importReport);
  desktopPreferences = opened;
  receiveChange = (change) => opened.receive(change);
  for (const change of early) receiveChange(change);
  early.length = 0;
  backend = opened;
  accountBackend = desktopAccountBackend(opened);
  opened.receive({ kind: "retired", keys: snapshot.retiredKeys });
  hearAdmissions(bridge, opened);
}

/**
 * Feed `listener` every admission the main process publishes, and the current
 * one. Asked after subscribing, so no admission falls between the two; the
 * listener ignores one no newer than an admission it has heard.
 */
function hearAdmissions(
  bridge: DesktopPreferenceBridge,
  listener: {
    readonly hearAdmission: (admission: PreferenceAdmission) => void;
    readonly admissionReadFailed?: () => void;
  },
): void {
  let timer: number | null = null;
  let attempts = 0;
  let heard = false;
  const hear = (admission: PreferenceAdmission): void => {
    if (desktopBridge !== bridge) return;
    heard = true;
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    observeDesktopAdmission(admission);
    listener.hearAdmission(admission);
  };
  bridge.onAdmission((admission) => {
    hear(admission);
  });
  const query = (): void => {
    if (desktopBridge !== bridge || heard) return;
    void bridge.admission().then(hear, () => {
      if (desktopBridge !== bridge || heard) return;
      if (attempts === 0) {
        console.error("[preferences] could not read the account admission");
        listener.admissionReadFailed?.();
      }
      const delay =
        ACCOUNT_LOAD_RETRY_DELAYS_MS[
          Math.min(attempts, ACCOUNT_LOAD_RETRY_DELAYS_MS.length - 1)
        ];
      attempts += 1;
      timer = window.setTimeout(query, delay);
    });
  };
  query();
}

function desktopAccountBackend(
  preferences: DesktopPreferences,
): AccountPreferenceBackend {
  return {
    getItem: (name) => preferences.getAccountItem(name),
    setItem: (name, value) => {
      preferences.setAccountItem(name, value, undefined);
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
    writeScope: (kind) => preferences.writeScope(kind),
    folderSeedClearRevision: () => preferences.folderSeedClearRevision(),
    installedAccount: () => preferences.installedAccount(),
    placementReadyFor: (accountId) => preferences.placementReadyFor(accountId),
    placementUnavailable: (accountId) =>
      preferences.placementUnavailable(accountId),
    servedByMainProcess: true,
  };
}

/** The desktop account backend when the device open failed. */
interface MemoryAccountPreferences {
  readonly backend: AccountPreferenceBackend;
  /** As `DesktopPreferences.hearAdmission`: each admission applies once. */
  readonly hearAdmission: (admission: PreferenceAdmission) => void;
  readonly hearClear: (revision: number) => void;
}

/**
 * The window's account's stores run in memory and never install. Like an
 * opened window's, what they hold goes, and the stores reset, whenever the
 * window's account or the admission both sides agree on changes; nothing is
 * persisted either way. A delete still removes the Local Storage copy.
 */
function memoryAccountPreferences(): MemoryAccountPreferences {
  let target: AccountPreferenceTarget | null = null;
  let admission: PreferenceAdmission | null = null;
  let owner = nextAccountCopiesOwner(null, null, null, null);
  let latestClearRevision = 0;
  const values = new Map<string, string>();
  const reconcile = (): void => {
    const accountId = target?.accountId ?? null;
    const admissionId =
      accountId !== null &&
      admission !== null &&
      admission.accountId === accountId
        ? admission.admissionId
        : null;
    if (owner.accountId === accountId && owner.admissionId === admissionId) {
      return;
    }
    owner = nextAccountCopiesOwner(
      owner,
      accountId,
      admissionId,
      admissionId === null
        ? null
        : (admission?.writeAdmissionId ?? admissionId),
    );
    values.clear();
    notifyAccountReset();
    notifyAccountListeners();
  };
  const ownsName = (name: AccountName): boolean =>
    owner.accountId !== null && name.bucket === owner.accountId;
  const backend: AccountPreferenceBackend = {
    getItem: (name) => {
      if (name.bucket === ANONYMOUS_BUCKET) return readAnonymousBucket(name);
      return ownsName(name) ? (values.get(name.name) ?? null) : null;
    },
    setItem: (name, value) => {
      if (name.bucket === ANONYMOUS_BUCKET) {
        window.localStorage.setItem(name.name, value);
      } else if (ownsName(name)) {
        values.set(name.name, value);
      }
    },
    // An account's file is only ever deleted by its retirement, which the
    // main process owns, or under the admission this fallback never holds.
    removeItem: (name) => {
      removeFromLocalStorage(name.name);
      if (name.bucket === ANONYMOUS_BUCKET) return;
      values.delete(name.name);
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
      target = next;
      reconcile();
    },
    boundTarget: () => target,
    writeScope: (kind) =>
      kind === "folder-seed" ? owner.folderSeedScope : owner.writeScope,
    folderSeedClearRevision: () =>
      Math.max(latestClearRevision, admission?.clearRevision ?? 0),
    installedAccount: () => null,
    placementReadyFor: () => true,
    servedByMainProcess: true,
  };
  return {
    backend,
    hearClear: (revision) => {
      latestClearRevision = Math.max(latestClearRevision, revision);
    },
    hearAdmission: (next) => {
      if (admission !== null && next.admissionId <= admission.admissionId) {
        return;
      }
      admission = next;
      reconcile();
    },
  };
}

/** Move an account's old email-named bucket to its own in Local Storage, as before the move. */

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

interface AccountScan {
  readonly importReport: PreferenceImportReport;
  readonly emailImport: PreferenceEmailImport | null;
}

/**
 * The account's own buckets, as `scanLocalStorage` reads the device keys,
 * and its old email-named ones beside them.
 */
function scanAccount(
  accountId: string,
  legacyEmail: string | null,
): AccountScan {
  try {
    const values: Record<string, string> = {};
    const emailValues: Record<string, string> = {};
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      const raw = window.localStorage.getItem(
        accountNameOf(key, accountId).name,
      );
      if (raw !== null) values[key] = raw;
      const legacy = legacyBucketOf(key, accountId, legacyEmail);
      const legacyRaw =
        legacy === null ? null : window.localStorage.getItem(legacy.name);
      if (legacyRaw !== null) emailValues[key] = legacyRaw;
    }
    return {
      importReport: { kind: "complete", values },
      emailImport:
        legacyEmail === null || Object.keys(emailValues).length === 0
          ? null
          : { email: legacyEmail, values: emailValues },
    };
  } catch {
    return { importReport: { kind: "failed" }, emailImport: null };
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
  observeDesktopAdmission(result.admission);
  // A confirmed wipe clears routed local copies, including edits made after startup.
  for (const key of DEVICE_PREFERENCE_KEYS) removeFromLocalStorage(key);
  // The broadcasts say the same, but this window's copy must not wait on
  // them: the steps after this one run before they need arrive.
  // The clear's admission ends the account records either way.
  if (backend instanceof DesktopPreferences) {
    backend.receive({ kind: "cleared", requestId, revision: result.revision });
    backend.hearAdmission(result.admission);
  } else if (memoryAccount !== null) {
    memoryAccount.hearClear(result.revision);
    memoryAccount.hearAdmission(result.admission);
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
    const entries: [string, number][] = [];
    for (const [key, at] of Object.entries(map)) {
      if (typeof at === "number") entries.push([key, at]);
    }
    // Stable sort keeps the fresh mark last among equal timestamps.
    entries.push([mark.markKey, mark.seenAt]);
    const kept = entries
      .toSorted((a, b) => a[1] - b[1])
      .slice(Math.max(0, entries.length - mark.cap));
    for (const markKey of Object.keys(map)) delete map[markKey];
    for (const [markKey, at] of kept) map[markKey] = at;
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
  Object.setPrototypeOf(map, null);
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
    const entries: [string, PreferenceJson][] = [];
    for (const [key, item] of Object.entries(value)) {
      const parsed = toPreferenceJson(item);
      if (parsed === undefined) return undefined;
      entries.push([key, parsed]);
    }
    return Object.fromEntries(entries);
  }
  return undefined;
}
