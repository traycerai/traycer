/**
 * The desktop state contract: the person's choices that the main process
 * keeps in files under `<userData>/desktop-state/`, and the operations a
 * window uses to read and change them (`window.runnerHost.desktopState`).
 *
 * A record is the object a routed store persists today, in the shape its
 * route declares, carried as parsed JSON. Every request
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
 * What a routed store's record must look like to be saved, loaded or
 * imported; anything else is refused or set aside.
 *
 * - `persist`: a zustand persist record, `{ state: object, version: number }`.
 *   A route with `members` must be one.
 * - `object`: any JSON object.
 */
export type DesktopStateRecordShape = "persist" | "object";

/**
 * One routed store. `key` is the store's Local Storage key today; `file` is
 * the stem of its file name (`<file>.json`, or `<file>.<account hash>.json`
 * for an account-scoped store), lowercase letters, digits and dashes only.
 */
export interface DesktopStateRoute {
  readonly key: string;
  readonly file: string;
  readonly scope: "device" | "account";
  readonly record: DesktopStateRecordShape;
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

/**
 * The account the main process's session holds, under the id it gave that
 * admission. A new id is given every time what an account write may touch
 * changes: the session's account changes (to and from no account included),
 * the account is retired, or a clear is accepted. So an id names one stretch
 * of one account's records. `accountId` is `null` while the session holds
 * none.
 */
export interface DesktopStateAdmission {
  readonly admissionId: number;
  readonly accountId: string | null;
}

export interface DesktopStateLoadAccountRequest {
  readonly requestId: string;
  readonly admissionId: number;
  readonly accountId: string;
  /** The account's own buckets, keyed by routed key, as `open()`'s report. */
  readonly importReport: DesktopStateImportReport;
  /**
   * The account's old email-named buckets, read in the same scan and left in
   * place; `null` when the account has no email to look under.
   */
  readonly emailImport: DesktopStateEmailImport | null;
}

/**
 * An account's old email-named buckets, keyed by routed key. Each is
 * decided once per email, for the first account with that email to load: it
 * fills a key the account has neither a bucket of its own nor a file for,
 * and is otherwise declined. A bucket of the account's own takes precedence.
 */
export interface DesktopStateEmailImport {
  readonly email: string;
  readonly values: Readonly<Record<string, string>>;
}

/**
 * The answer to `loadAccount`.
 *
 * - `loaded`: every account-scoped key's record; the window is now bound to
 *   the account under `admissionId`. `revision` is the main process's
 *   revision when it answered: a change no newer is already in `records`.
 *   `retiredKeys` names the keys whose bucket's move is on disk: only these
 *   may be deleted from Local Storage.
 * - `stale`: the admission is no longer current, or names another account;
 *   `admission` is the current one.
 */
export type DesktopStateLoadAccountResult =
  | {
      readonly kind: "loaded";
      readonly requestId: string;
      readonly admissionId: number;
      readonly accountId: string;
      readonly revision: number;
      readonly records: Readonly<Record<string, DesktopStateRecord>>;
      readonly retiredKeys: readonly string[];
      /** The keys whose email-named bucket, under the request's email, is decided on disk. */
      readonly retiredEmailKeys: readonly string[];
    }
  | {
      readonly kind: "stale";
      readonly requestId: string;
      readonly admission: DesktopStateAdmission;
    };

/**
 * Sent beside every write a window makes (`setItem`, `saveConfirmed` and the
 * member operations): the admission an account record's copy was installed
 * under, or `null` for a device record. The main process refuses an account
 * write whose admission is not current, so a copy from before a switch, a
 * retirement or a clear can never write.
 */
export interface DesktopStateWriteAdmission {
  readonly admissionId: number | null;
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
 * The answer to `removeItem`, once the delete is on disk; a delete not on
 * disk yet rejects and is retried until it is. The caller deletes its Local
 * Storage copy when it asks, whatever the answer; `removeLocalStorage` is
 * always `true`.
 */
export interface DesktopStateRemoveResult {
  readonly requestId: string;
  readonly record: DesktopStateRecord;
  readonly removeLocalStorage: true;
}

/**
 * The answer to `saveConfirmed`. `saved: true` only when the record was still
 * at `baseRevision` and exactly this value is on disk; `record` is then the
 * committed record. Otherwise `record` is the current record, unchanged, and
 * the main process puts it back on disk if the refused value may be there.
 * Nothing is broadcast for a confirmed value before it is on disk.
 */
export interface DesktopStateSaveConfirmedResult {
  readonly requestId: string;
  readonly saved: boolean;
  readonly record: DesktopStateRecord;
}

export interface DesktopStateClearResult {
  readonly requestId: string;
  readonly revision: number;
  /** The admission current once the clear was accepted: the account's records start again under it. */
  readonly admission: DesktopStateAdmission;
}

/**
 * This window retired `accountId`: an explicit sign-out or a dead credential,
 * never a failed attempt. The main process deletes the account's records and
 * ends its admission if it is current.
 */
export interface DesktopStateRetireAccountRequest {
  readonly requestId: string;
  readonly accountId: string;
  /** Captured before the outcome's await. `0` is a credential that never committed. */
  readonly credentialVersion: number;
}

/**
 * Retire the account a locked removal named. The token is the bearer the
 * removal took, so a newer credential of the same account is not ended.
 */
export interface DesktopStateRetireRemovedCredentialRequest {
  readonly requestId: string;
  readonly accountId: string;
  readonly token: string;
}

/** Fence one pending bearer. Does not end a committed session. */
export interface DesktopStateFenceCredentialRequest {
  readonly token: string;
}

/**
 * Pushed to windows after every applied change. `requestId` is the request
 * that caused it, or `null` for a change the main process made itself.
 * `record` and `cleared` for a delete or a clear are sent when it is
 * accepted, before its files are gone. `retired` names device keys newly
 * retired on disk, including after a window's `open()` answered; a window
 * may now delete their Local Storage copies.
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
