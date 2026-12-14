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
export type {
  DesktopOpeningDraftRequest,
  OpeningDraftResult,
} from "@traycer-clients/shared/opening-chat-draft";
import type { JsonValue } from "./window-types";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
import type {
  PreferenceEdit,
  StagingCutoffs,
} from "@traycer-clients/shared/preference-field-edits";

export type { JsonValue };

/**
 * Additional member operations for routed stores.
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
  readonly draftProjection?: true;
  readonly reconciling?: true;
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
  readonly clearRevision?: number;
  readonly ledgerHeld?: boolean;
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
  /** The unchanged write admission across visibility-only WAL hold and recovery. */
  readonly writeAdmissionId?: number;
  /** The latest clear this admission follows, even before its notice arrives. */
  readonly clearRevision?: number;
  readonly stagingCutoffs?: StagingCutoffs | null;
}

export interface DesktopStateLoadAccountRequest {
  readonly appliedClearRevision: number;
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
      readonly held?: boolean;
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

/**
 * An edit of one record. With `edit`, main applies it to the live record and
 * `value` is ignored; a whole `value` alone is the seed and import path only.
 */
export interface DesktopStateSetItemRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly value?: DesktopStateRecordValue;
  readonly edit?: PreferenceEdit;
  readonly clearRevision?: number;
}

export interface DesktopStateRemoveItemRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  /** The clear this delete was made after; a delete from before a later clear deletes nothing. */
  readonly clearRevision: number;
}

/**
 * A confirmed operation: main applies it to the live record and answers once
 * the result is on disk. `clearRevision` is the clear the operation began
 * under; an older one is refused.
 */
export interface DesktopStateSaveConfirmedRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly operation: DevicePreferenceOperation;
  /** The store's persist version, used only when no record exists yet. */
  readonly version: number;
  readonly clearRevision: number;
}

export interface DesktopStatePinChange {
  readonly surfaceKey: string;
  /** `null` deletes the pin. */
  readonly hostId: string | null;
}

/**
 * Member operations. `version` is the store's persist version, used only
 * when no record exists yet and the operation creates one. `clearRevision` is
 * the clear the operation began after: one from before a later clear is
 * refused.
 */
export interface DesktopStateSetPinsRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly version: number;
  readonly changes: readonly DesktopStatePinChange[];
  readonly clearRevision: number;
}

export interface DesktopStateSetClearTimeRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly version: number;
  /** The store's own per-account-and-host scope key. */
  readonly scopeKey: string;
  readonly clearedAt: number;
  readonly clearRevision: number;
}

export interface DesktopStateMarkSeenRequest {
  readonly requestId: string;
  readonly id: DesktopStateRecordId;
  readonly version: number;
  readonly markKey: string;
  readonly seenAt: number;
  readonly clearRevision: number;
}

export interface DesktopStateClearRequest {
  readonly requestId: string;
}

/**
 * What the main process made of one edit, in the turn it decided it:
 * applied to the live record, a no-op on it, or refused. `refusal` names why;
 * `"lifetime"` is an edit whose clear, admission or record ended first.
 */
export type DesktopStateEditOutcome =
  | { readonly outcome: "applied" }
  | { readonly outcome: "unchanged" }
  | { readonly outcome: "refused"; readonly refusal: string };

/**
 * The answer to `setItem` and to each member operation, in the operation's
 * own turn. `held`: the main process holds the edit until it can judge it,
 * and the requesting window hears its outcome on the record notice that
 * carries its `requestId`. An applied or held edit is the main process's to
 * finish: it is never to be sent again. Whether it is on disk is
 * `awaitDurable`'s answer; a rejected request was never applied.
 */
export interface DesktopStateWriteResult {
  readonly requestId: string;
  readonly record: DesktopStateRecord;
  readonly outcome: "applied" | "unchanged" | "refused" | "held";
  readonly refusal?: string;
}

export interface DesktopStateAwaitDurableRequest {
  readonly requestId: string;
}

/**
 * How an accepted edit ended: `durable` once it is on disk (`record` is then
 * the record on disk), `refused` when it never applied or a delete or clear
 * ended it first.
 */
export interface DesktopStateDurableResult {
  readonly requestId: string;
  readonly outcome: "durable" | "refused";
  readonly record: DesktopStateRecord;
}

/**
 * The answer to `awaitDurable`, which waits for a held or unsaved edit to end.
 * `owed`: its write is failing; the main process keeps the edit and retries,
 * so it is never sent again, and the caller may ask again. `unknown`: the main
 * process has no answer for the request (it was never accepted, or its
 * answer was dropped long ago).
 */
export type DesktopStateAwaitDurableResult =
  | DesktopStateDurableResult
  | {
      readonly requestId: string;
      readonly outcome: "owed";
      readonly record: DesktopStateRecord;
    }
  | { readonly requestId: string; readonly outcome: "unknown" };

/**
 * The answer to `removeItem`, once the delete is on disk; a delete not on
 * disk yet rejects and is retried until it is. The caller deletes its Local
 * Storage copy when it asks, whatever the answer; `removeLocalStorage` is
 * always `true`. `refused: "lifetime"`: the delete was made before a later
 * clear, which already removed what it named, and it deleted nothing.
 */
export interface DesktopStateRemoveResult {
  readonly requestId: string;
  readonly record: DesktopStateRecord;
  readonly removeLocalStorage: true;
  readonly refused?: "lifetime";
}

/**
 * The answer to `saveConfirmed`. `saved: true` only when the operation applied
 * to the live record and the result is on disk; `record` is then the
 * committed record. Otherwise `record` is the current record, unchanged, and
 * the main process puts it back on disk if the refused value may be there.
 * `refusal`: why the operation does not apply to the live record, or
 * `cleared` when it began before the current clear. `saved: false` without a
 * refusal means nothing was applied (`held`: an index hold or an unreadable
 * file; otherwise the write failed) and the caller sends the operation again.
 * Nothing is broadcast for a confirmed value before it is on disk.
 */
export interface DesktopStateSaveConfirmedResult {
  readonly requestId: string;
  readonly saved: boolean;
  readonly record: DesktopStateRecord;
  readonly held?: true;
  readonly refusal?: string;
}

export interface DesktopStateClearResult {
  readonly requestId: string;
  readonly revision: number;
  /** The admission current once the clear was accepted: the account's records start again under it. */
  readonly admission: DesktopStateAdmission;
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
      /**
       * With a `requestId`: what became of that request's edit. Sent in the
       * turn the edit applies or is refused, held edits included, and also
       * when the record did not change.
       */
      readonly applied?: DesktopStateEditOutcome;
    }
  | {
      readonly kind: "cleared";
      readonly requestId: string;
      readonly revision: number;
    }
  | {
      readonly kind: "retired";
      readonly keys: readonly string[];
    }
  | {
      readonly kind: "ledger-ready";
    };
