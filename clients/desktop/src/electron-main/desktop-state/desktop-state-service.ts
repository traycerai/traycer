import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  DesktopStateChange,
  DesktopStateClearRequest,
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
import { syncDirectory, writeFileDurably } from "../app/durable-file-write";

export const DESKTOP_STATE_DIRECTORY_NAME = "desktop-state";

const IMPORT_FILE_NAME = "import.json";
const IMPORT_STEM = "import";
/** Written before a clear accepts, so a restart can finish the sweep. */
const CLEAR_SWEEP_FILE_NAME = "clear-sweep.json";
const CLEAR_SWEEP_STEM = "clear-sweep";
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
export type DesktopStateAdmit = (
  id: DesktopStateRecordId,
  operation: "write" | "remove",
) => void;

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

/** A window's request for one account's records. */
export interface DesktopStateAccountLoad {
  readonly requestId: string;
  readonly accountId: string;
  readonly importReport: DesktopStateImportReport;
  /** As the request's: the old email-named buckets, left in place. */
  readonly emailImport: DesktopStateEmailImport | null;
  /** Run in the load's turn: binds the window to the account, or answers `false` to refuse. */
  readonly admit: () => boolean;
  /** Asked as the answer is built: whether the binding still holds. */
  readonly stillAdmitted: () => boolean;
}

/** An account's records, shaped like the device snapshot. */
/** An accepted clear, once all of it is on disk. */
export interface DesktopStateClearDone {
  readonly requestId: string;
  readonly revision: number;
}

/** A retirement of one account, from the window that retired it. */
export interface DesktopStateAccountRetirement {
  readonly requestId: string;
  readonly accountId: string;
  /** Run in the same turn the deletes are accepted, before any later operation. */
  readonly accepted: () => void;
}

export interface DesktopStateAccountRecords {
  readonly revision: number;
  readonly records: Readonly<Record<string, DesktopStateRecord>>;
  readonly retiredKeys: readonly string[];
  readonly retiredEmailKeys: readonly string[];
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

/** What a failed write leaves pending, for its warning. */
type PendingAfterFailure = "retry" | "nothing";

interface Revisioned {
  readonly value: DesktopStateRecordValue | null;
  readonly revision: number;
}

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

interface RecordUnit extends WriteStreak {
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
   * `current` is owed to disk: a write of its value, or for `value: null`
   * an unlink of the file once the key is retired on disk.
   */
  dirty: boolean;
  /** Never written this launch: a newer build's file, a read error, or an undiscoverable bucket. */
  blocked: boolean;
  /**
   * A retirement deleted this blocked record's account: its file is still
   * unlinked, retried like any delete, though the record stays unwritable.
   */
  unlinkOwed: boolean;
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
}

interface ImportLedger extends WriteStreak {
  readonly retired: Set<string>;
  readonly retiredOnDisk: Set<string>;
  /**
   * Keys retired while a transient fault blocked the file: owed, and written
   * with the file's own keys once it can be read again.
   */
  readonly pending: Set<string>;
  /** Unreadable or unwritable: nothing is imported while it lasts. */
  blocked: boolean;
  /**
   * Why it is blocked. `newer`: a newer build's file, never written by this
   * build, which therefore never imports, so a delete unlinks freely.
   * `error`: a fault that may pass, so a delete's unlink waits for its
   * retirement to be written over the file once it can be read.
   */
  blockedBy: LedgerBlock | null;
}

type LedgerBlock = "newer" | "error";

/** An accepted clear's sweep: the keys it retires and the files it deletes, fixed at acceptance. */
interface ClearWork extends WriteStreak {
  owed: boolean;
  keys: readonly string[];
  files: readonly string[];
}

/** `import.json` read: its keys, a file to set aside, or none this launch. */
type LedgerRead =
  | { readonly kind: "retired"; readonly keys: readonly string[] }
  | { readonly kind: "bad" }
  | { readonly kind: "blocked"; readonly by: LedgerBlock };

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
    }
  | { readonly kind: "unreadable"; readonly reason: string }
  | { readonly kind: "newer"; readonly formatVersion: number }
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
  private readonly records = new Map<string, RecordUnit>();
  private readonly ledger: ImportLedger = {
    retired: new Set(),
    retiredOnDisk: new Set(),
    pending: new Set(),
    blocked: false,
    blockedBy: null,
    retry: null,
    retryAttempt: 0,
    failing: false,
  };
  private readonly clearWork: ClearWork = {
    owed: false,
    keys: [],
    files: [],
    retry: null,
    retryAttempt: 0,
    failing: false,
  };
  /** The folder could not be listed at start: an account's files are found only by name, when it loads. */
  private accountsUndiscovered = false;
  /**
   * A window was told this launch to serve an undecided key from Local
   * Storage, which it does for life: no later scan takes one over, or two
   * windows would serve one key from two places. The next launch imports.
   */
  private importFrozen = false;
  /** Turns queued or running. */
  private pendingTurns = 0;
  private revisionCounter = 0;
  private lane: Promise<void> = Promise.resolve();
  private loaded: Promise<void> | null = null;
  private loadDone = false;
  private tmpCounter = 0;
  /**
   * Bumped when a clear's sweep marker commits, and restored from that
   * marker on the next launch. Envelopes written after that carry it, so a
   * resumed sweep can tell a later edit from a file the clear still owes.
   */
  private writeGeneration = 0;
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

  constructor(options: DesktopStateServiceOptions) {
    this.options = options;
    const stems = new Set<string>([IMPORT_STEM, CLEAR_SWEEP_STEM]);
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
  }

  /** Read every file. Runs once, as the first turn, before any window exists. */
  load(): Promise<void> {
    this.loaded ??= this.turn(async () => {
      await this.loadFiles();
      this.loadDone = true;
    });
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

  /** The snapshot an open answers with, freezing the import if it leaves a key in Local Storage. */
  private openAnswer(requestId: string): DesktopStateSnapshot {
    const snapshot = this.snapshot(requestId);
    if (snapshot.localStorageKeys.length > 0 || this.servesUnscannedFile()) {
      this.importFrozen = true;
    }
    return snapshot;
  }

  /** The write operations, each refused in its own turn unless `admit` accepts it. */
  admitting(admit: DesktopStateAdmit): DesktopStateWrites {
    return {
      setItem: (request) => this.setItemIn(request, admit),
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
      const retiredByName = await this.readUndiscoveredRecords(
        request.accountId,
      );
      discovered.resolve();
      // The ledger and the scan stay inside the open import budget.
      if (retiredByName) await this.flushLedger();
      await this.applyAccountScan(request);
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
    return this.setItemIn(request, ADMIT_ALL);
  }

  private setItemIn(
    request: DesktopStateSetItemRequest,
    admit: DesktopStateAdmit,
  ): Promise<DesktopStateWriteResult> {
    return this.turn(async () => {
      admit(request.id, "write");
      const unit = this.writableRecord(request.id);
      requireRouteRecord(unit.route, request.value);
      this.applyOrdinary(unit, request.value, request.requestId);
      return { requestId: request.requestId, record: unit.current };
    });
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
      admit(request.id, "write");
      const unit = this.writableRecord(request.id);
      requireMembers(unit, "surface-host-selection");
      const next = updateStateMap(
        unit.current.value,
        request.version,
        "selections",
        (map) => {
          for (const change of request.changes) {
            if (change.hostId === null) {
              delete map[change.surfaceKey];
            } else {
              map[change.surfaceKey] = change.hostId;
            }
          }
        },
      );
      if (next !== null) this.applyOrdinary(unit, next, request.requestId);
      return { requestId: request.requestId, record: unit.current };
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
      admit(request.id, "write");
      const unit = this.writableRecord(request.id);
      requireMembers(unit, "local-snapshot-clears");
      const next = updateStateMap(
        unit.current.value,
        request.version,
        "clearedAtByScope",
        (map) => {
          map[request.scopeKey] = request.clearedAt;
        },
      );
      if (next !== null) this.applyOrdinary(unit, next, request.requestId);
      return { requestId: request.requestId, record: unit.current };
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
      admit(request.id, "write");
      const unit = this.writableRecord(request.id);
      const members = unit.route.members;
      if (members?.kind !== "seen") {
        throw new Error(`${unit.route.key} does not take seen marks`);
      }
      const next = updateStateMap(
        unit.current.value,
        request.version,
        "seen",
        (map) => {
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
        },
      );
      if (next !== null) this.applyOrdinary(unit, next, request.requestId);
      return { requestId: request.requestId, record: unit.current };
    });
  }

  /**
   * Commit `value` only if the record is still at `baseRevision`, and answer
   * `saved: true` only once exactly these bytes are on disk. Nothing is
   * served or broadcast before that, and the save is never retried. When it
   * fails, memory is unchanged; if its bytes may be on disk, the record is
   * owed again, so the next write puts back what windows are served.
   */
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
      admit(request.id, "write");
      const unit = this.writableRecord(request.id);
      requireRouteRecord(unit.route, request.value);
      if (unit.blocked || unit.current.revision !== request.baseRevision) {
        return {
          requestId: request.requestId,
          saved: false,
          record: unit.current,
        };
      }
      const marked = this.marks(unit);
      const text = envelopeText(
        request.value,
        marked,
        unit.emailSource,
        this.writeGeneration,
      );
      const outcome = await this.writeRefusedSave(unit.stem, text);
      this.noteOutcome(unit, unit.route.key, outcome, "nothing");
      if (outcome.kind !== "committed") {
        if (outcome.kind === "uncertain") {
          unit.dirty = true;
          this.ensureWrite(unit);
        }
        return {
          requestId: request.requestId,
          saved: false,
          record: unit.current,
        };
      }
      unit.current = { value: request.value, revision: this.nextRevision() };
      unit.durable = unit.current;
      unit.dirty = false;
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
   * Accept a delete: serve and broadcast the defaults, retire the key, and
   * owe the unlink. Answers once the retirement and the unlink are on disk,
   * folder synced, and rejects if they are not yet; the delete stays owed
   * and is retried. A blocked file is never unlinked.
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
      admit(request.id, "remove");
      const unit = this.loadedRecord(request.id);
      this.acceptDelete(unit, this.nextRevision());
      this.emitRecord(request.requestId, unit);
      await this.writeRecord(unit);
      // A blocked record is not written, so its retirement is saved here.
      if (unit.blocked) await this.flushLedger();
      this.requireRetired([unit.retireKey]);
      if (unit.dirty) {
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
   * the folder lists now, set-aside and blocked ones included. Answers once
   * all of it is on disk and rejects if it is not yet; the clear stays owed.
   *
   * Refused before anything changes when the retirement cannot be saved (the
   * ledger is still unreadable) or the folder cannot be listed: the files and
   * Local Storage both stay.
   */
  clear(request: DesktopStateClearRequest): Promise<DesktopStateClearDone> {
    return this.turn(async () => {
      this.requireLoaded();
      // Read again, but published only once the clear is accepted: a refused
      // clear leaves the ledger blocked, so no window's ownership moves.
      let recovered: LedgerRead | null = null;
      if (this.ledger.blocked) {
        const read = await this.readLedger();
        if (!(await this.ledgerUsable(read))) {
          throw new Error(
            "desktop state cannot save retired keys; not cleared",
          );
        }
        recovered = read;
      }
      const files = await this.listClearedFiles();
      const keys: string[] = [];
      for (const route of this.options.routes) {
        keys.push(
          route.scope === "device" ? route.key : everyAccountRetireKey(route),
        );
      }
      for (const unit of this.records.values()) keys.push(unit.retireKey);
      // The marker commits before anything is served or unlinked. A restart
      // resumes only this list, and only the files still older than it.
      this.writeGeneration += 1;
      const recorded = await this.writeStemFile(
        CLEAR_SWEEP_STEM,
        clearSweepText(this.writeGeneration, keys, files),
      );
      if (recorded.kind !== "committed") {
        this.writeGeneration -= 1;
        throw new Error("desktop state could not record the clear", {
          cause: recorded.error,
        });
      }
      if (recovered !== null) this.publishLedger(recovered);
      const revision = this.nextRevision();
      for (const unit of this.records.values()) {
        // A file blocked for its own reasons is deleted by the clear and may
        // be written again; a bucket nobody could look for stays memory only.
        if (!unit.undiscovered) unit.blocked = false;
        this.acceptDelete(unit, revision);
      }
      this.retireInMemory(keys);
      this.clearWork.owed = true;
      this.clearWork.keys = keys;
      this.clearWork.files = files;
      this.emit({ kind: "cleared", requestId: request.requestId, revision });
      for (const unit of this.records.values()) await this.writeRecord(unit);
      await this.finishClear();
      this.requireRetired(keys);
      const unfinished = [...this.records.values()].some((unit) => unit.dirty);
      if (this.clearWork.owed || unfinished) {
        throw new Error("desktop state could not finish the clear yet");
      }
      return { requestId: request.requestId, revision };
    });
  }

  /**
   * An account's sign-out, whether or not it was admitted this launch: in
   * one turn, delete each of its records (serve and broadcast the defaults
   * and retire the bucket, so no later scan imports it), then `accepted` ends
   * the write authority of every copy from before. Answers once that is
   * accepted; the unlinks are owed and written after it, retried as any
   * delete is, and nothing waits on them. A blocked record's file is
   * unlinked too, or the next launch would read the account's picks back
   * from it; the record stays unwritable for the launch.
   */
  async retireAccount(request: DesktopStateAccountRetirement): Promise<void> {
    await this.load();
    return this.turn(async () => {
      const units = this.accountRecords(request.accountId);
      const revision = this.nextRevision();
      for (const unit of units) {
        this.acceptDelete(unit, revision);
        if (unit.blocked) unit.unlinkOwed = true;
        this.emitRecord(request.requestId, unit);
      }
      request.accepted();
      for (const unit of units) {
        this.runTurn(() => this.writeRecord(unit));
      }
    });
  }

  /**
   * Write everything owed so far: records, deletes, a clear and the ledger.
   * Every quit path awaits this; what stays unsaved is logged by store. It
   * takes its turn behind every operation that arrived before it.
   */
  flush(): Promise<void> {
    return this.turn(async () => {
      // The ledger first: the unlinks and the sweep depend on it.
      cancelRetry(this.ledger);
      await this.flushLedger();
      for (const unit of this.records.values()) {
        cancelTimers(unit);
        await this.writeRecord(unit);
      }
      cancelRetry(this.clearWork);
      await this.finishClear();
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
      .filter((unit) => (unit.blocked ? unit.unlinkOwed : unit.dirty))
      .map((unit) => unit.route.key);
    if (this.clearWork.owed) unsaved.push(CLEAR_STORE);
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

  /** A routed key's route, or `null` for a key that is not routed. */
  routeOf(key: string): DesktopStateRoute | null {
    return this.routesByKey.get(key) ?? null;
  }

  private async loadFiles(): Promise<void> {
    const directory = this.options.directory;
    try {
      await this.ensureDirectoryEntry();
    } catch (error) {
      this.options.logger.warn("[desktop-state] could not create the folder", {
        error,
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
        error,
      });
    }
    for (const name of names) {
      if (!name.endsWith(".tmp")) continue;
      try {
        await this.options.fs.unlink(join(directory, name));
      } catch (error) {
        this.options.logger.warn(
          "[desktop-state] could not remove a temp file",
          { name, error },
        );
      }
    }

    await this.loadLedger();
    await this.recoverRefusedMarkers(names);
    await this.recoverRemovedMarkers(names);
    await this.noteClearSweep();

    for (const route of this.options.routes) {
      if (route.scope !== "account") continue;
      const prefix = `${route.file}.`;
      for (const name of names) {
        if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
        const hash = name.slice(prefix.length, -".json".length);
        if (!ACCOUNT_HASH_PATTERN.test(hash)) continue;
        const stem = `${route.file}.${hash}`;
        this.records.set(stem, newRecordUnit(route, null, stem));
      }
    }

    for (const unit of this.records.values()) {
      await this.loadRecord(unit);
    }
    await this.blankPreClearRecords();
    // A marked file's key is retired, including one whose import was cut off
    // before its retirement reached disk, and so is the email-named bucket
    // it was imported from.
    this.retireInMemory(
      [...this.records.values()]
        .filter((unit) => unit.marked)
        .flatMap((unit) => [unit.retireKey, ...emailSourceKeys(unit)]),
    );
    await this.flushLedger();
    if (this.clearWork.owed) await this.finishClear();
  }

  private async loadLedger(): Promise<void> {
    const read = await this.readLedger();
    if (await this.ledgerUsable(read)) {
      this.publishLedger(read);
    } else {
      this.ledger.blocked = true;
      this.ledger.blockedBy = read.kind === "blocked" ? read.by : "error";
    }
  }

  /** `import.json` as read, changing nothing in memory. */
  private async readLedger(): Promise<LedgerRead> {
    const result = await this.readEnvelope(this.pathOf(IMPORT_STEM));
    if (result.kind === "missing") return { kind: "retired", keys: [] };
    if (result.kind === "ok") {
      const retired = parseRetiredList(result.body);
      return retired === null
        ? { kind: "bad" }
        : { kind: "retired", keys: retired };
    }
    if (result.kind === "unreadable") return { kind: "bad" };
    this.warnBlocked(IMPORT_FILE_NAME, result);
    return { kind: "blocked", by: result.kind === "newer" ? "newer" : "error" };
  }

  /** Whether `read` gives a ledger to use; a bad file is set aside first. */
  private async ledgerUsable(read: LedgerRead): Promise<boolean> {
    if (read.kind === "blocked") return false;
    if (read.kind === "retired") return true;
    return this.setAside(IMPORT_STEM, IMPORT_FILE_NAME, "bad retired list");
  }

  /** Use a ledger read; the retirements owed while it was blocked join it. */
  private publishLedger(read: LedgerRead): void {
    this.ledger.blocked = false;
    this.ledger.blockedBy = null;
    if (read.kind === "retired") {
      for (const key of read.keys) {
        this.ledger.retired.add(key);
        this.ledger.retiredOnDisk.add(key);
      }
    }
    for (const key of this.ledger.pending) this.ledger.retired.add(key);
    this.ledger.pending.clear();
  }

  private async loadRecord(unit: RecordUnit): Promise<void> {
    const result = await this.readEnvelope(this.pathOf(unit.stem));
    switch (result.kind) {
      case "missing":
        return;
      case "ok": {
        const body = asRouteRecord(unit.route, result.body);
        if (body !== null) {
          unit.current = { value: body, revision: 0 };
          unit.durable = unit.current;
          unit.marked = result.imported;
          unit.emailSource = result.imported ? result.importedFrom : null;
          return;
        }
        await this.setAsideRecord(unit, `not a ${unit.route.record} record`);
        return;
      }
      case "unreadable":
        await this.setAsideRecord(unit, result.reason);
        return;
      case "newer":
      case "error":
        unit.blocked = true;
        this.warnBlocked(unit.route.key, result);
    }
  }

  private warnBlocked(
    store: string,
    result: Extract<ReadResult, { kind: "newer" | "error" }>,
  ): void {
    if (result.kind === "newer") {
      this.options.logger.warn(
        "[desktop-state] a newer build wrote this store; using defaults",
        { store, formatVersion: result.formatVersion },
      );
    } else {
      this.options.logger.warn(
        "[desktop-state] could not read this store; using defaults",
        { store, error: result.error },
      );
    }
  }

  private async setAsideRecord(
    unit: RecordUnit,
    reason: string,
  ): Promise<void> {
    if (!(await this.setAside(unit.stem, unit.route.key, reason))) {
      unit.blocked = true;
      return;
    }
    // A device file's mark cannot be read once it is set aside, so only the
    // ledger can say its key was imported.
    if (unit.route.scope === "account") this.retireInMemory([unit.retireKey]);
  }

  /** Rename an unreadable file aside. Answers whether it moved. */
  private async setAside(
    stem: string,
    store: string,
    reason: string,
  ): Promise<boolean> {
    const to = join(
      this.options.directory,
      `${stem}.unreadable-${this.options.clock.now()}.json`,
    );
    try {
      await this.options.fs.rename(this.pathOf(stem), to);
    } catch (error) {
      this.options.logger.warn(
        "[desktop-state] could not set an unreadable store aside; using defaults",
        { store, reason, error },
      );
      return false;
    }
    this.options.logger.warn(
      "[desktop-state] store was unreadable and was set aside; using defaults",
      { store, reason },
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
    if (this.ledger.blocked || this.importFrozen) return;
    const imported: RecordUnit[] = [];
    for (const unit of this.deviceRecords()) {
      if (unit.scanned || unit.blocked || unit.marked || this.isRetired(unit)) {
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
   * one stays blocked. A record this launch already decided is left as it
   * is, and nothing is read while a clear's sweep is owed, since a file it
   * is about to delete is no longer the account's. Answers whether a mark it
   * read retired keys in memory, which the ledger is still to record.
   */
  private async readUndiscoveredRecords(accountId: string): Promise<boolean> {
    if (this.clearWork.owed) return false;
    const marked: RecordUnit[] = [];
    for (const unit of this.accountRecords(accountId)) {
      if (!unit.undiscovered || unit.current.revision > 0 || unit.unlinkOwed) {
        continue;
      }
      unit.undiscovered = false;
      unit.blocked = false;
      await this.loadRecord(unit);
      if (unit.marked) marked.push(unit);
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
  ): Promise<void> {
    const report = request.importReport;
    const units = this.accountRecords(request.accountId);
    if (report.kind !== "complete") return;
    const imported: RecordUnit[] = [];
    const declined: string[] = [];
    for (const unit of units) {
      // A folder that could not be listed may hold this bucket's file, or
      // may not: nothing is imported over it, and nothing is declined for it.
      if (unit.undiscovered) continue;
      const own = Object.hasOwn(report.values, unit.route.key)
        ? report.values[unit.route.key]
        : undefined;
      const email = this.emailCandidate(unit, request.emailImport);
      if (own !== undefined && email !== null && !this.ledger.blocked) {
        // The account's own bucket wins. Retire the email bucket in this
        // load so a later account with the same email cannot import it.
        declined.push(email.retireKey);
      }
      if (own === undefined && email !== null) {
        // An email-named bucket only ever filled a key that had nothing of
        // the account's own. A file, or a record written this launch, is the
        // account's own: it wins, and the bucket is decided so no later scan,
        // nor another account with the email, imports it. A file is known
        // even while the ledger is blocked.
        if (hasFile(unit) || unit.current.revision > 0) {
          if (this.ledger.blocked && !hasFile(unit)) continue;
          unit.scanned = true;
          declined.push(unit.retireKey, email.retireKey);
          continue;
        }
        // An earlier scan that found nothing decided nothing. A key this
        // load cannot import into leaves the bucket for a later load.
        if (
          this.ledger.blocked ||
          unit.blocked ||
          unit.marked ||
          this.isRetired(unit)
        ) {
          continue;
        }
      } else if (
        // As for a device key, a file written without an import is replaced
        // by the bucket, so a launch whose scan failed loses nothing; a value
        // this launch already decided is kept. Nothing is imported while the
        // ledger is blocked: it may hold this key's retirement.
        unit.scanned ||
        unit.blocked ||
        unit.marked ||
        this.isRetired(unit) ||
        unit.current.revision > 0 ||
        this.ledger.blocked
      ) {
        continue;
      }
      unit.scanned = true;
      const raw = own ?? email?.raw;
      const value = raw === undefined ? null : parseRecordText(unit.route, raw);
      if (value === null) continue;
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

  /**
   * The refused bytes are renamed only after a marker that can restore the
   * previous file has committed. `saved` stays false until that marker is
   * gone, so a restart cannot load a save the caller was told failed.
   */
  private async writeRefusedSave(
    stem: string,
    text: string,
  ): Promise<WriteOutcome> {
    const existing = await this.readExistingText(this.pathOf(stem));
    if (existing.kind === "error") {
      return { kind: "failed", error: existing.error };
    }
    const markerStem = refusedStem(stem);
    const marked = await this.writeStemFile(
      markerStem,
      refusedMarkerText(sha256(text), existing.text),
    );
    if (marked.kind !== "committed") {
      await this.unlinkQuietly(this.pathOf(markerStem));
      return marked;
    }
    const outcome = await this.writeStemFile(stem, text);
    if (outcome.kind === "failed") {
      await this.unlinkQuietly(this.pathOf(markerStem));
      return outcome;
    }
    if (outcome.kind !== "committed") return outcome;
    const dropped = await this.unlinkStemFile(this.pathOf(markerStem));
    if (dropped.kind !== "committed") {
      return dropped.kind === "failed"
        ? { kind: "uncertain", error: dropped.error }
        : dropped;
    }
    return outcome;
  }

  /** Remember a delete before the unlink, so a restart can finish it. */
  private async unlinkRecordFile(unit: RecordUnit): Promise<WriteOutcome> {
    const markerStem = removedStem(unit.stem);
    const marked = await this.writeStemFile(
      markerStem,
      removalMarkerText(unit.stem),
    );
    if (marked.kind !== "committed") return marked;
    const outcome = await this.unlinkStemFile(this.pathOf(unit.stem));
    if (outcome.kind !== "committed") return outcome;
    const dropped = await this.unlinkStemFile(this.pathOf(markerStem));
    return dropped.kind === "committed" ? dropped : { kind: "committed" };
  }

  private async recoverRefusedMarkers(names: readonly string[]): Promise<void> {
    for (const name of names) {
      if (!name.startsWith("refused.") || !name.endsWith(".json")) continue;
      const stem = name.slice("refused.".length, -".json".length);
      if (stem.length === 0) continue;
      await this.recoverRefusedMarker(stem);
    }
  }

  private async recoverRefusedMarker(stem: string): Promise<void> {
    const markerPath = this.pathOf(refusedStem(stem));
    const read = await this.readEnvelope(markerPath);
    if (read.kind !== "ok") {
      if (read.kind !== "missing") await this.unlinkQuietly(markerPath);
      return;
    }
    const marker = parseRefusedMarker(read.body);
    if (marker === null) {
      await this.unlinkQuietly(markerPath);
      return;
    }
    const dest = this.pathOf(stem);
    const existing = await this.readExistingText(dest);
    if (existing.kind === "error") return;
    const matches =
      existing.text !== null && sha256(existing.text) === marker.refusedHash;
    if (matches) {
      const restored =
        marker.previous === null
          ? await this.unlinkStemFile(dest)
          : await this.writeStemFile(stem, marker.previous);
      if (restored.kind !== "committed") return;
    }
    await this.unlinkStemFile(markerPath);
  }

  private async recoverRemovedMarkers(names: readonly string[]): Promise<void> {
    for (const name of names) {
      if (!name.startsWith("removed.") || !name.endsWith(".json")) continue;
      const stem = name.slice("removed.".length, -".json".length);
      if (stem.length === 0) continue;
      const data = await this.unlinkStemFile(this.pathOf(stem));
      if (data.kind !== "committed") continue;
      await this.unlinkStemFile(this.pathOf(removedStem(stem)));
    }
  }

  /** Arm a clear sweep whose marker and retirements both survived. */
  private async noteClearSweep(): Promise<void> {
    const read = await this.readEnvelope(this.pathOf(CLEAR_SWEEP_STEM));
    if (read.kind !== "ok") return;
    const sweep = parseClearSweep(read.body);
    if (sweep === null) return;
    if (!sweep.keys.every((key) => this.ledger.retiredOnDisk.has(key))) {
      return;
    }
    this.writeGeneration = Math.max(this.writeGeneration, sweep.generation);
    this.clearWork.owed = true;
    this.clearWork.keys = sweep.keys;
    this.clearWork.files = sweep.files;
  }

  /** Serve nothing for a file the resumed clear still has to delete. */
  private async blankPreClearRecords(): Promise<void> {
    if (!this.clearWork.owed) return;
    const names = new Set(this.clearWork.files);
    for (const unit of this.records.values()) {
      if (!names.has(`${unit.stem}.json`)) continue;
      const decision = await this.clearFileDecision(this.pathOf(unit.stem));
      if (decision !== "delete") continue;
      const none: Revisioned = { value: null, revision: 0 };
      unit.current = none;
      unit.durable = none;
      unit.dirty = false;
      unit.marked = false;
      unit.scanned = true;
    }
  }

  /**
   * `keep` is a later build's file or a write committed after the clear.
   * `failed` is a read fault: the sweep stays owed rather than guessing.
   */
  private async clearFileDecision(
    path: string,
  ): Promise<"missing" | "keep" | "delete" | "failed"> {
    const result = await this.readEnvelope(path);
    switch (result.kind) {
      case "missing":
        return "missing";
      case "newer":
        return "keep";
      case "error":
        return "failed";
      case "unreadable":
        return "delete";
      case "ok":
        return result.generation >= this.writeGeneration ? "keep" : "delete";
    }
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

  /**
   * Put a dirty record's `current` on disk: write its value, or for the
   * defaults unlink its file, after the ledger once a delete has retired the
   * key. A certain commit makes it durable; anything else keeps it dirty and
   * arms a retry.
   */
  private async writeRecord(unit: RecordUnit): Promise<void> {
    if (unit.blocked) {
      await this.unlinkRetiredFile(unit);
      return;
    }
    if (!unit.dirty) return;
    const write = unit.current;
    const marked = this.marks(unit);
    let outcome: WriteOutcome;
    if (write.value === null) {
      await this.flushLedger();
      // No delete's unlink before its retirements are on disk: the file may
      // hold the only durable mark of the key or of its email source. The
      // ledger warned.
      if (this.owesRetirement(unit)) {
        this.scheduleRetry(unit, () => this.writeRecord(unit));
        return;
      }
      outcome = await this.unlinkRecordFile(unit);
    } else {
      outcome = await this.writeStemFile(
        unit.stem,
        envelopeText(
          write.value,
          marked,
          unit.emailSource,
          this.writeGeneration,
        ),
      );
    }
    this.noteOutcome(unit, unit.route.key, outcome, "retry");
    if (outcome.kind !== "committed") {
      this.scheduleRetry(unit, () => this.writeRecord(unit));
      return;
    }
    cancelRetry(unit);
    unit.durable = write;
    unit.dirty = false;
    await this.unlinkQuietly(this.pathOf(refusedStem(unit.stem)));
    if (write.value !== null) await this.retireAfterCommit(unit, marked);
  }

  /**
   * A retirement's unlink of a blocked record's file, after the ledger once
   * its key is retired: owed, logged and retried as any delete's is.
   */
  private async unlinkRetiredFile(unit: RecordUnit): Promise<void> {
    if (!unit.unlinkOwed) return;
    await this.flushLedger();
    // As for any delete: the retirements are on disk first. The ledger warned.
    if (this.owesRetirement(unit)) {
      this.scheduleRetry(unit, () => this.writeRecord(unit));
      return;
    }
    const outcome = await this.unlinkRecordFile(unit);
    this.noteOutcome(unit, unit.route.key, outcome, "retry");
    if (outcome.kind !== "committed") {
      this.scheduleRetry(unit, () => this.writeRecord(unit));
      return;
    }
    cancelRetry(unit);
    unit.unlinkOwed = false;
  }

  /**
   * The files a clear deletes: the folder as listed now, less the ledger. A
   * folder that cannot be listed refuses the clear before anything changes,
   * since no other list holds the set-aside copies.
   */
  private async listClearedFiles(): Promise<readonly string[]> {
    let names: readonly string[];
    try {
      names = await this.listDirectory();
    } catch (error) {
      throw new Error("desktop state cannot list its folder; not cleared", {
        cause: error,
      });
    }
    return names.filter(
      (name) => name !== IMPORT_FILE_NAME && name !== CLEAR_SWEEP_FILE_NAME,
    );
  }

  /**
   * The rest of an accepted clear, once its keys are retired on disk: delete
   * the files listed when it was accepted, then fsync the folder. A file a
   * later write now owns is kept, so that write is never undone; a blocked
   * placeholder owns nothing.
   */
  private async finishClear(): Promise<void> {
    const work = this.clearWork;
    if (!work.owed) return;
    await this.flushLedger();
    if (!work.keys.every((key) => this.ledger.retiredOnDisk.has(key))) {
      // The ledger warned; the sweep retries on its own schedule.
      this.scheduleRetry(work, () => this.finishClear());
      return;
    }
    const outcome = await this.sweepFiles(work.files);
    this.noteOutcome(work, CLEAR_STORE, outcome, "retry");
    if (outcome.kind !== "committed") {
      this.scheduleRetry(work, () => this.finishClear());
      return;
    }
    const marker = await this.unlinkStemFile(this.pathOf(CLEAR_SWEEP_STEM));
    this.noteOutcome(work, CLEAR_STORE, marker, "retry");
    if (marker.kind !== "committed") {
      this.scheduleRetry(work, () => this.finishClear());
      return;
    }
    cancelRetry(work);
    work.owed = false;
    work.files = [];
  }

  private async sweepFiles(files: readonly string[]): Promise<WriteOutcome> {
    const owned = new Set(
      [...this.records.values()]
        .filter((unit) => !unit.blocked && unit.current.value !== null)
        .map((unit) => `${unit.stem}.json`),
    );
    let failure: unknown = null;
    for (const name of files) {
      if (owned.has(name) || name === CLEAR_SWEEP_FILE_NAME) continue;
      const path = join(this.options.directory, name);
      const decision = await this.clearFileDecision(path);
      if (decision === "keep" || decision === "missing") continue;
      if (decision === "failed") {
        failure = new Error(`desktop state could not read ${name}`);
        continue;
      }
      try {
        await this.unlinkIfPresent(path);
      } catch (error) {
        failure = error;
      }
    }
    if (failure !== null) return { kind: "failed", error: failure };
    return this.syncFolder();
  }

  /**
   * One warning per failure streak, saying what is still pending; a
   * confirmed save is a streak of its own, since nothing retries it.
   */
  private noteOutcome(
    streak: WriteStreak,
    store: string,
    outcome: WriteOutcome,
    pending: PendingAfterFailure,
  ): void {
    if (outcome.kind === "committed") {
      if (streak.failing) {
        this.options.logger.info("[desktop-state] store saved again", {
          store,
        });
      }
      streak.failing = false;
      streak.retryAttempt = 0;
      return;
    }
    const detail =
      outcome.kind === "failed"
        ? { error: outcome.error }
        : { error: outcome.error, commit: "uncertain" };
    if (pending === "nothing") {
      this.options.logger.warn(
        "[desktop-state] could not save a confirmed change; it was refused",
        { store, ...detail },
      );
      return;
    }
    if (streak.failing) return;
    streak.failing = true;
    this.options.logger.warn(
      "[desktop-state] could not save this store; will retry",
      { store, ...detail },
    );
  }

  /** The first certain commit of a marked record retires its key in the ledger. */
  private async retireAfterCommit(
    unit: RecordUnit,
    marked: boolean,
  ): Promise<void> {
    if (marked && !this.ledger.blocked) {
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

  /** Throw unless the ledger holds `keys` on disk. */
  private requireRetired(keys: readonly string[]): void {
    if (this.ledger.blocked) {
      throw new Error("desktop state cannot save retired keys this launch");
    }
    if (keys.some((key) => !this.ledger.retiredOnDisk.has(key))) {
      throw new Error("desktop state could not save the retired keys");
    }
  }

  private async flushLedger(): Promise<void> {
    if (this.ledger.blocked) {
      if (this.ledger.pending.size === 0) return;
      // Written over the file's own keys, never in place of them: read it
      // again, and keep owing the retirements until it can be read.
      const read = await this.readLedger();
      if (read.kind === "blocked" && read.by === "newer") {
        // Never written now, and never imported from: the deletes unlink.
        this.ledger.blockedBy = "newer";
        this.ledger.pending.clear();
        return;
      }
      if (!(await this.ledgerUsable(read))) {
        this.scheduleRetry(this.ledger, () => this.flushLedger());
        return;
      }
      this.publishLedger(read);
    }
    if (!this.ledgerOwed()) return;
    const written = [...this.ledger.retired].toSorted();
    const outcome = await this.writeStemFile(
      IMPORT_STEM,
      `${JSON.stringify(
        { formatVersion: FORMAT_VERSION, body: written },
        null,
        2,
      )}\n`,
    );
    this.noteOutcome(this.ledger, IMPORT_FILE_NAME, outcome, "retry");
    if (outcome.kind !== "committed") {
      this.scheduleRetry(this.ledger, () => this.flushLedger());
      return;
    }
    cancelRetry(this.ledger);
    const newlyRetired = written.filter(
      (key) => !this.ledger.retiredOnDisk.has(key),
    );
    for (const key of written) this.ledger.retiredOnDisk.add(key);
    this.settleImports();
    const keys = newlyRetired.filter((key) => {
      const route = this.routesByKey.get(key);
      return route !== undefined && route.scope === "device";
    });
    if (keys.length > 0) this.emit({ kind: "retired", keys });
  }

  private ledgerOwed(): boolean {
    if (this.ledger.pending.size > 0) return true;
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
    const delay =
      RETRY_DELAYS_MS[
        Math.min(streak.retryAttempt, RETRY_DELAYS_MS.length - 1)
      ] ?? 0;
    streak.retryAttempt += 1;
    streak.retry = this.options.clock.schedule(delay, () => {
      streak.retry = null;
      this.runTurn(job);
    });
  }

  /** Make sure a dirty record has a write coming. */
  private ensureWrite(unit: RecordUnit): void {
    if (!unit.dirty || unit.blocked) return;
    if (unit.batch !== null || unit.retry !== null) return;
    this.scheduleRetry(unit, () => this.writeRecord(unit));
  }

  /** An ordinary change: served and broadcast at once, written after the batch. */
  private applyOrdinary(
    unit: RecordUnit,
    value: DesktopStateRecordValue,
    requestId: string,
  ): void {
    unit.current = { value, revision: this.nextRevision() };
    unit.dirty = true;
    this.emitRecord(requestId, unit);
    if (unit.blocked || unit.batch !== null || unit.retry !== null) return;
    unit.batch = this.options.clock.schedule(BATCH_MS, () => {
      unit.batch = null;
      this.runTurn(() => this.writeRecord(unit));
    });
  }

  /** Serve the defaults at `revision`, owe the unlink, and retire the key. */
  private acceptDelete(unit: RecordUnit, revision: number): void {
    unit.current = { value: null, revision };
    unit.dirty = !unit.blocked;
    unit.scanned = true;
    unit.servedLocally = false;
    if (unit.importPending !== null) {
      settlePending(unit.importPending);
      unit.importPending = null;
    }
    // The email-named bucket the record took goes with it, in the same
    // ledger write its unlink waits for. The record keeps naming it until
    // then: the file may be its only durable record.
    this.retireInMemory([unit.retireKey, ...emailSourceKeys(unit)]);
  }

  /** A retirement of the record's key or of its email source is not on disk yet. */
  private owesRetirement(unit: RecordUnit): boolean {
    return [unit.retireKey, ...emailSourceKeys(unit)].some(
      (key) =>
        this.isKeyRetired(unit.route, key) &&
        !this.isRetiredOnDisk(unit.route, key),
    );
  }

  /** While the ledger is blocked by a fault, a key's retirement is owed in `pending`. */
  private retireInMemory(keys: readonly string[]): void {
    if (this.ledger.blockedBy === "newer") return;
    const into = this.ledger.blocked
      ? this.ledger.pending
      : this.ledger.retired;
    for (const key of keys) into.add(key);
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
      if (this.servedFromLocalStorage(unit)) {
        unit.servedLocally = true;
        localStorageKeys.push(unit.route.key);
        // Never in the cleanup list too: the window would delete the copy it
        // and every other window still serve.
        continue;
      }
      records[unit.route.key] = unit.current;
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
    };
  }

  private accountSnapshot(
    accountId: string,
    emailImport: DesktopStateEmailImport | null,
  ): DesktopStateAccountRecords {
    const records: Record<string, DesktopStateRecord> = {};
    const retiredKeys: string[] = [];
    const retiredEmailKeys: string[] = [];
    for (const unit of this.accountRecords(accountId)) {
      records[unit.route.key] = unit.current;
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
    };
  }

  /**
   * Nothing has decided this key yet: the window keeps it in Local Storage.
   * A key with a file is this process's, marked or not, so a launch whose
   * scan does not run still serves it.
   */
  private servedFromLocalStorage(unit: RecordUnit): boolean {
    if (unit.servedLocally) return true;
    return (
      unit.route.scope === "device" &&
      unit.current.value === null &&
      !unit.scanned &&
      !hasFile(unit) &&
      (this.ledger.blocked || !this.isRetired(unit))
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
    if (unit.route.scope === "account" && unit.accountId === null) return;
    this.emit({
      kind: "record",
      requestId,
      id: {
        key: unit.route.key,
        accountId: unit.route.scope === "account" ? unit.accountId : null,
      },
      record: unit.current,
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
          error,
        });
      }
    }
  }

  private accountRecords(accountId: string): RecordUnit[] {
    return this.options.routes
      .filter((route) => route.scope === "account")
      .map((route) => this.loadedRecord({ key: route.key, accountId }));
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
      this.ledger.pending.has(retireKey) ||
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
        error,
      });
    });
  }
}

function accountHash(accountId: string): string {
  return createHash("sha256")
    .update(accountId, "utf8")
    .digest("hex")
    .slice(0, ACCOUNT_HASH_LENGTH);
}

function newRecordUnit(
  route: DesktopStateRoute,
  accountId: string | null,
  stem: string,
): RecordUnit {
  const none: Revisioned = { value: null, revision: 0 };
  return {
    stem,
    route,
    accountId,
    retireKey:
      route.scope === "device"
        ? route.key
        : `${route.key}@${stem.slice(route.file.length + 1)}`,
    current: none,
    durable: none,
    dirty: false,
    blocked: false,
    unlinkOwed: false,
    batch: null,
    retry: null,
    retryAttempt: 0,
    failing: false,
    scanned: false,
    marked: false,
    servedLocally: false,
    importPending: null,
    emailSource: null,
    undiscovered: false,
  };
}

/** The retired-list entry of an account key's old bucket named by the email with `hash`. */
function emailRetireKey(route: DesktopStateRoute, hash: string): string {
  return `${route.key}@email.${hash}`;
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
    return { kind: "newer", formatVersion };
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
  if (generation > 0) envelope.generation = generation;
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
    Number.isInteger(generation) &&
    generation > 0
  ) {
    return generation;
  }
  return 0;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function refusedStem(stem: string): string {
  return `refused.${stem}`;
}

function removedStem(stem: string): string {
  return `removed.${stem}`;
}

function refusedMarkerText(
  refusedHash: string,
  previous: string | null,
): string {
  return `${JSON.stringify(
    { formatVersion: FORMAT_VERSION, body: { refusedHash, previous } },
    null,
    2,
  )}\n`;
}

function removalMarkerText(stem: string): string {
  return `${JSON.stringify(
    { formatVersion: FORMAT_VERSION, body: { stem } },
    null,
    2,
  )}\n`;
}

function clearSweepText(
  generation: number,
  keys: readonly string[],
  files: readonly string[],
): string {
  return `${JSON.stringify(
    { formatVersion: FORMAT_VERSION, body: { generation, keys, files } },
    null,
    2,
  )}\n`;
}

function parseRefusedMarker(
  body: JsonValue,
): { readonly refusedHash: string; readonly previous: string | null } | null {
  const record = asRecordValue(body);
  if (record === null) return null;
  const refusedHash = record.refusedHash;
  const previous = record.previous;
  if (typeof refusedHash !== "string" || refusedHash.length === 0) return null;
  if (previous !== null && typeof previous !== "string") return null;
  return { refusedHash, previous };
}

function parseClearSweep(body: JsonValue): {
  readonly generation: number;
  readonly keys: readonly string[];
  readonly files: readonly string[];
} | null {
  const record = asRecordValue(body);
  if (record === null) return null;
  const generation = record.generation;
  if (
    typeof generation !== "number" ||
    !Number.isInteger(generation) ||
    generation < 1
  ) {
    return null;
  }
  const keys = parseRetiredList(record.keys ?? null);
  const files = parseRetiredList(record.files ?? null);
  if (keys === null || files === null) return null;
  return { generation, keys, files };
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
  return asRouteRecord(route, parseJsonText(raw));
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
