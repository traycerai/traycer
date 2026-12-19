import { parseMirroredDraftRow } from "@traycer-clients/shared/landing-send-operations";
import {
  chatDraftAddressFromKey,
  splitComposerDraftStorageKey,
} from "@traycer-clients/shared/chat-draft-address";
import { persistedComposerDraftId } from "@traycer-clients/shared/legacy-composer-draft-id";
import { appLogger } from "@/lib/logger";
import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableDesktopStateIpcError,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  accountPreferenceOperationRoute,
  isAccountPreferenceOperation,
} from "@traycer-clients/shared/account-preference-operations";
import {
  devicePreferenceOperationKey,
  preferenceFieldPolicy,
  type DevicePreferenceOperation,
} from "@traycer-clients/shared/device-preference-operations";
import {
  COMPOSER_DRAFTS_KEY,
  DRAFT_RECORD_KEYS,
} from "@traycer-clients/shared/draft-entry-operations";
import { preferenceEditOutcome } from "./apply-preference-operation";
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
  isFieldRecord,
  preferenceFieldEdits,
  type PreferenceEdit,
  type PreferenceFieldEdit,
  type PreferenceOperation,
  type PreferenceOperationOutcome,
  type StagingCutoffs,
} from "@traycer-clients/shared/preference-field-edits";

/**
 * A routed store's persisted state as its previous write left it: the JSON
 * text, or, for a store persisting through `routedRecordStorage`, the JSON
 * value itself, which is never changed after.
 */
export type RoutedProjection = string | PreferenceRecordValue;

let routeBaseline: {
  readonly name: string;
  readonly before: RoutedProjection | undefined;
} | null = null;
let currentOperation: PreferenceOperation | undefined;
let currentOutcome: ((result: PreferenceSendResult) => void) | null = null;
let observedLegacyComposerRow: ((key: string) => string | undefined) | null =
  null;

/** Bind a routed composer write to the legacy rows its editor actually saw. */
export function withComposerDraftRead(
  readLegacy: (key: string) => string | undefined,
  write: () => void,
): void {
  const previous = observedLegacyComposerRow;
  observedLegacyComposerRow = readLegacy;
  try {
    write();
  } finally {
    observedLegacyComposerRow = previous;
  }
}

/**
 * Run `write`, a store `set` whose persisted change is exactly `operation`:
 * the store's write sends the named operation, which the main process
 * applies to the live record, instead of a diff of this window's copy.
 */
export function withPreferenceOperation(
  operation: PreferenceOperation,
  write: () => void,
): void {
  const previous = currentOperation;
  currentOperation = operation;
  try {
    write();
  } finally {
    currentOperation = previous;
  }
}

/**
 * As `withPreferenceOperation`, and hear what main did with the write once it
 * decides, exactly once: applied, unchanged, or refused (also when a held
 * write is dropped for a known different lifetime).
 */
export function withPreferenceOperationOutcome(
  operation: PreferenceOperation,
  write: () => void,
  onOutcome: (result: PreferenceSendResult) => void,
): void {
  const previous = currentOutcome;
  currentOutcome = onOutcome;
  try {
    withPreferenceOperation(operation, write);
  } finally {
    currentOutcome = previous;
  }
}

export function withPreferenceBaseline<T>(
  name: string,
  before: RoutedProjection | undefined,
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

interface RoutedBaseline {
  /** Back to the store's initial state, as a removed record starts. */
  readonly reset: () => void;
  readonly rehydrate: () => void;
}

let projectingDraftRecord: string | null = null;

export function isProjectingDraftRecord(name: string): boolean {
  return projectingDraftRecord === name;
}

const routedBaselines = new Map<string, RoutedBaseline>();

/** A routed store's baseline, so a clear or a late open can reach it. */
export function registerRoutedBaseline(
  name: string,
  baseline: RoutedBaseline,
): void {
  routedBaselines.set(name, baseline);
}

function rehydrateRoutedStores(): void {
  for (const baseline of [...routedBaselines.values()]) baseline.rehydrate();
}

export function preferenceBaseline(name: string): PreferenceRecordValue | null {
  const before =
    routeBaseline?.name === name ? routeBaseline.before : undefined;
  if (before === undefined) return null;
  return typeof before === "string" ? parseRecordValue(before) : before;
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

function operationKey(name: string, operation: PreferenceOperation): boolean {
  return isAccountPreferenceOperation(operation)
    ? name.startsWith(
        `traycer-gui-app:${accountPreferenceOperationRoute(operation)}:`,
      )
    : name === devicePreferenceOperationKey(operation);
}

/** A routed key's policy name: a per-account name without its bucket. */
function policyKey(name: string): string {
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    if (name.startsWith(`${key}:`)) return key;
  }
  return name;
}

const strictFieldPolicies =
  import.meta.env.DEV || import.meta.env.MODE === "test";

/**
 * The diff's field edits under the route's field policies: a collection only
 * operations write is never sent as a field edit, and a whole-value path's
 * computed deletes are dropped when its removals are named.
 */
function policedFields(
  name: string,
  fields: readonly PreferenceFieldEdit[],
  migrating: boolean,
): readonly PreferenceFieldEdit[] {
  const key = policyKey(name);
  return fields.filter((field) => {
    const policy = preferenceFieldPolicy(key, field.path);
    if (policy === null) return true;
    if (policy.kind === "whole") {
      return field.kind === "set" || policy.deletes === "diff";
    }
    // A version migration rewrites the record; main migrates it itself.
    if (migrating) return false;
    const message = `a field edit of ${key} at ${field.path.join(".")} must be a named operation`;
    if (strictFieldPolicies) throw new Error(message);
    console.error(`[preferences] ${message}`);
    return false;
  });
}

function projectedEdit(
  name: string,
  value: PreferenceRecordValue,
): PreferenceEdit | undefined {
  if (name === "traycer-gui-app:watch-host") return undefined;
  if (
    routeBaseline?.name !== name ||
    !isFieldRecord(value.state) ||
    typeof value.version !== "number"
  )
    return undefined;
  const before = preferenceBaseline(name);
  if (currentOperation !== undefined && operationKey(name, currentOperation))
    return {
      version: value.version,
      fields: [],
      operation: currentOperation,
    };
  const key = policyKey(name);
  const fields = preferenceFieldEdits(before ?? {}, value.state, (path) => {
    const field = path.at(-1);
    if (field === "legacyGlobalLastRunSettings") return false;
    if (path.slice(0, -1).some((segment) => compoundValues.has(segment)))
      return false;
    const policy = preferenceFieldPolicy(key, path);
    return policy === null || policy.path.length > path.length;
  });
  const migrating =
    before !== null &&
    typeof before.version === "number" &&
    before.version < value.version;
  return {
    version: value.version,
    fields: policedFields(name, fields, migrating).map((edit) => {
      if (edit.kind !== "delete" || edit.path.length !== 2) return edit;
      const [field, address] = edit.path;
      const composer =
        name === "traycer-gui-app:composer-drafts-by-task" &&
        field === "drafts";
      if (
        !composer &&
        !(
          name === "traycer-gui-app:new-conversation-drafts" &&
          field === "draftPatchesByEpicId"
        )
      )
        return edit;
      const rows = before?.[field];
      const row = isFieldRecord(rows)
        ? parseMirroredDraftRow(rows[address])
        : null;
      if (row === null) return edit;
      const chatId = composer
        ? chatDraftAddressFromKey(splitComposerDraftStorageKey(address).key)
            ?.chatId
        : undefined;
      const draftId =
        chatId === undefined
          ? row.draftId
          : persistedComposerDraftId(row, chatId);
      return typeof draftId === "string" ? { ...edit, draftId } : edit;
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
  readonly draftProjection?: true;
  readonly reconciling?: true;
}

export interface PreferenceRecordId {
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
      /** To the requester: what main did with its write, once decided. */
      readonly applied?: PreferenceSendResult;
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
  readonly record: PreferenceRecord;
  /** What an edit's operation did to the live record, when main reports it. */
  readonly outcome?: "applied" | "unchanged" | "refused" | "held";
  readonly refusal?: string;
}

/** The answer to a confirmed operation. */
export type SavedOperation =
  | { readonly saved: true }
  | { readonly saved: false; readonly refusal: string };

/** What an explicit edit did, once main applied it. */
export interface PreferenceSendResult {
  readonly outcome: "applied" | "unchanged" | "refused";
  readonly refusal?: string;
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
  /**
   * The clear main had accepted when this document began. A clear above it
   * happened during the document's life, whether or not its notice comes.
   */
  readonly noticeFrom: number;
  currentClearRevision?(): number;
  open(request: {
    readonly requestId: string;
    readonly importReport: PreferenceImportReport;
  }): Promise<PreferenceSnapshot>;
  setItem(request: {
    readonly requestId: string;
    readonly id: PreferenceRecordId;
    /** The admission an account copy was installed under; `null` for a device record. */
    readonly admissionId: number | null;
    /** Only without `edit`: main ignores it when an edit is sent. */
    readonly value?: PreferenceRecordValue;
    readonly edit?: PreferenceEdit;
    readonly clearRevision?: number;
  }): Promise<PreferenceWriteResult>;
  awaitDurable?(request: {
    readonly requestId: string;
  }): Promise<
    | { readonly outcome: "durable"; readonly record: PreferenceRecord }
    | { readonly outcome: "owed" | "refused" | "unknown" }
  >;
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
    readonly operation: DevicePreferenceOperation;
    readonly version: number;
    readonly clearRevision: number;
  }): Promise<
    PreferenceWriteResult & {
      readonly saved: boolean;
      readonly held?: true;
      readonly refusal?: string;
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
    readonly appliedClearRevision: number;
    readonly requestId: string;
    readonly admissionId: number;
    readonly accountId: string;
    readonly importReport: PreferenceImportReport;
    readonly emailImport: PreferenceEmailImport | null;
  }): Promise<PreferenceAccountLoadResult>;
  clear(request: { readonly requestId: string }): Promise<ProvenDesktopClear>;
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
  /**
   * `getItem` as the JSON value, shared with the window's copy: the caller
   * never changes it.
   */
  getRecord(key: string): PreferenceJson | null;
  /**
   * `setItem` for a record held as a JSON value, as `JSON.parse` would give
   * it back (no `undefined` member); never changed after.
   */
  setRecord(key: string, value: PreferenceRecordValue): void;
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
   * Apply `operation` to the live record and answer once the result is
   * saved, or why it does not apply. The copy is unchanged until the answer.
   * A record that cannot take the write yet is retried until it can or a
   * clear or reset of the record ends the operation's lifetime; operations
   * of one key apply in the order they were asked for. `version` is the
   * store's persist version, used only when no record exists yet.
   */
  saveOperation(
    key: string,
    version: number,
    operation: DevicePreferenceOperation,
  ): Promise<SavedOperation>;
  /**
   * Send `edit` for `key` outside a store's diff: applied to this window's
   * copy at once and by main to the live record, under `clearRevision`, the
   * clear the edit was made under ({@link editClearRevision} when it was
   * made). Answers what main did.
   */
  sendEdit(
    key: string,
    edit: PreferenceEdit,
    clearRevision: number,
  ): Promise<PreferenceSendResult>;
  /**
   * The clear a device edit made now is under: an edit sent later than it
   * was made captures this when it is made and sends it with the edit.
   */
  editClearRevision(): number;
  /**
   * The record this window serves, with its own edits applied. Throws while
   * the window cannot know the record yet: before the desktop open answered,
   * or during an index hold.
   */
  servedItem(key: string): string | null;
  /** Resolves once this window knows `key`'s record; never rejects. */
  whenServed(key: string): Promise<void>;
  /** Hear a named operation on `key` main refused; answers the unsubscribe. */
  subscribeRefusals(
    key: string,
    listener: (operation: PreferenceOperation, reason: string) => void,
  ): () => void;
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
  readonly getRecord: (key: string) => PreferenceJson | null;
  readonly setRecord: (key: string, value: PreferenceRecordValue) => void;
  readonly removeItem: (key: string) => void;
  readonly markSeen: (mark: PreferenceSeenMark) => void;
  readonly setClearTime: (time: PreferenceClearTime) => void;
  readonly writeClearRevision: () => number;
  readonly saveOperation: (
    key: string,
    version: number,
    operation: DevicePreferenceOperation,
  ) => Promise<SavedOperation>;
  readonly sendEdit: (
    key: string,
    edit: PreferenceEdit,
    clearRevision: number,
  ) => Promise<PreferenceSendResult>;
  readonly editClearRevision: () => number;
  /** Whether the served copy of `key` is the record, not a placeholder. */
  readonly knows: (key: string) => boolean;
  /** Also whether Local Storage's `storage` event reports another window's change to `key`. */
  readonly servesFromLocalStorage: (key: string) => boolean;
}

const DEVICE_KEYS: ReadonlySet<string> = new Set(DEVICE_PREFERENCE_KEYS);

/**
 * Draft records: main takes their Local Storage copies in once, with their
 * sources (`importLegacyLocalStorage`), never through the open's scan.
 */
const DRAFT_KEYS: ReadonlySet<string> = new Set(DRAFT_RECORD_KEYS);

/** An optimistic draft write can identify the exact payload before admission. */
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
  getRecord: (key) => {
    const raw = window.localStorage.getItem(key);
    return raw === null ? null : (parsePreferenceJson(raw) ?? null);
  },
  setRecord: (key, value) => {
    window.localStorage.setItem(key, JSON.stringify(value));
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
  saveOperation: (key, version, operation) =>
    Promise.resolve(saveLocalOperation(key, version, operation)),
  sendEdit: (key, edit) => Promise.resolve(sendLocalEdit(key, edit)),
  editClearRevision: () => 0,
  knows: () => true,
  servesFromLocalStorage: () => true,
};

/** Local Storage's record of `key` with `edit` applied, the same rule main applies. */
function localEditOutcome(
  key: string,
  edit: PreferenceEdit,
): PreferenceOperationOutcome {
  const raw = window.localStorage.getItem(key);
  const current = raw === null ? null : parseRecordValue(raw);
  if (raw !== null && current === null) {
    // A record that cannot be read takes only a change that replaces it.
    const kind = edit.operation?.kind;
    if (kind === "theme-reset") return preferenceEditOutcome(null, edit);
    return {
      kind: "refused",
      reason:
        kind?.startsWith("theme-") === true ? "theme-unreadable" : "unreadable",
    };
  }
  return preferenceEditOutcome(current, edit);
}

function saveLocalOperation(
  key: string,
  version: number,
  operation: DevicePreferenceOperation,
): SavedOperation {
  try {
    const outcome = localEditOutcome(key, { version, fields: [], operation });
    if (outcome.kind === "refused") {
      return { saved: false, refusal: outcome.reason };
    }
    if (outcome.kind === "applied") {
      window.localStorage.setItem(key, JSON.stringify(outcome.record));
    }
    return { saved: true };
  } catch {
    return { saved: false, refusal: STORAGE_UNAVAILABLE };
  }
}

export function sendLocalEdit(
  key: string,
  edit: PreferenceEdit,
): PreferenceSendResult {
  const outcome = localEditOutcome(key, edit);
  if (outcome.kind === "refused") {
    return { outcome: "refused", refusal: outcome.reason };
  }
  if (outcome.kind === "applied") {
    window.localStorage.setItem(key, JSON.stringify(outcome.record));
  }
  return { outcome: outcome.kind };
}

/** A held write replayed into Local Storage: its edit, or else its whole record. */
function writeLocalRecord(
  key: string,
  edit: PreferenceEdit | undefined,
  value: PreferenceRecordValue | null,
): PreferenceSendResult {
  try {
    if (edit !== undefined) return sendLocalEdit(key, edit);
    if (value === null) return { outcome: "unchanged" };
    window.localStorage.setItem(key, JSON.stringify(value));
    return { outcome: "applied" };
  } catch (error) {
    console.warn("[preferences] a held write could not reach Local Storage", {
      key: storeLabel(key),
      error: loggableError(error),
    });
    return NOT_APPLIED;
  }
}

/** Local Storage refused the write. */
const STORAGE_UNAVAILABLE = "storage-unavailable";
/** A save a clear or a reset of its record ended: not saved, and nothing failed. */
export const LIFETIME_ENDED = "cleared";

let backend: PreferenceBackend = localStorageBackend;
/**
 * The main process this window opened its preferences from, kept even when
 * the open failed: its files may still hold records a reset must delete.
 * `null` on the web and the phone.
 */
let desktopBridge: DesktopPreferenceBridge | null = null;
let desktopPreferences: DesktopPreferences | null = null;
/** Resolves once this window's pending writes have been decided and projected. */
export function pendingDesktopPreferenceWrites(
  key: string,
): Promise<void> | undefined {
  return desktopPreferences?.pendingWrites(key);
}

/** Whether an ordinary write still awaits main's decision in this window. */
export function desktopPreferenceWritePending(key: string): boolean {
  return desktopPreferences?.writePending(key) === true;
}

/** Save a device edit when its result will replace another durable copy. */
export async function saveDurableDeviceEdit(
  key: string,
  edit: PreferenceEdit,
  clearRevision: number,
): Promise<PreferenceRecord | null> {
  const bridge = desktopBridge;
  if (!DEVICE_KEYS.has(key) || bridge?.awaitDurable === undefined) return null;
  const requestId = newRequestId();
  const applied = await bridge.setItem({
    requestId,
    id: deviceId(key),
    admissionId: null,
    edit,
    clearRevision,
  });
  if (applied.outcome === "refused") return null;
  const saved = await bridge.awaitDurable({ requestId });
  return saved.outcome === "durable" && desktopBridge === bridge
    ? saved.record
    : null;
}

/** Read main's accepted Clear without consuming either renderer notice. */
export function currentDesktopClearRevision(): number | null {
  if (desktopBridge === null) return null;
  return desktopBridge.currentClearRevision?.() ?? -1;
}

let observedDesktopAdmission: PreferenceAdmission | null = null;
const desktopAccountClearListeners = new Set<() => void>();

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
const listeners = new Map<string, Set<(notice: PreferenceNotice) => void>>();
const refusalListeners = new Map<
  string,
  Set<(operation: PreferenceOperation, reason: string) => void>
>();

/** Stores whose guarded changes main can decline without a newer record. */
const GUARDED_RECORD_STORES: ReadonlySet<string> = new Set([
  "traycer-gui-app:surface-host-selection",
  "traycer-gui-app:worktree-intent-staging",
]);

function notifyRefusal(
  key: string,
  operation: PreferenceOperation,
  reason: string,
): void {
  for (const listener of [...(refusalListeners.get(key) ?? [])]) {
    listener(operation, reason);
  }
}
const ledgerReadyListeners = new Set<() => void>();
let storageEventsHeard = false;

export function preferenceLedgerHeld(): boolean {
  return desktopPreferences?.ledgerHeld() ?? false;
}

/** Whether the record has attached and is outside an import index hold. */
export function isPreferenceServed(key: string): boolean {
  requireRouted(key);
  return backend.knows(key);
}

/** Install a hydration seed only when main has served an absent record. */
export function initializeDesktopPreference(
  key: string,
  version: number,
  initialState: () => unknown,
): void {
  requireRouted(key);
  const desktop = desktopPreferences;
  if (desktop === null || !desktop.missing(key)) return;
  const initialize = parseRecordValue(JSON.stringify(initialState()));
  if (initialize === null) return;
  void desktop.sendEdit(
    key,
    { version, fields: [], initialize },
    desktop.editClearRevision(),
  );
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
  getRecord: (key) => {
    requireRouted(key);
    return backend.getRecord(key);
  },
  setRecord: (key, value) => {
    requireRouted(key);
    backend.setRecord(key, value);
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
  saveOperation: (key, version, operation) => {
    requireRouted(key);
    return backend.saveOperation(key, version, operation);
  },
  sendEdit: (key, edit, clearRevision) => {
    requireRouted(key);
    return backend.sendEdit(key, edit, clearRevision);
  },
  editClearRevision: () => backend.editClearRevision(),
  servedItem: (key) => {
    if (!isPreferenceServed(key)) {
      throw new Error(`the preference record is not known yet: ${key}`);
    }
    return backend.getItem(key);
  },
  whenServed: (key) => {
    requireRouted(key);
    return desktopPreferences?.whenServed(key) ?? Promise.resolve();
  },
  subscribeRefusals: (key, listener) => {
    requireRouted(key);
    let keyListeners = refusalListeners.get(key);
    if (keyListeners === undefined) {
      keyListeners = new Set();
      refusalListeners.set(key, keyListeners);
    }
    keyListeners.add(listener);
    return () => {
      keyListeners.delete(listener);
    };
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
  // Local Storage holds what the store applied: that is the outcome.
  setItem: (name, value) => {
    window.localStorage.setItem(name.name, value);
    currentOutcome?.({ outcome: "applied" });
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

/** Owns a stopped handoff across the same account's first matching admission. */
export function captureStagedHandoffLifetime(): AccountWriteLifetime {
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
const draftsClearListeners = new Set<(revision: number) => void>();
const appliedClearListeners = new Set<() => void>();
let appliedClear: number | null = null;
let appliedClears = 0;

/**
 * The clear revision whose reset this window has finished: every store and
 * draft it emptied is empty by the time this moves. `null` until the
 * window's preferences first open or a clear's notice comes; the revision
 * they open at is where this window's drafts start, not a clear. Only ever
 * advances.
 */
export function appliedClearRevision(): number | null {
  return appliedClear;
}

/**
 * How many clears this window has applied since it loaded: an open editor
 * empties when this moves. The preferences opening never moves it, a clear's
 * notice before they open does.
 */
export function appliedClearCount(): number {
  return appliedClears;
}

function advanceAppliedClear(revision: number, cleared: boolean): void {
  const advances = appliedClear === null || revision > appliedClear;
  if (!advances && !cleared) return;
  if (advances) appliedClear = revision;
  if (cleared) appliedClears += 1;
  for (const listener of [...appliedClearListeners]) listener();
}

/** Hear {@link appliedClearRevision} and {@link appliedClearCount} move. Answers the unsubscribe. */
export function subscribeAppliedClear(listener: () => void): () => void {
  appliedClearListeners.add(listener);
  return () => {
    appliedClearListeners.delete(listener);
  };
}

/**
 * Hear a clear in any window, right after the routed stores reset: the
 * drafts a window keeps outside the routed records (its landing drafts) empty
 * here, before anything that needs every draft gone. Answers the unsubscribe.
 */
export function subscribeDraftsClear(
  listener: (revision: number) => void,
): () => void {
  draftsClearListeners.add(listener);
  return () => {
    draftsClearListeners.delete(listener);
  };
}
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

/**
 * A record as this window holds it: the JSON value an edit applies to, and
 * the Local Storage string a store reads, made from the value once when first
 * asked for. An edit applied to the value and a record main served as a value
 * are not serialized unless something reads them as a string. The value is
 * never changed in place.
 */
class RecordForm {
  private textForm: string | undefined = undefined;

  /** `json` must already be what `JSON.parse` would give back: no `undefined` member. */
  constructor(private readonly jsonForm: PreferenceJson) {}

  text(): string {
    this.textForm ??= JSON.stringify(this.jsonForm);
    return this.textForm;
  }

  json(): PreferenceJson {
    return this.jsonForm;
  }

  record(): PreferenceRecordValue | null {
    return asObject(this.jsonForm);
  }
}

/**
 * Whether two forms hold the same record, compared by value so a served
 * record equal to the copy is not shown again.
 */
function sameRecord(a: RecordForm | null, b: RecordForm | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return jsonEqual(a.json(), b.json());
}

function jsonEqual(a: PreferenceJson, b: PreferenceJson): boolean {
  if (a === b) return true;
  if (isJsonArray(a) || isJsonArray(b)) {
    if (!isJsonArray(a) || !isJsonArray(b) || a.length !== b.length)
      return false;
    return a.every((item, index) => jsonEqual(item, b[index]));
  }
  const aRecord = asObject(a);
  const bRecord = asObject(b);
  if (aRecord === null || bRecord === null) return false;
  const keys = Object.keys(aRecord);
  if (keys.length !== Object.keys(bRecord).length) return false;
  return keys.every(
    (key) =>
      Object.hasOwn(bRecord, key) && jsonEqual(aRecord[key], bRecord[key]),
  );
}

interface PreferenceCopy {
  /** The record as this window shows it, or `null` for none. */
  value: RecordForm | null;
  /** The record main last served, before this window's own unanswered edits. */
  served: RecordForm | null;
  revision: number;
  /** This window's own writes the main process has not answered. */
  readonly inFlight: Set<string>;
  /** The newest result heard while own writes were in flight. */
  held: PreferenceRecord | null;
  /**
   * Own edits main answered `held`, by request id: shown over every newer
   * record until the notice naming their request says what main did.
   */
  readonly heldEdits: Map<string, LocalWrite>;
  /** Own writes sent and not yet answered, by request id, in send order. */
  readonly sentEdits: Map<string, LocalWrite>;
}

/** A write as this window applied it to its copy, to apply again over a newer record. */
type LocalWrite = (value: RecordForm | null) => RecordForm | null;

/** What a write's caller hears once main decides it. */
type OutcomeListener = (result: PreferenceSendResult) => void;

/** A sent write whose outcome main may name later. */
interface OutcomeWaiter {
  readonly key: string;
  readonly copy: PreferenceCopy;
  readonly edit: PreferenceEdit | undefined;
  /** The write as applied to this window's copy. */
  readonly local: LocalWrite;
  readonly listener: OutcomeListener | null;
}

/**
 * What a confirmed save was asked under: the clear it was made under, which
 * every attempt sends so main refuses it once a later clear is accepted, and
 * the clear notices and the key's resets heard, which end it here.
 */
interface ConfirmLifetime {
  readonly clearRevision: number;
  readonly notices: number;
  readonly reset: number;
}

/** A write, and the clear it was made under, which every send of it carries. */
interface BornWrite {
  readonly edit: PreferenceEdit | undefined;
  readonly listener: OutcomeListener | null;
  readonly clearRevision: number;
}

/** A device write made before the open attached, sent once it has. */
interface HeldDeviceWrite {
  /** The newest clear this document had applied when the write was made. */
  readonly clearRevision: number;
  readonly run: () => void;
  readonly drop: () => void;
}

/** An account edit made before its records installed. */
interface HeldAccountEdit {
  readonly accountId: string | null;
  /** The binding's write admission when made; `null` before its first. */
  writeAdmissionId: number | null;
  /** The clear the edit was made under (`writeClearRevision()`). */
  readonly clearRevision: number;
  readonly run: () => void;
  readonly drop: () => void;
}

const DROPPED: PreferenceSendResult = {
  outcome: "refused",
  refusal: "dropped",
};

/** The write's call to main rejected: main applied nothing. */
const NOT_APPLIED: PreferenceSendResult = {
  outcome: "refused",
  refusal: "not-applied",
};

const OPEN_RETRY_DELAYS_MS = ACCOUNT_LOAD_RETRY_DELAYS_MS;

function retryDelay(attempt: number): number {
  const last = OPEN_RETRY_DELAYS_MS.length - 1;
  return OPEN_RETRY_DELAYS_MS[Math.min(attempt, last)] ?? 1_000;
}

/**
 * One window's copy of the main process's records.
 *
 * Until the open answers, the window serves the defaults and its own edits
 * and sends nothing: it never reads or writes Local Storage for a routed key
 * meanwhile, and asks again on a backoff until main answers. Each held write
 * carries the clear it began under and is sent once the open attaches,
 * unless a clear heard since ended it.
 *
 * Writes apply to the copy at once and are sent with a request id. While a
 * record has own writes in flight, results for it are held, newest wins, and
 * the held one applies when the last own write settles, so a window never
 * sees its own edit undone by an answer to an earlier one. A result no newer
 * than the copy (or than the snapshot) is ignored. An own edit main answered
 * `held` stays shown over every newer record until main decides it.
 */
class DesktopPreferences implements PreferenceBackend {
  private readonly bridge: DesktopPreferenceBridge;
  private attached = false;
  private openAttempts = 0;
  private snapshotRevision = 0;
  private readonly copies = new Map<string, PreferenceCopy>();
  /**
   * Keys the snapshot left in Local Storage (a scan failed this launch): read
   * and written there for the window's life, like on the web. Only a clear,
   * which empties both places, moves them to the main process.
   */
  private readonly localKeys = new Set<string>();
  /** A reset is being heard: writes made now are a store resetting itself. */
  private resetting = false;
  /** Bumped per key at each reset: a confirmed operation from before it ends. */
  private readonly resets = new Map<string, number>();
  private startupScan: PreferenceImportReport = { kind: "failed" };
  private heldDeviceWrites: HeldDeviceWrite[] = [];
  private readonly earlyRetired: string[] = [];
  /**
   * The newest clear this document has applied, or the one in force when it
   * began: what a write held until the open attaches was made under.
   */
  private knownClear: number;
  private clearNotices = 0;
  private readonly confirmedChains = new Map<string, Promise<unknown>>();
  /** Writes whose outcome a later record notice names. */
  private readonly outcomeWaiters = new Map<string, OutcomeWaiter>();
  private readonly writeDrain = new Map<string, PromiseWithResolvers<void>>();
  private readonly servedWaiters: Array<() => void> = [];
  /** The newest admission the main process has told this window about. */
  private admission: PreferenceAdmission | null = null;
  private admissionReadUnavailable = false;
  private unavailablePlacementOwner: AccountCopiesOwner | null = null;
  /** The account the auth store holds in this window. */
  private target: AccountPreferenceTarget | null = null;
  private owner = nextAccountCopiesOwner(null, null, null, null);
  /** The last write admission this binding knew, kept while it is unknown. */
  private lastWriteAdmission: number | null = null;
  /** Always the owner's admission and account, or `null`. */
  private installed: InstalledAccount | null = null;
  private writerAdmission: PreferenceAdmission | null = null;
  /** Always under the owner's admission and account, or `null`. */
  private loading: AccountLoad | null = null;
  private accountRetryTimer: number | null = null;
  private accountLoadRetries = 0;
  private accountLoadDelayed = false;
  private pendingAccountEdits: HeldAccountEdit[] = [];
  private heldLedger = false;

  constructor(bridge: DesktopPreferenceBridge) {
    this.bridge = bridge;
    this.knownClear = bridge.noticeFrom;
  }

  /**
   * Ask main for the snapshot, scanning Local Storage afresh each time, and
   * ask again on a backoff until it answers.
   */
  async open(): Promise<void> {
    const importReport = scanLocalStorage();
    let snapshot: PreferenceSnapshot;
    try {
      snapshot = await this.bridge.open({
        requestId: newRequestId(),
        importReport,
      });
    } catch (error) {
      if (desktopBridge !== this.bridge) return;
      if (this.openAttempts === 0) {
        console.error(
          "[preferences] could not open the desktop preferences; edits are held until it opens",
          loggableDesktopStateIpcError(error),
        );
      } else if (this.openAttempts % DESKTOP_STATE_FAULT_LOG_EVERY === 0) {
        console.error("[preferences] desktop preferences still held", {
          retries: this.openAttempts,
          error: loggableDesktopStateIpcError(error),
        });
      }
      const delay = retryDelay(this.openAttempts);
      this.openAttempts += 1;
      window.setTimeout(() => {
        void this.open();
      }, delay);
      return;
    }
    if (desktopBridge !== this.bridge) return;
    if (this.openAttempts > 0) {
      appLogger.info("[preferences] desktop preferences available again", {});
      this.openAttempts = 0;
    }
    this.attach(snapshot, importReport);
  }

  private attach(
    snapshot: PreferenceSnapshot,
    importReport: PreferenceImportReport,
  ): void {
    const shown = new Map<string, RecordForm | null>();
    for (const key of DEVICE_PREFERENCE_KEYS) {
      shown.set(key, this.copies.get(key)?.value ?? null);
      this.copies.delete(key);
    }
    this.installSnapshot(snapshot, importReport);
    this.attached = true;
    // A clear main accepted during this document's life whose notice has not
    // come: it is applied here, once, and that notice changes nothing.
    const clearRevision = Math.max(
      snapshot.clearRevision ?? 0,
      this.knownClear,
    );
    const missedClear = clearRevision > this.knownClear;
    if (missedClear) this.retireBeforeClear(clearRevision);
    // A key the snapshot left in Local Storage takes its replay there.
    for (const write of this.heldDeviceWrites.splice(0)) {
      if (write.clearRevision >= clearRevision) write.run();
      else write.drop();
    }
    this.receive({
      kind: "retired",
      keys: [...this.earlyRetired.splice(0), ...snapshot.retiredKeys],
    });
    // After a missed clear every store resets, a key with a newer record
    // too: what the store holds was built before the clear, and it then
    // reads the newer record afresh.
    const emptied = DEVICE_PREFERENCE_KEYS.filter(
      (key) =>
        missedClear || (shown.get(key) !== null && this.getItem(key) === null),
    );
    this.heardReset(emptied);
    // Before the routed stores read the snapshot, which holds only what was
    // written after the clear.
    if (missedClear) this.announceClear(clearRevision);
    rehydrateRoutedStores();
    // A reader that is not a routed store follows what the open served.
    for (const key of DEVICE_PREFERENCE_KEYS) {
      if (emptied.includes(key)) continue;
      if (
        this.localKeys.has(key) ||
        !sameRecord(this.copies.get(key)?.value ?? null, shown.get(key) ?? null)
      ) {
        notify(key, "changed");
      }
    }
    this.releaseServedWaiters();
    this.loadIfDue();
    notifyAccountPlacement();
    advanceAppliedClear(this.knownClear, false);
  }

  private readonly reconcilingRecords = new Set<string>();

  private installSnapshot(
    snapshot: PreferenceSnapshot,
    importReport: PreferenceImportReport,
  ): void {
    this.startupScan = importReport;
    this.snapshotRevision = snapshot.revision;
    // A clear heard while the open was out is newer than every record the
    // snapshot holds from before it.
    const heardClear = this.knownClear;
    const clearedSinceSnapshot = heardClear > snapshot.revision;
    this.heldLedger = snapshot.ledgerHeld ?? false;
    for (const key of snapshot.localStorageKeys) {
      if (!DEVICE_KEYS.has(key)) continue;
      // The clear retired every key, this window's Local Storage copies too.
      if (clearedSinceSnapshot) removeFromLocalStorage(key);
      else this.localKeys.add(key);
    }
    for (const key of DEVICE_PREFERENCE_KEYS) {
      const record = Object.hasOwn(snapshot.records, key)
        ? snapshot.records[key]
        : undefined;
      if (record !== undefined && !this.localKeys.has(key)) {
        if (!clearedSinceSnapshot && record.reconciling === true)
          this.reconcilingRecords.add(key);
        this.copies.set(
          key,
          clearedSinceSnapshot && record.revision <= heardClear
            ? newCopy(null, heardClear)
            : newCopy(formOf(record.value), record.revision),
        );
      }
    }
  }

  private holdDeviceWrite(run: () => void, drop: () => void): void {
    this.heldDeviceWrites.push({
      clearRevision: this.knownClear,
      run,
      drop,
    });
  }

  knows = (key: string): boolean =>
    this.attached &&
    (this.localKeys.has(key) ||
      (!this.heldLedger && !this.reconcilingRecords.has(key)));

  missing(key: string): boolean {
    return (
      !this.resetting &&
      this.knows(key) &&
      !this.localKeys.has(key) &&
      this.copyOf(key).served === null
    );
  }

  whenServed(key: string): Promise<void> {
    if (this.knows(key)) return Promise.resolve();
    return new Promise((resolve) => {
      const check = (): void => {
        if (this.knows(key)) resolve();
        else this.servedWaiters.push(check);
      };
      this.servedWaiters.push(check);
    });
  }

  private releaseServedWaiters(): void {
    for (const waiter of this.servedWaiters.splice(0)) waiter();
  }

  getItem = (key: string): string | null => {
    if (this.localKeys.has(key)) return window.localStorage.getItem(key);
    return this.copies.get(key)?.value?.text() ?? null;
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
    this.writeRecord(key, parsed);
  };

  /** The copy of `key` as a JSON value, which the caller never changes. */
  getRecord = (key: string): PreferenceJson | null => {
    if (this.localKeys.has(key)) {
      const raw = window.localStorage.getItem(key);
      return raw === null ? null : (parsePreferenceJson(raw) ?? null);
    }
    return this.copies.get(key)?.value?.json() ?? null;
  };

  /**
   * `setItem` for a record the store holds as a JSON value: nothing is
   * serialized or parsed. The value is never changed after.
   */
  setRecord = (key: string, value: PreferenceRecordValue): void => {
    if (this.resetting) return;
    if (this.localKeys.has(key)) {
      window.localStorage.setItem(key, JSON.stringify(value));
      return;
    }
    this.writeRecord(key, value);
  };

  private writeRecord(key: string, parsed: PreferenceRecordValue): void {
    const listener = currentOutcome;
    let edit = projectedEdit(key, parsed);
    if (key === COMPOSER_DRAFTS_KEY && edit !== undefined) {
      edit = {
        ...edit,
        fields: edit.fields.map((field) => {
          if (
            field.kind !== "set" ||
            field.path.length !== 2 ||
            field.path[0] !== "drafts"
          )
            return field;
          const legacyComposerRow = observedLegacyComposerRow?.(field.path[1]);
          return legacyComposerRow === undefined
            ? field
            : { ...field, legacyComposerRow };
        }),
      };
    }
    if (edit?.fields.length === 0 && edit.operation === undefined) {
      if (
        this.heldLedger ||
        this.copyOf(key).value !== null ||
        !isFieldRecord(parsed.state)
      )
        return;
      edit = { ...edit, initialize: parsed.state };
    }
    this.writeDevice(
      key,
      { edit, listener, clearRevision: this.knownClear },
      parsed,
    );
  }

  writePending(key: string): boolean {
    const copy = this.copies.get(key);
    return (
      copy !== undefined && (copy.inFlight.size > 0 || copy.heldEdits.size > 0)
    );
  }

  pendingWrites(key: string): Promise<void> | undefined {
    if (!this.writePending(key)) return undefined;
    const current = this.writeDrain.get(key);
    if (current !== undefined) return current.promise;
    const drain = Promise.withResolvers<void>();
    this.writeDrain.set(key, drain);
    return drain.promise;
  }

  private releaseWriteDrain(key: string): void {
    const drain = this.writeDrain.get(key);
    if (drain === undefined || this.writePending(key)) return;
    this.writeDrain.delete(key);
    drain.resolve();
  }

  sendEdit = (
    key: string,
    edit: PreferenceEdit,
    clearRevision: number,
  ): Promise<PreferenceSendResult> => {
    if (this.localKeys.has(key))
      return Promise.resolve(sendLocalEdit(key, edit));
    return new Promise((resolve) => {
      this.writeDevice(key, { edit, listener: resolve, clearRevision }, null);
    });
  };

  editClearRevision = (): number => this.knownClear;

  /** Apply to the copy now; send now, or once the open attaches. */
  private writeDevice(
    key: string,
    write: BornWrite,
    value: PreferenceRecordValue | null,
  ): void {
    const { edit, listener, clearRevision } = write;
    if (this.localKeys.has(key)) {
      // Replayed after an open that left the key in Local Storage.
      const result = writeLocalRecord(key, edit, value);
      listener?.(result);
      return;
    }
    const copy = this.copyOf(key);
    copy.value = withEdit(copy.value, edit, value);
    if (!this.attached) {
      this.holdDeviceWrite(
        () => {
          this.writeDevice(key, write, value);
        },
        () => listener?.(DROPPED),
      );
      return;
    }
    const local: LocalWrite = (current) => withEdit(current, edit, value);
    this.sendWrite({ key, copy, edit, local, listener }, (requestId) =>
      this.bridge.setItem({
        requestId,
        id: deviceId(key),
        admissionId: null,
        ...(edit === undefined && value !== null ? { value } : {}),
        ...(edit === undefined ? {} : { edit }),
        clearRevision,
      }),
    );
  }

  removeItem = (key: string): void => {
    this.removeDevice(key, this.writeClearRevision());
  };

  private removeDevice(key: string, clearRevision: number): void {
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
    if (!this.attached) {
      this.holdDeviceWrite(
        () => {
          this.removeDevice(key, clearRevision);
        },
        () => undefined,
      );
      return;
    }
    this.sendWrite(
      { key, copy, edit: undefined, local: () => null, listener: null },
      (requestId) =>
        this.bridge.removeItem({
          requestId,
          id: deviceId(key),
          admissionId: null,
          clearRevision,
        }),
    );
  }

  markSeen = (mark: PreferenceSeenMark): void => {
    this.markDeviceSeen(mark, this.writeClearRevision());
  };

  private markDeviceSeen(
    mark: PreferenceSeenMark,
    clearRevision: number,
  ): void {
    if (this.resetting) return;
    if (this.localKeys.has(mark.key)) {
      localStorageBackend.markSeen(mark);
      return;
    }
    const copy = this.copyOf(mark.key);
    const local: LocalWrite = (current) =>
      withMember(current, (record) => withSeenMark(record, mark));
    copy.value = local(copy.value);
    if (!this.attached) {
      this.holdDeviceWrite(
        () => {
          this.markDeviceSeen(mark, clearRevision);
        },
        () => undefined,
      );
      return;
    }
    this.sendWrite(
      { key: mark.key, copy, edit: undefined, local, listener: null },
      (requestId) =>
        this.bridge.markSeen({
          requestId,
          id: deviceId(mark.key),
          admissionId: null,
          version: mark.version,
          markKey: mark.markKey,
          seenAt: mark.seenAt,
          clearRevision,
        }),
    );
  }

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
    if (withClearTime(parseCopy(copy), time) === null) return;
    const local: LocalWrite = (current) =>
      withMember(current, (record) => withClearTime(record, time));
    copy.value = local(copy.value);
    if (!this.attached) {
      this.holdDeviceWrite(
        () => {
          this.setClearTime(time);
        },
        () => undefined,
      );
      return;
    }
    this.sendWrite(
      { key: time.key, copy, edit: undefined, local, listener: null },
      (requestId) =>
        this.bridge.setClearTime({
          requestId,
          id: deviceId(time.key),
          admissionId: null,
          version: time.version,
          scopeKey: time.scopeKey,
          clearedAt: time.clearedAt,
          clearRevision: time.clearRevision,
        }),
    );
  };

  /** One key's confirmed operations apply in the order they were asked for. */
  saveOperation = (
    key: string,
    version: number,
    operation: DevicePreferenceOperation,
  ): Promise<SavedOperation> => {
    // The save belongs to the lifetime it was asked under: a clear or reset
    // heard while it waits behind an earlier save of the key ends it.
    const asked: ConfirmLifetime = {
      clearRevision: this.knownClear,
      notices: this.clearNotices,
      reset: this.resets.get(key) ?? 0,
    };
    const previous = this.confirmedChains.get(key) ?? Promise.resolve();
    const saved = previous.then(() =>
      this.confirm(key, version, operation, asked),
    );
    this.confirmedChains.set(key, saved);
    return saved;
  };

  private confirm(
    key: string,
    version: number,
    operation: DevicePreferenceOperation,
    asked: ConfirmLifetime,
  ): Promise<SavedOperation> {
    const lifetimeEnded = (): boolean =>
      asked.notices !== this.clearNotices ||
      asked.reset !== (this.resets.get(key) ?? 0);
    if (this.resetting || lifetimeEnded()) {
      return Promise.resolve({ saved: false, refusal: LIFETIME_ENDED });
    }
    if (this.localKeys.has(key)) {
      return Promise.resolve(saveLocalOperation(key, version, operation));
    }
    return new Promise((resolve) => {
      let rejected = 0;
      const ended = (): void => {
        resolve({ saved: false, refusal: LIFETIME_ENDED });
      };
      const attempt = (tries: number): void => {
        if (lifetimeEnded()) {
          ended();
          return;
        }
        if (!this.attached) {
          this.holdDeviceWrite(() => {
            attempt(tries);
          }, ended);
          return;
        }
        if (this.localKeys.has(key)) {
          resolve(saveLocalOperation(key, version, operation));
          return;
        }
        const { clearRevision } = asked;
        // Held, failed or unanswered: nothing applied, so the same
        // operation is asked again, under the clear it was asked under,
        // until a clear or reset ends it.
        const retry = (): void => {
          if (lifetimeEnded() || clearRevision !== this.knownClear) {
            ended();
            return;
          }
          window.setTimeout(() => {
            attempt(tries + 1);
          }, retryDelay(tries));
        };
        const copy = this.copyOf(key);
        const requestId = newRequestId();
        copy.inFlight.add(requestId);
        this.bridge
          .saveConfirmed({
            requestId,
            id: deviceId(key),
            admissionId: null,
            operation,
            version,
            clearRevision,
          })
          .then(
            (result) => {
              if (rejected > 0) {
                appLogger.info("[preferences] confirmed save answered again", {
                  key: storeLabel(key),
                });
                rejected = 0;
              }
              this.settle(key, copy, requestId, result.record);
              this.releaseWriteDrain(key);
              if (result.saved && clearRevision !== this.knownClear) {
                // Saved, then cleared: the record this window holds is not it.
                ended();
              } else if (result.saved) {
                resolve({ saved: true });
              } else if (result.refusal !== undefined) {
                notifyRefusal(key, operation, result.refusal);
                resolve({ saved: false, refusal: result.refusal });
              } else {
                retry();
              }
            },
            (error: unknown) => {
              if (rejected === 0)
                console.warn("[preferences] a confirmed save failed", {
                  key: storeLabel(key),
                  error: loggableDesktopStateIpcError(error),
                });
              else if (rejected % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
                console.warn("[preferences] confirmed save still held", {
                  key: storeLabel(key),
                  retries: rejected,
                  error: loggableDesktopStateIpcError(error),
                });
              rejected += 1;
              this.settle(key, copy, requestId, null);
              this.releaseWriteDrain(key);
              retry();
            },
          );
      };
      attempt(0);
    });
  }

  servesFromLocalStorage = (key: string): boolean => this.localKeys.has(key);

  ledgerHeld(): boolean {
    return this.heldLedger;
  }

  private releaseLedger(): void {
    if (!this.heldLedger) return;
    this.heldLedger = false;
    for (const listener of ledgerReadyListeners) listener();
    this.releaseServedWaiters();
  }

  receive(change: PreferenceChange): void {
    switch (change.kind) {
      case "ledger-ready":
        this.releaseLedger();
        return;
      case "retired":
        // Heard before the snapshot: applied with the scan the open used.
        if (!this.attached) {
          this.earlyRetired.push(...change.keys);
          return;
        }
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
        this.decideHeldOutcome(change);
        if (change.id.accountId !== null) {
          this.receiveAccount(change, change.id.accountId);
        } else {
          this.receiveRecord(change.id, change.record);
          this.releaseWriteDrain(change.id.key);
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

  /** The notice naming a held write's request says what main did with it. */
  private decideHeldOutcome(
    change: Extract<PreferenceChange, { kind: "record" }>,
  ): void {
    const { requestId, applied } = change;
    if (requestId === null || applied === undefined) return;
    const waiter = this.outcomeWaiters.get(requestId);
    if (waiter === undefined) return;
    this.outcomeWaiters.delete(requestId);
    waiter.copy.heldEdits.delete(requestId);
    this.reportOutcome(waiter.key, waiter.edit, applied, waiter.listener);
  }

  /** Apply the newest proven Clear once, even if its notice arrives late. */
  private receiveCleared(revision: number): void {
    if (revision <= this.knownClear) return;
    const advanced = this.retireBeforeClear(revision);
    // Every store resets, one whose record a write after the clear reached
    // before this notice too: what it holds was built before the clear, and
    // it then reads that record afresh.
    this.heardReset(DEVICE_PREFERENCE_KEYS);
    this.announceClear(revision);
    for (const key of DEVICE_PREFERENCE_KEYS) {
      if (advanced.has(key)) continue;
      notify(key, "changed");
      const copy = this.copies.get(key);
      if (copy && copy.served !== null && DRAFT_KEYS.has(key))
        this.rehydrateDraftProjection(key);
    }
    for (const key of DEVICE_PREFERENCE_KEYS) this.releaseWriteDrain(key);
    this.releaseLedger();
    this.releaseServedWaiters();
  }

  /**
   * Retire old writes and stage the records that survived Clear, before the
   * caller resets and rehydrates the stores.
   */
  private retireBeforeClear(revision: number): Set<string> {
    this.clearNotices += 1;
    // Every held write from before this clear began under an earlier one.
    for (const write of this.heldDeviceWrites.splice(0)) write.drop();
    this.pendingAccountEdits = this.pendingAccountEdits.filter((edit) => {
      if (edit.clearRevision >= revision) return true;
      edit.drop();
      return false;
    });
    for (const key of ACCOUNT_PREFERENCE_KEYS)
      removeFromLocalStorage(accountNameOf(key, ANONYMOUS_BUCKET).name);
    if (this.owner.admissionId === null) notifyAccountReset();
    const advanced = new Set<string>();
    for (const key of DEVICE_PREFERENCE_KEYS) {
      // The clear retired every key: one this window served from Local
      // Storage is emptied there, edits made before this notice included, and
      // is the main process's from now on, so later edits outlive the sweep.
      if (this.localKeys.delete(key)) removeFromLocalStorage(key);
      const copy = this.copyOf(key);
      const held = copy.held;
      copy.held = null;
      this.dropHeldEdits(copy);
      // Main refuses unanswered own writes made under the old clear.
      copy.sentEdits.clear();
      copy.inFlight.clear();
      // Stage all surviving records before any store resets or rehydrates.
      if (
        held !== null &&
        held.revision > revision &&
        (held.revision > copy.revision ||
          (held.revision === copy.revision && held.draftProjection === true))
      ) {
        this.acceptServedRecord(key, copy, held);
      } else if (revision > copy.revision) {
        this.reconcilingRecords.delete(key);
        copy.revision = revision;
        copy.served = null;
        advanced.add(key);
      }
      copy.value = copy.served;
    }
    return advanced;
  }

  /** The drafts empty for the clear, then what follows applied clears moves. */
  private announceClear(revision: number): void {
    for (const listener of [...draftsClearListeners]) listener(revision);
    this.knownClear = revision;
    advanceAppliedClear(revision, true);
  }

  private dropHeldEdits(copy: PreferenceCopy): void {
    for (const requestId of copy.heldEdits.keys()) {
      const waiter = this.outcomeWaiters.get(requestId);
      this.outcomeWaiters.delete(requestId);
      waiter?.listener?.(DROPPED);
    }
    copy.heldEdits.clear();
  }

  private receiveRecord(
    id: PreferenceRecordId,
    record: PreferenceRecord,
  ): void {
    if (!this.attached) return;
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
    for (const key of keys)
      this.resets.set(key, (this.resets.get(key) ?? 0) + 1);
    const outer = this.resetting;
    this.resetting = true;
    try {
      for (const key of keys) {
        notify(key, "reset");
        routedBaselines.get(key)?.reset();
      }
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
    // A read or another admission can carry proof of a Clear whose notice
    // this document has yet to receive. Apply it before binding to its records.
    this.receiveCleared(admission.clearRevision ?? 0);
    this.admission = admission;
    observeDesktopAdmission(admission);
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
          const name = accountNameOf(key, owner.accountId).name;
          const copy = this.copies.get(name);
          if (copy !== undefined) this.dropHeldEdits(copy);
          this.copies.delete(name);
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

  /**
   * Held edits follow the binding. An edit goes only on a known different
   * lifetime: another account, or a known write admission other than the one
   * it was made under. An unknown admission keeps it, and an edit made before
   * the binding knew any admission takes the first one it learns.
   */
  private movePendingAccountEdits(previous: AccountCopiesOwner): void {
    const owner = this.owner;
    if (previous.accountId !== owner.accountId) this.lastWriteAdmission = null;
    const known = owner.writeAdmissionId;
    if (known !== null) this.lastWriteAdmission = known;
    this.pendingAccountEdits = this.pendingAccountEdits.filter((edit) => {
      const keep =
        edit.accountId === owner.accountId &&
        (known === null ||
          edit.writeAdmissionId === null ||
          edit.writeAdmissionId === known);
      if (!keep) {
        edit.drop();
        return false;
      }
      if (known !== null) edit.writeAdmissionId = known;
      return true;
    });
  }

  private loadIfDue(): void {
    if (!this.attached) return;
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
        appliedClearRevision: this.knownClear,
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
          if (this.accountLoadRetries > 0)
            appLogger.info("[preferences] account records available again", {});
          this.install(load, result);
          notifyAccountPlacement();
        },
        (error: unknown) => {
          if (this.loading !== load) return;
          this.loading = null;
          if (this.accountLoadRetries === 0)
            console.error(
              "[preferences] could not load the account's records",
              {
                error: loggableDesktopStateIpcError(error),
              },
            );
          else if (
            this.accountLoadRetries % DESKTOP_STATE_FAULT_LOG_EVERY ===
            0
          )
            console.error("[preferences] account records still held", {
              retries: this.accountLoadRetries,
              error: loggableDesktopStateIpcError(error),
            });
          const last = ACCOUNT_LOAD_RETRY_DELAYS_MS.length - 1;
          this.accountLoadDelayed = this.accountLoadRetries > last;
          const delay = retryDelay(this.accountLoadRetries);
          this.accountLoadRetries += 1;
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
   * record, and every edit held for this binding is replayed over it, so an
   * edit made while the load was out survives a healthy answer as it
   * survives a failed one.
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
          : newCopy(formOf(record.value), record.revision),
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
    this.accountLoadRetries = 0;
    this.accountLoadDelayed = false;
    for (const edit of this.pendingAccountEdits.splice(0)) {
      // An edit made under an earlier clear than the install's is dropped.
      if (edit.clearRevision === this.writeClearRevision()) edit.run();
      else edit.drop();
    }
    notifyAccountListeners();
  }

  writeScope(kind: AccountWriteKind): object {
    return kind === "folder-seed"
      ? this.owner.folderSeedScope
      : this.owner.writeScope;
  }

  folderSeedClearRevision(): number {
    return this.knownClear;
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
    return this.copies.get(name.name)?.value?.text() ?? null;
  }

  /** The admission an edit of `name` is written under, or `null` when it stays in memory. */
  private writableUnder(name: AccountName): number | null {
    const bound = this.writerAdmission;
    const current = this.admission;
    return bound !== null &&
      current !== null &&
      bound.accountId === name.bucket &&
      current.accountId === name.bucket &&
      (bound.clearRevision ?? 0) === this.knownClear &&
      (bound.writeAdmissionId ?? bound.admissionId) ===
        (current.writeAdmissionId ?? current.admissionId)
      ? bound.admissionId
      : null;
  }

  writeClearRevision(): number {
    return this.knownClear;
  }

  private holdAccountEdit(
    run: () => void,
    drop: () => void,
    clearRevision: number,
  ): void {
    this.pendingAccountEdits.push({
      accountId: this.owner.accountId,
      writeAdmissionId: this.lastWriteAdmission,
      clearRevision,
      run,
      drop,
    });
  }

  setAccountItem(
    name: AccountName,
    value: string,
    queuedEdit: PreferenceEdit | undefined,
    queuedListener: OutcomeListener | null,
  ): void {
    this.writeAccountItem(name, value, {
      edit: queuedEdit,
      listener: queuedListener,
      clearRevision: this.writeClearRevision(),
    });
  }

  /** As {@link setAccountItem}; `queued.edit` is a held edit replayed. */
  private writeAccountItem(
    name: AccountName,
    value: string,
    queued: BornWrite,
  ): void {
    const {
      edit: queuedEdit,
      listener: queuedListener,
      clearRevision,
    } = queued;
    if (name.bucket === ANONYMOUS_BUCKET) {
      window.localStorage.setItem(name.name, value);
      (queuedEdit === undefined ? currentOutcome : queuedListener)?.({
        outcome: "applied",
      });
      return;
    }
    if (this.owner.accountId !== name.bucket) return;
    const parsed = parseRecordValue(value);
    if (parsed === null) {
      throw new Error(`preference record is not a JSON object: ${name.key}`);
    }
    const listener = queuedEdit === undefined ? currentOutcome : queuedListener;
    const edit = queuedEdit ?? projectedEdit(name.name, parsed);
    if (edit?.fields.length === 0 && edit.operation === undefined) return;
    const copy = this.copyOf(name.name);
    copy.value = withEdit(copy.value, edit, parsed);
    const admissionId = this.writableUnder(name);
    if (admissionId === null) {
      if (edit === undefined) {
        // A held edit is replayed over the installed record: a whole value
        // would overwrite what other windows saved.
        const message = `a held edit of ${name.key} carries no edit`;
        if (strictFieldPolicies) throw new Error(message);
        console.error(`[preferences] ${message}`);
        return;
      }
      this.holdAccountEdit(
        () => {
          this.writeAccountItem(name, value, { edit, listener, clearRevision });
        },
        () => listener?.(DROPPED),
        clearRevision,
      );
      return;
    }
    this.sendWrite(
      {
        key: name.name,
        copy,
        edit,
        local: (current) => withEdit(current, edit, parsed),
        listener,
      },
      (requestId) =>
        this.bridge.setItem({
          requestId,
          id: accountIdOf(name),
          admissionId,
          ...(edit === undefined ? { value: parsed } : { edit }),
          clearRevision,
        }),
    );
  }

  removeAccountItem(name: AccountName): void {
    this.removeAccountRecord(name, this.writeClearRevision());
  }

  private removeAccountRecord(name: AccountName, clearRevision: number): void {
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
      this.holdAccountEdit(
        () => {
          this.removeAccountRecord(name, clearRevision);
        },
        () => undefined,
        clearRevision,
      );
      return;
    }
    const copy = this.copyOf(name.name);
    copy.value = null;
    this.sendWrite(
      {
        key: name.name,
        copy,
        edit: undefined,
        local: () => null,
        listener: null,
      },
      (requestId) =>
        this.bridge.removeItem({
          requestId,
          id: accountIdOf(name),
          admissionId,
          clearRevision,
        }),
    );
  }

  setAccountPins(name: AccountName, pins: AccountPreferencePins): void {
    this.writeAccountPins(name, pins, this.writeClearRevision());
  }

  private writeAccountPins(
    name: AccountName,
    pins: AccountPreferencePins,
    clearRevision: number,
  ): void {
    if (name.bucket === ANONYMOUS_BUCKET) {
      localStorageAccountBackend.setPins(name, pins);
      return;
    }
    if (this.owner.accountId !== name.bucket) return;
    const copy = this.copyOf(name.name);
    const local: LocalWrite = (current) =>
      withMember(current, (record) => withPins(record, pins));
    copy.value = local(copy.value);
    const admissionId = this.writableUnder(name);
    if (admissionId === null) {
      this.holdAccountEdit(
        () => {
          this.writeAccountPins(name, pins, clearRevision);
        },
        () => undefined,
        clearRevision,
      );
      return;
    }
    this.sendWrite(
      { key: name.name, copy, edit: undefined, local, listener: null },
      (requestId) =>
        this.bridge.setPins({
          requestId,
          id: accountIdOf(name),
          admissionId,
          version: pins.version,
          changes: pins.changes,
          clearRevision,
        }),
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

  /**
   * Send a write whose answer may name its outcome. A `held` answer keeps the
   * edit shown over newer records until the notice naming the request
   * decides it.
   */
  private sendWrite(
    write: OutcomeWaiter,
    call: (requestId: string) => Promise<PreferenceWriteResult>,
  ): void {
    const { key, copy, edit, local, listener } = write;
    this.send(key, copy, (requestId) => {
      copy.sentEdits.set(requestId, local);
      return call(requestId).then(
        (result) => {
          // A clear applied since retired it: main dropped or refused it then,
          // whatever this reply, sent before that, says.
          const retired = !copy.sentEdits.delete(requestId);
          if (retired) {
            this.reportOutcome(key, edit, DROPPED, listener);
          } else if (result.outcome === "held") {
            copy.heldEdits.set(requestId, local);
            this.outcomeWaiters.set(requestId, write);
          } else {
            this.reportOutcome(
              key,
              edit,
              {
                outcome: result.outcome ?? "applied",
                ...(result.refusal === undefined
                  ? {}
                  : { refusal: result.refusal }),
              },
              listener,
            );
          }
          return result.record;
        },
        (error: unknown) => {
          // A rejected call applied nothing: the copy goes back to what
          // main served, with this window's other unanswered edits on it.
          copy.sentEdits.delete(requestId);
          this.rebase(key, copy);
          this.reportOutcome(key, edit, NOT_APPLIED, listener);
          throw error;
        },
      );
    });
  }

  private rebase(key: string, copy: PreferenceCopy): void {
    let value = copy.served;
    for (const write of copy.heldEdits.values()) value = write(value);
    for (const write of copy.sentEdits.values()) value = write(value);
    if (sameRecord(value, copy.value) || !DEVICE_KEYS.has(key)) {
      this.show(key, copy, value);
      return;
    }
    copy.value = value;
    if (this.copies.get(key) !== copy) return;
    // A store merges what it reads over what it shows, so it starts again
    // from its defaults: a field only the rejected edit set goes back too.
    const outer = this.resetting;
    this.resetting = true;
    try {
      notify(key, "reset");
    } finally {
      this.resetting = outer;
    }
    if (value !== null) notify(key, "changed");
  }

  private reportOutcome(
    key: string,
    edit: PreferenceEdit | undefined,
    result: PreferenceSendResult,
    listener: OutcomeListener | null,
  ): void {
    if (result.outcome === "refused" && edit?.operation !== undefined) {
      notifyRefusal(
        DEVICE_KEYS.has(key) ? key : policyKey(key),
        edit.operation,
        result.refusal ?? "refused",
      );
    }
    listener?.(result);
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
        this.releaseWriteDrain(key);
      },
      (error: unknown) => {
        console.warn("[preferences] a write failed", {
          key: storeLabel(key),
          error: loggableDesktopStateIpcError(error),
        });
        this.settle(key, copy, requestId, null);
        this.releaseWriteDrain(key);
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
    if (!copy.inFlight.delete(requestId)) return;
    if (record !== null) hold(copy, record);
    if (copy.inFlight.size > 0) return;
    const held = copy.held;
    copy.held = null;
    if (held === null) return;
    if (
      held.revision <= Math.max(copy.revision, this.snapshotRevision) &&
      GUARDED_RECORD_STORES.has(storeLabel(key))
    ) {
      // Main can reject a guarded pin or staging change without advancing
      // the record.
      this.rebase(key, copy);
      return;
    }
    this.applyIfNewer(key, copy, held);
  }

  private applyIfNewer(
    key: string,
    copy: PreferenceCopy,
    record: PreferenceRecord,
  ): void {
    const floor = Math.max(copy.revision, this.snapshotRevision);
    if (record.revision < floor) return;
    if (
      record.revision === floor &&
      !(
        record.draftProjection === true &&
        record.revision === copy.revision &&
        record.revision > this.snapshotRevision
      )
    ) {
      return;
    }
    this.apply(key, copy, record);
  }

  private apply(
    key: string,
    copy: PreferenceCopy,
    record: PreferenceRecord,
  ): void {
    const wasReconciling = this.reconcilingRecords.has(key);
    this.acceptServedRecord(key, copy, record);
    let value = copy.served;
    for (const write of copy.heldEdits.values()) value = write(value);
    this.show(key, copy, value);
    if (wasReconciling && record.reconciling !== true)
      this.releaseServedWaiters();
    if (record.draftProjection === true && this.copies.get(key) === copy)
      this.rehydrateDraftProjection(key);
  }

  private acceptServedRecord(
    key: string,
    copy: PreferenceCopy,
    record: PreferenceRecord,
  ): void {
    if (record.reconciling === true) this.reconcilingRecords.add(key);
    else this.reconcilingRecords.delete(key);
    copy.revision = record.revision;
    copy.served = formOf(record.value);
  }

  private rehydrateDraftProjection(key: string): void {
    const previous = projectingDraftRecord;
    projectingDraftRecord = key;
    try {
      routedBaselines.get(key)?.rehydrate();
    } finally {
      projectingDraftRecord = previous;
    }
  }

  /** Show `value` for `key`, telling the stores that read it. */
  private show(
    key: string,
    copy: PreferenceCopy,
    value: RecordForm | null,
  ): void {
    if (sameRecord(value, copy.value)) return;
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

/** `value` with `edit` applied by the shared rule, or the whole `whole` value. */
function withEdit(
  value: RecordForm | null,
  edit: PreferenceEdit | undefined,
  whole: PreferenceRecordValue | null,
): RecordForm | null {
  if (edit === undefined) return whole === null ? value : new RecordForm(whole);
  const current = value === null ? null : value.record();
  const outcome = preferenceEditOutcome(current, edit);
  return outcome.kind === "applied" ? new RecordForm(outcome.record) : value;
}

function newCopy(value: RecordForm | null, revision: number): PreferenceCopy {
  return {
    value,
    served: value,
    revision,
    inFlight: new Set(),
    held: null,
    heldEdits: new Map(),
    sentEdits: new Map(),
  };
}

function hold(copy: PreferenceCopy, record: PreferenceRecord): void {
  if (copy.held === null || record.revision > copy.held.revision) {
    copy.held =
      copy.held?.draftProjection === true
        ? { ...record, draftProjection: true }
        : record;
    return;
  }
  if (
    record.draftProjection === true &&
    record.revision >= copy.revision &&
    copy.held.draftProjection !== true
  ) {
    copy.held = { ...copy.held, draftProjection: true };
  }
}

function deviceId(key: string): PreferenceRecordId {
  return { key, accountId: null };
}

function newRequestId(): string {
  return crypto.randomUUID();
}

function formOf(value: PreferenceJson | null): RecordForm | null {
  return value === null ? null : new RecordForm(value);
}

/** `value` with one member change applied, or `value` when it changes nothing. */
function withMember(
  value: RecordForm | null,
  change: (record: PreferenceJson | null) => PreferenceJson | null,
): RecordForm | null {
  const current = value === null ? null : value.json();
  const next = change(current);
  return next === null ? value : new RecordForm(next);
}

function parseCopy(copy: PreferenceCopy): PreferenceJson | null {
  return copy.value === null ? null : copy.value.json();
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
 * disk. If the main process cannot be reached, the window serves the defaults
 * and its own edits, holds every write, and asks again (with a fresh scan)
 * until it answers; it never falls back to Local Storage for a routed key.
 */
export async function openDesktopPreferences(
  bridge: DesktopPreferenceBridge,
): Promise<void> {
  desktopBridge = bridge;
  observedDesktopAdmission = null;
  const preferences = new DesktopPreferences(bridge);
  desktopPreferences = preferences;
  bridge.onChange((change) => {
    preferences.receive(change);
  });
  backend = preferences;
  accountBackend = desktopAccountBackend(preferences);
  hearAdmissions(bridge, preferences);
  await preferences.open();
}

/**
 * Feed `listener` every admission the main process publishes, and the current
 * one. Asked after subscribing, so no admission falls between the two; the
 * listener ignores one no newer than an admission it has heard. The read is
 * asked until it answers.
 */
function hearAdmissions(
  bridge: DesktopPreferenceBridge,
  listener: DesktopPreferences,
): void {
  let attempts = 0;
  const hear = (admission: PreferenceAdmission): void => {
    if (desktopBridge !== bridge) return;
    listener.hearAdmission(admission);
  };
  bridge.onAdmission((admission) => {
    hear(admission);
  });
  const query = (): void => {
    if (desktopBridge !== bridge) return;
    void bridge.admission().then(
      (admission) => {
        if (desktopBridge !== bridge) return;
        if (attempts > 0)
          appLogger.info("[preferences] account admission available again", {});
        hear(admission);
      },
      (error: unknown) => {
        if (desktopBridge !== bridge) return;
        if (attempts === 0) {
          console.error("[preferences] could not read the account admission", {
            error: loggableDesktopStateIpcError(error),
          });
          listener.admissionReadFailed();
        } else if (attempts % DESKTOP_STATE_FAULT_LOG_EVERY === 0) {
          console.error("[preferences] account admission still held", {
            retries: attempts,
            error: loggableDesktopStateIpcError(error),
          });
        }
        const delay = retryDelay(attempts);
        attempts += 1;
        window.setTimeout(query, delay);
      },
    );
  };
  query();
}

function desktopAccountBackend(
  preferences: DesktopPreferences,
): AccountPreferenceBackend {
  return {
    getItem: (name) => preferences.getAccountItem(name),
    setItem: (name, value) => {
      preferences.setAccountItem(name, value, undefined, null);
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

/** Main's answer to a Clear, sent once its ledger is proven on disk. */
export interface ProvenDesktopClear {
  readonly requestId: string;
  readonly revision: number;
  /** The admission current once the clear was accepted. */
  readonly admission: PreferenceAdmission;
}

/**
 * Ask main to delete every preference file and retire every routed key, so
 * no Local Storage value is imported afterwards. Resolves once the Clear is
 * proven on disk; rejects when main refused it. Nothing to ask where there
 * is no main process.
 */
export function requestDesktopClear(): Promise<ProvenDesktopClear | null> {
  if (desktopBridge === null) return Promise.resolve(null);
  return desktopBridge.clear({ requestId: newRequestId() });
}

/**
 * A proven Clear's effect on this window: it holds no record and drops any
 * answer to a write sent before the clear.
 */
export function applyDesktopClear(result: ProvenDesktopClear | null): void {
  if (result === null) return;
  const { requestId } = result;
  // A confirmed wipe clears routed local copies, including edits made after startup.
  for (const key of DEVICE_PREFERENCE_KEYS) removeFromLocalStorage(key);
  // The broadcasts say the same, but this window's copy must not wait on
  // them: the steps after this one run before they need arrive.
  // The clear's admission ends the account records either way.
  if (desktopPreferences !== null) {
    desktopPreferences.receive({
      kind: "cleared",
      requestId,
      revision: result.revision,
    });
    desktopPreferences.hearAdmission(result.admission);
  }
}

function scanLocalStorage(): PreferenceImportReport {
  try {
    const values: Record<string, string> = {};
    for (const key of DEVICE_PREFERENCE_KEYS) {
      if (DRAFT_KEYS.has(key)) continue;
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
