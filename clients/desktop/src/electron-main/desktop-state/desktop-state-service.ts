import { chatDraftAddressFromKey } from "@traycer-clients/shared/chat-draft-address";
import { persistedComposerDraftId } from "@traycer-clients/shared/legacy-composer-draft-id";
import {
  authoredDraftEditId,
  draftTakeRecordKey,
  sameDraftTakeAddress,
  type AuthoredDraftEdit,
  type DraftTake,
  type DraftTakeAddress,
  type DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import {
  admitAuthoredDraftEdit,
  moveDraftPayload,
  prepareDraftTake,
  type DraftTakeSlot,
} from "./draft-takes";
import {
  accountSendKeys,
  normalizeLegacySendHeaders,
  undeliveredSendAccountHashes,
} from "./undelivered-send-retirement";
import { hasLegacySendPayload } from "@traycer-clients/shared/undelivered-sends-operations";
import {
  type DesktopDraftDelivery,
  parseMirroredDraftRow,
} from "@traycer-clients/shared/landing-send-operations";
import { randomUUID } from "node:crypto";
import {
  credentialAccountHash as accountHash,
  type CredentialAccountRetirement,
  type CredentialRetirementHistory,
} from "@traycer/protocol/config/credentials-wal";
import type {
  RendererAccountRetirement,
  RendererAccountRetirementStatus,
} from "@traycer-clients/shared/auth/account-retirement";
import {
  type PreferenceEdit,
  isFieldRecord,
  type StagingCutoffs,
} from "@traycer-clients/shared/preference-field-edits";
import {
  migratePreferenceState,
  withoutTerminalAgentState,
} from "@/lib/persist/preference-migrations";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import {
  accountPreferenceOperationRoute,
  isAccountPreferenceOperation,
} from "@traycer-clients/shared/account-preference-operations";
import { devicePreferenceOperationKey } from "@traycer-clients/shared/device-preference-operations";
import {
  DRAFT_RECORD_KEYS,
  withMissingDraftEntries,
} from "@traycer-clients/shared/draft-entry-operations";
import {
  LEGACY_FAMILIES,
  legacyBatchSchemas,
  type LegacyFamily,
  type LegacyImportAnswer,
  type LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
import type { PreferenceOperationOutcome } from "@traycer-clients/shared/preference-field-edits";
import {
  jsonValuesEqual,
  landingStagingSlot,
} from "@/stores/worktree/worktree-intent-staging-persisted";
import { preferenceEditOutcome } from "@/lib/persist/apply-preference-operation";
import { mkdir, readdir, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type {
  DesktopStateAwaitDurableRequest,
  DesktopStateAwaitDurableResult,
  DesktopStateChange,
  DesktopStateClearRequest,
  DesktopStateDurableResult,
  DesktopStateEditOutcome,
  DesktopStateEmailImport,
  DesktopStateImportReport,
  DesktopStateMarkSeenRequest,
  DesktopStateOpenRequest,
  DesktopStateRecord,
  DesktopStateRecordId,
  DesktopStateRecordValue,
  DesktopStateRemoveItemRequest,
  DesktopStateRemoveResult,
  DesktopStateRoute,
  DesktopStateSaveConfirmedRequest,
  DesktopStateSaveConfirmedResult,
  DesktopStateSetClearTimeRequest,
  DesktopStateSetItemRequest,
  DesktopStateSetPinsRequest,
  DesktopStateSnapshot,
  DesktopStateWriteResult,
  JsonValue,
} from "../../ipc-contracts/desktop-state-types";
import { parseJsonValue } from "../../ipc-contracts/window-state-parsers";
import { PENDING_INDEX_WRITE_ID } from "./pending-index-write";
import { syncDirectory, writeFileDurably } from "../app/durable-file-write";
import { DRAFT_IMAGES_DIRECTORY_NAME } from "../draft-images/draft-image-store";
import {
  UNDELIVERED_SENDS_CLEARED_BY_STORE,
  type UndeliveredSendsClearFence,
} from "./undelivered-sends-store";
import { LANDING_SENDS_CLEARED_BY_STORE } from "./landing-send-store";
import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";

export const DESKTOP_STATE_DIRECTORY_NAME = "desktop-state";

/** A confirmed operation begun before the current clear. */
const CONFIRMED_CLEARED = "cleared";

const WORKTREE_INTENT_STAGING_FILE = "worktree-intent-staging";
const WORKSPACE_FOLDERS_FILE = "workspace-folders";

const IMPORT_FILE_NAME = "import.json";
const ACCOUNT_RETIREMENT_CUTOFF_PREFIX = "staging-account.";
const IMPORT_STEM = "import";
const FORMAT_VERSION = 1;
const BATCH_MS = 100;
/** The last delay repeats. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000, 30_000];
const OPEN_IMPORT_WAIT_MS = 2_000;
const FILE_STEM_PATTERN = /^[a-z0-9-]+$/;
const ACCOUNT_HASH_LENGTH = 16;
const ACCOUNT_HASH_PATTERN = new RegExp(`^[0-9a-f]{${ACCOUNT_HASH_LENGTH}}$`);
const NO_TIMER: DesktopStateTimer = { cancel: () => undefined };
const CLEAR_STORE = "clear";

/**
 * Refuses an operation on a record by throwing. It runs in the operation's
 * own turn, before anything changes, so it judges the state the operation
 * meets rather than the state when it arrived.
 */
export type DesktopStateAdmit = (id: DesktopStateRecordId) => void;

export interface LandingStagingRetirements {
  retiredState(draftId: string): "retired" | "live" | "unknown";
  retirementReady(): boolean;
  noteServedMirroredDraft?(draftId: string): void;
  onRetirementChange(listener: () => void): () => void;
}

export type LandingStagingPlacement = (
  slot: string,
  pins: ReadonlyMap<string, string>,
) => "shown" | "unshown" | "pending";

export interface LandingStagingReconciliation {
  readonly reconcile: () => void;
  readonly dispose: () => void;
}

const ADMIT_ALL: DesktopStateAdmit = () => undefined;

/** The operations that change a record, each judged by one `DesktopStateAdmit`. */
export interface DesktopStateWrites {
  setItem(
    request: DesktopStateSetItemRequest,
  ): Promise<DesktopStateWriteResult>;
  setPins(
    request: DesktopStateSetPinsRequest,
  ): Promise<DesktopStateWriteResult>;
  setClearTime(
    request: DesktopStateSetClearTimeRequest,
  ): Promise<DesktopStateWriteResult>;
  markSeen(
    request: DesktopStateMarkSeenRequest,
  ): Promise<DesktopStateWriteResult>;
  saveConfirmed(
    request: DesktopStateSaveConfirmedRequest,
  ): Promise<DesktopStateSaveConfirmedResult>;
  removeItem(
    request: DesktopStateRemoveItemRequest,
  ): Promise<DesktopStateRemoveResult>;
}

function landingDraftPickExists(
  value: DesktopStateRecordValue | null,
  draftKey: string,
): boolean {
  const state = value?.state;
  if (!isFieldRecord(state)) return false;
  const settings = state.landingRunSettingsByDraftId;
  return isFieldRecord(settings) && Object.hasOwn(settings, draftKey);
}

/** A window's request for one account's records. */
export interface DesktopStateAccountLoad {
  readonly requestId: string;
  readonly accountId: string;
  readonly landingDraftKeysToPrune?: () => ReadonlySet<string>;
  readonly legacyEmail?: string | null | undefined;
  readonly importReport: DesktopStateImportReport;
  /** As the request's: the old email-named buckets, left in place. */
  readonly emailImport: DesktopStateEmailImport | null;
  /** Run in the load's turn: binds the window to the account, or answers `false` to refuse. */
  readonly admit: () => boolean;
  /** Asked as the answer is built: whether the binding still holds. */
  readonly stillAdmitted: () => boolean;
}

/** An accepted clear, once all of it is on disk. */
export interface DesktopStateClearDone {
  readonly requestId: string;
  readonly revision: number;
}

/** A retirement of one account, from the window that retired it. */
export interface DesktopStateAccountRetirement {
  readonly requestId: string;
  readonly accountId: string;
  readonly retirementId?: string | undefined;
  readonly legacyEmail?: string | null | undefined;
  /** The in-memory fence is live. The first notice also clears renderer buckets. */
  readonly accepted: (firstNotice: boolean) => void;
}

export interface DesktopStateAccountRecords {
  readonly revision: number;
  readonly records: Readonly<Record<string, DesktopStateRecord>>;
  readonly retiredKeys: readonly string[];
  readonly retiredEmailKeys: readonly string[];
  readonly held?: boolean;
}

/** The file operations the service performs; tests wrap it to fail one. */
export interface DesktopStateFs {
  /**
   * Create `path`. Resolves with the first created path when this call made
   * the directory, and with `undefined` when it was already there.
   */
  mkdir(path: string): Promise<string | undefined>;
  readdir(path: string): Promise<readonly string[]>;
  readFile(path: string): Promise<string>;
  /** Write and fsync. */
  writeFile(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  syncDirectory(path: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export const nodeDesktopStateFs: DesktopStateFs = {
  mkdir: (path) => mkdir(path, { recursive: true, mode: 0o700 }),
  readdir: (path) => readdir(path),
  readFile: (path) => readFile(path, "utf8"),
  writeFile: (path, data) => writeFileDurably(path, data, 0o600),
  rename: (from, to) => rename(from, to),
  syncDirectory: (path) => syncDirectory(path),
  unlink: (path) => unlink(path),
};

export interface DesktopStateTimer {
  cancel(): void;
}

export interface DesktopStateClock {
  now(): number;
  schedule(delayMs: number, callback: () => void): DesktopStateTimer;
}

export const systemDesktopStateClock: DesktopStateClock = {
  now: () => Date.now(),
  schedule: (delayMs, callback) => {
    const handle = setTimeout(callback, delayMs);
    return {
      cancel: () => {
        clearTimeout(handle);
      },
    };
  },
};

export interface DesktopStateLogger {
  info(message: string, meta: unknown): void;
  warn(message: string, meta: unknown): void;
  error(message: string, meta: unknown): void;
}

export interface DesktopStateServiceOptions {
  /** `<userData>/desktop-state`. */
  readonly directory: string;
  readonly routes: readonly DesktopStateRoute[];
  readonly fs: DesktopStateFs;
  readonly clock: DesktopStateClock;
  readonly logger: DesktopStateLogger;
  readonly readAccountRetirements?: () => Promise<CredentialRetirementHistory>;
}

/**
 * How one change to a file ended. `uncertain`: the rename or unlink landed
 * but the folder sync failed, so the change is visible without being proven
 * durable.
 */
type WriteOutcome =
  | { readonly kind: "committed" }
  | { readonly kind: "uncertain"; readonly error: unknown }
  | { readonly kind: "failed"; readonly error: unknown };

interface Revisioned {
  readonly value: DesktopStateRecordValue | null;
  readonly revision: number;
}

const DEFAULT_RECORD: Revisioned = { value: null, revision: 0 };

/**
 * One import, shared by every open waiting on it. A timed-out open removes
 * its waiter, so an import that never settles holds nothing of it.
 */
interface PendingImport {
  readonly waiters: Set<() => void>;
}

/** Retry and warning state for one piece of owed work. */
interface WriteStreak {
  retry: DesktopStateTimer | null;
  retryAttempt: number;
  /** In a failure streak, already warned about. */
  failing: boolean;
}

/** What an edit makes of the live record. */
type RecordEditResult =
  | { readonly kind: "set"; readonly value: DesktopStateRecordValue }
  | { readonly kind: "unchanged" | "acknowledged" }
  | { readonly kind: "refused"; readonly refusal: string };

type RecordEdit = (value: DesktopStateRecordValue | null) => RecordEditResult;

/** A held edit refused because its lifetime ended before it could apply. */
const LIFETIME_REFUSAL = "lifetime";
/** A held edit that met a record a newer build wrote. */
const NEWER_FORMAT_REFUSAL = "newer-format";
/** Settled durability answers kept for a late `awaitDurable`. */
const SETTLED_REQUESTS_KEPT = 512;

interface HeldEdit {
  readonly edit: RecordEdit;
  /** `null`: owed edits a refused confirmed save put back, not a request of its own. */
  readonly requestId: string | null;
  readonly admit: () => void;
}

/**
 * One accepted write, from its answer until a caller has read whether it is
 * on disk. `seq` is `null` while the edit is held.
 */
interface OwedRequest {
  readonly unit: RecordUnit;
  seq: number | null;
  settled: DesktopStateDurableResult | null;
  readonly waiters: Array<PromiseWithResolvers<DesktopStateAwaitDurableResult>>;
}

interface RecordUnit extends WriteStreak {
  confirmedFailures: number;
  readonly heldEdits: HeldEdit[];
  /** The requests owed on this record that are not yet settled. */
  readonly unsettled: Set<string>;
  /** Counts the edits applied to `current`; `durableSeq` is the last one on disk. */
  editSeq: number;
  durableSeq: number;
  batch: DesktopStateTimer | null;
  readonly stem: string;
  readonly route: DesktopStateRoute;
  /** The account's own id once an operation has named it; `null` for device records. */
  accountId: string | null;
  /** The Local Storage key this record retires under. */
  readonly retireKey: string;
  /** What windows are served; `value: null` means the store's defaults. */
  current: Revisioned;
  /** What is known to be on disk; `value: null` means no file. */
  durable: Revisioned;
  /**
   * The latest edit is owed to disk.
   */
  dirty: boolean;
  /** Never written this launch: a newer build's file, a read error, or an undiscoverable bucket. */
  blocked: boolean;
  /**
   * Its file could not be read or set aside. Defaults are served and edits
   * held until a retried read decides it; `blocked` stays set meanwhile.
   */
  rereadOwed: boolean;
  /** An accepted scoped cutoff still has a file to unlink. */
  unlinkOwed: boolean;
  /** A startup read fault hid the envelope to compare before cleanup. */
  checkUnlink: boolean;
  /**
   * Named while the folder could not be listed, and not yet read by name by
   * a load of its account: memory only until then, whatever a clear does.
   */
  undiscovered: boolean;
  /** Owned by the files: a scan, a delete or a clear decided it, so Local Storage no longer serves it. */
  scanned: boolean;
  /**
   * Its file holds an import, or a later write of one: the key is retired
   * by the file itself, whatever the ledger says. A file the app wrote
   * without an import is unmarked, and the first complete scan of a launch
   * replaces it with any value Local Storage still holds for its key.
   */
  marked: boolean;
  /**
   * A snapshot this launch told a window to serve this key from Local
   * Storage. It stays there for every window until a delete or clear this
   * process accepts, even once a recovered ledger would decide it.
   */
  servedLocally: boolean;
  /** The import of a scanned value, until its key is retired on disk. */
  importPending: PendingImport | null;
  /**
   * The hash of the email whose named bucket this record imported, or
   * `null`. Sticky like the import mark: written in the record's envelope on
   * every write, a delete's re-creation included, so a load retires that
   * bucket from the file whatever the ledger kept. Retired with the record's
   * own key, held against another account with the email until it is, and
   * no delete unlinks the file before that retirement is on disk.
   */
  emailSource: string | null;
  /**
   * A draft record the pending drafts import has yet to reach durably: its
   * edits are held until the import's write, with its receipt, is on disk.
   */
  legacyApplyOwed: boolean;
}

interface Cutoffs {
  /** Shared sequence for a clear, sign-out, and per-record remove. */
  readonly clearGeneration: number;
  readonly clearCutoff: number;
  readonly recordCutoffs: ReadonlyMap<string, number>;
  readonly accountChoiceCutoffs: ReadonlyMap<string, number>;
  readonly accountRetirements: ReadonlyMap<string, string>;
  /** Names captured by clear so even set-aside and unopened files are swept. */
  readonly clearFiles: readonly string[];
  /** Only IDs and host routes a Clear could not join to the send ledger. */
  /**
   * The clear cutoff when a build whose draft image store follows the ledger
   * first read it: a clear past it was one that store owes a deletion for,
   * though its own record of the deletion never reached its folder. Written
   * by every ledger write, so a clear's own rename carries it.
   */
  readonly draftImagesFrom: number;
  /**
   * Every WAL receipt through this epoch was judged, and the deletes it owed
   * are in this ledger. A WAL that has dropped a receipt past it may have
   * dropped a sign-out this directory never saw.
   */
  readonly receiptsJudgedThrough: number;
  /**
   * After the WAL dropped a receipt no one judged: the accounts proven since,
   * named by a kept receipt or retired after it. Any other account is
   * retired before its records or its Local Storage buckets are served.
   * `null` while no such drop is owed.
   */
  readonly accountsProven: ProvenAccounts | null;
  /**
   * Each legacy family's decision: taken in at `generation`, or retired by
   * the clear of `generation`. A family without one is undecided.
   */
  readonly legacyMarks: ReadonlyMap<LegacyFamily, LegacyMark>;
}

interface LegacyMark {
  readonly generation: number;
  readonly state: "imported" | "retired";
}

/**
 * `prepare` returns the batch to stage, or null to keep it at the source.
 * `apply` fills missing entries and saves the destination's receipt in the
 * same rename. It skips destinations that already have a receipt. It
 * resolves once the batch and receipt are durable, or throws to retry.
 */
export interface LegacyFamilyApplier {
  prepare(batch: JsonValue): Promise<JsonValue | null>;
  apply(batch: JsonValue, generation: number): Promise<void>;
}

/**
 * A pending family's stage: its batch once read; `unread` while a fault
 * keeps it from being read; `undecodable` when it is there and holds no
 * batch this build can read, so its mark is taken back and the source kept.
 */
export type LegacyStage =
  | { readonly kind: "read"; readonly batch: JsonValue }
  | { readonly kind: "unread" }
  | { readonly kind: "undecodable" };

interface StagedLegacySends {
  readonly entries: Readonly<Record<string, string>>;
  readonly generation: number;
}

/** A family whose mark is committed and whose stage is not yet proven gone. */
interface LegacyPending {
  readonly stage: LegacyStage;
  readonly generation: number;
}

/**
 * The accounts proven against a WAL that had dropped every receipt through
 * `through`. A WAL that has dropped no more proves them still.
 */
interface ProvenAccounts {
  readonly through: number;
  readonly accounts: ReadonlySet<string>;
}

interface PendingGap {
  readonly through: number;
  readonly accounts: Set<string>;
}

interface JudgedReceipts {
  readonly pending: readonly CredentialAccountRetirement[];
  /** The epoch every receipt is judged through once `pending`'s deletes are queued. */
  readonly through: number;
}

interface LedgerRead {
  readonly keys: readonly string[];
  readonly cutoffs: Cutoffs;
}

interface ImportLedger extends WriteStreak {
  readonly retired: Set<string>;
  readonly retiredOnDisk: Set<string>;
  cutoffs: Cutoffs;
  blocked: boolean;
  /** The last rename landed. These retirements wait for the directory sync. */
  syncOwed: readonly string[] | null;
}

interface ClearWork extends WriteStreak {
  files: readonly string[];
  /**
   * The folder is listed again before the unlinks: a file written or set
   * aside while the Clear awaited its proof is missing from its listing.
   */
  relistOwed: boolean;
}

export type AccountPreferenceFence =
  | { readonly kind: "retirement"; readonly accountHash: string }
  | { readonly kind: "evidence-changed" };

type AccountRetirementCleanup = (
  hash: string,
  fence: UndeliveredSendsClearFence,
  stagedSends: Map<string, string>,
) => Promise<void> | void;

interface ScopedDelete {
  readonly units: readonly RecordUnit[];
  readonly requestId: string;
  readonly account: {
    readonly hash: string;
    readonly receipt: string | undefined;
  } | null;
}

const EMPTY_CUTOFFS: Cutoffs = {
  clearGeneration: 0,
  clearCutoff: 0,
  recordCutoffs: new Map(),
  accountChoiceCutoffs: new Map(),
  accountRetirements: new Map(),
  clearFiles: [],
  draftImagesFrom: 0,
  legacyMarks: new Map(),
  receiptsJudgedThrough: 0,
  accountsProven: null,
};

const DRAFT_RECORD_KEY_SET: ReadonlySet<string> = new Set(DRAFT_RECORD_KEYS);
/** The families whose data an earlier build kept can name a legacy image. */
const LEGACY_IMAGE_NAMERS: readonly LegacyFamily[] = [
  "drafts",
  "stash",
  "sends",
];

/** A complete scan that found nothing to take in: no proof the source is empty (#4404). */
function legacyBatchEmpty(request: LegacyImportRequest): boolean {
  if (request.scan.kind !== "complete") return true;
  switch (request.family) {
    case "drafts":
      return request.scan.batch.records.every(
        ({ entries }) => entries.length === 0,
      );
    case "sends":
      return !hasLegacySendPayload(request.scan.batch.entries);
    case "images":
      return request.scan.batch.hashes.length === 0;
    case "stash":
      return request.scan.batch.rows.length === 0;
  }
}

function legacyStem(family: LegacyFamily): string {
  return `legacy-${family}.staged`;
}

type ReadResult =
  | { readonly kind: "missing" }
  | {
      readonly kind: "ok";
      readonly body: JsonValue;
      /** The envelope carries the import mark. */
      readonly imported: boolean;
      /** The email hash the envelope says the import came from. */
      readonly importedFrom: string | null;
      /**
       * Writes after an accepted clear carry this. Missing or zero is a
       * file from before that clear.
       */
      readonly generation: number;
      readonly fields: DesktopStateRecordValue;
    }
  | { readonly kind: "unreadable"; readonly reason: string }
  | {
      readonly kind: "newer";
      readonly formatVersion: number;
      readonly generation: number;
    }
  | { readonly kind: "error"; readonly error: unknown };

/**
 * The main process's owner of a person's choices in files: one JSON file per
 * routed store, one per account for an account-scoped store, and
 * `import.json` for the keys whose move from Local Storage is done.
 *
 * Every operation that changes state runs whole, file work included, as one
 * turn of a single lane, in arrival order; timers and retries take turns of
 * their own. Revisions are minted in the turn that publishes them, so a
 * snapshot's revision is below that of every change published after it. An
 * accepted delete or clear is owed work like a write: it is carried to
 * completion by retries and is never rolled back.
 */
export class DesktopStateService {
  private readonly options: DesktopStateServiceOptions;
  private readonly routesByKey = new Map<string, DesktopStateRoute>();
  private readonly heldMirroredDraftRecords = new Set<RecordUnit>();
  private landingStagingRetirements: LandingStagingRetirements | null = null;
  private readonly draftTakeSlots = new Map<string, DraftTakeSlot>();
  private readonly pendingDraftSlots = new Set<string>();
  private readonly takenDraftAddresses = new Map<string, DraftTakeAddress>();
  private readonly admittedDraftEdits = new Map<string, number>();
  private landingStagingPlacement: LandingStagingPlacement | null = null;
  private heldStagingScans: DesktopStateAccountLoad[] = [];
  private stagingWasHeld = false;
  private readonly stagingPublicationOwed = new WeakSet<RecordUnit>();
  /** An observed repoint can arrive after main released the same pick. */
  private readonly releasedStaging = new WeakMap<
    DesktopStateRecordValue,
    { readonly before: DesktopStateRecordValue; readonly slots: Set<string> }
  >();
  private readonly records = new Map<string, RecordUnit>();
  private readonly ledger: ImportLedger = {
    retired: new Set(),
    retiredOnDisk: new Set(),
    cutoffs: EMPTY_CUTOFFS,
    blocked: false,
    syncOwed: null,
    retry: null,
    retryAttempt: 0,
    failing: false,
  };
  private readonly clearWork: ClearWork = {
    files: [],
    relistOwed: false,
    retry: null,
    retryAttempt: 0,
    failing: false,
  };
  /** The folder could not be listed at start: an account's files are found only by name, when it loads. */
  private accountsUndiscovered = false;
  private stagingBucketsDiscovered = false;
  /**
   * A window was told this launch to serve an undecided key from Local
   * Storage, which it does for life: no later scan takes one over, or two
   * windows would serve one key from two places. The next launch imports.
   */
  private importFrozen = false;
  /** Turns queued or running. */
  private pendingTurns = 0;
  private revisionCounter = 0;
  private clearRevision = 0;
  /**
   * A Clear whose ledger rename landed and whose sync is not yet proven.
   * Nothing in memory takes it before `noteLedgerSynced`: cutoffs, retired
   * keys, records and revisions stay as before it, so no reply, notice or
   * snapshot can show it. Meanwhile `clearFence()` is `null` and the Clear's
   * reply waits in `clearProofWaiters`.
   */
  private unprovenClear: {
    readonly keys: readonly string[];
    readonly cutoffs: Cutoffs;
    readonly accept: () => void;
  } | null = null;
  private readonly clearProofWaiters: Array<(revision: number) => void> = [];
  private lane: Promise<void> = Promise.resolve();
  private loaded: Promise<void> | null = null;
  private loadDone = false;
  private tmpCounter = 0;
  private readonly accountOwnerSources = new Set<
    (cutoff: number) => ReadonlySet<string> | null
  >();
  private sharedGapCheckedThrough = 0;
  private readonly accountRetirementCleanups =
    new Set<AccountRetirementCleanup>();
  private readonly scopedDeletes: ScopedDelete[] = [];
  /** Accepted writes by request, until a caller can learn how each ended. */
  private readonly owed = new Map<string, OwedRequest>();
  /** Settled entries of `owed`, oldest first, kept up to a bound. */
  private readonly settledRequests: string[] = [];
  private heldAccountScans: DesktopStateAccountLoad[] = [];
  private readonly accountFences = new Map<string, string>();
  private readonly rendererReceipts = new Map<string, string>();
  private readonly retirementLifetimeListeners = new Set<() => void>();
  private readonly cacheAuthorityListeners = new Set<() => void>();
  private accountEvidenceRead = false;
  private accountEvidenceUnavailable = false;
  private accountReadAttempt = 0;
  /** `ledger.cutoffs` holds what import.json holds, not the defaults it starts from. */
  private ledgerRead = false;
  /** The latest receipts read while the ledger was not known, judged once it is. */
  private deferredReceipts: {
    readonly history: CredentialRetirementHistory;
    readonly observation: number;
  } | null = null;
  /** Receipts judged with their deletes queued through this epoch; written once those commit. */
  private receiptsJudgedThrough = 0;
  /**
   * A gap's proven accounts, judged but not yet written. Kept apart from
   * `ledger.cutoffs`, which an older write in flight replaces with what it
   * captured; the next ledger write that starts after it installs it.
   */
  private pendingGap: PendingGap | null = null;
  /** The dropped-receipt watermark whose unproven accounts are already being retired. */
  /** Credential removals naming a receipt while the ledger was not known, by account. */
  private readonly deferredNotices = new Map<
    string,
    CredentialAccountRetirement
  >();
  private readonly clearNameSources = new Set<() => readonly string[]>();
  private accountObservation = 0;
  private accountRead: {
    readonly observation: number;
    readonly promise: Promise<void>;
  } | null = null;
  private accountReadRetry: DesktopStateTimer | null = null;
  private readonly accountFenceListeners = new Set<
    (fence: AccountPreferenceFence) => void
  >();
  private heldDeviceScan: {
    readonly values: Readonly<Record<string, string>>;
    readonly requestId: string;
  } | null = null;
  /**
   * The latest complete device scan applied, for a record whose file a
   * reread finds gone or sets aside: its key was never decided.
   */
  private lastDeviceScan: {
    readonly values: Readonly<Record<string, string>>;
    readonly requestId: string;
  } | null = null;
  private startupNames: readonly string[] = [];
  /**
   * The families whose stage file the folder listing showed at startup, or
   * `all` when it could not be listed: until the stages are read, each may
   * hold a stage.
   */
  private listedStages: ReadonlySet<LegacyFamily> | "all" = "all";
  /** The stages are read: `legacyPending` is what each family owes. */
  private legacyStagesRead = false;
  private openedWhileLedgerBlocked = false;
  /**
   * Whether `desktop-state` already existed at the first look. A directory
   * this process creates is durable only after its parent is synced, so the
   * name survives power loss. An existing directory keeps the normal path.
   */
  private directoryEntryChecked = false;
  private directoryEntryDurable = false;
  private readonly changeListeners = new Set<
    (change: DesktopStateChange) => void
  >();
  private readonly legacyAppliers = new Map<
    LegacyFamily,
    LegacyFamilyApplier
  >();
  private readonly legacyPending = new Map<LegacyFamily, LegacyPending>();
  private readonly legacyWork: WriteStreak = {
    retry: null,
    retryAttempt: 0,
    failing: false,
  };
  /** A legacy source this launch could not be read whole: image collection holds. */
  private readonly unavailableLegacyScans = new Set<LegacyFamily>();
  private reconcilingWorkspaceFolders = false;

  constructor(options: DesktopStateServiceOptions) {
    this.options = options;
    const stems = new Set<string>([IMPORT_STEM]);
    for (const route of options.routes) {
      if (!FILE_STEM_PATTERN.test(route.file) || stems.has(route.file)) {
        throw new Error(
          `desktop state route has a bad file name: ${route.file}`,
        );
      }
      if (route.members?.kind === "seen" && !(route.members.cap >= 1)) {
        throw new Error(`desktop state route has a bad seen cap: ${route.key}`);
      }
      if (route.members !== null && route.record !== "persist") {
        throw new Error(
          `desktop state route with members must be a persist record: ${route.key}`,
        );
      }
      if (this.routesByKey.has(route.key)) {
        throw new Error(`desktop state route repeats a key: ${route.key}`);
      }
      stems.add(route.file);
      this.routesByKey.set(route.key, route);
      if (route.scope === "device") {
        this.records.set(route.file, newRecordUnit(route, null, route.file));
      }
    }
    this.legacyAppliers.set("drafts", {
      prepare: (batch) => Promise.resolve(batch),
      apply: (batch) => this.applyLegacyDrafts(batch),
    });
  }

  /** Read every file. Runs once, as the first turn, before any window exists. */
  load(): Promise<void> {
    if (this.loaded === null) {
      this.loaded = this.turn(async () => {
        await this.loadFiles();
        this.loadDone = true;
        this.announceRetirementLifetime();
      });
      void this.refreshAccountRetirements("join").catch((error: unknown) => {
        this.options.logger.warn(
          "[desktop-state] could not reconcile account retirements",
          { error: loggableError(error) },
        );
      });
    }
    return this.loaded;
  }

  /**
   * The device-wide snapshot of what windows are served, answered within
   * `OPEN_IMPORT_WAIT_MS` of arrival. A complete import report is applied in
   * a turn of its own, which takes only keys nothing has decided yet. The
   * answer waits for that turn and for every import in flight, its own or
   * another window's, to land until the deadline.
   *
   * The import freezes, synchronously, wherever a window will serve a key
   * nothing has decided from Local Storage: at once for a failed report, and
   * before any answer whose snapshot leaves a key there (a scan that had not
   * started by the deadline, or one a blocked ledger stopped). What a
   * snapshot leaves in Local Storage then stays there for every window this
   * launch; a key a scan already took stays this process's and lands within
   * the bound.
   */
  async open(request: DesktopStateOpenRequest): Promise<DesktopStateSnapshot> {
    const arrivedAt = this.options.clock.now();
    const report = request.importReport;
    if (report.kind === "failed") this.importFrozen = true;
    await this.load();
    const remaining = (): number =>
      Math.max(0, arrivedAt + OPEN_IMPORT_WAIT_MS - this.options.clock.now());
    if (report.kind === "complete") {
      const applied = this.turn(async () => {
        await this.applyScan(report.values, request.requestId);
      });
      if (!(await this.settlesWithin(applied, remaining()))) {
        return this.openAnswer(request.requestId);
      }
    }
    const pending = this.deviceRecords().flatMap((unit) =>
      unit.importPending === null ? [] : [unit.importPending],
    );
    if (pending.length > 0) {
      await this.waitForImports(pending, remaining());
    }
    return this.openAnswer(request.requestId);
  }

  /**
   * The values main serves for the device records under `keys`, accepted
   * edits included, for a reader that must never take an unknown record for
   * an empty one. Throws until the files have loaded, while the import ledger
   * or one of the records is blocked, while an import into one is in flight,
   * and while a window serves one from its Local Storage.
   */
  deviceRecordValues(
    keys: readonly string[],
  ): readonly (DesktopStateRecordValue | null)[] {
    if (!this.loadDone) throw new Error("desktop state has not loaded");
    if (this.ledger.blocked) throw new Error("the import ledger is blocked");
    return keys.map((key) => {
      const route = this.routesByKey.get(key);
      const unit =
        route?.scope === "device" ? this.records.get(route.file) : undefined;
      if (unit === undefined) throw new Error(`not a device record: ${key}`);
      if (unit.blocked) throw new Error(`${key} is blocked`);
      if (unit.importPending !== null) {
        throw new Error(`${key} is importing`);
      }
      if (this.servedFromLocalStorage(unit)) {
        throw new Error(`${key} is served from Local Storage`);
      }
      return unit.current.value;
    });
  }

  /** The snapshot an open answers with, freezing the import if it leaves a key in Local Storage. */
  private openAnswer(requestId: string): DesktopStateSnapshot {
    if (this.ledger.blocked) this.openedWhileLedgerBlocked = true;
    const snapshot = this.snapshot(requestId);
    if (
      snapshot.localStorageKeys.length > 0 ||
      (!this.ledger.blocked && this.servesUnscannedFile())
    ) {
      this.importFrozen = true;
    }
    return snapshot;
  }

  /**
   * The write operations, each refused in its own turn unless `admit` accepts it.
   */
  admitting(
    admit: DesktopStateAdmit,
    pinHostAbsent: (hostId: string) => boolean,
  ): DesktopStateWrites {
    return {
      setItem: (request) => this.setItemIn(request, admit, pinHostAbsent),
      setPins: (request) => this.setPinsIn(request, admit),
      setClearTime: (request) => this.setClearTimeIn(request, admit),
      markSeen: (request) => this.markSeenIn(request, admit),
      saveConfirmed: (request) => this.saveConfirmedIn(request, admit),
      removeItem: (request) => this.removeItemIn(request, admit),
    };
  }

  /**
   * One account's records, or `null` when the load is refused. The window is
   * admitted and the report applied in one turn, which imports each key's
   * Local Storage value once, as `open()` does for device keys, with the old
   * email-named bucket decided as `DesktopStateEmailImport` says. The
   * answer waits for the imports to land until `OPEN_IMPORT_WAIT_MS` after
   * arrival, but never answers before the admission is decided.
   */
  async loadAccount(
    request: DesktopStateAccountLoad,
  ): Promise<DesktopStateAccountRecords | null> {
    const arrivedAt = this.options.clock.now();
    await this.load();
    await this.refreshAccountRetirements("join");
    const decided = Promise.withResolvers<boolean>();
    const discovered = Promise.withResolvers<void>();
    discovered.promise.catch(() => undefined);
    const applied = this.turn(async () => {
      const admitted = request.admit();
      decided.resolve(admitted);
      if (!admitted) {
        discovered.resolve();
        return;
      }
      const email = request.legacyEmail;
      if (email !== undefined && email !== null && email.length > 0) {
        this.retireInMemory([
          accountEmailKey(accountHash(request.accountId), accountHash(email)),
        ]);
      }
      const retiredByName = await this.readUndiscoveredRecords(
        request.accountId,
      );
      discovered.resolve();
      // The ledger and the scan stay inside the open import budget.
      if (retiredByName || this.ledgerOwed()) await this.flushLedger();
      await this.applyAccountScan(request, "initial");
      await this.pruneLandingDraftPicks(request);
    });
    applied.catch((error: unknown) => {
      decided.reject(error);
      discovered.reject(error);
    });
    if (!(await decided.promise)) return null;
    // A record read by name is the account's saved one, not an import: the
    // answer carries it however long the read took, since nothing announces
    // it later.
    await discovered.promise;
    const remaining = (): number =>
      Math.max(0, arrivedAt + OPEN_IMPORT_WAIT_MS - this.options.clock.now());
    if (await this.settlesWithin(applied, remaining())) {
      const pending = this.accountRecords(request.accountId).flatMap((unit) =>
        unit.importPending === null ? [] : [unit.importPending],
      );
      if (pending.length > 0) {
        await this.waitForImports(pending, remaining());
      }
    }
    // The session may have left the account while the imports were written.
    if (!request.stillAdmitted()) return null;
    return this.accountSnapshot(request.accountId, request.emailImport);
  }

  pruneRetiredLandingPicks(readKeys: () => ReadonlySet<string>): void {
    this.runTurn(async () => {
      if (!this.loadDone || readKeys().size === 0) return;
      for (const unit of this.records.values()) {
        if (unit.route.file === "composer-run-settings")
          await this.pruneLandingRecord(unit, readKeys, () => undefined);
      }
    });
  }

  private async pruneLandingDraftPicks(
    request: DesktopStateAccountLoad,
  ): Promise<void> {
    const keys = request.landingDraftKeysToPrune;
    if (keys === undefined || keys().size === 0 || !request.stillAdmitted())
      return;
    const unit = this.writableRecord({
      key: "traycer-gui-app:composer-run-settings",
      accountId: request.accountId,
    });
    await this.pruneLandingRecord(unit, keys, () => {
      if (!request.stillAdmitted())
        throw new Error("landing prune admission ended");
    });
  }

  private async pruneLandingRecord(
    unit: RecordUnit,
    keys: () => ReadonlySet<string>,
    admit: () => void,
  ): Promise<void> {
    if (unit.blocked || this.holdsEdits(unit)) return;
    const fields = [...keys()]
      .filter((key) => landingDraftPickExists(unit.current.value, key))
      .map((key) => ({
        kind: "delete" as const,
        path: ["landingRunSettingsByDraftId", key],
      }));
    if (fields.length === 0) return;
    this.editRecord(
      unit,
      (record) =>
        recordEditResult(
          this.editOutcome(unit, record, { version: 2, fields }),
        ),
      crypto.randomUUID(),
      admit,
    );
    await this.writeRecord(unit);
  }

  /**
   * A snapshot serves a file the app wrote without an import before a scan
   * decided its key. A scan applied after that answer could replace what the
   * window already shows, so the import freezes instead.
   */
  private servesUnscannedFile(): boolean {
    return this.deviceRecords().some(
      (unit) =>
        !unit.scanned &&
        !unit.blocked &&
        !unit.marked &&
        unit.durable.value !== null &&
        !this.isRetired(unit),
    );
  }

  setItem(
    request: DesktopStateSetItemRequest,
  ): Promise<DesktopStateWriteResult> {
    return this.setItemIn(request, ADMIT_ALL, null);
  }

  async legacyLandingEligibility(
    accountId: string,
  ): Promise<"pending" | "retired" | "eligible"> {
    await this.load();
    await this.refreshAccountRetirements("join");
    return this.turn(() =>
      Promise.resolve(this.legacyLandingCutoff(accountId)),
    );
  }

  private legacyLandingCutoff(
    accountId: string,
  ): "pending" | "retired" | "eligible" {
    const cutoff = this.accountChoiceRetirementCutoff(accountId);
    // Only a retirement proven on disk may strip the window file's settings.
    if (cutoff === null || this.ledger.syncOwed !== null) return "pending";
    return this.ledger.cutoffs.clearCutoff > 0 || cutoff > 0
      ? "retired"
      : "eligible";
  }

  /**
   * Import old landing picks where the account has none. `retiredKeys` is
   * read in the import's own turn: a draft removed since `edit` was built has
   * had its pick pruned, and nothing would prune it again.
   */
  async importLegacyLandingPicks(
    accountId: string,
    edit: PreferenceEdit,
    retiredKeys: () => ReadonlySet<string>,
    admitted: () => boolean,
  ): Promise<"durable" | "pending" | "stale" | "retired"> {
    await this.load();
    await this.refreshAccountRetirements("join");
    const attempt = await this.turn(async () => {
      if (!admitted()) return { kind: "stale" } as const;
      const eligibility = this.legacyLandingCutoff(accountId);
      if (eligibility !== "eligible") return { kind: eligibility } as const;
      const unit = this.writableRecord({
        key: "traycer-gui-app:composer-run-settings",
        accountId,
      });
      if (this.holdsEdits(unit) || unit.blocked)
        return { kind: "pending" } as const;
      const retired = retiredKeys();
      const fields = edit.fields.filter(({ path }) => !retired.has(path[1]));
      if (fields.length === 0) return { kind: "durable" } as const;
      const requestId = crypto.randomUUID();
      this.editRecord(
        unit,
        (record) =>
          recordEditResult(this.editOutcome(unit, record, { ...edit, fields })),
        requestId,
        () => {
          if (!admitted() || this.legacyLandingCutoff(accountId) !== "eligible")
            throw new Error("legacy landing admission ended");
        },
      );
      await this.writeRecord(unit);
      return { kind: "applied", requestId, fields } as const;
    });
    if (attempt.kind !== "applied") return attempt.kind;
    const result = await this.awaitDurable({ requestId: attempt.requestId });
    if (!admitted()) return "stale";
    return result.outcome === "durable" &&
      attempt.fields.every(
        (field) =>
          field.kind === "set-if-missing" &&
          landingDraftPickExists(result.record.value, field.path[1]),
      )
      ? "durable"
      : "pending";
  }

  private setItemIn(
    request: DesktopStateSetItemRequest,
    admit: DesktopStateAdmit,
    pinHostAbsent: ((hostId: string) => boolean) | null,
  ): Promise<DesktopStateWriteResult> {
    return this.turn(async () => {
      admit(request.id);
      const unit = this.writableRecord(request.id);
      const { edit, value } = request;
      if (edit === undefined) {
        if (value === undefined) throw new Error("a write needs an edit");
        requireRouteRecord(unit.route, value);
      }
      if (
        request.clearRevision !== undefined &&
        request.clearRevision < this.clearRevision
      ) {
        return this.refuseStale(unit, request.requestId);
      }
      return this.editRecord(
        unit,
        (record) => {
          if (edit !== undefined) {
            if (
              edit.operation?.kind === "pin-prune" &&
              pinHostAbsent?.(edit.operation.hostId) !== true
            ) {
              return { kind: "unchanged" };
            }
            if (
              edit.operation?.kind === "staging-release-observed" &&
              !this.mayReleaseLandingSlot(unit, edit.operation.slot, true)
            ) {
              return { kind: "unchanged" };
            }
          }
          const outcome =
            edit !== undefined
              ? recordEditResult(this.editOutcome(unit, record, edit))
              : value === undefined
                ? { kind: "unchanged" as const }
                : { kind: "set" as const, value };
          if (
            edit?.operation?.kind === "staging-release-observed" &&
            outcome.kind === "refused" &&
            record !== null &&
            this.stagingRetirement(edit.operation.slot) === "live"
          ) {
            const released = this.releasedStaging.get(record);
            if (
              released?.slots.has(edit.operation.slot) === true &&
              recordEditResult(this.editOutcome(unit, released.before, edit))
                .kind === "set"
            ) {
              released.slots.delete(edit.operation.slot);
              return { kind: "acknowledged" };
            }
          }
          if (
            unit.route.file === WORKTREE_INTENT_STAGING_FILE &&
            outcome.kind === "set" &&
            this.writesReleasedStaging(unit, record, outcome.value)
          )
            return { kind: "refused", refusal: LIFETIME_REFUSAL };
          return outcome;
        },
        request.requestId,
        () => admit(request.id),
      );
    });
  }

  private stagingHeld(unit: RecordUnit): boolean {
    return (
      unit.route.file === WORKTREE_INTENT_STAGING_FILE &&
      (this.stagingWasHeld ||
        this.landingStagingRetirements?.retirementReady() === false)
    );
  }

  private stagingRetirement(slot: string): "retired" | "live" | "unknown" {
    const landing = landingStagingSlot(slot);
    return landing === null
      ? "live"
      : (this.landingStagingRetirements?.retiredState(landing.draftId) ??
          "live");
  }

  private mayReleaseLandingSlot(
    unit: RecordUnit,
    slot: string,
    observed: boolean,
  ): boolean {
    if (landingStagingSlot(slot) === null) return observed;
    const retirement = this.stagingRetirement(slot);
    if (retirement === "retired") return true;
    if (retirement === "unknown") return false;
    const pins = this.surfacePinsForHash(
      unit.stem.slice(unit.route.file.length + 1),
    );
    if (pins === null) return false;
    const placement = this.landingStagingPlacement?.(slot, pins) ?? "pending";
    return placement === "unshown" || (placement === "pending" && observed);
  }

  /** Judge every changed slot, including moves and held edit replay. */
  private writesReleasedStaging(
    unit: RecordUnit,
    before: DesktopStateRecordValue | null,
    after: DesktopStateRecordValue,
  ): boolean {
    const previous = asRecordValue(before?.state ?? null);
    const next = asRecordValue(after.state ?? null);
    return ["intentByKey", "consumeIdBySlot"].some((field) => {
      const oldSlots = asRecordValue(previous?.[field] ?? null);
      const newSlots = asRecordValue(next?.[field] ?? null) ?? {};
      return Object.entries(newSlots).some(
        ([slot, value]) =>
          !jsonValuesEqual(oldSlots?.[slot], value) &&
          this.mayReleaseLandingSlot(unit, slot, false),
      );
    });
  }

  /** A failed startup listing can leave staging and pin buckets undiscovered. */
  private async discoverLandingStagingRecords(): Promise<void> {
    if (!this.accountsUndiscovered || this.stagingBucketsDiscovered) return;
    if (this.ledger.blocked) throw new Error("staging ledger is unread");
    const names = await this.listDirectory();
    const routes = this.options.routes.filter(
      (route) =>
        route.file === WORKTREE_INTENT_STAGING_FILE ||
        route.members?.kind === "surface-host-selection",
    );
    for (const route of routes) {
      const prefix = `${route.file}.`;
      for (const name of names) {
        if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
        const hash = name.slice(prefix.length, -".json".length);
        if (!ACCOUNT_HASH_PATTERN.test(hash)) continue;
        const stem = `${prefix}${hash}`;
        const existing = this.records.get(stem);
        if (existing !== undefined && !existing.undiscovered) continue;
        const unit = existing ?? newRecordUnit(route, null, stem);
        this.records.set(stem, unit);
        unit.undiscovered = false;
        unit.blocked = false;
        await this.loadRecord(unit);
      }
    }
    this.stagingBucketsDiscovered = true;
  }

  trackLandingStaging(
    retirements: LandingStagingRetirements,
    placement: LandingStagingPlacement,
  ): LandingStagingReconciliation {
    this.landingStagingRetirements = retirements;
    this.landingStagingPlacement = placement;
    this.stagingWasHeld = !retirements.retirementReady();
    let pending = false;
    let running = false;
    let disposed = false;
    let retry: DesktopStateTimer | null = null;
    let retryAttempt = 0;

    const start = (): void => {
      if (disposed || !pending || running || !retirements.retirementReady())
        return;
      pending = false;
      running = true;
      void this.reconcileLandingStaging().then(
        () => {
          running = false;
          retryAttempt = 0;
          retry?.cancel();
          retry = null;
          start();
        },
        (error: unknown) => {
          running = false;
          if (disposed || retry !== null) {
            start();
            return;
          }
          if (retryAttempt === 0)
            this.options.logger.warn(
              "[desktop-state] landing staging release is pending",
              {
                error: loggableError(error),
              },
            );
          const delay = retryDelay(retryAttempt);
          retryAttempt += 1;
          retry = this.options.clock.schedule(delay, () => {
            retry = null;
            reconcile();
          });
          start();
        },
      );
    };
    const reconcile = (): void => {
      if (!retirements.retirementReady()) this.stagingWasHeld = true;
      pending = true;
      start();
    };
    const reconcileRetirements = (): void => {
      reconcile();
      this.runTurn(async () => {
        for (const unit of this.records.values()) {
          if (mirroredDraftField(unit) === null) continue;
          const before = unit.current;
          const wasHeld = this.heldMirroredDraftRecords.delete(unit);
          if (retirements.retirementReady()) await this.writeRecord(unit);
          const { value } = this.servedRecord(unit, unit.current);
          const isHeld = value !== unit.current.value;
          if (wasHeld || isHeld || before !== unit.current) {
            // A visibility change does not dirty the file, but readers still
            // need a revision newer than any snapshot that served the hold.
            unit.current = { ...unit.current, revision: this.nextRevision() };
            this.publishRecord(null, unit, null, true);
          }
        }
      });
    };
    const stopRetirement = retirements.onRetirementChange(reconcileRetirements);
    reconcileRetirements();
    return {
      reconcile,
      dispose: () => {
        disposed = true;
        retry?.cancel();
        stopRetirement();
      },
    };
  }

  private async reconcileLandingStaging(): Promise<void> {
    if (!this.loadDone) await this.load();
    await this.turn(async () => {
      try {
        await this.discoverLandingStagingRecords();
      } finally {
        if (this.landingStagingRetirements?.retirementReady() !== false) {
          const recovered = this.stagingWasHeld;
          this.stagingWasHeld = false;
          await this.replayStagingScans();
          for (const unit of this.records.values()) {
            if (unit.route.file !== WORKTREE_INTENT_STAGING_FILE) continue;
            if (recovered) this.stagingPublicationOwed.add(unit);
            if (unit.retry === null) await this.writeRecord(unit);
          }
        }
      }
    });
  }

  /** Runs in the record's write turn, including after a deferred read. */
  private reconcileStagingRecord(unit: RecordUnit): void {
    if (
      unit.route.file !== WORKTREE_INTENT_STAGING_FILE ||
      unit.blocked ||
      this.holdsEdits(unit)
    )
      return;
    const before = unit.current.value;
    if (before !== null) {
      const slots = new Set<string>();
      const value = withoutLandingStagingSlots(before, (slot) => {
        if (!this.mayReleaseLandingSlot(unit, slot, false)) return false;
        slots.add(slot);
        return true;
      });
      if (value !== before) {
        this.releasedStaging.delete(before);
        this.releasedStaging.set(value, { before, slots });
        this.applyOrdinary(unit, value);
        this.stagingPublicationOwed.delete(unit);
        this.emitRecord(null, unit);
        return;
      }
    }
    if (this.stagingPublicationOwed.delete(unit)) {
      unit.current = { value: before, revision: this.nextRevision() };
      this.emitRecord(null, unit);
    }
  }

  private surfacePinsForHash(hash: string): ReadonlyMap<string, string> | null {
    const route = this.options.routes.find(
      (candidate) => candidate.members?.kind === "surface-host-selection",
    );
    if (route === undefined) return new Map();
    const unit = this.records.get(`${route.file}.${hash}`);
    if (
      unit === undefined
        ? this.accountsUndiscovered && !this.stagingBucketsDiscovered
        : this.holdsEdits(unit) || unit.blocked
    )
      return null;
    const state = asRecordValue(unit?.current.value?.state ?? null);
    const pins = new Map<string, string>();
    for (const [surfaceKey, hostId] of Object.entries(
      asRecordValue(state?.selections ?? null) ?? {},
    )) {
      if (typeof hostId === "string") pins.set(surfaceKey, hostId);
    }
    return pins;
  }

  /** A write made before the latest clear: refused, and nothing changes. */
  private refuseStale(
    unit: RecordUnit,
    requestId: string,
  ): DesktopStateWriteResult {
    this.owe(unit, requestId, null);
    this.settleRefused(requestId, unit);
    this.publishRecord(
      requestId,
      unit,
      {
        outcome: "refused",
        refusal: LIFETIME_REFUSAL,
      },
      false,
    );
    return {
      requestId,
      record: this.servedRecord(unit, unit.current),
      outcome: "refused",
      refusal: LIFETIME_REFUSAL,
    };
  }

  /**
   * What `edit` does to the live record, after migrating a record of an older
   * version. An operation for another route is refused, and so is a result
   * that is not the route's record.
   */
  private editOutcome(
    unit: RecordUnit,
    record: DesktopStateRecordValue | null,
    edit: PreferenceEdit,
  ): PreferenceOperationOutcome {
    const { operation } = edit;
    if (operation !== undefined) {
      const ownRoute = isAccountPreferenceOperation(operation)
        ? accountPreferenceOperationRoute(operation) === unit.route.file
        : devicePreferenceOperationKey(operation) === unit.route.key;
      if (!ownRoute) return { kind: "refused", reason: "wrong-route" };
    } else if (unit.route.record !== "persist") {
      return { kind: "refused", reason: "wrong-route" };
    }
    // An account operation migrates the record itself.
    const live =
      operation !== undefined && isAccountPreferenceOperation(operation)
        ? record
        : this.migrated(unit, record, edit.version);
    const outcome = preferenceEditOutcome(
      live,
      this.admitMirroredDraftEdits(unit, live, edit),
    );
    if (
      outcome.kind === "applied" &&
      asRouteRecord(unit.route, outcome.record) === null
    ) {
      return { kind: "refused", reason: "invalid-record" };
    }
    return outcome.kind === "applied" && jsonValuesEqual(outcome.record, record)
      ? { kind: "unchanged" }
      : outcome;
  }

  private migrated(
    unit: RecordUnit,
    record: DesktopStateRecordValue | null,
    version: number,
  ): DesktopStateRecordValue | null {
    if (
      unit.route.record !== "persist" ||
      record === null ||
      typeof record.version !== "number" ||
      record.version >= version
    )
      return record;
    const settings = asRecordValue(
      this.records.get("settings")?.current.value?.state ?? null,
    );
    const leftPanel = asRecordValue(
      this.records.get("left-panel")?.current.value?.state ?? null,
    );
    const migrated = migratePreferenceState(
      unit.route.file,
      record.state,
      { from: record.version, to: version },
      { settings, leftPanel },
    );
    const state = asRecordValue(parseJsonValue(migrated) ?? null);
    return state === null ? record : { ...record, state };
  }

  setPins(
    request: DesktopStateSetPinsRequest,
  ): Promise<DesktopStateWriteResult> {
    return this.setPinsIn(request, ADMIT_ALL);
  }

  private setPinsIn(
    request: DesktopStateSetPinsRequest,
    admit: DesktopStateAdmit,
  ): Promise<DesktopStateWriteResult> {
    return this.turn(async () => {
      admit(request.id);
      const unit = this.writableRecord(request.id);
      requireMembers(unit, "surface-host-selection");
      if (request.clearRevision < this.clearRevision)
        return this.refuseStale(unit, request.requestId);
      return this.editRecord(
        unit,
        (value) =>
          editResult(
            updateStateMap(value, request.version, "selections", (map) => {
              for (const change of request.changes) {
                if (change.hostId === null) {
                  delete map[change.surfaceKey];
                } else {
                  map[change.surfaceKey] = change.hostId;
                }
              }
            }),
          ),
        request.requestId,
        () => admit(request.id),
      );
    });
  }

  setClearTime(
    request: DesktopStateSetClearTimeRequest,
  ): Promise<DesktopStateWriteResult> {
    return this.setClearTimeIn(request, ADMIT_ALL);
  }

  private setClearTimeIn(
    request: DesktopStateSetClearTimeRequest,
    admit: DesktopStateAdmit,
  ): Promise<DesktopStateWriteResult> {
    return this.turn(async () => {
      admit(request.id);
      const unit = this.writableRecord(request.id);
      requireMembers(unit, "local-snapshot-clears");
      if (request.clearRevision < this.clearRevision)
        return this.refuseStale(unit, request.requestId);
      return this.editRecord(
        unit,
        (value) =>
          editResult(
            updateStateMap(
              value,
              request.version,
              "clearedAtByScope",
              (map) => {
                map[request.scopeKey] = request.clearedAt;
              },
            ),
          ),
        request.requestId,
        () => admit(request.id),
      );
    });
  }

  markSeen(
    request: DesktopStateMarkSeenRequest,
  ): Promise<DesktopStateWriteResult> {
    return this.markSeenIn(request, ADMIT_ALL);
  }

  private markSeenIn(
    request: DesktopStateMarkSeenRequest,
    admit: DesktopStateAdmit,
  ): Promise<DesktopStateWriteResult> {
    return this.turn(async () => {
      admit(request.id);
      const unit = this.writableRecord(request.id);
      const members = unit.route.members;
      if (members?.kind !== "seen") {
        throw new Error(`${unit.route.key} does not take seen marks`);
      }
      if (request.clearRevision < this.clearRevision)
        return this.refuseStale(unit, request.requestId);
      return this.editRecord(
        unit,
        (value) =>
          editResult(
            updateStateMap(value, request.version, "seen", (map) => {
              if (Object.hasOwn(map, request.markKey)) return;
              const marks: Array<[string, number]> = [
                [request.markKey, request.seenAt],
              ];
              for (const [key, at] of Object.entries(map)) {
                if (typeof at === "number") marks.push([key, at]);
              }
              // Equal timestamps keep the new mark. A stable sort would leave it
              // first, and the tail slice would drop it when the map is at cap.
              const fresh = request.markKey;
              const kept = marks
                .toSorted((left, right) => {
                  if (left[1] !== right[1]) return left[1] - right[1];
                  if (left[0] === fresh) return 1;
                  if (right[0] === fresh) return -1;
                  return 0;
                })
                .slice(Math.max(0, marks.length - members.cap));
              for (const key of Object.keys(map)) delete map[key];
              for (const [key, at] of kept) map[key] = at;
            }),
          ),
        request.requestId,
        () => admit(request.id),
      );
    });
  }

  /** Save at the caller's revision and answer with the record live at the path. */
  saveConfirmed(
    request: DesktopStateSaveConfirmedRequest,
  ): Promise<DesktopStateSaveConfirmedResult> {
    return this.saveConfirmedIn(request, ADMIT_ALL);
  }

  private saveConfirmedIn(
    request: DesktopStateSaveConfirmedRequest,
    admit: DesktopStateAdmit,
  ): Promise<DesktopStateSaveConfirmedResult> {
    return this.turn(async () => {
      admit(request.id);
      const unit = this.writableRecord(request.id);
      if (this.holdsEdits(unit) || unit.blocked) {
        return {
          requestId: request.requestId,
          saved: false,
          held: true,
          record: unit.current,
        };
      }
      // Begun under an earlier clear: the record it was meant for is gone.
      if (request.clearRevision < this.clearRevision) {
        return {
          requestId: request.requestId,
          saved: false,
          record: unit.current,
          refusal: CONFIRMED_CLEARED,
        };
      }
      const applied = this.editOutcome(unit, unit.current.value, {
        version: request.version,
        fields: [],
        operation: request.operation,
      });
      if (applied.kind === "refused") {
        return {
          requestId: request.requestId,
          saved: false,
          record: unit.current,
          refusal: applied.reason,
        };
      }
      if (applied.kind === "unchanged" && unit.current === unit.durable) {
        return {
          requestId: request.requestId,
          saved: true,
          record: unit.current,
        };
      }
      const value =
        applied.kind === "applied" ? applied.record : unit.current.value;
      if (value === null) {
        return {
          requestId: request.requestId,
          saved: true,
          record: unit.current,
        };
      }
      const path = this.pathOf(unit.stem);
      const previous = await this.readExistingText(path);
      if (previous.kind === "error") {
        this.noteConfirmedFailure(unit, previous.error);
        return {
          requestId: request.requestId,
          saved: false,
          record: unit.current,
        };
      }
      const marked = this.marks(unit);
      const text = envelopeText(
        value,
        marked,
        unit.emailSource,
        this.ledger.cutoffs.clearGeneration,
      );
      const outcome = await this.writeStemFile(unit.stem, text);
      if (outcome.kind === "failed") {
        this.noteConfirmedFailure(unit, outcome.error);
        return {
          requestId: request.requestId,
          saved: false,
          record: unit.current,
        };
      }
      if (outcome.kind === "uncertain") {
        const rollback =
          previous.text === null
            ? await this.unlinkStemFile(path)
            : await this.writeStemFile(unit.stem, previous.text);
        const live = await this.readExistingText(path);
        // If the read also faults, the atomic operation's phase identifies the live bytes.
        let liveText = live.kind === "text" ? live.text : previous.text;
        if (live.kind === "error" && rollback.kind === "failed")
          liveText = text;
        if (liveText !== text) {
          const old = liveText === null ? null : parseEnvelope(liveText);
          const value =
            old?.kind === "ok" && old.generation >= this.cutoffFor(unit)
              ? asRouteRecord(unit.route, old.body)
              : null;
          // The owed edits go back to disk as one held restore; their
          // requests stay owed until that write lands.
          if (unit.dirty && unit.current.value !== null) {
            const held = unit.current.value;
            unit.heldEdits.push({
              edit: () => ({ kind: "set", value: held }),
              requestId: null,
              admit: () => admit(request.id),
            });
          }
          const changed =
            unit.current.value !== unit.durable.value ||
            liveText !== previous.text;
          if (changed) unit.current = { value, revision: this.nextRevision() };
          unit.durable = unit.current;
          unit.dirty = false;
          if (unit.heldEdits.length > 0) {
            this.scheduleRetry(unit, () => this.writeRecord(unit));
          }
          this.noteConfirmedFailure(unit, outcome.error);
          if (changed) this.emitRecord(request.requestId, unit);
          return {
            requestId: request.requestId,
            saved: false,
            record: unit.current,
          };
        }
        // Live at the path but not proven durable: served, rewritten until
        // proven, and not answered as saved. It supersedes held restores as
        // a committed save does, so the rewrite cannot put one back over it.
        unit.current = { value, revision: this.nextRevision() };
        unit.dirty = true;
        this.dropHeldEdits(unit);
        this.scheduleRetry(unit, () => this.writeRecord(unit));
        this.noteConfirmedFailure(unit, outcome.error);
        this.emitRecord(request.requestId, unit);
        return {
          requestId: request.requestId,
          saved: false,
          record: unit.current,
        };
      }
      this.noteRecovery(unit, unit.route.key);
      if (unit.confirmedFailures > 0) {
        this.options.logger.info(
          "[desktop-state] confirmed change saved again",
          {
            store: unit.route.key,
          },
        );
        unit.confirmedFailures = 0;
      }
      unit.current = { value: value, revision: this.nextRevision() };
      unit.durable = unit.current;
      unit.dirty = false;
      unit.unlinkOwed = false;
      this.dropHeldEdits(unit);
      unit.editSeq += 1;
      this.settleDurable(unit, unit.editSeq);
      cancelTimers(unit);
      await this.retireAfterCommit(unit, marked);
      this.emitRecord(request.requestId, unit);
      return {
        requestId: request.requestId,
        saved: true,
        record: unit.current,
      };
    });
  }

  /**
   * Stage the cutoff and serve defaults once its ledger rename lands. The
   * caller waits for sync and unlink, which are retried if still owed.
   */
  removeItem(
    request: DesktopStateRemoveItemRequest,
  ): Promise<DesktopStateRemoveResult> {
    return this.removeItemIn(request, ADMIT_ALL);
  }

  private removeItemIn(
    request: DesktopStateRemoveItemRequest,
    admit: DesktopStateAdmit,
  ): Promise<DesktopStateRemoveResult> {
    return this.turn(async () => {
      admit(request.id);
      const unit = this.loadedRecord(request.id);
      // A delete from before a clear has nothing left to delete; what the
      // record holds now was written after that clear.
      if (request.clearRevision < this.clearRevision) {
        return {
          requestId: request.requestId,
          record: unit.current,
          removeLocalStorage: true,
          refused: "lifetime",
        };
      }
      const deletion: ScopedDelete = {
        units: [unit],
        requestId: request.requestId,
        account: null,
      };
      this.queueDelete(deletion);
      await this.flushLedger();
      if (this.ledger.blocked) {
        throw new Error("desktop state cannot save retired keys this launch");
      }
      if (
        this.scopedDeletes.includes(deletion) ||
        this.ledger.syncOwed !== null
      ) {
        throw new Error("desktop state could not save the retired keys");
      }
      if (unit.unlinkOwed) {
        throw new Error(`desktop state could not delete ${unit.route.key} yet`);
      }
      return {
        requestId: request.requestId,
        record: unit.current,
        removeLocalStorage: true,
      };
    });
  }

  /**
   * The explicit reset: retire every routed key, serve and broadcast the
   * defaults for every record ("cleared"), and owe the deletion of every file
   * the folder lists now, set-aside and blocked ones included.
   *
   * Main takes the Clear only once its ledger is proven on disk: before
   * then no record, revision or cutoff changes, so nothing any window reads
   * shows it, and the stores outside the routes hold (`clearFence()`). At
   * proof the Clear draws its revision, resets every record, sends `cleared`
   * and replies. Checked unlinks stay owed and retry independently of the
   * reply.
   *
   * One Clear is unproven at a time. A Clear asked meanwhile waits for that
   * proof, then runs as its own, so every reply carries a revision only it
   * was proven at: each authorizes one sweep of the shared storage.
   */
  async clear(
    request: DesktopStateClearRequest,
  ): Promise<DesktopStateClearDone> {
    for (;;) {
      const proven = await this.turn(() =>
        this.unprovenClear === null
          ? this.clearInTurn(request)
          : Promise.resolve(null),
      );
      if (proven !== null) {
        return {
          requestId: request.requestId,
          revision: await proven.revision,
        };
      }
      await this.nextClearProof();
    }
  }

  /** Resolves once the unproven Clear is taken, with its revision. */
  private nextClearProof(): Promise<number> {
    return new Promise((resolve) => {
      this.clearProofWaiters.push(resolve);
    });
  }

  private async clearInTurn(
    request: DesktopStateClearRequest,
  ): Promise<{ readonly revision: Promise<number> }> {
    this.requireLoaded();
    const files = await this.listClearedFiles();
    const recovered = this.ledger.blocked ? await this.readLedger() : null;
    if (this.ledger.blocked && recovered === null) {
      throw new Error("desktop state cannot save retired keys; not cleared");
    }
    if (recovered !== null) {
      this.rememberLedgerRead(recovered);
      await this.readLegacyStages();
    }
    const keys = this.options.routes.map((route) =>
      route.scope === "device" ? route.key : everyAccountRetireKey(route),
    );
    for (const unit of this.records.values()) {
      keys.push(unit.retireKey, ...emailSourceKeys(unit));
    }
    for (const deletion of this.scopedDeletes) {
      for (const unit of deletion.units) keys.push(unit.retireKey);
    }
    const previous = this.ledger.cutoffs;
    const generation = previous.clearGeneration + 1;
    const accountRetirements = new Map(previous.accountRetirements);
    const accountChoiceCutoffs = new Map(previous.accountChoiceCutoffs);
    const clearedAccounts: string[] = [];
    const covered: ScopedDelete[] = [];
    for (const deletion of [...this.scopedDeletes]) {
      const { account } = deletion;
      if (
        account === null ||
        (account.receipt !== undefined &&
          previous.accountRetirements.get(account.hash) === account.receipt)
      ) {
        covered.push(deletion);
        continue;
      }
      if (!(await this.cleanupSharedAccountRecords(account.hash, previous)))
        continue;
      covered.push(deletion);
      accountChoiceCutoffs.set(account.hash, generation);
      if (account.receipt !== undefined)
        accountRetirements.set(account.hash, account.receipt);
      clearedAccounts.push(account.hash);
    }
    // Clear leaves standalone account choices (the preferred host) on disk,
    // so a WAL gap's fence outlives it; each account this clear retires
    // joins the proven set.
    const { gap, proven, size } = this.provenToWrite(
      previous.accountsProven,
      clearedAccounts,
    );
    // A sign-out still held or queued during the commit is retried on top.
    const outcome = await this.commitClear(
      keys,
      {
        clearGeneration: generation,
        clearCutoff: generation,
        recordCutoffs: new Map(),
        accountChoiceCutoffs,
        accountRetirements,
        clearFiles: files,
        draftImagesFrom: previous.draftImagesFrom,
        receiptsJudgedThrough: previous.receiptsJudgedThrough,
        accountsProven: proven,
        legacyMarks: this.retiredUndecided(
          this.ledger.cutoffs.legacyMarks,
          generation,
        ),
      },
      () => {
        this.settleGap(gap, size);
        this.legacyPending.clear();
        this.legacyStagesRead = true;
        cancelRetry(this.legacyWork);
        this.acceptClear(
          request.requestId,
          this.nextRevision(),
          files,
          covered,
        );
      },
    );
    if (outcome.kind === "failed") {
      throw new Error(
        "desktop state could not save the retired keys; not cleared",
        {
          cause: outcome.error,
        },
      );
    }
    // An unproven Clear replies at its proof.
    const revision =
      this.unprovenClear === null
        ? Promise.resolve(this.clearRevision)
        : this.nextClearProof();
    await this.finishClear();
    // A clear that read a blocked ledger has made it known, once proven.
    if (this.unprovenClear === null) await this.judgeDeferredReceipts();
    if (this.ledgerOwed()) await this.flushLedger();
    return { revision };
  }

  private acceptClear(
    requestId: string,
    revision: number,
    files: readonly string[],
    covered: readonly ScopedDelete[],
  ): void {
    this.clearRevision = revision;
    this.draftTakeSlots.clear();
    this.pendingDraftSlots.clear();
    this.takenDraftAddresses.clear();
    this.admittedDraftEdits.clear();
    this.ledger.blocked = false;
    this.startupNames = [];
    this.heldAccountScans.length = 0;
    this.heldStagingScans.length = 0;
    this.heldDeviceScan = null;
    for (const unit of this.records.values()) {
      // Until a by-name read, an unlisted bucket still owns no file.
      if (!unit.undiscovered) unit.blocked = false;
      this.dropHeldEdits(unit);
      this.acceptDelete(unit, revision);
      unit.unlinkOwed = false;
      unit.checkUnlink = false;
    }
    this.clearWork.files = files;
    this.emit({ kind: "cleared", requestId, revision });
    for (const deletion of covered) {
      const queued = this.scopedDeletes.indexOf(deletion);
      if (queued !== -1) this.scopedDeletes.splice(queued, 1);
      this.releaseAccountFence(deletion);
    }
    this.announceCacheAuthority();
    for (const resolve of this.clearProofWaiters.splice(0)) resolve(revision);
  }

  onAccountOwnerDiscovery(
    discover: (cutoff: number) => ReadonlySet<string> | null,
  ): () => void {
    this.accountOwnerSources.add(discover);
    return () => this.accountOwnerSources.delete(discover);
  }

  /** Shared files must finish their scoped cleanup before a WAL receipt is recorded. */
  onAccountRetirementCleanup(cleanup: AccountRetirementCleanup): () => void {
    this.accountRetirementCleanups.add(cleanup);
    return () => this.accountRetirementCleanups.delete(cleanup);
  }

  private async cleanupSharedAccountRecords(
    hash: string,
    cutoffs: Cutoffs,
  ): Promise<boolean> {
    const fence = {
      revision: this.clearRevision,
      generation: cutoffs.clearGeneration,
      cutoff: cutoffs.clearCutoff,
    };
    try {
      const pending = await this.readStagedLegacySendsForRetirement();
      const stagedSends = new Map(Object.entries(pending?.entries ?? {}));
      normalizeLegacySendHeaders(stagedSends);
      for (const key of accountSendKeys(stagedSends, new Set([hash])))
        stagedSends.delete(key);
      await this.removeAccountFileCopies(hash);
      for (const cleanup of this.accountRetirementCleanups)
        await cleanup(hash, fence, stagedSends);
      if (pending !== null)
        await this.saveRetiredLegacySends(pending, stagedSends);
      return true;
    } catch (error) {
      this.noteOutcome(this.ledger, IMPORT_FILE_NAME, {
        kind: "failed",
        error,
      });
      return false;
    }
  }

  private async removeAccountFileCopies(hash: string): Promise<void> {
    const sendPrefix = `${legacyStem("sends")}.`;
    const prefixes = [...this.routesByKey.values()]
      .filter(({ scope }) => scope === "account")
      .map(({ file }) => `${file}.${hash}.`);
    let removed = false;
    for (const name of await this.listDirectory()) {
      if (
        (name.startsWith(sendPrefix) && name.endsWith(".tmp")) ||
        prefixes.some(
          (prefix) =>
            name.startsWith(prefix) &&
            (name.endsWith(".tmp") ||
              (name.startsWith(`${prefix}unreadable-`) &&
                name.endsWith(".json"))),
        )
      ) {
        await this.unlinkIfPresent(join(this.options.directory, name));
        removed = true;
      }
    }
    // The cutoff write syncs this same directory. On retry a missing copy
    // still precedes the proof of the cutoff.
    if (removed) {
      const outcome = await this.syncFolder();
      if (outcome.kind !== "committed")
        throw new Error("could not retire account file copies", {
          cause: outcome.error,
        });
    }
  }

  /** Renew account admissions as credential evidence changes what may be served. */
  onAccountFence(
    listener: (fence: AccountPreferenceFence) => void,
  ): () => void {
    this.accountFenceListeners.add(listener);
    return () => {
      this.accountFenceListeners.delete(listener);
    };
  }

  async rendererAccountRetirements(): Promise<
    readonly RendererAccountRetirementStatus[] | null
  > {
    await this.load();
    if (
      this.ledger.blocked ||
      this.accountEvidenceUnavailable ||
      (this.options.readAccountRetirements !== undefined &&
        !this.accountEvidenceRead)
    )
      return null;
    const receipts = new Map(this.ledger.cutoffs.accountRetirements);
    for (const [hash, id] of this.rendererReceipts) receipts.set(hash, id);
    return Array.from(receipts, ([accountHash, id]) => ({
      accountHash,
      id,
      emailHashes: this.accountEmailHashes(accountHash),
      pending: !this.ledger.retired.has(
        rendererReceiptKey({ accountHash, id }),
      ),
    }));
  }

  accountRetirementReceipt(accountId: string): string | null {
    const hash = accountHash(accountId);
    return (
      this.rendererReceipts.get(hash) ??
      this.ledger.cutoffs.accountRetirements.get(hash) ??
      null
    );
  }

  /** A per-account retirement cutoff that survives a global clear. */
  accountChoiceRetirementCutoff(accountId: string): number | null {
    const hash = accountHash(accountId);
    if (!this.accountCutoffsReadable() || this.accountFences.has(hash)) {
      return null;
    }
    if (this.accountUnproven(hash)) {
      // Not known until it is retired; a choice made after that is kept.
      this.retireUnproven(hash);
      return null;
    }
    const { accountChoiceCutoffs, accountRetirements } = this.ledger.cutoffs;
    // Older builds compacted the scoped cutoffs on Clear but kept receipts.
    return (
      accountChoiceCutoffs.get(hash) ?? (accountRetirements.has(hash) ? 1 : 0)
    );
  }

  sharedAccountRecordsReady(): boolean {
    return this.accountCutoffsReadable() && this.accountFences.size === 0;
  }

  /** Legacy sends can have arrived before either a known retirement or a WAL gap. */
  legacySendAccountsToRetire(
    entries: ReadonlyMap<string, string>,
  ): ReadonlySet<string> {
    const { accountChoiceCutoffs, accountRetirements } = this.ledger.cutoffs;
    const retired = new Set([
      ...accountChoiceCutoffs.keys(),
      ...accountRetirements.keys(),
    ]);
    for (const hash of undeliveredSendAccountHashes(entries)) {
      if (this.accountUnproven(hash)) retired.add(hash);
    }
    return retired;
  }

  private accountCutoffsReadable(): boolean {
    return (
      this.loadDone &&
      !this.ledger.blocked &&
      !this.accountEvidenceUnavailable &&
      (this.accountEvidenceRead ||
        this.options.readAccountRetirements === undefined)
    );
  }

  onRetirementLifetimeChanged(listener: () => void): () => void {
    this.retirementLifetimeListeners.add(listener);
    return () => {
      this.retirementLifetimeListeners.delete(listener);
    };
  }

  private announceRetirementLifetime(): void {
    for (const listener of this.retirementLifetimeListeners) listener();
    this.announceCacheAuthority();
  }

  /**
   * The generation an account's caches are kept in now: past both its own
   * retirement cutoff and the last Clear's, so either one ends what was kept
   * before it. `null` while that is not proven on disk: the ledger is unread,
   * blocked or its rename unsynced, the account's WAL evidence is unread, or a
   * retirement of the account is queued. A cache granted a generation the
   * ledger could still lose to a power cut could come back after it.
   */
  accountCacheGeneration(accountId: string): number | null {
    const choice = this.accountChoiceRetirementCutoff(accountId);
    if (choice === null || this.ledger.syncOwed !== null) return null;
    return Math.max(this.ledger.cutoffs.clearCutoff, choice);
  }

  /**
   * The newest cache generation the ledger has issued and proven on disk, or
   * `null` while it is unread, blocked or its rename unsynced. Every Clear or
   * account retirement issues the next one, so no account's
   * {@link accountCacheGeneration} moves to a value at or below what this
   * answered before.
   */
  issuedAccountCacheGeneration(): number | null {
    if (!this.loadDone || this.ledger.blocked || this.ledger.syncOwed !== null)
      return null;
    return this.ledger.cutoffs.clearGeneration;
  }

  /**
   * Every cache generation of `hash` below this one is retired, as proven on
   * disk; `null` while nothing is proven. Unread WAL evidence can only raise
   * the floor, so it holds no deletion back.
   */
  provenAccountCacheFloor(hash: string): number | null {
    if (!this.loadDone || this.ledger.blocked || this.ledger.syncOwed !== null)
      return null;
    const { clearCutoff, accountChoiceCutoffs, accountRetirements } =
      this.ledger.cutoffs;
    return Math.max(
      clearCutoff,
      accountChoiceCutoffs.get(hash) ?? (accountRetirements.has(hash) ? 1 : 0),
    );
  }

  /** Hear every change to what {@link accountCacheGeneration} or the floor may answer. */
  onCacheAuthorityChanged(listener: () => void): () => void {
    this.cacheAuthorityListeners.add(listener);
    return () => {
      this.cacheAuthorityListeners.delete(listener);
    };
  }

  private announceCacheAuthority(): void {
    for (const listener of [...this.cacheAuthorityListeners]) listener();
  }

  stagingCutoffs(): StagingCutoffs | null {
    if (this.ledger.blocked || !this.loadDone) return null;
    const { clearCutoff, recordCutoffs } = this.ledger.cutoffs;
    const prefix = ACCOUNT_RETIREMENT_CUTOFF_PREFIX;
    const accounts = Object.fromEntries(
      [...recordCutoffs].flatMap(([key, cutoff]) =>
        key.startsWith(prefix) ? [[key.slice(prefix.length), cutoff]] : [],
      ),
    );
    const pendingAccounts = [...this.accountFences.keys()];
    return {
      global: clearCutoff,
      accounts,
      ...(pendingAccounts.length === 0 ? {} : { pendingAccounts }),
    };
  }

  acknowledgeRendererRetirements(
    receipts: readonly RendererAccountRetirement[],
  ): void {
    for (const receipt of receipts) {
      const latest =
        this.rendererReceipts.get(receipt.accountHash) ??
        this.ledger.cutoffs.accountRetirements.get(receipt.accountHash);
      if (latest !== receipt.id) continue;
      const key = rendererReceiptKey(receipt);
      const prefix = rendererReceiptPrefix(receipt.accountHash);
      for (const saved of this.ledger.retired) {
        if (saved !== key && saved.startsWith(prefix))
          this.ledger.retired.delete(saved);
      }
      this.retireInMemory([key]);
    }
    if (this.ledgerOwed()) this.runTurn(() => this.flushLedger());
  }

  private accountEmailHashes(hash: string): readonly string[] {
    const prefix = `account-email.${hash}.`;
    return [...this.ledger.retired]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
  }

  /**
   * Apply a coherent watcher snapshot before clients can adopt the credential
   * that followed it. The synchronous fences cover an already-bound window.
   */
  observeAccountRetirements(
    history: CredentialRetirementHistory | null,
  ): Promise<void> {
    this.accountObservation += 1;
    if (history === null) {
      this.holdAccountEvidence(null);
      return Promise.resolve();
    }
    return this.reconcileAccountRetirements(history);
  }

  /** Join the startup WAL read before shared account records are served. */
  loadAccountRetirements(): Promise<void> {
    return this.refreshAccountRetirements("join");
  }

  /** Admission also checks the WAL when the watcher has not delivered yet. */
  private refreshAccountRetirements(mode: "join" | "retry"): Promise<void> {
    const read = this.options.readAccountRetirements;
    if (read === undefined) return Promise.resolve();
    const observation = this.accountObservation;
    if (mode === "join" && this.accountRead?.observation === observation) {
      return this.accountRead.promise;
    }
    const current = (): boolean =>
      this.accountRead?.promise === reading &&
      observation === this.accountObservation;
    const replacement = (): Promise<void> | undefined =>
      this.accountRead?.promise === reading
        ? undefined
        : this.accountRead?.promise;
    const reading = Promise.resolve()
      .then(read)
      .then(
        (history) =>
          current() ? this.reconcileAccountRetirements(history) : replacement(),
        (error: unknown) => {
          if (!current()) return replacement();
          this.accountObservation += 1;
          this.holdAccountEvidence(error);
        },
      )
      .finally(() => {
        if (this.accountRead?.promise === reading) this.accountRead = null;
      });
    this.accountRead = { observation, promise: reading };
    return reading;
  }

  private holdAccountEvidence(error: unknown): void {
    if (!this.accountEvidenceUnavailable) {
      this.accountEvidenceUnavailable = true;
      this.announceRetirementLifetime();
      for (const listener of this.accountFenceListeners)
        listener({ kind: "evidence-changed" });
      this.options.logger.warn(
        "[desktop-state] could not read account retirements; using account defaults",
        { error: loggableError(error) },
      );
    } else if (
      this.accountReadRetry === null &&
      this.accountReadAttempt > 0 &&
      this.accountReadAttempt % DESKTOP_STATE_FAULT_LOG_EVERY === 0
    ) {
      this.options.logger.warn(
        "[desktop-state] account retirements still held",
        {
          retries: this.accountReadAttempt,
          error: loggableError(error),
        },
      );
    }
    this.accountReadRetry ??= this.options.clock.schedule(
      retryDelay(this.accountReadAttempt),
      () => {
        this.accountReadRetry = null;
        this.accountReadAttempt += 1;
        void this.refreshAccountRetirements("retry").catch((error: unknown) => {
          this.options.logger.warn(
            "[desktop-state] could not reconcile account retirements",
            { error: loggableError(error) },
          );
        });
      },
    );
  }

  private async reconcileAccountRetirements(
    history: CredentialRetirementHistory,
  ): Promise<void> {
    const observation = this.accountObservation;
    this.accountReadRetry?.cancel();
    this.accountReadRetry = null;
    // A receipt is new only against the ledger's own receipts. Judged before
    // the ledger reads, every receipt looks new and retires its account again.
    if (!this.ledgerKnown()) {
      this.deferredReceipts = { history, observation };
      return;
    }
    const judged = this.judgeReceipts(history);
    if (judged === null) {
      this.holdAccountEvidence(null);
      return;
    }
    if (
      judged.pending.length === 0 &&
      judged.through <= this.judgedThrough() &&
      !this.accountEvidenceUnavailable
    )
      return;
    const loaded = this.load();
    await this.turn(async () => {
      await loaded;
      await this.queueReceiptDeletes(judged.pending);
      this.noteReceiptsJudged(judged.through);
      await this.flushLedger();
      await this.settleAccountEvidence(observation);
    });
  }

  private ledgerKnown(): boolean {
    return this.ledgerRead && !this.ledger.blocked;
  }

  /**
   * Fence and announce each receipt the ledger does not hold, and each account
   * the WAL can no longer prove was not signed out; answers those. `null`
   * when that proof is owed but the folder's accounts cannot be listed.
   */
  private judgeReceipts(
    history: CredentialRetirementHistory,
  ): JudgedReceipts | null {
    const unproven = this.unprovenAccounts(history);
    if (unproven === null) return null;
    const firstRead = !this.accountEvidenceRead;
    this.accountEvidenceRead = true;
    const pending = this.fenceNewReceipts([...history.receipts, ...unproven]);
    if (firstRead && pending.length === 0) this.announceRetirementLifetime();
    return {
      pending,
      through: Math.max(
        history.evictedThrough,
        ...history.receipts.map((receipt) => receipt.epoch),
      ),
    };
  }

  /**
   * The WAL keeps the newest sign-out of each account it keeps, and drops the
   * oldest past its cap. Once it has dropped a receipt newer than every one
   * judged here, any account no kept receipt names may have signed out
   * unseen: each such account is retired under a receipt of its own.
   */
  private unprovenAccounts(
    history: CredentialRetirementHistory,
  ): readonly CredentialAccountRetirement[] | null {
    const known = this.pendingGap ?? this.ledger.cutoffs.accountsProven;
    const newGap =
      history.evictedThrough >
      Math.max(this.judgedThrough(), this.sharedGapCheckedThrough);
    const through = newGap ? history.evictedThrough : (known?.through ?? 0);
    if (through <= this.sharedGapCheckedThrough) return [];
    if (newGap && this.accountsUndiscovered) return null;
    const hashes = this.sharedAccountOwners();
    if (hashes === null) return null;
    if (newGap) {
      for (const unit of this.records.values()) {
        if (unit.route.scope === "account")
          hashes.add(unit.stem.slice(unit.route.file.length + 1));
      }
    }
    this.sharedGapCheckedThrough = through;
    // Accounts already proven through this gap keep the records written later.
    const named = new Set(
      known !== null && known.through >= through ? known.accounts : [],
    );
    for (const receipt of history.receipts) named.add(receipt.accountHash);
    for (const hash of named) hashes.delete(hash);
    if (newGap || hashes.size > 0)
      this.pendingGap = { through, accounts: named };
    return [...hashes].map((hash) => ({
      accountHash: hash,
      id: randomUUID(),
      epoch: through,
    }));
  }

  private sharedAccountOwners(): Set<string> | null {
    const hashes = new Set<string>();
    for (const discover of this.accountOwnerSources) {
      const owners = discover(this.ledger.cutoffs.clearCutoff);
      if (owners === null) return null;
      for (const hash of owners) hashes.add(hash);
    }
    const stage = this.legacyPending.get("sends")?.stage;
    if (stage?.kind === "unread") return null;
    if (stage?.kind === "read") {
      const { entries } = legacyBatchSchemas.sends.parse(stage.batch);
      for (const hash of undeliveredSendAccountHashes(Object.entries(entries)))
        hashes.add(hash);
    }
    return hashes;
  }

  private judgedThrough(): number {
    return Math.max(
      this.ledger.cutoffs.receiptsJudgedThrough,
      this.receiptsJudgedThrough,
    );
  }

  /**
   * The proven accounts a ledger write carries: a pending gap's, else the
   * written ones, with `added`. Every write carries a pending gap, so a
   * restart that meets the same drop unjudged keeps what it proved.
   */
  private provenToWrite(
    written: ProvenAccounts | null,
    added: readonly string[],
  ): {
    readonly gap: PendingGap | null;
    readonly proven: ProvenAccounts | null;
    readonly size: number | undefined;
  } {
    const gap = this.pendingGap;
    const base = gap ?? written;
    return {
      gap,
      size: gap?.accounts.size,
      proven:
        base === null
          ? null
          : {
              through: base.through,
              accounts: new Set([...base.accounts, ...added]),
            },
    };
  }

  /** A pending gap its write carried is settled; one that grew meanwhile is still owed. */
  private settleGap(gap: PendingGap | null, size: number | undefined): void {
    if (this.pendingGap === gap && gap?.accounts.size === size)
      this.pendingGap = null;
  }

  /**
   * An account main found in its caches alone: a saved identity or a chat
   * bucket, with no record here. One the WAL can no longer prove was not
   * signed out is retired under a receipt of its own, like an account with
   * records, so its caches go once the cutoff is proven.
   */
  noteCachedAccount(hash: string): void {
    if (!this.accountCutoffsReadable() || this.accountFences.has(hash)) return;
    if (this.accountUnproven(hash)) this.retireUnproven(hash);
  }

  private accountUnproven(hash: string): boolean {
    const proven = this.pendingGap ?? this.ledger.cutoffs.accountsProven;
    return proven !== null && !proven.accounts.has(hash);
  }

  /**
   * Fence an account the WAL can no longer prove was not signed out, at once,
   * and retire it under a receipt of its own.
   */
  private retireUnproven(hash: string): void {
    const pending = this.fenceNewReceipts([
      { accountHash: hash, id: randomUUID(), epoch: 0 },
    ]);
    this.runTurn(async () => {
      await this.queueReceiptDeletes(pending);
      await this.flushLedger();
    });
  }

  /** Runs in a turn, after the judged receipts' deletes are queued. */
  private noteReceiptsJudged(through: number): void {
    this.receiptsJudgedThrough = Math.max(this.receiptsJudgedThrough, through);
  }

  /** Fence and announce each receipt the ledger does not hold; answers those. */
  private fenceNewReceipts(
    receipts: readonly CredentialAccountRetirement[],
  ): readonly CredentialAccountRetirement[] {
    const pending = receipts.filter(({ accountHash: hash, id, emailHash }) => {
      if (this.knownReceipt(hash, id)) return false;
      if (emailHash !== undefined)
        this.retireInMemory([accountEmailKey(hash, emailHash)]);
      this.rendererReceipts.set(hash, id);
      this.accountFences.set(hash, id);
      for (const listener of this.accountFenceListeners) {
        listener({ kind: "retirement", accountHash: hash });
      }
      return true;
    });
    if (pending.length > 0) this.announceRetirementLifetime();
    return pending;
  }

  /** Queue the scoped delete of each newly retired account. Runs in a turn. */
  private async queueReceiptDeletes(
    pending: readonly CredentialAccountRetirement[],
  ): Promise<void> {
    for (const { accountHash: hash, id } of pending) {
      if (this.accountFences.get(hash) !== id) continue;
      const deletion: ScopedDelete = {
        units: this.hashedAccountRecords(hash),
        requestId: id,
        account: { hash, receipt: id },
      };
      if (this.ledger.cutoffs.accountRetirements.get(hash) === id) {
        this.releaseAccountFence(deletion);
        continue;
      }
      if (this.ledgerRead) {
        for (const unit of deletion.units) {
          if (!unit.undiscovered) continue;
          unit.undiscovered = false;
          unit.blocked = false;
          await this.loadRecord(unit);
        }
      }
      this.queueDelete(deletion);
    }
  }

  /** The receipts read again after a failed read: account records are served again. */
  private async settleAccountEvidence(observation: number): Promise<void> {
    if (
      observation !== this.accountObservation ||
      !this.accountEvidenceUnavailable
    )
      return;
    this.accountEvidenceUnavailable = false;
    this.accountReadAttempt = 0;
    this.options.logger.info(
      "[desktop-state] account retirements available again",
      null,
    );
    this.announceRetirementLifetime();
    if (!this.ledger.blocked) {
      await this.publishRecoveredAccounts();
    }
    if (observation === this.accountObservation) {
      for (const listener of this.accountFenceListeners)
        listener({ kind: "evidence-changed" });
    }
  }

  /**
   * Judge the receipts and removal notices that came before the ledger was
   * read, and any that come while this runs. Runs in a turn, once the
   * cutoffs are read.
   */
  private async judgeDeferredReceipts(): Promise<void> {
    while (this.deferredReceipts !== null || this.deferredNotices.size > 0) {
      const deferred = this.deferredReceipts;
      const notices = [...this.deferredNotices.values()];
      this.deferredReceipts = null;
      this.deferredNotices.clear();
      await this.queueReceiptDeletes(this.fenceNewReceipts(notices));
      if (deferred === null || deferred.observation !== this.accountObservation)
        continue;
      const judged = this.judgeReceipts(deferred.history);
      if (judged === null) {
        this.holdAccountEvidence(null);
        continue;
      }
      await this.queueReceiptDeletes(judged.pending);
      this.noteReceiptsJudged(judged.through);
      await this.settleAccountEvidence(deferred.observation);
    }
  }

  private hasDeferredReceipts(): boolean {
    return this.deferredReceipts !== null || this.deferredNotices.size > 0;
  }

  private knownReceipt(hash: string, id: string): boolean {
    return (
      this.ledger.cutoffs.accountRetirements.get(hash) === id ||
      this.accountFences.get(hash) === id
    );
  }

  private async publishRecoveredAccounts(): Promise<void> {
    await this.replayAccountScans();
    for (const unit of this.records.values()) {
      if (unit.route.scope !== "account" || this.recordHeld(unit)) continue;
      if (unit.route.file === WORKTREE_INTENT_STAGING_FILE) {
        this.stagingPublicationOwed.add(unit);
        await this.writeRecord(unit);
        continue;
      }
      unit.current = {
        value: unit.current.value,
        revision: this.nextRevision(),
      };
      this.emitRecord(null, unit);
      if (unit.heldEdits.length > 0 || unit.unlinkOwed)
        await this.writeRecord(unit);
    }
  }

  /** Fence the departing account synchronously and persist its cutoff in the lane. */
  retireAccount(request: DesktopStateAccountRetirement): Promise<void> {
    const hash = accountHash(request.accountId);
    if (
      request.retirementId !== undefined &&
      this.knownReceipt(hash, request.retirementId)
    ) {
      request.accepted(false);
      return Promise.resolve();
    }
    let refreshed: Promise<void> | undefined;
    if (
      request.retirementId !== undefined &&
      (this.accountRead !== null || this.deferredReceipts !== null)
    ) {
      // A read started before this removal can still hold its prior receipt.
      // Read again so other accounts in that snapshot are also reconciled.
      this.accountObservation += 1;
      refreshed = this.refreshAccountRetirements("join");
    }
    if (request.retirementId !== undefined && !this.ledgerKnown()) {
      // Whether this receipt is new is unknown until the ledger reads: the
      // credential ends now, and its fence, its windows' notice and its
      // deletes wait to be judged with the receipts read meanwhile. Every
      // record is held until then.
      const legacyEmail = request.legacyEmail;
      this.deferredNotices.set(hash, {
        accountHash: hash,
        id: request.retirementId,
        epoch: 0,
        ...(legacyEmail === undefined ||
        legacyEmail === null ||
        legacyEmail.length === 0
          ? {}
          : { emailHash: accountHash(legacyEmail) }),
      });
      request.accepted(false);
      return refreshed ?? Promise.resolve();
    }
    if (
      request.legacyEmail !== undefined &&
      request.legacyEmail !== null &&
      request.legacyEmail.length > 0
    ) {
      this.retireInMemory([
        accountEmailKey(hash, accountHash(request.legacyEmail)),
      ]);
    }
    if (request.retirementId !== undefined)
      this.rendererReceipts.set(hash, request.retirementId);
    this.accountFences.set(hash, request.requestId);
    this.announceRetirementLifetime();
    const loaded = this.load();
    const retired = this.turn(async () => {
      await loaded;
      await this.readUndiscoveredRecords(request.accountId);
      const deletion: ScopedDelete = {
        units: this.accountRecords(request.accountId),
        requestId: request.requestId,
        account: { hash, receipt: request.retirementId },
      };
      if (
        request.retirementId !== undefined &&
        this.ledger.cutoffs.accountRetirements.get(hash) ===
          request.retirementId
      ) {
        this.releaseAccountFence(deletion);
        return;
      }
      this.queueDelete(deletion);
      await this.flushLedger();
    });
    request.accepted(true);
    return refreshed === undefined
      ? retired
      : Promise.all([retired, refreshed]).then(() => undefined);
  }

  private releaseAccountFence(deletion: ScopedDelete): void {
    const hash = deletion.account?.hash;
    if (
      hash !== undefined &&
      this.accountFences.get(hash) === deletion.requestId
    ) {
      this.accountFences.delete(hash);
      this.announceRetirementLifetime();
    }
  }

  private queueDelete(deletion: ScopedDelete): void {
    for (const unit of deletion.units) this.dropHeldEdits(unit);
    const hash = deletion.account?.hash;
    if (hash !== undefined) {
      this.heldStagingScans = this.heldStagingScans.filter(
        (request) => accountHash(request.accountId) !== hash,
      );
      this.heldAccountScans = this.heldAccountScans.filter(
        (report) => accountHash(report.accountId) !== hash,
      );
    }
    this.scopedDeletes.push(deletion);
  }

  private hasPendingDelete(unit: RecordUnit): boolean {
    return this.scopedDeletes.some((deletion) => deletion.units.includes(unit));
  }

  private recordHeld(unit: RecordUnit): boolean {
    return (
      this.ledger.blocked ||
      this.hasPendingDelete(unit) ||
      this.stagingHeld(unit) ||
      (unit.route.scope === "account" &&
        (this.accountEvidenceUnavailable ||
          this.accountFences.has(unit.stem.slice(unit.route.file.length + 1))))
    );
  }

  private async commitScopedDeletes(): Promise<boolean> {
    while (this.scopedDeletes.length > 0) {
      const deletion = this.scopedDeletes[0];
      const beforeCleanup = this.ledger.cutoffs;
      // Queued before the ledger was read: a receipt it already holds was
      // retired then, and retiring it again would delete what came after.
      if (
        deletion.account?.receipt !== undefined &&
        beforeCleanup.accountRetirements.get(deletion.account.hash) ===
          deletion.account.receipt
      ) {
        this.scopedDeletes.shift();
        this.releaseAccountFence(deletion);
        continue;
      }
      if (
        deletion.account !== null &&
        !(await this.cleanupSharedAccountRecords(
          deletion.account.hash,
          beforeCleanup,
        ))
      )
        return false;
      const previous = this.ledger.cutoffs;
      const generation = previous.clearGeneration + 1;
      const recordCutoffs = new Map(previous.recordCutoffs);
      const accountChoiceCutoffs = new Map(previous.accountChoiceCutoffs);
      const accountRetirements = new Map(previous.accountRetirements);
      const keys: string[] = [];
      if (deletion.account?.receipt !== undefined) {
        accountRetirements.set(deletion.account.hash, deletion.account.receipt);
      }
      for (const unit of deletion.units) {
        recordCutoffs.set(unit.retireKey, generation);
        keys.push(unit.retireKey, ...emailSourceKeys(unit));
      }
      if (deletion.account !== null) {
        accountChoiceCutoffs.set(deletion.account.hash, generation);
        recordCutoffs.set(
          ACCOUNT_RETIREMENT_CUTOFF_PREFIX + deletion.account.hash,
          generation,
        );
        for (const hash of this.accountEmailHashes(deletion.account.hash)) {
          for (const { route } of deletion.units)
            keys.push(emailRetireKey(route, hash));
        }
      }
      const { gap, proven, size } = this.provenToWrite(
        previous.accountsProven,
        deletion.account === null ? [] : [deletion.account.hash],
      );
      const outcome = await this.commitCutoff(
        keys,
        {
          ...previous,
          clearGeneration: generation,
          recordCutoffs,
          accountChoiceCutoffs,
          accountRetirements,
          accountsProven: proven,
        },
        () => {
          this.scopedDeletes.shift();
          this.settleGap(gap, size);
          if (deletion.account !== null)
            this.pendingGap?.accounts.add(deletion.account.hash);
          this.releaseAccountFence(deletion);
          const revision = this.nextRevision();
          for (const unit of deletion.units) {
            this.acceptDelete(unit, revision);
            unit.unlinkOwed = deletion.account !== null || !unit.blocked;
            this.emitRecord(deletion.requestId, unit);
          }
        },
      );
      if (outcome.kind === "failed") return false;
      if (!this.ledger.blocked) {
        for (const unit of deletion.units) {
          if (deletion.account !== null) {
            this.runTurn(() => this.writeRecord(unit));
          } else {
            await this.writeRecord(unit);
          }
        }
      }
      if (outcome.kind === "uncertain") return false;
    }
    return true;
  }

  /**
   * Write everything owed so far: records, deletes, a clear and the ledger.
   * Every quit path awaits this; what stays unsaved is logged by store. It
   * takes its turn behind every operation that arrived before it.
   */
  flush(): Promise<void> {
    return this.turn(async () => {
      // The ledger first: the unlinks and the sweep depend on it.
      await this.flushLedger();
      for (const unit of this.records.values()) {
        cancelTimers(unit);
        await this.writeRecord(unit);
      }
      cancelRetry(this.clearWork);
      await this.finishClear();
      // A held edit, or one whose write still fails, is not on disk at quit.
      for (const unit of this.records.values()) this.answerOwed(unit, null);
      const unsaved = this.unsavedStores();
      if (unsaved.length > 0) {
        this.options.logger.error("[desktop-state] quit flush failed", {
          stores: unsaved,
        });
      }
    });
  }

  /**
   * No turn is queued or running. A quit that stops waiting logs this beside
   * `unsavedStores`, which cannot name work a running turn has not finished.
   */
  isDrained(): boolean {
    return this.pendingTurns === 0;
  }

  /** The stores with changes not on disk yet; a quit that stops waiting logs these. */
  unsavedStores(): readonly string[] {
    const unsaved = [...this.records.values()]
      .filter(
        (unit) => unit.unlinkOwed || unit.dirty || unit.heldEdits.length > 0,
      )
      .map((unit) => unit.route.key);
    if (this.clearWork.files.length > 0 || this.clearWork.relistOwed)
      unsaved.push(CLEAR_STORE);
    if (this.ledgerOwed()) unsaved.push(IMPORT_FILE_NAME);
    return unsaved;
  }

  /** Hear every applied change; answers the unsubscribe. */
  onChange(listener: (change: DesktopStateChange) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  /**
   * The newest clear proven on disk this launch, readable while the ledger
   * is held. One not yet proven has no revision yet.
   */
  publishedClearRevision(): number {
    return this.clearRevision;
  }

  /** A Clear's rename landed and is not yet proven on disk: nothing may act. */
  clearAwaitingProof(): boolean {
    return this.unprovenClear !== null;
  }

  /**
   * The ledger's clear state for a store kept outside the routes: the live
   * clear revision, the generation a file is written under and the cutoff
   * below which a file is cleared. `null` until the ledger is read, while it
   * is blocked, and while a Clear's rename is not yet proven on disk: a
   * store writing before the proof would write under the Clear it misses.
   */
  clearFence(): {
    readonly revision: number;
    readonly generation: number;
    readonly cutoff: number;
    readonly imagesFrom: number;
  } | null {
    if (!this.loadDone || this.ledger.blocked || this.unprovenClear !== null)
      return null;
    return {
      revision: this.clearRevision,
      generation: this.ledger.cutoffs.clearGeneration,
      cutoff: this.ledger.cutoffs.clearCutoff,
      imagesFrom: this.ledger.cutoffs.draftImagesFrom,
    };
  }

  /** Current launch revision while the startup index is unread. */
  unreadIndexRevision(): number | null {
    return this.loadDone && this.ledger.blocked && this.unprovenClear === null
      ? this.clearRevision
      : null;
  }

  /** Startup may accept new sends while only the import index is held. */
  unreadIndexAllowsSends(): boolean {
    return (
      this.unreadIndexRevision() !== null &&
      !this.accountEvidenceUnavailable &&
      this.deferredNotices.size === 0 &&
      this.accountFences.size === 0
    );
  }

  /** Whether the durable Clear covered a write made before the index read. */
  indexWriteWasCleared(id: string): boolean | null {
    return this.clearFence() === null
      ? null
      : this.ledger.cutoffs.clearFiles.includes(id);
  }

  /**
   * A marker must outlive its payload. Clear lists these markers even when
   * the separate window or image files cannot be read.
   */
  async savePendingIndexWrite(id: string): Promise<void> {
    if (!PENDING_INDEX_WRITE_ID.test(id))
      throw new Error("invalid pending index write");
    await this.options.fs.writeFile(join(this.options.directory, id), "");
    await this.options.fs.syncDirectory(this.options.directory);
  }

  async removePendingIndexWrite(id: string): Promise<void> {
    if (!PENDING_INDEX_WRITE_ID.test(id))
      throw new Error("invalid pending index write");
    await this.unlinkIfPresent(join(this.options.directory, id));
    await this.options.fs.syncDirectory(this.options.directory);
  }

  /** The clear revision a window's write is judged against, read or not. */
  liveClearRevision(): number {
    return this.clearRevision;
  }

  /** An accepted clear has yet to remove this file from the folder. */
  clearOwes(name: string): boolean {
    return this.clearWork.files.includes(name);
  }

  /**
   * Names every clear accepts beside the files it lists, whether or not they
   * exist yet: a file made after the listing and before the acceptance is
   * still from before the clear.
   */
  removeOnClear(names: () => readonly string[]): () => void {
    this.clearNameSources.add(names);
    return () => {
      this.clearNameSources.delete(names);
    };
  }

  /**
   * Take a family's legacy data in through `applier` from now on. Registered
   * before any window opens; a family staged by an earlier launch is finished
   * by `recoverLegacy`.
   */
  registerLegacyFamily(
    family: LegacyFamily,
    applier: LegacyFamilyApplier,
  ): void {
    this.legacyAppliers.set(family, applier);
  }

  /** Finish every family an earlier launch staged and marked. Before any window opens. */
  async recoverLegacy(): Promise<void> {
    await this.load();
    await this.turn(() => this.finishPendingLegacy());
  }

  /**
   * The one way legacy data is taken in, for every family, in this lane.
   *
   * Invariant: no answer gives a window authority before main's ledger is
   * proven on disk. `done` (delete the source) needs a proven mark, and no
   * other ledger write unproven; `kept` with a revision (copy images under
   * it) is only for a family no mark has decided, with a readable ledger
   * and no Clear awaiting its proof; otherwise the answer is `unsettled`.
   * Nothing a status request does takes a mark back or applies a stage:
   * that is recovery's work, at load and on its retries.
   *
   *
   * 1. A family the ledger holds a proven mark for is decided: `done`, its
   *    source is deleted unread. A status request, a source that could not
   *    be read whole, and an empty batch (#4404: an empty view is no proof)
   *    decide nothing.
   * 2. The destination admits the batch, and the batch is staged privately,
   *    synced, as the text a replay reads; then the mark is committed in
   *    the ledger. A mark whose sync is not proven, a failed apply and an
   *    unproven stage removal leave the family pending and retried; nothing
   *    of the family is applied before its mark is proven. A marked stage
   *    this build cannot read gives its mark back.
   * 3. The applier writes the batch into the destination, set-if-absent,
   *    with its receipt, durably. Then the stage is unlinked and the folder
   *    sync proven, and only then is the answer `done`.
   *
   * A clear retires every family not yet marked, and every pending one.
   */
  async importLegacy(
    request: LegacyImportRequest,
  ): Promise<LegacyImportAnswer> {
    await this.load();
    return this.turn(async () => {
      const fence = this.clearFence();
      if (fence === null || this.ledger.syncOwed !== null)
        return { kind: "unsettled" };
      const kept: LegacyImportAnswer = {
        kind: "kept",
        revision: fence.revision,
      };
      const { family, scan } = request;
      // A marked family is never scanned or copied again: its source is
      // deleted once the mark is proven, and kept until then.
      if (this.ledger.cutoffs.legacyMarks.has(family)) {
        return this.legacyDone(family)
          ? { kind: "done" }
          : { kind: "unsettled" };
      }
      if (scan.kind === "unavailable") this.unavailableLegacyScans.add(family);
      if (scan.kind !== "complete" || legacyBatchEmpty(request)) return kept;
      const batch = parseJsonValue(scan.batch) ?? null;
      const applier = this.legacyAppliers.get(family);
      if (batch === null || applier === undefined) return kept;
      if (await this.publishLegacy(family, batch, applier)) {
        return { kind: "done" };
      }
      return this.ledger.cutoffs.legacyMarks.has(family)
        ? { kind: "unsettled" }
        : kept;
    });
  }

  /** Steps 2 and 3 of `importLegacy`; answers whether the family is done. */
  private async publishLegacy(
    family: LegacyFamily,
    admitted: JsonValue,
    applier: LegacyFamilyApplier,
  ): Promise<boolean> {
    if (family === "sends" && !this.sharedAccountRecordsReady()) return false;
    let prepared: JsonValue | null;
    try {
      prepared = await applier.prepare(admitted);
    } catch (error) {
      this.noteOutcome(this.legacyWork, `legacy-${family}`, {
        kind: "failed",
        error,
      });
      return false;
    }
    if (prepared === null) return false;
    // What is staged is what a replay reads: the batch as its stage holds it.
    const body = stagedBatchBody(prepared);
    const batch = stagedBatch(body);
    if (batch === null) return false;
    const previous = this.ledger.cutoffs;
    const generation = previous.clearGeneration;
    const stem = legacyStem(family);
    const staged = await this.writeStemFile(
      stem,
      envelopeText(body, false, null, generation),
    );
    if (staged.kind !== "committed") {
      await this.unlinkQuietly(this.pathOf(stem));
      return false;
    }
    const marks = new Map(previous.legacyMarks);
    marks.set(family, { generation, state: "imported" });
    const outcome = await this.commitCutoff(
      [],
      { ...previous, legacyMarks: marks },
      () => {
        this.legacyPending.set(family, {
          stage: { kind: "read", batch },
          generation,
        });
        if (family === "drafts") this.oweDraftApply(batch);
      },
    );
    if (outcome.kind === "failed") {
      await this.unlinkQuietly(this.pathOf(stem));
      return false;
    }
    // An unproven mark is finished once the ledger's sync is proven.
    await this.finishPendingLegacy();
    return this.legacyDone(family);
  }

  /** The family's mark is on disk, proven, and nothing of it is owed. */
  private legacyDone(family: LegacyFamily): boolean {
    return (
      this.ledger.cutoffs.legacyMarks.has(family) &&
      !this.legacyPending.has(family) &&
      this.ledger.syncOwed === null
    );
  }

  /** Apply each pending family and unlink its stage, retrying what is owed. */
  private async finishPendingLegacy(): Promise<void> {
    if (this.legacyPending.size === 0) return;
    // Nothing of a family is applied before its mark is proven on disk.
    if (this.ledger.blocked || this.ledger.syncOwed !== null) {
      this.scheduleRetry(this.legacyWork, () => this.finishPendingLegacy());
      return;
    }
    let owed = false;
    for (const [family, held] of [...this.legacyPending]) {
      const applier = this.legacyAppliers.get(family);
      if (applier === undefined) continue;
      const pending = await this.readPendingStage(family, held);
      if (pending === null) {
        owed = true;
        continue;
      }
      if (pending === "gone") {
        this.settleLegacy(family);
        continue;
      }
      if (pending.stage.kind === "undecodable") {
        if (!(await this.unmarkLegacy(family))) owed = true;
        continue;
      }
      if (pending.stage.kind === "unread") {
        owed = true;
        continue;
      }
      try {
        await applier.apply(pending.stage.batch, pending.generation);
      } catch (error) {
        owed = true;
        this.noteOutcome(this.legacyWork, `legacy-${family}`, {
          kind: "failed",
          error,
        });
        continue;
      }
      // A clear accepted during the apply retired the family.
      if (this.legacyPending.get(family) !== pending) continue;
      const removed = await this.unlinkStemFile(
        this.pathOf(legacyStem(family)),
      );
      if (removed.kind !== "committed") {
        owed = true;
        this.noteOutcome(this.legacyWork, `legacy-${family}`, removed);
        continue;
      }
      this.settleLegacy(family);
    }
    if (owed) {
      this.scheduleRetry(this.legacyWork, () => this.finishPendingLegacy());
    } else if (this.legacyPending.size === 0) {
      this.noteOutcome(this.legacyWork, "legacy", { kind: "committed" });
      cancelRetry(this.legacyWork);
    }
  }

  private async readStagedLegacySendsForRetirement(): Promise<StagedLegacySends | null> {
    if (!this.legacyStagesRead || this.ledger.syncOwed !== null)
      throw new Error("the sends import decision is unproven");
    const stem = legacyStem("sends");
    const held = this.legacyPending.get("sends");
    if (held === undefined) {
      if (
        !this.ledger.cutoffs.legacyMarks.has("sends") &&
        (await this.readEnvelope(this.pathOf(stem))).kind !== "missing"
      )
        await this.unlinkRevokedSendsStage(stem);
      return null;
    }
    const pending = await this.readPendingStage("sends", held);
    if (pending === "gone") {
      this.settleLegacy("sends");
      return null;
    }
    if (pending === null || pending.stage.kind === "unread")
      throw new Error("the legacy sends stage is not read");
    if (pending.stage.kind === "undecodable") {
      // A missing stage under an import mark tells Chromium to delete its source.
      if (!(await this.unmarkLegacy("sends")))
        throw new Error("could not prove the legacy sends stage was unmarked");
      await this.unlinkRevokedSendsStage(stem);
      return null;
    }
    return {
      entries: legacyBatchSchemas.sends.parse(pending.stage.batch).entries,
      generation: pending.generation,
    };
  }

  private async saveRetiredLegacySends(
    pending: StagedLegacySends,
    entries: ReadonlyMap<string, string>,
  ): Promise<void> {
    const previous = Object.entries(pending.entries);
    if (
      entries.size === previous.length &&
      previous.every(([key, value]) => entries.get(key) === value)
    )
      return;
    const batch = { entries: Object.fromEntries(entries) };
    const outcome = await this.writeStemFile(
      legacyStem("sends"),
      envelopeText(stagedBatchBody(batch), false, null, pending.generation),
    );
    if (outcome.kind !== "committed")
      throw new Error("could not retire staged legacy sends", {
        cause: outcome.error,
      });
    this.legacyPending.set("sends", {
      generation: pending.generation,
      stage: { kind: "read", batch },
    });
  }

  private async unlinkRevokedSendsStage(stem: string): Promise<void> {
    const removed = await this.unlinkStemFile(this.pathOf(stem));
    if (removed.kind !== "committed")
      throw new Error("could not remove the legacy sends stage", {
        cause: removed.error,
      });
  }

  /**
   * The pending family with its stage read: `null` while the stage cannot
   * be read, and `gone` once it is found missing, which only its proven
   * removal after a finished apply leaves.
   */
  private async readPendingStage(
    family: LegacyFamily,
    pending: LegacyPending,
  ): Promise<LegacyPending | "gone" | null> {
    if (pending.stage.kind !== "unread") return pending;
    const read = await this.readEnvelope(this.pathOf(legacyStem(family)));
    if (read.kind === "missing") return "gone";
    if (read.kind === "error") return null;
    const next: LegacyPending = {
      stage: decodedStage(family, read, pending.generation),
      generation: pending.generation,
    };
    this.legacyPending.set(family, next);
    if (family === "drafts" && next.stage.kind === "read") {
      this.oweDraftApply(next.stage.batch);
    }
    return next;
  }

  /** The family's stage is proven gone after its apply: it holds nothing back. */
  private settleLegacy(family: LegacyFamily): void {
    this.legacyPending.delete(family);
    if (family !== "drafts") return;
    for (const unit of this.deviceRecords()) unit.legacyApplyOwed = false;
  }

  /**
   * Take back the mark of a family whose stage holds no batch this build can
   * read: its source is kept and taken in again. The stage, unmarked, is
   * deleted unread at the next load or replaced by the next publication.
   * Answers once the ledger's new decision is proven on disk.
   */
  private async unmarkLegacy(family: LegacyFamily): Promise<boolean> {
    const previous = this.ledger.cutoffs;
    const marks = new Map(previous.legacyMarks);
    marks.delete(family);
    const outcome = await this.commitCutoff(
      [],
      { ...previous, legacyMarks: marks },
      () => {
        this.settleLegacy(family);
      },
    );
    if (outcome.kind === "failed") {
      this.noteOutcome(this.legacyWork, `legacy-${family}`, outcome);
      return false;
    }
    return outcome.kind === "committed";
  }

  /**
   * Hold the edits of every draft record the drafts batch names until it
   * reaches it with its receipt. One whose file holds the receipt already,
   * or that a delete removed whole, owes nothing. With the batch unread,
   * every draft record waits.
   */
  private oweDraftApply(batch: JsonValue | null): void {
    const keys =
      batch === null
        ? null
        : new Set<string>(
            legacyBatchSchemas.drafts
              .safeParse(batch)
              .data?.records.map(({ key }) => key) ?? [],
          );
    for (const unit of this.deviceRecords()) {
      if (!DRAFT_RECORD_KEY_SET.has(unit.route.key)) continue;
      unit.legacyApplyOwed =
        (keys === null || keys.has(unit.route.key)) &&
        !this.legacyDraftReceipt(unit);
    }
  }

  /**
   * The draft record takes no import: its file carries the mark, or a
   * delete removed the whole record. A record whose file could not be read
   * is not known to.
   */
  private legacyDraftReceipt(unit: RecordUnit): boolean {
    // A whole-record delete since the last Clear, before or after the
    // publication: nothing an earlier build left comes back into it.
    if (this.ledger.cutoffs.recordCutoffs.has(unit.retireKey)) return true;
    return (
      unit.marked &&
      !unit.blocked &&
      !unit.rereadOwed &&
      !unit.checkUnlink &&
      unit.durable === unit.current
    );
  }

  /**
   * The drafts family's apply: each draft record the batch names takes the
   * record whole where main holds none, and each draft where it holds
   * nothing at the draft's path otherwise. The write carries the import mark,
   * the record's receipt; held edits replay over it in the same write.
   */
  private async applyLegacyDrafts(batch: JsonValue): Promise<void> {
    const parsed = legacyBatchSchemas.drafts.parse(batch);
    let unproven = 0;
    for (const { key, record, entries } of parsed.records) {
      const unit = this.records.get(this.routesByKey.get(key)?.file ?? "");
      if (unit === undefined || !unit.legacyApplyOwed) continue;
      if (unit.blocked || unit.rereadOwed || unit.checkUnlink) {
        unproven += 1;
        continue;
      }
      if (!unit.marked) {
        const base =
          unit.current.value ??
          asRouteRecord(unit.route, parseJsonValue(record) ?? null);
        const value =
          base === null
            ? null
            : unit.current.value === null
              ? base
              : withMissingDraftEntries(base, entries);
        unit.marked = true;
        if (value !== null) {
          unit.current = { value, revision: this.nextRevision() };
          unit.editSeq += 1;
          unit.dirty = true;
          this.emitRecord(null, unit);
        } else if (unit.current.value !== null) {
          // Nothing to add: the receipt is written alone.
          unit.dirty = true;
        }
      }
      unit.legacyApplyOwed = false;
      await this.writeRecord(unit);
      if (unit.dirty) {
        unit.legacyApplyOwed = true;
        unproven += 1;
      }
    }
    if (unproven > 0) {
      throw new Error(`${unproven} draft records are not saved yet`);
    }
  }

  /** Whether `family` is marked and still owes its apply or its stage removal. */
  legacyFamilyPending(family: LegacyFamily): boolean {
    return this.legacyPending.has(family);
  }

  /**
   * The batch of every pending stage, for the image roots it names. Throws
   * while a stage may exist that is not read.
   */
  pendingLegacyBatches(): readonly JsonValue[] {
    const batches: JsonValue[] = [];
    for (const family of LEGACY_FAMILIES) {
      const unread: LegacyStage = { kind: "unread" };
      const stage = this.legacyStagesRead
        ? (this.legacyPending.get(family)?.stage ?? null)
        : this.listedStages === "all" || this.listedStages.has(family)
          ? unread
          : null;
      if (stage === null) continue;
      if (stage.kind !== "read") {
        throw new Error(`the legacy ${family} stage is not read`);
      }
      batches.push(stage.batch);
    }
    return batches;
  }

  /**
   * What image collection may do: `held` while a legacy source this launch
   * could not be read whole may name any image; `pinLegacy` while a family
   * that names legacy images is undecided or still owes its apply.
   */
  legacyImageCollection(): {
    readonly held: boolean;
    readonly pinLegacy: boolean;
  } {
    const marks = this.ledger.cutoffs.legacyMarks;
    return {
      held: [...this.unavailableLegacyScans].some(
        (family) => !this.legacyDone(family),
      ),
      pinLegacy: LEGACY_IMAGE_NAMERS.some(
        (family) => !marks.has(family) || this.legacyPending.has(family),
      ),
    };
  }

  /** The marks a clear writes: every family not decided, or still pending, is retired. */
  private retiredUndecided(
    marks: ReadonlyMap<LegacyFamily, LegacyMark>,
    generation: number,
  ): ReadonlyMap<LegacyFamily, LegacyMark> {
    const next = new Map(marks);
    for (const family of LEGACY_FAMILIES) {
      if (!marks.has(family) || this.legacyPending.has(family)) {
        next.set(family, { generation, state: "retired" });
      }
    }
    return next;
  }

  /**
   * A stage left by an earlier launch: finished when its family is marked
   * at its generation and no clear came after; deleted unread otherwise.
   */
  private async readLegacyStages(): Promise<void> {
    for (const family of LEGACY_FAMILIES) {
      const stem = legacyStem(family);
      const read = await this.readEnvelope(this.pathOf(stem));
      if (read.kind === "missing") continue;
      const mark = this.ledger.cutoffs.legacyMarks.get(family);
      if (
        mark === undefined ||
        mark.state !== "imported" ||
        mark.generation < this.ledger.cutoffs.clearCutoff
      ) {
        await this.unlinkQuietly(this.pathOf(stem));
        continue;
      }
      // A read fault is no proof the stage is gone: it is read again.
      const stage: LegacyStage =
        read.kind === "error"
          ? { kind: "unread" }
          : decodedStage(family, read, mark.generation);
      this.legacyPending.set(family, { stage, generation: mark.generation });
      if (family === "drafts") {
        this.oweDraftApply(stage.kind === "read" ? stage.batch : null);
      }
    }
    this.legacyStagesRead = true;
  }

  /** A routed key's route, or `null` for a key that is not routed. */
  routeOf(key: string): DesktopStateRoute | null {
    return this.routesByKey.get(key) ?? null;
  }

  private async loadFiles(): Promise<void> {
    try {
      await this.ensureDirectoryEntry();
    } catch (error) {
      this.options.logger.warn("[desktop-state] could not create the folder", {
        error: loggableError(error),
      });
    }
    let names: readonly string[] = [];
    try {
      names = await this.listDirectory();
    } catch (error) {
      // Each device file's own read below decides its state; account files
      // cannot be found, so their buckets are not written this launch.
      this.accountsUndiscovered = true;
      this.options.logger.warn("[desktop-state] could not list the folder", {
        error: loggableError(error),
      });
    }
    this.startupNames = names;
    this.listedStages = this.accountsUndiscovered
      ? "all"
      : new Set(
          LEGACY_FAMILIES.filter((family) =>
            names.includes(`${legacyStem(family)}.json`),
          ),
        );

    for (const route of this.options.routes) {
      if (route.scope !== "account") continue;
      const prefix = `${route.file}.`;
      for (const name of names) {
        if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
        const suffix = name.slice(prefix.length, -".json".length);
        const hash = suffix.split(".unreadable-", 1)[0];
        if (hash === undefined || !ACCOUNT_HASH_PATTERN.test(hash)) continue;
        const stem = `${route.file}.${hash}`;
        this.records.set(stem, newRecordUnit(route, null, stem));
      }
    }

    this.ledger.blocked = true;
    if (await this.recoverLedger("startup")) {
      await this.flushLedger();
      await this.finishClear();
      // Before any window: what a crash left staged is served applied.
      await this.finishPendingLegacy();
    }
  }

  /** Load the ledger before any record can be read, published, or cleaned up. */
  private async recoverLedger(phase: "startup" | "retry"): Promise<boolean> {
    // An unproven Clear's rename is what the ledger holds; its proof unblocks.
    if (!this.ledger.blocked || this.unprovenClear !== null) return true;
    const read = await this.readLedger();
    if (read === null) {
      this.scheduleRetry(this.ledger, () => this.flushLedger());
      return false;
    }

    this.noteRecovery(this.ledger, IMPORT_FILE_NAME);
    this.rememberLedgerRead(read);
    this.clearWork.files = this.accountsUndiscovered
      ? read.cutoffs.clearFiles
      : read.cutoffs.clearFiles.filter((name) =>
          this.startupNames.includes(name),
        );
    for (const name of this.startupNames) {
      if (name.endsWith(".tmp")) {
        await this.unlinkQuietly(join(this.options.directory, name));
      }
    }
    this.startupNames = [];

    for (const unit of this.records.values()) {
      unit.blocked = false;
      unit.undiscovered = false;
      unit.rereadOwed = false;
      await this.loadRecord(unit);
      if (unit.marked) {
        this.retireInMemory([unit.retireKey, ...emailSourceKeys(unit)]);
      }
    }
    await this.readLegacyStages();
    // A receipt that arrives while a delete commits is judged too, before
    // the ledger opens and held edits replay.
    do {
      await this.judgeDeferredReceipts();
      if (phase === "retry") await this.commitScopedDeletes();
    } while (this.hasDeferredReceipts());
    this.ledger.blocked = false;
    if (phase === "retry") {
      await this.finishLedgerRecovery();
    } else {
      for (const unit of this.records.values()) {
        if (unit.unlinkOwed) await this.writeRecord(unit);
      }
    }
    return true;
  }

  /** Publish the reconciled files, then drain deferred edits and cleanup. */
  private async finishLedgerRecovery(): Promise<void> {
    await this.replayAccountScans();
    for (const unit of this.records.values()) {
      if (this.recordHeld(unit) || unit.heldEdits.length > 0) continue;
      if (unit.route.file === WORKTREE_INTENT_STAGING_FILE) {
        this.stagingPublicationOwed.add(unit);
        await this.writeRecord(unit);
        continue;
      }
      unit.current = {
        value: unit.current.value,
        revision: this.nextRevision(),
      };
      this.emitRecord(null, unit);
    }
    const scan = this.heldDeviceScan;
    this.heldDeviceScan = null;
    if (scan !== null) await this.applyScan(scan.values, scan.requestId);
    for (const unit of this.records.values()) {
      if (unit.unlinkOwed || unit.heldEdits.length > 0 || unit.rereadOwed) {
        const hadEdits = unit.heldEdits.length > 0;
        const revision = unit.current.revision;
        await this.writeRecord(unit);
        if (
          hadEdits &&
          unit.heldEdits.length === 0 &&
          unit.current.revision === revision
        ) {
          unit.current = {
            value: unit.current.value,
            revision: this.nextRevision(),
          };
          this.emitRecord(null, unit);
        }
      }
    }
    await this.finishClear();
    await this.finishPendingLegacy();
    this.emit({ kind: "ledger-ready" });
    // Windows admitted while the ledger was blocked hold no receipt or
    // cutoffs; they hear the ones it holds.
    this.announceRetirementLifetime();
    for (const listener of this.accountFenceListeners)
      listener({ kind: "evidence-changed" });
  }

  private async replayAccountScans(): Promise<void> {
    if (this.accountEvidenceUnavailable || this.ledger.blocked) return;
    for (const request of this.heldAccountScans.splice(0)) {
      await this.applyAccountScan(request, "replay");
    }
    await this.replayStagingScans();
  }

  private async replayStagingScans(): Promise<void> {
    if (
      this.accountEvidenceUnavailable ||
      this.ledger.blocked ||
      this.stagingWasHeld ||
      this.landingStagingRetirements?.retirementReady() === false
    )
      return;
    for (const request of this.heldStagingScans.splice(0))
      await this.applyAccountScan(request, "staging");
  }

  /** Read older ledgers without cutoffs as generation zero. */
  private async readLedger(): Promise<LedgerRead | null> {
    const result = await this.readEnvelope(this.pathOf(IMPORT_STEM));
    if (result.kind === "missing") return { keys: [], cutoffs: EMPTY_CUTOFFS };
    if (result.kind === "ok") {
      const keys = parseRetiredList(result.body);
      const cutoffs = parseCutoffs(result.fields);
      if (keys !== null && cutoffs !== null) return { keys, cutoffs };
    }
    this.noteRetryFault(
      this.ledger,
      IMPORT_FILE_NAME,
      "[desktop-state] could not read the import ledger; using defaults",
      result.kind === "error" ? { error: loggableError(result.error) } : {},
    );
    return null;
  }

  private rememberLedgerRead(read: LedgerRead): void {
    this.ledger.cutoffs = read.cutoffs;
    this.ledgerRead = true;
    for (const key of read.keys) {
      this.ledger.retired.add(key);
      this.ledger.retiredOnDisk.add(key);
    }
  }

  private cutoffFor(unit: RecordUnit): number {
    const cutoffs = this.ledger.cutoffs;
    return Math.max(
      cutoffs.clearCutoff,
      cutoffs.recordCutoffs.get(unit.retireKey) ?? 0,
    );
  }

  private async loadRecord(unit: RecordUnit): Promise<void> {
    const result = await this.readEnvelope(this.pathOf(unit.stem));
    switch (result.kind) {
      case "missing":
        return;
      case "ok": {
        if (result.generation < this.cutoffFor(unit)) {
          unit.scanned = true;
          unit.unlinkOwed = !this.clearWork.files.includes(`${unit.stem}.json`);
          return;
        }
        const body = asRouteRecord(unit.route, result.body);
        if (body !== null) {
          unit.current = { value: body, revision: 0 };
          unit.durable = unit.current;
          unit.marked = result.imported;
          unit.emailSource = result.imported ? result.importedFrom : null;
          return;
        }
        if (!this.clearWork.files.includes(`${unit.stem}.json`)) {
          await this.setAsideRecord(unit, `not a ${unit.route.record} record`);
        }
        return;
      }
      case "unreadable":
        if (!this.clearWork.files.includes(`${unit.stem}.json`)) {
          await this.setAsideRecord(unit, result.reason);
        }
        return;
      case "newer":
      case "error":
        unit.blocked = true;
        if (
          this.ledger.cutoffs.recordCutoffs.has(unit.retireKey) &&
          (result.kind === "error" ||
            (unit.route.scope === "account" &&
              result.generation < this.cutoffFor(unit)))
        ) {
          unit.unlinkOwed = true;
          unit.checkUnlink = true;
        }
        if (result.kind === "error") {
          this.noteRecordReadFailure(unit, result.error);
          if (!unit.checkUnlink) this.oweReread(unit);
        } else {
          this.options.logger.warn(
            "[desktop-state] a newer build wrote this store; using defaults",
            { store: unit.route.key, formatVersion: result.formatVersion },
          );
        }
    }
  }

  /** Hold the record's edits and read its file again after the next delay. */
  private oweReread(unit: RecordUnit): void {
    unit.rereadOwed = true;
    this.scheduleRetry(unit, () => this.writeRecord(unit));
  }

  /**
   * Read a record whose file could not be read or set aside, then serve what
   * it holds. Answers `false` while the read still fails, retrying it.
   */
  private async rereadRecord(unit: RecordUnit): Promise<boolean> {
    unit.blocked = false;
    unit.rereadOwed = false;
    await this.loadRecord(unit);
    if (unit.rereadOwed) return false;
    if (!unit.checkUnlink) this.noteRecovery(unit, unit.route.key);
    if (unit.current.value !== null) {
      unit.current = {
        value: unit.current.value,
        revision: this.nextRevision(),
      };
      unit.durable = unit.current;
      this.emitRecord(null, unit);
    }
    this.settleDurable(unit, unit.editSeq);
    if (unit.marked) await this.retireAfterCommit(unit, true);
    // No file decided the key after all: the scan the launch skipped for it
    // imports it now, before its held edits apply over it.
    const scan = this.lastDeviceScan;
    if (
      scan !== null &&
      unit.route.scope === "device" &&
      unit.current.value === null &&
      !unit.blocked &&
      !unit.unlinkOwed
    ) {
      await this.applyScan(scan.values, scan.requestId);
    }
    return true;
  }

  private noteRecordReadFailure(unit: RecordUnit, error: unknown): void {
    this.noteRetryFault(
      unit,
      unit.route.key,
      "[desktop-state] could not read this store; using defaults",
      { error: loggableError(error) },
    );
  }

  private async setAsideRecord(
    unit: RecordUnit,
    reason: string,
  ): Promise<void> {
    // A Clear awaiting its proof deletes this file by its name, now or at
    // the next start. A copy renamed aside now would be named by no Clear's
    // list, so the read waits for the proof instead.
    if (this.unprovenClear !== null || !(await this.setAside(unit, reason))) {
      unit.blocked = true;
      this.oweReread(unit);
      return;
    }
    // A device file's mark cannot be read once it is set aside, so only the
    // ledger can say its key was imported.
    if (unit.route.scope === "account") this.retireInMemory([unit.retireKey]);
  }

  /** Rename an unreadable file aside. Answers whether it moved. */
  private async setAside(unit: RecordUnit, reason: string): Promise<boolean> {
    const to = join(
      this.options.directory,
      `${unit.stem}.unreadable-${this.options.clock.now()}.json`,
    );
    try {
      await this.options.fs.rename(this.pathOf(unit.stem), to);
    } catch (error) {
      this.noteRetryFault(
        unit,
        unit.route.key,
        "[desktop-state] could not set an unreadable store aside; using defaults",
        { reason, error: loggableError(error) },
      );
      return false;
    }
    this.options.logger.warn(
      "[desktop-state] store was unreadable and was set aside; using defaults",
      { store: unit.route.key, reason },
    );
    return true;
  }

  private async readEnvelope(path: string): Promise<ReadResult> {
    let raw: string;
    try {
      raw = await this.options.fs.readFile(path);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { kind: "missing" };
      return { kind: "error", error };
    }
    return parseEnvelope(raw);
  }

  /**
   * Import the scanned values of keys nothing has decided yet: no
   * retirement, no marked or blocked file, no earlier scan, delete or clear.
   * A value replaces a file the app wrote without an import. Each is served
   * at once and written in this turn, marked. Nothing once a failed scan
   * froze the import, or while the ledger is unreadable, since a key it
   * retired cannot be told apart from one never imported.
   */
  private async applyScan(
    values: Readonly<Record<string, string>>,
    requestId: string,
  ): Promise<void> {
    if (this.importFrozen) return;
    if (this.ledger.blocked) {
      this.heldDeviceScan ??= { values, requestId };
      return;
    }
    this.lastDeviceScan = { values, requestId };
    const imported: RecordUnit[] = [];
    for (const unit of this.deviceRecords()) {
      if (
        unit.scanned ||
        unit.blocked ||
        unit.marked ||
        this.isRetired(unit) ||
        this.hasPendingDelete(unit) ||
        unit.dirty
      ) {
        continue;
      }
      unit.scanned = true;
      const raw = values[unit.route.key];
      const value = raw === undefined ? null : parseRecordText(unit.route, raw);
      if (value === null) continue;
      unit.marked = true;
      unit.importPending = { waiters: new Set() };
      unit.current = { value, revision: this.nextRevision() };
      unit.dirty = true;
      this.emitRecord(requestId, unit);
      imported.push(unit);
    }
    for (const unit of imported) await this.writeRecord(unit);
  }

  /**
   * With the folder unlisted, read the account's records by their names, as
   * device records are read: a missing file is no record, and an unreadable
   * one stays blocked. The ledger cutoff applies even without a listing.
   * Returns whether an import mark retired keys the ledger still owes.
   */
  private async readUndiscoveredRecords(accountId: string): Promise<boolean> {
    if (this.ledger.blocked) {
      this.accountRecords(accountId);
      return false;
    }
    const marked: RecordUnit[] = [];
    for (const unit of this.accountRecords(accountId)) {
      if (!unit.undiscovered || this.hasPendingDelete(unit)) {
        continue;
      }
      if (unit.current.value !== null) continue;
      unit.undiscovered = false;
      unit.blocked = false;
      await this.loadRecord(unit);
      if (unit.marked) marked.push(unit);
      if (unit.unlinkOwed || unit.heldEdits.length > 0)
        await this.writeRecord(unit);
    }
    if (marked.length === 0) return false;
    // As `loadFiles` does for a listed file: its mark retires its key and
    // the email-named bucket it came from.
    this.retireInMemory(
      marked.flatMap((unit) => [unit.retireKey, ...emailSourceKeys(unit)]),
    );
    return true;
  }

  /** `applyScan` for one account's own buckets. */
  private async applyAccountScan(
    request: DesktopStateAccountLoad,
    mode: "initial" | "replay" | "staging",
  ): Promise<void> {
    const report = request.importReport;
    const hash = accountHash(request.accountId);
    if (
      (mode !== "initial" && !request.stillAdmitted()) ||
      this.accountFences.has(hash)
    )
      return;
    if (this.ledger.blocked || this.accountEvidenceUnavailable) {
      if (report.kind === "complete") this.heldAccountScans.push(request);
      return;
    }
    if (this.accountUnproven(hash)) {
      // Its sign-out may be one the WAL dropped unseen: nothing it held, on
      // disk or in a Local Storage bucket, is imported until it is retired.
      this.retireUnproven(hash);
      return;
    }
    if (report.kind !== "complete") return;
    const units = this.accountRecords(request.accountId);
    const imported: RecordUnit[] = [];
    const declined: string[] = [];
    for (const unit of units) {
      if (
        mode === "staging" &&
        unit.route.file !== WORKTREE_INTENT_STAGING_FILE
      )
        continue;
      if (unit.undiscovered || this.hasPendingDelete(unit)) continue;
      if (this.stagingHeld(unit)) {
        this.heldStagingScans.push(request);
        continue;
      }
      const email = this.emailCandidate(unit, request.emailImport);
      if (mode !== "initial" && email !== null && unit.durable.value !== null) {
        unit.scanned = true;
        declined.push(unit.retireKey, email.retireKey);
        continue;
      }
      const own = Object.hasOwn(report.values, unit.route.key)
        ? report.values[unit.route.key]
        : undefined;
      if (own !== undefined && email !== null) {
        declined.push(email.retireKey);
      }
      if (own === undefined && email !== null) {
        if (
          hasFile(unit) ||
          (unit.current.revision > 0 && unit.current.value !== null)
        ) {
          unit.scanned = true;
          declined.push(unit.retireKey, email.retireKey);
          continue;
        }
        if (unit.blocked || unit.marked || this.isRetired(unit)) continue;
      } else if (
        // As for a device key, a file written without an import is replaced
        // by the bucket, so a launch whose scan failed loses nothing; a value
        // this launch already decided is kept. Nothing is imported while the
        // ledger is blocked: it may hold this key's retirement.
        unit.scanned ||
        unit.blocked ||
        unit.marked ||
        this.isRetired(unit) ||
        (unit.current.revision > 0 && unit.current.value !== null)
      ) {
        continue;
      }
      unit.scanned = true;
      const raw = own ?? email?.raw;
      const parsed =
        raw === undefined ? null : parseRecordText(unit.route, raw);
      const value =
        parsed === null
          ? null
          : this.importableStaging(unit, parsed, request.accountId);
      if (value === null) {
        if (parsed !== null) declined.push(unit.retireKey);
        continue;
      }
      unit.marked = true;
      if (own === undefined && email !== null) unit.emailSource = email.hash;
      unit.importPending = { waiters: new Set() };
      unit.current = { value, revision: this.nextRevision() };
      unit.dirty = true;
      this.emitRecord(request.requestId, unit);
      imported.push(unit);
    }
    if (declined.length > 0) {
      this.retireInMemory(declined);
      await this.flushLedger();
    }
    for (const unit of imported) await this.writeRecord(unit);
  }

  /**
   * A staging bucket saved before its account's last retirement or clear is
   * declined, so a sign-out that happened before this route existed (or
   * while the app was quit) cannot bring its picks back. Other routes import
   * as they are.
   */
  private importableStaging(
    unit: RecordUnit,
    value: DesktopStateRecordValue,
    accountId: string,
  ): DesktopStateRecordValue | null {
    if (unit.route.file !== WORKTREE_INTENT_STAGING_FILE) return value;
    const state = asRecordValue(value.state ?? null);
    if (state === null) return null;
    const { stagingGeneration, ...kept } = state;
    const generation =
      typeof stagingGeneration === "number" ? stagingGeneration : 0;
    const { clearCutoff, recordCutoffs } = this.ledger.cutoffs;
    const cutoff = Math.max(
      clearCutoff,
      recordCutoffs.get(
        `${ACCOUNT_RETIREMENT_CUTOFF_PREFIX}${accountHash(accountId)}`,
      ) ?? 0,
    );
    if (generation < cutoff) return null;
    return withoutLandingStagingSlots({ ...value, state: kept }, (slot) =>
      this.mayReleaseLandingSlot(unit, slot, false),
    );
  }

  /**
   * The email-named bucket of `unit`'s key, or `null` when there is none or
   * it is already decided: retired, or held by another account's import.
   */
  private emailCandidate(
    unit: RecordUnit,
    emailImport: DesktopStateEmailImport | null,
  ): {
    readonly hash: string;
    readonly retireKey: string;
    readonly raw: string;
  } | null {
    if (emailImport === null) return null;
    if (!Object.hasOwn(emailImport.values, unit.route.key)) return null;
    const hash = accountHash(emailImport.email);
    const retireKey = emailRetireKey(unit.route, hash);
    if (this.isKeyRetired(unit.route, retireKey)) return null;
    // A source already associated with a departing account stays fenced while
    // its cutoff is waiting for the ledger.
    for (const account of this.accountFences.keys()) {
      if (this.ledger.retired.has(accountEmailKey(account, hash))) return null;
    }
    for (const other of this.records.values()) {
      if (other.route.key === unit.route.key && other.emailSource === hash) {
        return null;
      }
    }
    return { hash, retireKey, raw: emailImport.values[unit.route.key] };
  }

  /**
   * A newly created `desktop-state` directory is durable only once its parent
   * is synced. An existing directory is left on the normal write path.
   */
  private async ensureDirectoryEntry(): Promise<void> {
    if (this.directoryEntryDurable) return;
    const directory = this.options.directory;
    // `mkdir`'s return says whether this call created the directory. A
    // listing probe would consume the failure a caller uses to mean the
    // folder cannot be listed, and would treat that as a missing directory.
    if (!this.directoryEntryChecked) {
      const created = await this.options.fs.mkdir(directory);
      if (created === undefined) {
        this.directoryEntryChecked = true;
        this.directoryEntryDurable = true;
        return;
      }
      this.directoryEntryChecked = true;
    }
    await this.options.fs.syncDirectory(dirname(directory));
    this.directoryEntryDurable = true;
  }

  private async readExistingText(
    path: string,
  ): Promise<
    | { readonly kind: "text"; readonly text: string | null }
    | { readonly kind: "error"; readonly error: unknown }
  > {
    try {
      return { kind: "text", text: await this.options.fs.readFile(path) };
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { kind: "text", text: null };
      return { kind: "error", error };
    }
  }

  /**
   * Temp file and fsync, rename over the old file, fsync the folder. A
   * failure before the rename leaves the old file as it was. Creating the
   * folder syncs its parent first; that failure is `failed`, not uncertain,
   * because the rename has not happened.
   */
  private async writeStemFile(
    stem: string,
    content: string,
  ): Promise<WriteOutcome> {
    this.tmpCounter += 1;
    const tmp = join(
      this.options.directory,
      `${stem}.${process.pid}.${this.tmpCounter}.tmp`,
    );
    try {
      await this.ensureDirectoryEntry();
      await this.options.fs.mkdir(this.options.directory);
      await this.options.fs.writeFile(tmp, content);
      await this.options.fs.rename(tmp, this.pathOf(stem));
    } catch (error) {
      await this.unlinkQuietly(tmp);
      return { kind: "failed", error };
    }
    return this.syncFolder();
  }

  /** Unlink a file if it is there, then fsync the folder. */
  private async unlinkStemFile(path: string): Promise<WriteOutcome> {
    try {
      await this.unlinkIfPresent(path);
    } catch (error) {
      return { kind: "failed", error };
    }
    return this.syncFolder();
  }

  private async syncFolder(): Promise<WriteOutcome> {
    try {
      await this.options.fs.syncDirectory(this.options.directory);
    } catch (error) {
      return { kind: "uncertain", error };
    }
    return { kind: "committed" };
  }

  /** Write the latest edit, or finish an accepted unlink. */
  private async writeRecord(unit: RecordUnit): Promise<void> {
    if (this.recordHeld(unit)) return;
    const reconcilingFolders =
      !this.reconcilingWorkspaceFolders &&
      unit.route.file === WORKSPACE_FOLDERS_FILE &&
      (unit.rereadOwed || unit.checkUnlink || unit.heldEdits.length > 0);
    if (reconcilingFolders) this.reconcilingWorkspaceFolders = true;
    try {
      if (unit.rereadOwed) {
        if (!(await this.rereadRecord(unit)) || this.recordHeld(unit)) return;
      }
      if (unit.checkUnlink) {
        if (!(await this.checkScopedUnlink(unit)) || this.recordHeld(unit))
          return;
      }
      this.applyHeldEdits(unit);
    } finally {
      if (reconcilingFolders) this.reconcilingWorkspaceFolders = false;
    }
    if (reconcilingFolders) {
      unit.current = { ...unit.current, revision: this.nextRevision() };
      this.emitRecord(null, unit);
    }
    this.reconcileStagingRecord(unit);
    const current = unit.current.value;
    if (!unit.blocked && current !== null) {
      const kept = this.withoutUnadmittedMirroredDrafts(
        unit,
        current,
        "persist",
      );
      if (kept !== current) {
        this.applyOrdinary(unit, kept);
        this.emitRecord(null, unit);
      }
    }
    if (!unit.dirty && !unit.unlinkOwed) return;
    const write = unit.current;
    const seq = unit.editSeq;
    const marked = this.marks(unit);
    let outcome: WriteOutcome;
    if (unit.dirty && write.value !== null && !unit.blocked) {
      outcome = await this.writeStemFile(
        unit.stem,
        envelopeText(
          write.value,
          marked,
          unit.emailSource,
          this.ledger.cutoffs.clearGeneration,
        ),
      );
    } else if (unit.unlinkOwed) {
      if (this.ledger.syncOwed !== null || this.owesRetirement(unit)) {
        this.scheduleRetry(unit, () => this.writeRecord(unit));
        return;
      }
      outcome = await this.unlinkStemFile(this.pathOf(unit.stem));
    } else {
      return;
    }
    this.noteOutcome(unit, unit.route.key, outcome);
    if (outcome.kind !== "committed") {
      this.answerOwed(unit, seq);
      this.scheduleRetry(unit, () => this.writeRecord(unit));
      return;
    }
    cancelTimers(unit);
    unit.durable = unit.blocked
      ? { value: null, revision: write.revision }
      : write;
    unit.dirty = false;
    unit.unlinkOwed = false;
    unit.checkUnlink = false;
    this.settleDurable(unit, seq);
    if (write.value !== null && !unit.blocked)
      await this.retireAfterCommit(unit, marked);
  }

  /** Retry a read that obscured a scoped cutoff's leftover file on startup. */
  private async checkScopedUnlink(unit: RecordUnit): Promise<boolean> {
    const result = await this.readEnvelope(this.pathOf(unit.stem));
    if (result.kind === "error") {
      this.noteRecordReadFailure(unit, result.error);
      this.scheduleRetry(unit, () => this.writeRecord(unit));
      return false;
    }
    this.noteRecovery(unit, unit.route.key);
    const later =
      (result.kind === "ok" || result.kind === "newer") &&
      result.generation >= this.cutoffFor(unit);
    unit.blocked = later && result.kind === "newer";
    if (later || result.kind === "missing") {
      unit.checkUnlink = false;
      unit.unlinkOwed = false;
      cancelRetry(unit);
      if (result.kind === "ok") {
        const value = asRouteRecord(unit.route, result.body);
        if (value !== null) {
          unit.current = { value, revision: this.nextRevision() };
          unit.durable = unit.current;
          unit.marked = result.imported;
          unit.emailSource = result.importedFrom;
          this.emitRecord(null, unit);
          await this.retireAfterCommit(unit, result.imported);
        }
      }
    }
    return true;
  }

  /** List the files a clear accepts, including set-aside copies. */
  private async listClearedFiles(): Promise<readonly string[]> {
    let names: readonly string[];
    try {
      names = await this.listDirectory();
    } catch (error) {
      throw new Error("desktop state cannot list its folder; not cleared", {
        cause: error,
      });
    }
    // The draft image folder, the undelivered sends and the landing sends
    // are not records here; each has its own clear.
    const listed = names.filter(
      (name) =>
        name !== IMPORT_FILE_NAME &&
        name !== DRAFT_IMAGES_DIRECTORY_NAME &&
        !UNDELIVERED_SENDS_CLEARED_BY_STORE.has(name) &&
        !LANDING_SENDS_CLEARED_BY_STORE.has(name),
    );
    const named = [...this.clearNameSources].flatMap((source) => source());
    return [...new Set([...listed, ...named])];
  }

  /** Retry cleanup of the accepted clear, comparing every file to its cutoff. */
  private async finishClear(): Promise<void> {
    const work = this.clearWork;
    if (work.files.length === 0 && !work.relistOwed) return;
    if (this.ledger.syncOwed !== null) {
      this.scheduleRetry(work, () => this.finishClear());
      return;
    }
    if (work.relistOwed) {
      // Every name the folder holds now: each is unlinked below only if its
      // generation is before the cutoff, so a write after the proof stays.
      try {
        work.files = [
          ...new Set([...work.files, ...(await this.listClearedFiles())]),
        ];
      } catch (error) {
        this.noteOutcome(work, CLEAR_STORE, { kind: "failed", error });
        this.scheduleRetry(work, () => this.finishClear());
        return;
      }
      work.relistOwed = false;
    }
    const retry: string[] = [];
    let failure: unknown = null;
    for (const name of work.files) {
      // The writer removes its marker only after the pending payload is gone.
      if (PENDING_INDEX_WRITE_ID.test(name)) continue;
      const path = join(this.options.directory, name);
      const result = await this.readEnvelope(path);
      if (result.kind === "missing") continue;
      if (
        (result.kind === "ok" || result.kind === "newer") &&
        result.generation >= this.ledger.cutoffs.clearCutoff
      ) {
        continue;
      }
      if (result.kind === "error") {
        failure = result.error;
        retry.push(name);
        continue;
      }
      try {
        await this.unlinkIfPresent(path);
      } catch (error) {
        failure = error;
        retry.push(name);
      }
    }
    const synced = await this.syncFolder();
    if (synced.kind !== "committed") {
      this.noteOutcome(work, CLEAR_STORE, synced);
      this.scheduleRetry(work, () => this.finishClear());
      return;
    }
    work.files = retry;
    if (failure !== null) {
      this.noteOutcome(work, CLEAR_STORE, { kind: "failed", error: failure });
      this.scheduleRetry(work, () => this.finishClear());
      return;
    }
    this.noteOutcome(work, CLEAR_STORE, synced);
    cancelRetry(work);
  }

  /** The renderer retries a refused confirmed save independently of the write lane. */
  private noteConfirmedFailure(unit: RecordUnit, failure: unknown): void {
    const store = unit.route.key;
    const retries = unit.confirmedFailures;
    unit.confirmedFailures += 1;
    if (retries === 0)
      this.options.logger.warn(
        "[desktop-state] could not save a confirmed change; it was refused",
        {
          store,
          error: loggableError(failure),
        },
      );
    else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
      this.options.logger.warn(
        "[desktop-state] confirmed change still not saved",
        {
          store,
          retries,
          error: loggableError(failure),
        },
      );
  }

  private noteOutcome(
    streak: WriteStreak,
    store: string,
    outcome: WriteOutcome,
  ): void {
    if (outcome.kind === "committed") {
      this.noteRecovery(streak, store);
      return;
    }
    const error = loggableError(outcome.error);
    const detail =
      outcome.kind === "failed" ? { error } : { error, commit: "uncertain" };
    this.noteRetryFault(
      streak,
      store,
      "[desktop-state] could not save this store; will retry",
      detail,
    );
  }

  private noteRetryFault(
    streak: WriteStreak,
    store: string,
    message: string,
    detail: object,
  ): void {
    if (!streak.failing) {
      streak.failing = true;
      this.options.logger.warn(message, { store, ...detail });
    } else if (
      streak.retry === null &&
      streak.retryAttempt > 0 &&
      streak.retryAttempt % DESKTOP_STATE_FAULT_LOG_EVERY === 0
    ) {
      this.options.logger.warn("[desktop-state] store still held", {
        store,
        retries: streak.retryAttempt,
        ...detail,
      });
    }
  }

  private noteRecovery(streak: WriteStreak, store: string): void {
    if (streak.failing)
      this.options.logger.info("[desktop-state] store available again", {
        store,
      });
    streak.failing = false;
    streak.retryAttempt = 0;
  }

  /** The first certain commit of a marked record retires its key in the ledger. */
  private async retireAfterCommit(
    unit: RecordUnit,
    marked: boolean,
  ): Promise<void> {
    if (marked) {
      const unwritten = [unit.retireKey, ...emailSourceKeys(unit)].filter(
        (key) => !this.ledger.retiredOnDisk.has(key),
      );
      if (unwritten.length > 0) {
        this.retireInMemory(unwritten);
        await this.flushLedger();
      }
    }
    this.settleImports();
  }

  /** A cutoff and its legacy retirements are accepted at the same rename. */
  private commitCutoff(
    keys: readonly string[],
    cutoffs: Cutoffs,
    accept: () => void,
  ): Promise<WriteOutcome> {
    return this.renameLedger(keys, cutoffs, () => {
      this.takeCutoff(keys, cutoffs, accept);
    });
  }

  /** A Clear's cutoff is accepted once its rename is proven on disk. */
  private commitClear(
    keys: readonly string[],
    cutoffs: Cutoffs,
    accept: () => void,
  ): Promise<WriteOutcome> {
    return this.renameLedger(keys, cutoffs, () => {
      this.unprovenClear = { keys, cutoffs, accept };
    });
  }

  private async renameLedger(
    keys: readonly string[],
    cutoffs: Cutoffs,
    renamed: () => void,
  ): Promise<WriteOutcome> {
    if (!Number.isSafeInteger(cutoffs.clearGeneration)) {
      return {
        kind: "failed",
        error: new Error("desktop state generation exhausted"),
      };
    }
    const written = [...new Set([...this.ledger.retired, ...keys])].toSorted();
    const outcome = await this.writeLedger(written, cutoffs);
    this.noteOutcome(this.ledger, IMPORT_FILE_NAME, outcome);
    if (outcome.kind === "failed") return outcome;
    try {
      renamed();
    } finally {
      this.noteLedgerRename(written, outcome);
    }
    return outcome;
  }

  private takeCutoff(
    keys: readonly string[],
    cutoffs: Cutoffs,
    accept: () => void,
  ): void {
    this.ledger.cutoffs = cutoffs;
    this.ledgerRead = true;
    this.retireInMemory(keys);
    accept();
  }

  private async writeLedger(
    keys: readonly string[],
    cutoffs: Cutoffs,
  ): Promise<WriteOutcome> {
    return this.writeStemFile(
      IMPORT_STEM,
      `${JSON.stringify(
        {
          formatVersion: FORMAT_VERSION,
          body: keys,
          clearGeneration: cutoffs.clearGeneration,
          clearCutoff: cutoffs.clearCutoff,
          recordCutoffs: Object.fromEntries(cutoffs.recordCutoffs),
          accountChoiceCutoffs: Object.fromEntries(
            cutoffs.accountChoiceCutoffs,
          ),
          accountRetirements: Object.fromEntries(cutoffs.accountRetirements),
          clearFiles: cutoffs.clearFiles,
          draftImagesFrom: cutoffs.draftImagesFrom,
          legacyMarks: Object.fromEntries(cutoffs.legacyMarks),
          receiptsJudgedThrough: cutoffs.receiptsJudgedThrough,
          accountsProven:
            cutoffs.accountsProven === null
              ? null
              : {
                  through: cutoffs.accountsProven.through,
                  accounts: [...cutoffs.accountsProven.accounts].toSorted(),
                },
        },
        null,
        2,
      )}
`,
    );
  }

  private noteLedgerRename(
    keys: readonly string[],
    outcome: WriteOutcome,
  ): void {
    if (outcome.kind === "committed") {
      this.ledger.syncOwed = null;
      this.noteLedgerSynced(keys);
    } else if (outcome.kind === "uncertain") {
      this.ledger.syncOwed = keys;
      this.scheduleRetry(this.ledger, () => this.flushLedger());
    }
    this.announceCacheAuthority();
  }

  private noteLedgerSynced(keys: readonly string[]): void {
    cancelRetry(this.ledger);
    const clear = this.unprovenClear;
    if (clear !== null) {
      this.unprovenClear = null;
      this.takeCutoff(clear.keys, clear.cutoffs, clear.accept);
    }
    const newlyRetired = keys.filter(
      (key) => !this.ledger.retiredOnDisk.has(key),
    );
    // A certain write replaces the file, so the keys it wrote are all it
    // proves; a superseded sign-out receipt leaves with it.
    this.ledger.retiredOnDisk.clear();
    for (const key of keys) this.ledger.retiredOnDisk.add(key);
    this.settleImports();
    const deviceKeys = newlyRetired.filter(
      (key) => this.routesByKey.get(key)?.scope === "device",
    );
    if (deviceKeys.length > 0) this.emit({ kind: "retired", keys: deviceKeys });
  }

  private async flushLedger(): Promise<void> {
    if (!(await this.recoverLedger("retry"))) return;
    if (this.ledger.syncOwed !== null) {
      const outcome = await this.syncFolder();
      this.noteOutcome(this.ledger, IMPORT_FILE_NAME, outcome);
      if (outcome.kind !== "committed") {
        this.scheduleRetry(this.ledger, () => this.flushLedger());
        return;
      }
      const keys = this.ledger.syncOwed;
      this.ledger.syncOwed = null;
      const clearProven = this.unprovenClear !== null;
      this.noteLedgerSynced(keys);
      this.announceCacheAuthority();
      // The Clear's own turn could not do its proven work before its proof.
      if (clearProven) {
        this.clearWork.relistOwed = true;
        await this.finishClear();
        await this.judgeDeferredReceipts();
      }
    }
    if (!(await this.commitScopedDeletes())) {
      this.scheduleRetry(this.ledger, () => this.flushLedger());
      return;
    }
    if (!this.ledgerOwed()) return;
    const written = [...this.ledger.retired].toSorted();
    // Every judged receipt's delete has committed above, so the mark that
    // says so lands with them.
    const { gap, proven, size } = this.provenToWrite(
      this.ledger.cutoffs.accountsProven,
      [],
    );
    const cutoffs: Cutoffs = {
      ...this.ledger.cutoffs,
      receiptsJudgedThrough: this.judgedThrough(),
      accountsProven: proven,
    };
    const outcome = await this.writeLedger(written, cutoffs);
    this.noteOutcome(this.ledger, IMPORT_FILE_NAME, outcome);
    if (outcome.kind === "failed") {
      this.scheduleRetry(this.ledger, () => this.flushLedger());
      return;
    }
    this.ledger.cutoffs = cutoffs;
    this.settleGap(gap, size);
    this.noteLedgerRename(written, outcome);
  }

  private ledgerOwed(): boolean {
    if (
      this.ledger.syncOwed !== null ||
      this.scopedDeletes.length > 0 ||
      this.pendingGap !== null ||
      this.receiptsJudgedThrough > this.ledger.cutoffs.receiptsJudgedThrough
    )
      return true;
    for (const key of this.ledger.retired) {
      if (!this.ledger.retiredOnDisk.has(key)) return true;
    }
    return false;
  }

  /** Run `job` as a turn after the next delay in the streak. */
  private scheduleRetry(streak: WriteStreak, job: () => Promise<void>): void {
    // A retry already armed stands, so failing again in one turn (a clear's
    // records all waiting on the ledger) does not skip ahead in the delays.
    if (streak.retry !== null) return;
    const delay = retryDelay(streak.retryAttempt);
    streak.retryAttempt += 1;
    streak.retry = this.options.clock.schedule(delay, () => {
      streak.retry = null;
      this.runTurn(job);
    });
  }

  /**
   * Apply `edit` now, or hold it until the record can be judged. Answers in
   * this turn; whether the edit reaches the disk is `awaitDurable`'s answer.
   */
  private editRecord(
    unit: RecordUnit,
    edit: RecordEdit,
    requestId: string,
    admit: () => void,
  ): DesktopStateWriteResult {
    if (this.holdsEdits(unit)) {
      unit.heldEdits.push({ edit, requestId, admit });
      this.owe(unit, requestId, null);
      return {
        requestId,
        record: this.servedRecord(unit, unit.current),
        outcome: "held",
      };
    }
    // A newer build's file is never written this launch: nothing is applied
    // or served, as a confirmed save is refused.
    if (unit.blocked) {
      throw new Error(`${unit.route.key} cannot be saved this launch`);
    }
    this.applyHeldEdits(unit);
    const applied = this.applyEdit(unit, edit, requestId);
    return {
      requestId,
      record: this.servedRecord(unit, unit.current),
      ...applied,
    };
  }

  /** Edits wait: the ledger, the account evidence, a delete, or the record's own read. */
  private holdsEdits(unit: RecordUnit): boolean {
    return (
      this.recordHeld(unit) ||
      unit.checkUnlink ||
      unit.rereadOwed ||
      unit.undiscovered ||
      unit.legacyApplyOwed
    );
  }

  /** Apply one edit to the live record and tell its window what became of it. */
  private applyEdit(
    unit: RecordUnit,
    edit: RecordEdit,
    requestId: string,
  ): DesktopStateEditOutcome {
    const result: RecordEditResult = unit.blocked
      ? { kind: "refused", refusal: NEWER_FORMAT_REFUSAL }
      : edit(unit.current.value);
    let applied: DesktopStateEditOutcome;
    switch (result.kind) {
      case "set": {
        const changed = !jsonValuesEqual(unit.current.value, result.value);
        if (changed) this.applyOrdinary(unit, result.value);
        this.owe(unit, requestId, unit.editSeq);
        applied = { outcome: changed ? "applied" : "unchanged" };
        break;
      }
      case "acknowledged":
      case "unchanged":
        this.owe(unit, requestId, unit.editSeq);
        applied = {
          outcome: result.kind === "acknowledged" ? "applied" : "unchanged",
        };
        break;
      case "refused":
        this.owe(unit, requestId, null);
        this.settleRefused(requestId, unit);
        applied = { outcome: "refused", refusal: result.refusal };
        break;
    }
    this.publishRecord(requestId, unit, applied, false);
    return applied;
  }

  private applyHeldEdits(unit: RecordUnit): void {
    for (const { edit, requestId, admit } of unit.heldEdits.splice(0)) {
      if (requestId === null) {
        const restored = edit(unit.current.value);
        if (this.admits(admit) && restored.kind === "set" && !unit.blocked) {
          this.applyOrdinary(unit, restored.value);
          this.emitRecord(null, unit);
        } else {
          this.refuseOwed(unit);
        }
        continue;
      }
      if (this.admits(admit)) {
        this.applyEdit(unit, edit, requestId);
      } else {
        this.refuseHeld(unit, requestId);
      }
    }
  }

  private admits(admit: () => void): boolean {
    try {
      admit();
      return true;
    } catch {
      return false;
    }
  }

  /** Refuse every request still owed on `unit`'s applied edits. */
  private refuseOwed(unit: RecordUnit): void {
    for (const requestId of [...unit.unsettled]) {
      if (this.owed.get(requestId)?.seq !== null) {
        this.settleRefused(requestId, unit);
      }
    }
  }

  /** Held edits a delete, a clear or a confirmed save ended before they applied. */
  private dropHeldEdits(unit: RecordUnit): void {
    for (const { requestId } of unit.heldEdits.splice(0)) {
      if (requestId !== null) this.refuseHeld(unit, requestId);
    }
  }

  private refuseHeld(unit: RecordUnit, requestId: string): void {
    this.settleRefused(requestId, unit);
    this.publishRecord(
      requestId,
      unit,
      {
        outcome: "refused",
        refusal: LIFETIME_REFUSAL,
      },
      false,
    );
  }

  /**
   * Track an accepted request until a caller learns whether it is on disk:
   * `seq` is the edit count that holds it, or `null` while it is held.
   */
  private owe(unit: RecordUnit, requestId: string, seq: number | null): void {
    const entry = this.owed.get(requestId);
    if (entry === undefined) {
      this.owed.set(requestId, {
        unit,
        seq,
        settled: null,
        waiters: [],
      });
      unit.unsettled.add(requestId);
    } else {
      entry.seq = seq;
    }
    if (seq !== null && seq <= unit.durableSeq) {
      this.settleOwed(requestId, {
        requestId,
        outcome: "durable",
        record: unit.durable,
      });
    }
  }

  /**
   * Whether the edit of an accepted `requestId` is on disk, once that is
   * known: `owed` answers at once while its write is failing (it stays owed
   * and is retried), and `unknown` names a request this process has no
   * answer for.
   */
  awaitDurable(
    request: DesktopStateAwaitDurableRequest,
  ): Promise<DesktopStateAwaitDurableResult> {
    const { requestId } = request;
    const entry = this.owed.get(requestId);
    if (entry === undefined) {
      return Promise.resolve({ requestId, outcome: "unknown" });
    }
    if (entry.settled !== null) {
      return Promise.resolve({
        ...entry.settled,
        record: this.servedRecord(entry.unit, entry.settled.record),
      });
    }
    if (entry.unit.failing) {
      return Promise.resolve({
        requestId,
        outcome: "owed",
        record: this.servedRecord(entry.unit, entry.unit.current),
      });
    }
    const answer = Promise.withResolvers<DesktopStateAwaitDurableResult>();
    entry.waiters.push(answer);
    return answer.promise;
  }

  private settleOwed(
    requestId: string,
    result: DesktopStateDurableResult,
  ): void {
    const entry = this.owed.get(requestId);
    if (entry === undefined || entry.settled !== null) return;
    entry.settled = result;
    entry.unit.unsettled.delete(requestId);
    for (const waiter of entry.waiters.splice(0)) {
      waiter.resolve({
        ...result,
        record: this.servedRecord(entry.unit, result.record),
      });
    }
    this.settledRequests.push(requestId);
    while (this.settledRequests.length > SETTLED_REQUESTS_KEPT) {
      const oldest = this.settledRequests.shift();
      if (oldest !== undefined) this.owed.delete(oldest);
    }
  }

  private settleRefused(requestId: string, unit: RecordUnit): void {
    this.settleOwed(requestId, {
      requestId,
      outcome: "refused",
      record: unit.current,
    });
  }

  /** Every edit up to `seq` is on disk: settle the requests it holds. */
  private settleDurable(unit: RecordUnit, seq: number): void {
    unit.durableSeq = Math.max(unit.durableSeq, seq);
    for (const requestId of [...unit.unsettled]) {
      const entry = this.owed.get(requestId);
      if (
        entry !== undefined &&
        entry.seq !== null &&
        entry.seq <= unit.durableSeq
      ) {
        this.settleOwed(requestId, {
          requestId,
          outcome: "durable",
          record: unit.durable,
        });
      }
    }
  }

  /**
   * Answer `owed` to everyone waiting on `unit`'s edits up to `seq` (or on
   * any of its edits, with `null`). The edits stay owed.
   */
  private answerOwed(unit: RecordUnit, seq: number | null): void {
    for (const requestId of unit.unsettled) {
      const entry = this.owed.get(requestId);
      if (entry === undefined) continue;
      if (seq !== null && (entry.seq === null || entry.seq > seq)) continue;
      for (const waiter of entry.waiters.splice(0)) {
        waiter.resolve({
          requestId,
          outcome: "owed",
          record: this.servedRecord(unit, unit.current),
        });
      }
    }
  }

  /** An ordinary change: served at once, written after the batch. */
  private applyOrdinary(
    unit: RecordUnit,
    value: DesktopStateRecordValue,
  ): void {
    unit.current = {
      value: this.withoutUnadmittedMirroredDrafts(unit, value, "persist"),
      revision: this.nextRevision(),
    };
    unit.editSeq += 1;
    unit.dirty = true;
    if (unit.batch !== null || unit.retry !== null) return;
    unit.batch = this.options.clock.schedule(BATCH_MS, () => {
      unit.batch = null;
      this.runTurn(() => this.writeRecord(unit));
    });
  }

  /**
   * Serve the defaults at `revision`, owe the unlink, and retire the key.
   * A request still owed on the record is refused: the delete ended it.
   */
  private acceptDelete(unit: RecordUnit, revision: number): void {
    unit.current = { value: null, revision };
    unit.durable = unit.current;
    unit.dirty = false;
    unit.durableSeq = unit.editSeq;
    this.refuseOwed(unit);
    // The cutoff makes an unread file's contents moot: it is unlinked.
    if (unit.rereadOwed) {
      unit.rereadOwed = false;
      unit.blocked = false;
    }
    cancelTimers(unit);
    unit.scanned = true;
    unit.servedLocally = false;
    // The delete's cutoff, above the import's generation, keeps the import out.
    unit.legacyApplyOwed = false;
    if (unit.importPending !== null) {
      settlePending(unit.importPending);
      unit.importPending = null;
    }
  }

  /** A retirement of the record's key or of its email source is not on disk yet. */
  private owesRetirement(unit: RecordUnit): boolean {
    return [unit.retireKey, ...emailSourceKeys(unit)].some(
      (key) =>
        this.isKeyRetired(unit.route, key) &&
        !this.isRetiredOnDisk(unit.route, key),
    );
  }

  private retireInMemory(keys: readonly string[]): void {
    for (const key of keys) this.ledger.retired.add(key);
  }

  /** Settle the imports whose key reached the ledger on disk. */
  private settleImports(): void {
    for (const unit of this.records.values()) {
      if (
        unit.importPending !== null &&
        this.ledger.retiredOnDisk.has(unit.retireKey)
      ) {
        settlePending(unit.importPending);
        unit.importPending = null;
      }
    }
  }

  /** Answers whether `work` settled before `ms` passed. */
  private settlesWithin(work: Promise<void>, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = this.options.clock.schedule(ms, () => {
        resolve(false);
      });
      const settled = (): void => {
        timer.cancel();
        resolve(true);
      };
      work.then(settled, settled);
    });
  }

  /** Resolve once every import settles or after `ms`, detaching on timeout. */
  private waitForImports(
    pending: readonly PendingImport[],
    ms: number,
  ): Promise<void> {
    return new Promise((resolve) => {
      const wait = { remaining: pending.length, timer: NO_TIMER };
      const finish = (): void => {
        wait.timer.cancel();
        for (const item of pending) item.waiters.delete(settledOne);
        resolve();
      };
      function settledOne(): void {
        wait.remaining -= 1;
        if (wait.remaining === 0) finish();
      }
      wait.timer = this.options.clock.schedule(ms, finish);
      for (const item of pending) item.waiters.add(settledOne);
    });
  }

  private snapshot(requestId: string): DesktopStateSnapshot {
    const records: Record<string, DesktopStateRecord> = {};
    const localStorageKeys: string[] = [];
    const retiredKeys: string[] = [];
    for (const unit of this.deviceRecords()) {
      if (this.ledger.blocked) {
        records[unit.route.key] =
          unit.route.file === WORKSPACE_FOLDERS_FILE
            ? { ...DEFAULT_RECORD, reconciling: true }
            : DEFAULT_RECORD;
        continue;
      }
      if (this.servedFromLocalStorage(unit)) {
        unit.servedLocally = true;
        localStorageKeys.push(unit.route.key);
        // Never in the cleanup list too: the window would delete the copy it
        // and every other window still serve.
        continue;
      }
      records[unit.route.key] = this.servedRecord(unit, unit.current);
      if (this.ledger.retiredOnDisk.has(unit.retireKey)) {
        retiredKeys.push(unit.route.key);
      }
    }
    return {
      requestId,
      revision: this.revisionCounter,
      records,
      localStorageKeys,
      retiredKeys,
      clearRevision: this.clearRevision,
      ledgerHeld: this.ledger.blocked,
    };
  }

  private servedRecord(
    unit: RecordUnit,
    record: DesktopStateRecord,
  ): DesktopStateRecord {
    if (
      unit.route.file === WORKSPACE_FOLDERS_FILE &&
      (this.reconcilingWorkspaceFolders || this.holdsEdits(unit))
    )
      return { ...record, reconciling: true };
    if (unit.route.file !== WORKTREE_INTENT_STAGING_FILE) {
      if (record.value === null) return record;
      const visible = this.withoutUnadmittedMirroredDrafts(
        unit,
        record.value,
        "serve",
      );
      if (visible === record.value) return record;
      this.heldMirroredDraftRecords.add(unit);
      return { ...record, value: visible };
    }
    if (this.stagingHeld(unit)) return DEFAULT_RECORD;
    const { value } = record;
    if (value === null) return record;
    const visible = withoutLandingStagingSlots(
      value,
      (slot) => this.stagingRetirement(slot) === "retired",
    );
    return visible === value
      ? record
      : { value: visible, revision: record.revision };
  }

  admitDraftAuthorEdit(edit: AuthoredDraftEdit): DraftTakeSlot | null {
    if (edit.clearRevision !== this.clearRevision) return null;
    const { address } = edit;
    const current = this.draftTakeSlot(address);
    const writer = JSON.stringify([edit.editorId, address.kind, address.key]);
    const previous = this.admittedDraftEdits.get(writer) ?? 0;
    if (edit.sequence <= previous)
      return current?.editId === authoredDraftEditId(edit) ? current : null;
    const taken = this.takenDraftAddresses.get(edit.draftId);
    if (taken !== undefined && !sameDraftTakeAddress(taken, address))
      return null;
    if (
      taken === undefined &&
      this.landingStagingRetirements?.retiredState(edit.draftId) === "retired"
    )
      return null;
    const slot = admitAuthoredDraftEdit(edit, current);
    if (slot === null) return null;
    this.admittedDraftEdits.set(writer, edit.sequence);
    this.installDraftTakeSlot(address, slot);
    return slot;
  }

  occupyDraftSlot(address: DraftTakeAddress, clearRevision: number): void {
    if (clearRevision !== this.clearRevision) return;
    const slot = this.draftTakeSlot(address);
    if (slot?.leased === true && !slot.used)
      this.installDraftTakeSlot(address, { ...slot, used: true });
  }

  prepareChatDraftTake(source: DraftTakeSource): DraftTake | null {
    if (source.clearRevision !== this.clearRevision) return null;
    const { pendingEdit } = source;
    if (
      pendingEdit !== undefined &&
      !sameDraftTakeAddress(source.address, pendingEdit.address)
    )
      return null;
    const admitted =
      pendingEdit === undefined ? null : this.admitDraftAuthorEdit(pendingEdit);
    const current = this.draftTakeSlot(source.address);
    const observed =
      admitted === null
        ? source
        : {
            ...source,
            draftId: admitted.draftId,
            observedEditId: admitted.editId,
          };
    if (this.takenDraftAddresses.has(observed.draftId)) return null;
    return prepareDraftTake(
      observed,
      current,
      this.ledger.cutoffs.clearGeneration,
    );
  }

  applyChatDraftTake(take: DraftTake): void {
    if (take.clearGeneration !== this.ledger.cutoffs.clearGeneration) return;
    this.takenDraftAddresses.set(take.draftId, take.address);
    const current = this.draftTakeSlot(take.address);
    if (current !== null && current.draftId !== take.draftId) return;
    const kept = parseMirroredDraftRow(take.kept);
    this.installDraftTakeSlot(take.address, {
      draftId: take.freshId,
      row: take.kept,
      editId: typeof kept?.draftEditId === "string" ? kept.draftEditId : null,
      used: take.kept !== null,
      leased: true,
    });
  }

  canRestoreChatDraftTake(take: DraftTake, newAddress: boolean): boolean {
    if (take.clearGeneration !== this.ledger.cutoffs.clearGeneration)
      return false;
    const slot = this.draftTakeSlot(take.address);
    return slot === null
      ? newAddress
      : slot.draftId === take.freshId && !slot.used;
  }

  restoreChatDraftTake(take: DraftTake, newAddress: boolean): boolean {
    if (!this.canRestoreChatDraftTake(take, newAddress)) return false;
    const submitted = parseMirroredDraftRow(take.submitted);
    if (submitted === null) return false;
    this.installDraftTakeSlot(take.address, {
      draftId: take.freshId,
      row: moveDraftPayload(submitted, take.freshId, take.address.kind),
      editId: null,
      leased: true,
      used: true,
    });
    return true;
  }

  private draftTakeSlot(address: DraftTakeAddress): DraftTakeSlot | null {
    const unit = this.loadedRecord({
      key: draftTakeRecordKey(address),
      accountId: null,
    });
    const key = draftTakeSlotKey(address);
    const held = this.draftTakeSlots.get(key);
    if (held !== undefined && this.pendingDraftSlots.has(key)) return held;
    const collection = mirroredDraftField(unit);
    if (collection === null) return null;
    const state = asRecordValue(unit.current.value?.state ?? null);
    const rows = asRecordValue(state?.[collection] ?? null);
    const leases = asRecordValue(state?.draftSlotsByAddress ?? null);
    const lease = asRecordValue(leases?.[address.key] ?? null);
    const leasedId = typeof lease?.draftId === "string" ? lease.draftId : null;
    const row = serializedDraftRow(
      rows?.[address.key],
      mirroredComposerChatId(unit, address.key),
    );
    return row === null
      ? leasedId === null
        ? null
        : {
            draftId: leasedId,
            row: null,
            editId: null,
            used: lease?.used === true,
            leased: true,
          }
      : {
          draftId: row.draftId,
          row: JSON.stringify(row),
          editId: typeof row.draftEditId === "string" ? row.draftEditId : null,
          used: true,
          leased: leasedId === row.draftId,
        };
  }

  private installDraftTakeSlot(
    address: DraftTakeAddress,
    slot: DraftTakeSlot,
  ): void {
    const slotKey = draftTakeSlotKey(address);
    this.draftTakeSlots.set(slotKey, slot);
    this.pendingDraftSlots.add(slotKey);
    this.runTurn(() => {
      if (this.draftTakeSlots.get(slotKey) !== slot) return Promise.resolve();
      const unit = this.loadedRecord({
        key: draftTakeRecordKey(address),
        accountId: null,
      });
      const collection = mirroredDraftField(unit);
      if (collection === null) return Promise.resolve();
      const value = unit.current.value;
      const state = asRecordValue(value?.state ?? null);
      const draft = parseMirroredDraftRow(slot.row);
      const rows = { ...asRecordValue(state?.[collection] ?? null) };
      const leases = { ...asRecordValue(state?.draftSlotsByAddress ?? null) };
      if (slot.leased)
        leases[address.key] = { draftId: slot.draftId, used: slot.used };
      if (draft === null) delete rows[address.key];
      else
        rows[address.key] = JSON.stringify({
          ...draft,
          draftEditId: slot.editId,
        });
      this.applyOrdinary(unit, {
        version: CURRENT_PERSIST_VERSION,
        ...value,
        state: {
          ...state,
          [collection]: rows,
          ...(slot.leased ? { draftSlotsByAddress: leases } : {}),
        },
      });
      this.pendingDraftSlots.delete(slotKey);
      this.publishRecord(null, unit, null, true);
      return Promise.resolve();
    });
  }

  mirroredDraftOwner(draftId: string): string | null {
    for (const row of this.admittedMirroredRows(draftId)) {
      if (typeof row.ownerHostId === "string" && row.ownerHostId.length > 0)
        return row.ownerHostId;
    }
    return null;
  }

  /** Flush only the address transition when its take never reached the ledger. */
  async removeSubmittedDraftVersions(
    drafts: readonly (DesktopDraftDelivery & {
      readonly take?: DraftTake | undefined;
    })[],
  ): Promise<void> {
    await this.turn(async () => {
      const records = new Set<RecordUnit>();
      for (const { take } of drafts) {
        if (
          take === undefined ||
          take.clearGeneration !== this.ledger.cutoffs.clearGeneration
        )
          continue;
        records.add(
          this.loadedRecord({
            key: draftTakeRecordKey(take.address),
            accountId: null,
          }),
        );
      }
      for (const unit of records) await this.writeRecord(unit);
    });
  }

  keptChatDraftIsSafe(take: DraftTake): boolean {
    if (take.clearGeneration !== this.ledger.cutoffs.clearGeneration)
      return true;
    if (this.pendingDraftSlots.has(draftTakeSlotKey(take.address)))
      return false;
    const unit = this.loadedRecord({
      key: draftTakeRecordKey(take.address),
      accountId: null,
    });
    const field = mirroredDraftField(unit);
    if (field === null) return false;
    const state = asRecordValue(unit.durable.value?.state ?? null);
    const rows = asRecordValue(state?.[field] ?? null);
    const row = serializedDraftRow(
      rows?.[take.address.key],
      mirroredComposerChatId(unit, take.address.key),
    );
    if (row?.draftId === take.freshId) return true;
    if (unit.durableSeq < unit.editSeq) return false;
    if (row !== null) return row.draftId !== take.draftId;
    const leases = asRecordValue(state?.draftSlotsByAddress ?? null);
    const lease = asRecordValue(leases?.[take.address.key] ?? null);
    return (
      typeof lease?.draftId === "string" &&
      lease.draftId !== take.draftId &&
      (lease.draftId !== take.freshId || lease.used === true)
    );
  }

  private *admittedMirroredRows(draftId: string | null) {
    for (const unit of this.records.values()) {
      const field = mirroredDraftField(unit);
      if (field === null) continue;
      const mapped = asRecordValue(unit.current.value?.state ?? null);
      const rows = asRecordValue(mapped?.[field] ?? null);
      if (rows === null) continue;
      for (const [key, raw] of Object.entries(rows)) {
        const row = serializedDraftRow(raw, mirroredComposerChatId(unit, key));
        if (row !== null && (draftId === null || row.draftId === draftId))
          yield row;
      }
    }
  }

  private admitMirroredDraftEdits(
    unit: RecordUnit,
    record: DesktopStateRecordValue | null,
    edit: PreferenceEdit,
  ): PreferenceEdit {
    const collection = mirroredDraftField(unit);
    const retirements = this.landingStagingRetirements;
    if (collection === null || retirements === null) return edit;
    const state = asRecordValue(record?.state ?? null);
    const rows = asRecordValue(state?.[collection] ?? null);
    return {
      ...edit,
      fields: edit.fields.filter((field) => {
        const [map, key] = field.path;
        if (map !== collection || field.path.length !== 2 || key === undefined)
          return true;
        const chatId = mirroredComposerChatId(unit, key);
        const current = serializedDraftRow(rows?.[key], chatId);
        if (field.kind === "delete")
          return (
            current === null ||
            (field.draftId === undefined
              ? !this.takenDraftAddresses.has(current.draftId)
              : field.draftId === current.draftId)
          );
        const row = serializedDraftRow(field.value, chatId);
        if (row === null) return true;
        if (retirements.retiredState(row.draftId) === "retired") return false;
        const kind =
          unit.route.file === "new-conversation-drafts"
            ? "new-chat"
            : unit.route.file === "composer-drafts-by-task"
              ? "chat-composer"
              : null;
        if (kind === null) return true;
        const slot = this.draftTakeSlots.get(draftTakeSlotKey({ kind, key }));
        if (slot === undefined) return true;
        return (
          slot.draftId === row.draftId &&
          (slot.editId === null || slot.editId === row.draftEditId)
        );
      }),
    };
  }

  private withoutUnadmittedMirroredDrafts(
    unit: RecordUnit,
    value: DesktopStateRecordValue,
    purpose: "persist" | "serve",
  ): DesktopStateRecordValue {
    const field = mirroredDraftField(unit);
    const retirements = this.landingStagingRetirements;
    if (field === null || retirements === null) return value;
    const state = asRecordValue(value.state ?? null);
    if (state === null) return value;
    const rows = asRecordValue(state[field] ?? null);
    if (rows === null) return value;
    let changed = false;
    const entries = Object.entries(rows).flatMap(([key, raw]) => {
      const chatId = mirroredComposerChatId(unit, key);
      const row = serializedDraftRow(raw, chatId);
      if (row === null) return [[key, raw] as const];
      const admission = retirements.retiredState(row.draftId);
      if (purpose === "serve" && admission === "live")
        retirements.noteServedMirroredDraft?.(row.draftId);
      if (
        admission === "live" ||
        (admission === "unknown" && purpose === "persist")
      )
        return [[key, raw] as const];
      changed = true;
      return [];
    });
    return changed
      ? { ...value, state: { ...state, [field]: Object.fromEntries(entries) } }
      : value;
  }

  private accountSnapshot(
    accountId: string,
    emailImport: DesktopStateEmailImport | null,
  ): DesktopStateAccountRecords {
    const records: Record<string, DesktopStateRecord> = {};
    const retiredKeys: string[] = [];
    const retiredEmailKeys: string[] = [];
    const held =
      this.ledger.blocked ||
      this.accountEvidenceUnavailable ||
      this.accountFences.has(accountHash(accountId));
    for (const unit of this.accountRecords(accountId)) {
      if (held || this.stagingHeld(unit)) {
        records[unit.route.key] = DEFAULT_RECORD;
        continue;
      }
      records[unit.route.key] = this.servedRecord(unit, unit.current);
      if (this.isRetiredOnDisk(unit.route, unit.retireKey)) {
        retiredKeys.push(unit.route.key);
      }
      if (
        emailImport !== null &&
        this.isRetiredOnDisk(
          unit.route,
          emailRetireKey(unit.route, accountHash(emailImport.email)),
        )
      ) {
        retiredEmailKeys.push(unit.route.key);
      }
    }
    return {
      revision: this.revisionCounter,
      records,
      retiredKeys,
      retiredEmailKeys,
      held,
    };
  }

  /**
   * Nothing has decided this key yet: the window keeps it in Local Storage.
   * A key with a file is this process's, marked or not, so a launch whose
   * scan does not run still serves it.
   */
  private servedFromLocalStorage(unit: RecordUnit): boolean {
    if (
      this.ledger.blocked ||
      this.openedWhileLedgerBlocked ||
      (this.landingStagingRetirements !== null &&
        mirroredDraftField(unit) !== null) ||
      this.hasPendingDelete(unit)
    )
      return false;
    if (unit.servedLocally) return true;
    return (
      unit.route.scope === "device" &&
      unit.current.value === null &&
      !unit.scanned &&
      !hasFile(unit) &&
      !this.isRetired(unit)
    );
  }

  /**
   * Whether a write of this record carries the import mark: a record that
   * holds an import, or whose key is retired, an account's as a device's.
   */
  private marks(unit: RecordUnit): boolean {
    return unit.marked || this.isRetired(unit);
  }

  /** A record a write may change; a key still served from Local Storage is refused. */
  private writableRecord(id: DesktopStateRecordId): RecordUnit {
    const unit = this.loadedRecord(id);
    if (this.servedFromLocalStorage(unit)) {
      throw new Error(`${id.key} is still served from Local Storage`);
    }
    return unit;
  }

  private loadedRecord(id: DesktopStateRecordId): RecordUnit {
    this.requireLoaded();
    const route = this.routesByKey.get(id.key);
    if (route === undefined) {
      throw new Error(`not a routed desktop state key: ${id.key}`);
    }
    if (route.scope === "device") {
      if (id.accountId !== null) {
        throw new Error(`${id.key} is device-wide and takes no account`);
      }
      const unit = this.records.get(route.file);
      if (unit === undefined) throw new Error(`no record for ${id.key}`);
      return unit;
    }
    if (id.accountId === null || id.accountId.length === 0) {
      throw new Error(`${id.key} is account-scoped and needs an account`);
    }
    const stem = `${route.file}.${accountHash(id.accountId)}`;
    let unit = this.records.get(stem);
    if (unit === undefined) {
      unit = newRecordUnit(route, id.accountId, stem);
      // An unlisted folder may hold this bucket's file: never write over it.
      unit.blocked = this.accountsUndiscovered;
      unit.undiscovered = this.accountsUndiscovered;
      this.records.set(stem, unit);
    }
    unit.accountId = id.accountId;
    return unit;
  }

  private requireLoaded(): void {
    if (!this.loadDone) throw new Error("desktop state is not loaded yet");
  }

  private emitRecord(requestId: string | null, unit: RecordUnit): void {
    this.publishRecord(requestId, unit, null, false);
  }

  /** The record notice, carrying what became of `requestId`'s edit when `applied` says. */
  private publishRecord(
    requestId: string | null,
    unit: RecordUnit,
    applied: DesktopStateEditOutcome | null,
    draftProjection: boolean,
  ): void {
    if (unit.route.scope === "account" && unit.accountId === null) return;
    this.emit({
      kind: "record",
      requestId,
      id: {
        key: unit.route.key,
        accountId: unit.route.scope === "account" ? unit.accountId : null,
      },
      record: {
        ...this.servedRecord(unit, unit.current),
        ...(draftProjection ? { draftProjection: true } : {}),
      },
      ...(applied === null ? {} : { applied }),
    });
  }

  /** A listener that throws is logged; it never fails or undoes the turn. */
  private emit(change: DesktopStateChange): void {
    for (const listener of this.changeListeners) {
      try {
        listener(change);
      } catch (error) {
        this.options.logger.error("[desktop-state] a change listener failed", {
          kind: change.kind,
          error: loggableError(error),
        });
      }
    }
  }

  private accountRecords(accountId: string): RecordUnit[] {
    return this.options.routes
      .filter((route) => route.scope === "account")
      .map((route) => this.loadedRecord({ key: route.key, accountId }));
  }

  private hashedAccountRecords(hash: string): RecordUnit[] {
    return this.options.routes
      .filter((route) => route.scope === "account")
      .map((route) => {
        const stem = `${route.file}.${hash}`;
        const existing = this.records.get(stem);
        if (existing !== undefined) return existing;
        const unit = newRecordUnit(route, null, stem);
        unit.undiscovered = this.accountsUndiscovered;
        this.records.set(stem, unit);
        return unit;
      });
  }

  private deviceRecords(): RecordUnit[] {
    return [...this.records.values()].filter(
      (unit) => unit.route.scope === "device",
    );
  }

  /** Retired in memory, owed or not. */
  private isRetired(unit: RecordUnit): boolean {
    return this.isKeyRetired(unit.route, unit.retireKey);
  }

  /** Retired in memory, owed or not; a clear retires every account's bucket of a key at once. */
  private isKeyRetired(route: DesktopStateRoute, retireKey: string): boolean {
    return (
      this.ledger.retired.has(retireKey) ||
      (route.scope === "account" &&
        this.ledger.retired.has(everyAccountRetireKey(route)))
    );
  }

  private isRetiredOnDisk(
    route: DesktopStateRoute,
    retireKey: string,
  ): boolean {
    return (
      this.ledger.retiredOnDisk.has(retireKey) ||
      (route.scope === "account" &&
        this.ledger.retiredOnDisk.has(everyAccountRetireKey(route)))
    );
  }

  private nextRevision(): number {
    this.revisionCounter += 1;
    return this.revisionCounter;
  }

  private pathOf(stem: string): string {
    return join(this.options.directory, `${stem}.json`);
  }

  private async listDirectory(): Promise<readonly string[]> {
    try {
      return await this.options.fs.readdir(this.options.directory);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
  }

  private async unlinkIfPresent(path: string): Promise<void> {
    try {
      await this.options.fs.unlink(path);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }

  private async unlinkQuietly(path: string): Promise<void> {
    try {
      await this.options.fs.unlink(path);
    } catch {
      // A temp file left behind is removed at the next start.
    }
  }

  /** Run `op` as the next turn of the lane; the turn after it starts only once it has ended. */
  private turn<T>(op: () => Promise<T>): Promise<T> {
    this.pendingTurns += 1;
    const run = this.lane.then(op);
    this.lane = run.then(
      () => {
        this.pendingTurns -= 1;
      },
      () => {
        this.pendingTurns -= 1;
      },
    );
    return run;
  }

  /** A turn nobody awaits: a timer's or a retry's. */
  private runTurn(job: () => Promise<void>): void {
    this.turn(job).catch((error: unknown) => {
      this.options.logger.error("[desktop-state] a scheduled write failed", {
        error: loggableError(error),
      });
    });
  }
}

function withoutLandingStagingSlots(
  record: DesktopStateRecordValue,
  shouldRelease: (slot: string) => boolean,
): DesktopStateRecordValue {
  const state = asRecordValue(record.state ?? null);
  if (state === null) return record;
  const intentByKey = asRecordValue(state.intentByKey ?? null) ?? {};
  const consumeIdBySlot = asRecordValue(state.consumeIdBySlot ?? null) ?? {};
  const slots = new Set([
    ...Object.keys(intentByKey),
    ...Object.keys(consumeIdBySlot),
  ]);
  const released = [...slots].filter(shouldRelease);
  if (released.length === 0) return record;
  const remainingIntents = { ...intentByKey };
  const remainingConsumes = { ...consumeIdBySlot };
  for (const slot of released) {
    delete remainingIntents[slot];
    delete remainingConsumes[slot];
  }
  return {
    ...record,
    state: {
      ...state,
      intentByKey: remainingIntents,
      consumeIdBySlot: remainingConsumes,
    },
  };
}

function retryDelay(attempt: number): number {
  return (
    RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] ?? 1_000
  );
}

function draftTakeSlotKey(address: DraftTakeAddress): string {
  return JSON.stringify([address.kind, address.key]);
}

function mirroredDraftField(unit: RecordUnit): string | null {
  switch (unit.route.file) {
    case "new-conversation-drafts":
      return "draftPatchesByEpicId";
    case "composer-drafts-by-task":
    case "interview-drafts-by-task":
      return "drafts";
    default:
      return null;
  }
}

function mirroredComposerChatId(
  unit: RecordUnit,
  key: string,
): string | undefined {
  return unit.route.file === "composer-drafts-by-task"
    ? chatDraftAddressFromKey(key)?.chatId
    : undefined;
}

type SerializedMirroredDraftRow = Readonly<Record<string, unknown>> & {
  readonly draftId: string;
};

function serializedDraftRow(
  raw: JsonValue | undefined,
  composerChatId: string | undefined,
): SerializedMirroredDraftRow | null {
  const row = parseMirroredDraftRow(raw);
  if (row === null) return null;
  const draftId =
    composerChatId === undefined
      ? row.draftId
      : persistedComposerDraftId(row, composerChatId);
  return typeof draftId === "string" ? { ...row, draftId } : null;
}

function newRecordUnit(
  route: DesktopStateRoute,
  accountId: string | null,
  stem: string,
): RecordUnit {
  return {
    stem,
    route,
    accountId,
    retireKey:
      route.scope === "device"
        ? route.key
        : `${route.key}@${stem.slice(route.file.length + 1)}`,
    current: DEFAULT_RECORD,
    durable: DEFAULT_RECORD,
    heldEdits: [],
    unsettled: new Set(),
    editSeq: 0,
    durableSeq: 0,
    dirty: false,
    blocked: false,
    rereadOwed: false,
    unlinkOwed: false,
    checkUnlink: false,
    batch: null,
    retry: null,
    retryAttempt: 0,
    confirmedFailures: 0,
    failing: false,
    marked: false,
    servedLocally: false,
    importPending: null,
    emailSource: null,
    undiscovered: false,
    // A draft record is the drafts import's alone: no open scan decides it.
    scanned: DRAFT_RECORD_KEY_SET.has(route.key),
    legacyApplyOwed: false,
  };
}

/** The retired-list entry of an account key's old bucket named by the email with `hash`. */
function emailRetireKey(route: DesktopStateRoute, hash: string): string {
  return `${route.key}@email.${hash}`;
}

function accountEmailKey(account: string, email: string): string {
  return `account-email.${account}.${email}`;
}

function rendererReceiptKey(receipt: RendererAccountRetirement): string {
  return `${rendererReceiptPrefix(receipt.accountHash)}${receipt.id}`;
}

function rendererReceiptPrefix(hash: string): string {
  return `renderer-receipt.${hash}.`;
}

/** The retired-list entry of the email-named bucket `unit` imported, if any. */
function emailSourceKeys(unit: RecordUnit): readonly string[] {
  return unit.emailSource === null
    ? []
    : [emailRetireKey(unit.route, unit.emailSource)];
}

/** The retired-list entry a clear writes for every account's bucket of `route`. */
function everyAccountRetireKey(route: DesktopStateRoute): string {
  return `${route.key}@*`;
}

/** A record edit as what it makes of the record: a value, or no change. */
function editResult(value: DesktopStateRecordValue | null): RecordEditResult {
  return value === null ? { kind: "unchanged" } : { kind: "set", value };
}

/** What an edit's outcome does to the record, as the write path takes it. */
function recordEditResult(
  outcome: PreferenceOperationOutcome,
): RecordEditResult {
  switch (outcome.kind) {
    case "applied":
      return { kind: "set", value: outcome.record };
    case "unchanged":
      return { kind: "unchanged" };
    case "refused":
      return { kind: "refused", refusal: outcome.reason };
  }
}

function settlePending(pending: PendingImport): void {
  const waiters = [...pending.waiters];
  pending.waiters.clear();
  for (const waiter of waiters) waiter();
}

function hasFile(unit: RecordUnit): boolean {
  return unit.blocked || unit.durable.value !== null;
}

function requireMembers(
  unit: RecordUnit,
  kind: "surface-host-selection" | "local-snapshot-clears",
): void {
  if (unit.route.members?.kind !== kind) {
    throw new Error(`${unit.route.key} does not take ${kind} changes`);
  }
}

function cancelTimers(unit: RecordUnit): void {
  unit.batch?.cancel();
  unit.batch = null;
  cancelRetry(unit);
}

function cancelRetry(streak: WriteStreak): void {
  streak.retry?.cancel();
  streak.retry = null;
}

/** A file's text as its envelope's body, or why it is not one. */
function parseEnvelope(raw: string): ReadResult {
  const envelope = asRecordValue(parseJsonText(raw));
  if (envelope === null) return { kind: "unreadable", reason: "not JSON" };
  const formatVersion = envelope.formatVersion;
  if (typeof formatVersion !== "number" || !Number.isInteger(formatVersion)) {
    return { kind: "unreadable", reason: "no format version" };
  }
  if (formatVersion > FORMAT_VERSION) {
    return {
      kind: "newer",
      formatVersion,
      generation: envelopeGeneration(envelope),
    };
  }
  const body = envelope.body;
  if (formatVersion !== FORMAT_VERSION || body === undefined) {
    return { kind: "unreadable", reason: "bad envelope" };
  }
  const importedFrom = envelope.importedFrom;
  return {
    kind: "ok",
    body,
    imported: envelope.imported === true,
    importedFrom:
      typeof importedFrom === "string" &&
      ACCOUNT_HASH_PATTERN.test(importedFrom)
        ? importedFrom
        : null,
    generation: envelopeGeneration(envelope),
    fields: envelope,
  };
}

/**
 * A record's file text; `imported` writes the import mark beside the value,
 * with the email hash of the bucket it came from when there is one.
 */
function envelopeText(
  value: DesktopStateRecordValue,
  imported: boolean,
  importedFrom: string | null,
  generation: number,
): string {
  const envelope: Record<string, JsonValue> = {
    formatVersion: FORMAT_VERSION,
  };
  envelope.generation = generation;
  if (imported) {
    envelope.imported = true;
    if (importedFrom !== null) envelope.importedFrom = importedFrom;
  }
  envelope.body = value;
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

function envelopeGeneration(envelope: DesktopStateRecordValue): number {
  const generation = envelope.generation;
  if (
    typeof generation === "number" &&
    Number.isSafeInteger(generation) &&
    generation > 0
  ) {
    return generation;
  }
  return 0;
}

/** A stage's body holds the batch as text, so its depth is the batch's own. */
function stagedBatchBody(batch: JsonValue): DesktopStateRecordValue {
  return { batch: JSON.stringify(batch) };
}

/** The batch a stage's body holds, read by the parser admission used. */
function stagedBatch(body: JsonValue): JsonValue | null {
  const text = asRecordValue(body)?.batch;
  return typeof text === "string" ? parseJsonText(text) : null;
}

/**
 * A marked stage as read: its batch, when it is the stage the mark names and
 * holds a batch of its family.
 */
function decodedStage(
  family: LegacyFamily,
  read: ReadResult,
  generation: number,
): LegacyStage {
  const batch =
    read.kind === "ok" && read.generation === generation
      ? stagedBatch(read.body)
      : null;
  return batch !== null && legacyBatchSchemas[family].safeParse(batch).success
    ? { kind: "read", batch }
    : { kind: "undecodable" };
}

function parseJsonText(raw: string): JsonValue | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return parseJsonValue(parsed) ?? null;
}

/** A Local Storage string as `route`'s record, or `null` when it is not one. */
function parseRecordText(
  route: DesktopStateRoute,
  raw: string,
): DesktopStateRecordValue | null {
  const record = asRouteRecord(route, parseJsonText(raw));
  const state = asRecordValue(record?.state ?? null);
  if (record === null || state === null || route.record === "object")
    return record;
  const kept = parseJsonValue(withoutTerminalAgentState(route.file, state));
  return { ...record, state: kept ?? state };
}

/**
 * `value` as `route`'s record in the shape the route declares, or `null` when
 * it is not one.
 */
function asRouteRecord(
  route: DesktopStateRoute,
  value: JsonValue | null,
): DesktopStateRecordValue | null {
  const record = asRecordValue(value);
  if (record === null || route.record === "object") return record;
  const version = record.version;
  if (typeof version !== "number" || !Number.isFinite(version)) return null;
  if (asRecordValue(record.state ?? null) === null) return null;
  return record;
}

function requireRouteRecord(
  route: DesktopStateRoute,
  value: DesktopStateRecordValue,
): void {
  if (asRouteRecord(route, value) === null) {
    throw new Error(`${route.key} takes only a ${route.record} record`);
  }
}

function parseAccountChoiceCutoffs(
  value: JsonValue | undefined,
  recordCutoffs: ReadonlyMap<string, number>,
  generation: number,
): ReadonlyMap<string, number> | null {
  const cutoffs = new Map<string, number>();
  if (value === undefined) {
    for (const [key, cutoff] of recordCutoffs) {
      if (key.startsWith(ACCOUNT_RETIREMENT_CUTOFF_PREFIX))
        cutoffs.set(key.slice(ACCOUNT_RETIREMENT_CUTOFF_PREFIX.length), cutoff);
    }
    return cutoffs;
  }
  const parsed = asRecordValue(value);
  if (parsed === null) return null;
  for (const [hash, cutoff] of Object.entries(parsed)) {
    if (
      !ACCOUNT_HASH_PATTERN.test(hash) ||
      typeof cutoff !== "number" ||
      !Number.isSafeInteger(cutoff) ||
      cutoff <= 0 ||
      cutoff > generation
    )
      return null;
    cutoffs.set(hash, cutoff);
  }
  return cutoffs;
}

function parseCutoffs(fields: DesktopStateRecordValue): Cutoffs | null {
  const generation = fields.clearGeneration;
  const clear = fields.clearCutoff;
  const scoped = fields.recordCutoffs;
  const files = fields.clearFiles;
  const receipts = fields.accountRetirements;
  const imagesFrom = fields.draftImagesFrom;
  const legacyMarks = parseLegacyMarks(fields.legacyMarks);
  if (legacyMarks === null) return null;
  const judgedThrough = fields.receiptsJudgedThrough ?? 0;
  const proven = fields.accountsProven ?? null;
  if (
    generation === undefined &&
    clear === undefined &&
    scoped === undefined &&
    files === undefined
  ) {
    return { ...EMPTY_CUTOFFS, legacyMarks };
  }
  if (
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    typeof clear !== "number" ||
    !Number.isSafeInteger(clear) ||
    clear < 0 ||
    clear > generation ||
    scoped === undefined ||
    files === undefined ||
    !isJsonArray(files)
  )
    return null;
  const recorded = asRecordValue(scoped);
  if (recorded === null) return null;
  const recordCutoffs = new Map<string, number>();
  for (const [key, cutoff] of Object.entries(recorded)) {
    if (
      typeof cutoff !== "number" ||
      !Number.isSafeInteger(cutoff) ||
      cutoff <= clear ||
      cutoff > generation
    ) {
      return null;
    }
    recordCutoffs.set(key, cutoff);
  }
  const accountChoiceCutoffs = parseAccountChoiceCutoffs(
    fields.accountChoiceCutoffs,
    recordCutoffs,
    generation,
  );
  if (accountChoiceCutoffs === null) return null;
  const accountRetirements = new Map<string, string>();
  if (receipts !== undefined) {
    const map = asRecordValue(receipts);
    if (map === null) return null;
    for (const [hash, id] of Object.entries(map)) {
      if (!ACCOUNT_HASH_PATTERN.test(hash) || typeof id !== "string")
        return null;
      accountRetirements.set(hash, id);
    }
  }
  const clearFiles: string[] = [];
  for (const name of files) {
    if (
      typeof name !== "string" ||
      name === "" ||
      name === "." ||
      name === ".." ||
      name === IMPORT_FILE_NAME ||
      basename(name) !== name
    ) {
      return null;
    }
    clearFiles.push(name);
  }
  // Absent from a ledger no such build has written: its first read is now,
  // before any clear it accepts moves the cutoff.
  const draftImagesFrom = imagesFrom ?? clear;
  if (
    typeof draftImagesFrom !== "number" ||
    !Number.isSafeInteger(draftImagesFrom) ||
    draftImagesFrom < 0 ||
    draftImagesFrom > clear
  ) {
    return null;
  }
  if (
    typeof judgedThrough !== "number" ||
    !Number.isSafeInteger(judgedThrough) ||
    judgedThrough < 0
  )
    return null;
  let accountsProven: ProvenAccounts | null = null;
  if (proven !== null) {
    const fieldsOf = asRecordValue(proven);
    const through = fieldsOf?.through;
    const listed = fieldsOf?.accounts;
    if (
      typeof through !== "number" ||
      !Number.isSafeInteger(through) ||
      through < 0 ||
      listed === undefined ||
      !isJsonArray(listed)
    )
      return null;
    const accounts = new Set<string>();
    for (const hash of listed) {
      if (typeof hash !== "string" || !ACCOUNT_HASH_PATTERN.test(hash))
        return null;
      accounts.add(hash);
    }
    accountsProven = { through, accounts };
  }
  return {
    clearGeneration: generation,
    clearCutoff: clear,
    recordCutoffs,
    accountChoiceCutoffs,
    accountRetirements,
    clearFiles,
    draftImagesFrom,
    legacyMarks,
    receiptsJudgedThrough: judgedThrough,
    accountsProven,
  };
}

function parseLegacyMarks(
  value: JsonValue | undefined,
): ReadonlyMap<LegacyFamily, LegacyMark> | null {
  const marks = new Map<LegacyFamily, LegacyMark>();
  if (value === undefined) return marks;
  const recorded = asRecordValue(value);
  if (recorded === null) return null;
  for (const family of LEGACY_FAMILIES) {
    const mark = recorded[family];
    if (mark === undefined) continue;
    const fields = asRecordValue(mark);
    const generation = fields?.generation;
    const state = fields?.state;
    if (
      typeof generation !== "number" ||
      !Number.isSafeInteger(generation) ||
      generation < 0 ||
      (state !== "imported" && state !== "retired")
    )
      return null;
    marks.set(family, { generation, state });
  }
  return marks;
}

function parseRetiredList(body: JsonValue): readonly string[] | null {
  if (!isJsonArray(body)) return null;
  const keys: string[] = [];
  for (const entry of body) {
    if (typeof entry !== "string") return null;
    keys.push(entry);
  }
  return keys;
}

/**
 * Apply `edit` to the map at `state[field]` of a zustand record, creating the
 * record at `version` when there is none. Answers `null` when nothing changed.
 */
function updateStateMap(
  current: DesktopStateRecordValue | null,
  version: number,
  field: string,
  edit: (map: Record<string, JsonValue>) => void,
): DesktopStateRecordValue | null {
  const record: DesktopStateRecordValue = current ?? { version };
  const state = asRecordValue(record.state ?? null) ?? {};
  const before = asRecordValue(state[field] ?? null) ?? {};
  const map: Record<string, JsonValue> = { ...before };
  edit(map);
  if (JSON.stringify(map) === JSON.stringify(before)) return null;
  return { ...record, state: { ...state, [field]: map } };
}

/** `value` as a record (a JSON object), or `null` when it is not one. */
export function asRecordValue(
  value: JsonValue | null,
): DesktopStateRecordValue | null {
  if (value === null || typeof value !== "object" || isJsonArray(value)) {
    return null;
  }
  return value;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = error.code;
  return typeof code === "string" ? code : null;
}
