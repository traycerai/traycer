/**
 * The desktop state contract: the person's choices that the main process
 * keeps in files under `<userData>/desktop-state/`, and the operations a
 * window uses to read and change them (`window.runnerHost.desktopState`).
 *
 * A record is the object a routed store persists today (zustand's
 * `{ state, version }`), carried as parsed JSON. Every request
 * carries a caller-minted `requestId`, unique across windows, and every
 * result carries the record's `revision`. Revisions come from one counter in
 * the main process, so a larger revision is always a later change, across
 * records and across windows.
 */
import type { JsonValue } from "./window-types";

export type { JsonValue };

/**
 * The member operations a routed store writes by. A store with `null`
 * writes whole records only; the others also accept the one member
 * operation named here, and no generic diff exists.
 *
 * - `surface-host-selection`: set or delete pins in `state.selections`.
 * - `local-snapshot-clears`: set a clear time in `state.clearedAtByScope`.
 * - `seen`: add a mark to `state.seen`, keeping the newest `cap` marks.
 */
export type DesktopStateMembers =
  | { readonly kind: "surface-host-selection" }
  | { readonly kind: "local-snapshot-clears" }
  | { readonly kind: "seen"; readonly cap: number };

/**
 * One routed store. `key` is the store's Local Storage key today; `file` is
 * the stem of its file name (`<file>.json`, or `<file>.<account hash>.json`
 * for an account-scoped store), lowercase letters, digits and dashes only.
 */
export interface DesktopStateRoute {
  readonly key: string;
  readonly file: string;
  readonly scope: "device" | "account";
  readonly members: DesktopStateMembers | null;
}

/**
 * Which record an operation addresses: a device-wide store by its key alone
 * (`accountId: null`), an account-scoped store by its key and the account.
 */
export interface DesktopStateRecordId {
  readonly key: string;
  readonly accountId: string | null;
}

/** A routed store's persisted record: always a JSON object. */
export type DesktopStateRecordValue = { readonly [key: string]: JsonValue };

export interface DesktopStateRecord {
  /** `null` when no record exists: the store uses its defaults. */
  readonly value: DesktopStateRecordValue | null;
  readonly revision: number;
}

/**
 * What a window's scan of Local Storage found for the routed keys that are
 * not retired yet. `values` holds the raw Local Storage string per key that
 * had one; a key it leaves out had none.
 */
export type DesktopStateImportReport =
  | {
      readonly kind: "complete";
      readonly values: Readonly<Record<string, string>>;
    }
  | { readonly kind: "failed" };

export interface DesktopStateOpenRequest {
  readonly requestId: string;
  readonly importReport: DesktopStateImportReport;
}

/**
 * The device-wide snapshot `open()` answers with.
 *
 * - `records`: every device-wide routed key served from the main process,
 *   with its value (a file, an import still being written, or `null`).
 * - `localStorageKeys`: keys still served from Local Storage, because no
 *   complete scan has imported them; the window reads and writes them there,
 *   as today.
 * - `retiredKeys`: keys whose move is on disk. Only these may be deleted from
 *   Local Storage.
 */
export interface DesktopStateSnapshot {
  readonly requestId: string;
  readonly revision: number;
  readonly records: Readonly<Record<string, DesktopStateRecord>>;
  readonly localStorageKeys: readonly string[];
  readonly retiredKeys: readonly string[];
}

export interface DesktopStateSetItemRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly value: DesktopStateRecordValue;
}

export interface DesktopStateRemoveItemRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
}

export interface DesktopStateSaveConfirmedRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly value: DesktopStateRecordValue;
  readonly baseRevision: number;
}

export interface DesktopStatePinChange {
  readonly surfaceKey: string;
  /** `null` deletes the pin. */
  readonly hostId: string | null;
}

/**
 * Member operations. `version` is the store's persist version, used only
 * when no record exists yet and the operation creates one.
 */
export interface DesktopStateSetPinsRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly version: number;
  readonly changes: readonly DesktopStatePinChange[];
}

export interface DesktopStateSetClearTimeRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly version: number;
  /** The store's own per-account-and-host scope key. */
  readonly scopeKey: string;
  readonly clearedAt: number;
}

export interface DesktopStateMarkSeenRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly version: number;
  readonly markKey: string;
  readonly seenAt: number;
}

export interface DesktopStateClearRequest {
  readonly requestId: string;
}

/** The answer to `setItem` and to each member operation. */
export interface DesktopStateWriteResult {
  readonly requestId: string;
  readonly record: DesktopStateRecord;
}

/**
 * The answer to `removeItem`. `removeLocalStorage` tells the caller to delete
 * its Local Storage copy of the key, which is now retired.
 */
export interface DesktopStateRemoveResult {
  readonly requestId: string;
  readonly record: DesktopStateRecord;
  readonly removeLocalStorage: true;
}

/**
 * The answer to `saveConfirmed`. `saved: true` only when the record was still
 * at `baseRevision` and exactly this value is on disk; `record` is then the
 * committed record. Otherwise `record` is the current record, or, for an
 * uncertain commit, the record as read back from disk. Nothing is broadcast
 * for a confirmed value before it is on disk or, uncertain, visible there.
 */
export interface DesktopStateSaveConfirmedResult {
  readonly requestId: string;
  readonly saved: boolean;
  readonly record: DesktopStateRecord;
}

export interface DesktopStateClearResult {
  readonly requestId: string;
  readonly revision: number;
}

/**
 * Pushed to windows after every applied change. `requestId` is the request
 * that caused it, or `null` for a change the main process made itself (an
 * uncertain confirmed save, shown as read back). `retired` names device keys
 * newly retired on disk, including after a window's `open()` answered; a
 * window may now delete their Local Storage copies.
 */
export type DesktopStateChange =
  | {
      readonly kind: "record";
      readonly requestId: string | null;
      readonly id: DesktopStateRecordId;
      readonly record: DesktopStateRecord;
    }
  | {
      readonly kind: "cleared";
      readonly requestId: string;
      readonly revision: number;
    }
  | {
      readonly kind: "retired";
      readonly keys: readonly string[];
    };
