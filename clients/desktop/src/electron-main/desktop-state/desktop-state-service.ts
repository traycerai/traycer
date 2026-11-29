import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type {
  DesktopStateChange,
  DesktopStateClearRequest,
  DesktopStateClearResult,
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
const FORMAT_VERSION = 1;
const BATCH_MS = 100;
/** The last delay repeats. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000, 30_000];
const OPEN_IMPORT_WAIT_MS = 2_000;
const FILE_STEM_PATTERN = /^[a-z0-9-]+$/;
const ACCOUNT_HASH_LENGTH = 16;
const ACCOUNT_HASH_PATTERN = new RegExp(`^[0-9a-f]{${ACCOUNT_HASH_LENGTH}}$`);

/** The file operations the service performs; tests wrap it to fail one. */
export interface DesktopStateFs {
  mkdir(path: string): Promise<void>;
  readdir(path: string): Promise<readonly string[]>;
  readFile(path: string): Promise<string>;
  /** Write and fsync. */
  writeFile(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  syncDirectory(path: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export const nodeDesktopStateFs: DesktopStateFs = {
  mkdir: async (path) => {
    await mkdir(path, { recursive: true, mode: 0o700 });
  },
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
 * How one write of a file ended. `uncertain`: the rename landed but the
 * folder sync failed, so the bytes are visible without being proven durable;
 * `visible` is what reading the file back showed, or `null` if it could not
 * be read.
 */
type WriteOutcome =
  | { readonly kind: "committed" }
  | { readonly kind: "uncertain"; readonly visible: string | null }
  | { readonly kind: "failed"; readonly error: unknown };

interface Revisioned {
  readonly value: DesktopStateRecordValue | null;
  readonly revision: number;
}

/** A promise any number of opens share, settled once. */
interface PendingImport {
  readonly done: Promise<void>;
  readonly settle: () => void;
}

/** Retry and warning state for one file. */
interface WriteStreak {
  batch: DesktopStateTimer | null;
  retry: DesktopStateTimer | null;
  retryAttempt: number;
  /** In a failure streak, already warned about. */
  failing: boolean;
}

interface RecordUnit extends WriteStreak {
  readonly stem: string;
  readonly route: DesktopStateRoute;
  /** The account's own id once an operation has named it; `null` for device records. */
  accountId: string | null;
  /** The Local Storage key this record retires under. */
  readonly retireKey: string;
  /**
   * What windows are served. Runs ahead of `durable` only for ordinary
   * writes, which stay owed until a commit is certain.
   */
  current: Revisioned;
  /** The last write known to be on disk; `value: null` means no file. */
  durable: Revisioned;
  /** A confirmed save accepted and not yet settled: its compare-and-swap base for later ones. */
  confirmedRevision: number | null;
  /** Never written this launch: a newer build's file, a read error, or an undiscoverable bucket. */
  blocked: boolean;
  /** A complete scan has decided this key (imported it or found nothing). */
  scanned: boolean;
  /** The import of a scanned value, until its key is retired on disk. */
  importPending: PendingImport | null;
}

interface ImportLedger extends WriteStreak {
  readonly retired: Set<string>;
  readonly retiredOnDisk: Set<string>;
  /** Unreadable or unwritable this launch: nothing is imported or retired. */
  blocked: boolean;
}

type ReadResult =
  | { readonly kind: "missing" }
  | { readonly kind: "ok"; readonly body: JsonValue }
  | { readonly kind: "unreadable"; readonly reason: string }
  | { readonly kind: "newer"; readonly formatVersion: number }
  | { readonly kind: "error"; readonly error: unknown };

/**
 * The main process's owner of a person's choices in files: one JSON file per
 * routed store, one per account for an account-scoped store, and
 * `import.json` for the keys whose move from Local Storage is done.
 *
 * Two orderings. Operations take effect in arrival order: a delete or a
 * clear holds every operation that arrives after it until it has finished,
 * so a later write never runs first and is never undone by it. File work runs
 * on one queue; an ordinary write is batched for `BATCH_MS` and then writes
 * whatever is current. A result or a broadcast only ever names a revision
 * that is current, and a confirmed save, a delete and a clear only one that
 * is on disk.
 */
export class DesktopStateService {
  private readonly options: DesktopStateServiceOptions;
  private readonly routesByKey = new Map<string, DesktopStateRoute>();
  private readonly records = new Map<string, RecordUnit>();
  private readonly ledger: ImportLedger = {
    retired: new Set(),
    retiredOnDisk: new Set(),
    blocked: false,
    batch: null,
    retry: null,
    retryAttempt: 0,
    failing: false,
  };
  /** The folder could not be listed at start, so account files are unknown. */
  private accountsUndiscovered = false;
  private revisionCounter = 0;
  private fileQueue: Promise<void> = Promise.resolve();
  private arrivalLane: Promise<void> = Promise.resolve();
  private laneDepth = 0;
  private loaded: Promise<void> | null = null;
  private loadDone = false;
  private tmpCounter = 0;
  private readonly changeListeners = new Set<
    (change: DesktopStateChange) => void
  >();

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

  /** Read every file. Runs once, before any window exists. */
  load(): Promise<void> {
    this.loaded ??= this.enqueue(async () => {
      await this.loadFiles();
      this.loadDone = true;
    });
    return this.loaded;
  }

  open(request: DesktopStateOpenRequest): Promise<DesktopStateSnapshot> {
    return this.admit(false, async () => {
      await this.load();
      const report = request.importReport;
      if (report.kind === "complete" && !this.ledger.blocked) {
        for (const unit of this.deviceRecords()) {
          if (
            unit.scanned ||
            unit.current.value !== null ||
            this.isRetired(unit) ||
            hasFile(unit)
          ) {
            continue;
          }
          unit.scanned = true;
          const raw = report.values[unit.route.key];
          const value = raw === undefined ? null : parseRecordText(raw);
          if (value === null) continue;
          unit.importPending = newPendingImport();
          this.applyOrdinary(unit, value, request.requestId, "now");
        }
      }
      const pending = this.deviceRecords().flatMap((unit) =>
        unit.importPending === null ? [] : [unit.importPending.done],
      );
      if (pending.length > 0) {
        await this.waitAtMost(OPEN_IMPORT_WAIT_MS, Promise.all(pending));
      }
      return this.snapshot(request.requestId);
    });
  }

  setItem(
    request: DesktopStateSetItemRequest,
  ): Promise<DesktopStateWriteResult> {
    return this.admit(false, async () => {
      const unit = this.writableRecord(request.id);
      this.applyOrdinary(unit, request.value, request.requestId, "batched");
      return { requestId: request.requestId, record: unit.current };
    });
  }

  setPins(
    request: DesktopStateSetPinsRequest,
  ): Promise<DesktopStateWriteResult> {
    return this.admit(false, async () => {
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
      if (next !== null) {
        this.applyOrdinary(unit, next, request.requestId, "batched");
      }
      return { requestId: request.requestId, record: unit.current };
    });
  }

  setClearTime(
    request: DesktopStateSetClearTimeRequest,
  ): Promise<DesktopStateWriteResult> {
    return this.admit(false, async () => {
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
      if (next !== null) {
        this.applyOrdinary(unit, next, request.requestId, "batched");
      }
      return { requestId: request.requestId, record: unit.current };
    });
  }

  markSeen(
    request: DesktopStateMarkSeenRequest,
  ): Promise<DesktopStateWriteResult> {
    return this.admit(false, async () => {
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
          const kept = marks
            .toSorted((a, b) => a[1] - b[1])
            .slice(Math.max(0, marks.length - members.cap));
          for (const key of Object.keys(map)) delete map[key];
          for (const [key, at] of kept) map[key] = at;
        },
      );
      if (next !== null) {
        this.applyOrdinary(unit, next, request.requestId, "batched");
      }
      return { requestId: request.requestId, record: unit.current };
    });
  }

  /**
   * Commit `value` only if the record is still at `baseRevision`, and answer
   * `saved: true` only once exactly these bytes are on disk. Nothing is
   * served or broadcast before that. A failure is never retried.
   */
  saveConfirmed(
    request: DesktopStateSaveConfirmedRequest,
  ): Promise<DesktopStateSaveConfirmedResult> {
    return this.admit(false, async () => {
      const unit = this.writableRecord(request.id);
      const head = Math.max(unit.current.revision, unit.confirmedRevision ?? 0);
      if (unit.blocked || head !== request.baseRevision) {
        return {
          requestId: request.requestId,
          saved: false,
          record: unit.current,
        };
      }
      const confirmed: Revisioned = {
        value: request.value,
        revision: this.nextRevision(),
      };
      unit.confirmedRevision = confirmed.revision;
      const outcome = await this.enqueue(async () => {
        const written = await this.writeRecordFile(
          unit,
          request.value,
          confirmed.revision,
        );
        if (written.kind === "committed") await this.retireAfterCommit(unit);
        return written;
      });
      if (unit.confirmedRevision === confirmed.revision) {
        unit.confirmedRevision = null;
      }
      if (outcome.kind === "committed") {
        this.adoptConfirmed(unit, confirmed, request.requestId);
        return { requestId: request.requestId, saved: true, record: confirmed };
      }
      if (
        outcome.kind === "uncertain" &&
        outcome.visible !== null &&
        outcome.visible === envelopeText(request.value)
      ) {
        // Visible but not proven durable: windows show what is there, and it
        // stays owed as an ordinary write until a certain commit.
        this.adoptConfirmed(unit, confirmed, null);
        this.ensureRetry(unit);
        return {
          requestId: request.requestId,
          saved: false,
          record: confirmed,
        };
      }
      this.ensureRetry(unit);
      return {
        requestId: request.requestId,
        saved: false,
        record: unit.current,
      };
    });
  }

  /**
   * One logical delete: drop held work for the record, retire its key, and
   * delete its file. Answers only once the retirement and the delete are on
   * disk; a blocked file is kept.
   */
  removeItem(
    request: DesktopStateRemoveItemRequest,
  ): Promise<DesktopStateRemoveResult> {
    return this.admit(true, async () => {
      const unit = this.loadedRecord(request.id);
      this.dropHeldWork(unit);
      const revision = this.nextRevision();
      this.retireInMemory([unit.retireKey]);
      try {
        await this.enqueue(async () => {
          await this.saveLedgerCovering([unit.retireKey]);
          if (!unit.blocked) await this.unlinkIfPresent(this.pathOf(unit.stem));
        });
      } catch (error) {
        this.ensureRetry(unit);
        throw error;
      }
      unit.current = { value: null, revision };
      if (!unit.blocked) unit.durable = { value: null, revision };
      unit.scanned = true;
      this.emitRecord(request.requestId, unit);
      return {
        requestId: request.requestId,
        record: unit.current,
        removeLocalStorage: true,
      };
    });
  }

  /**
   * The explicit reset: drop every unsaved write, retire every routed key,
   * delete every file and set-aside copy, then answer and broadcast
   * "cleared". It may delete a blocked file.
   */
  clear(request: DesktopStateClearRequest): Promise<DesktopStateClearResult> {
    return this.admit(true, async () => {
      this.requireLoaded();
      const revision = this.nextRevision();
      const retireKeys: string[] = [];
      for (const route of this.options.routes) {
        retireKeys.push(
          route.scope === "device" ? route.key : `${route.key}@*`,
        );
      }
      for (const unit of this.records.values()) {
        this.dropHeldWork(unit);
        retireKeys.push(unit.retireKey);
      }
      this.retireInMemory(retireKeys);
      try {
        await this.enqueue(async () => {
          await this.saveLedgerCovering(retireKeys);
          const failed: string[] = [];
          for (const name of await this.listDirectory()) {
            if (name === IMPORT_FILE_NAME) continue;
            try {
              await this.unlinkIfPresent(join(this.options.directory, name));
            } catch (error) {
              this.options.logger.warn(
                "[desktop-state] clear could not delete a file",
                { name, error },
              );
              failed.push(name);
            }
          }
          if (failed.length > 0) {
            throw new Error(
              `desktop state clear could not delete ${failed.length} file(s)`,
            );
          }
        });
      } catch (error) {
        for (const unit of this.records.values()) this.ensureRetry(unit);
        throw error;
      }
      for (const unit of this.records.values()) {
        unit.current = { value: null, revision };
        unit.durable = { value: null, revision };
        unit.blocked = false;
        unit.scanned = true;
      }
      // The folder was listed and emptied, so no unknown bucket file remains.
      this.accountsUndiscovered = false;
      this.emit({ kind: "cleared", requestId: request.requestId, revision });
      return { requestId: request.requestId, revision };
    });
  }

  /**
   * Write everything received so far, including writes waiting on a retry.
   * Every quit path awaits this; a failure is logged naming the stores.
   */
  async flush(): Promise<void> {
    const records = [...this.records.values()];
    for (const unit of records) cancelTimers(unit);
    cancelTimers(this.ledger);
    await this.enqueue(async () => {
      for (const unit of records) await this.flushRecord(unit);
      await this.flushLedger();
    });
    const unsaved = records
      .filter((unit) => !unit.blocked && isOwed(unit))
      .map((unit) => unit.route.key);
    if (this.ledgerOwed()) unsaved.push(IMPORT_FILE_NAME);
    if (unsaved.length > 0) {
      this.options.logger.error("[desktop-state] quit flush failed", {
        stores: unsaved,
      });
    }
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
      await this.options.fs.mkdir(directory);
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
    // A key with a file is retired, including one whose import was cut off
    // before its retirement reached disk.
    this.retireInMemory(
      this.deviceRecords()
        .filter((unit) => unit.durable.value !== null)
        .map((unit) => unit.retireKey),
    );
    await this.flushLedger();
  }

  private async loadLedger(): Promise<void> {
    const path = this.pathOf(IMPORT_STEM);
    const result = await this.readEnvelope(path);
    if (result.kind === "missing") return;
    if (result.kind === "ok") {
      const retired = parseRetiredList(result.body);
      if (retired !== null) {
        for (const key of retired) {
          this.ledger.retired.add(key);
          this.ledger.retiredOnDisk.add(key);
        }
        return;
      }
    }
    if (result.kind === "ok" || result.kind === "unreadable") {
      if (
        await this.setAside(IMPORT_STEM, IMPORT_FILE_NAME, "bad retired list")
      ) {
        return;
      }
    } else {
      this.warnBlocked(IMPORT_FILE_NAME, result);
    }
    this.ledger.blocked = true;
  }

  private async loadRecord(unit: RecordUnit): Promise<void> {
    const result = await this.readEnvelope(this.pathOf(unit.stem));
    switch (result.kind) {
      case "missing":
        return;
      case "ok": {
        const body = asRecordValue(result.body);
        if (body !== null) {
          unit.current = { value: body, revision: 0 };
          unit.durable = unit.current;
          return;
        }
        await this.setAsideRecord(unit, "not a record");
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
    if (await this.setAside(unit.stem, unit.route.key, reason)) {
      // A key whose file was set aside never reads Local Storage again.
      this.retireInMemory([unit.retireKey]);
    } else {
      unit.blocked = true;
    }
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
    return { kind: "ok", body };
  }

  /**
   * Temp file and fsync, rename over the old file, fsync the folder. After a
   * failed folder sync the file is read back and reported.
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
      await this.options.fs.mkdir(this.options.directory);
      await this.options.fs.writeFile(tmp, content);
      await this.options.fs.rename(tmp, this.pathOf(stem));
    } catch (error) {
      await this.unlinkQuietly(tmp);
      return { kind: "failed", error };
    }
    try {
      await this.options.fs.syncDirectory(this.options.directory);
    } catch (error) {
      let visible: string | null = null;
      try {
        visible = await this.options.fs.readFile(this.pathOf(stem));
      } catch {
        visible = null;
      }
      this.options.logger.warn(
        "[desktop-state] folder sync failed after a write; the file is visible but not proven saved",
        { stem, error, matches: visible === content },
      );
      return { kind: "uncertain", visible };
    }
    return { kind: "committed" };
  }

  /** Write one revision of a record; a certain commit becomes its durable state. */
  private async writeRecordFile(
    unit: RecordUnit,
    value: DesktopStateRecordValue,
    revision: number,
  ): Promise<WriteOutcome> {
    const outcome = await this.writeStemFile(unit.stem, envelopeText(value));
    this.noteOutcome(unit, unit.route.key, outcome);
    if (outcome.kind === "committed" && revision > unit.durable.revision) {
      unit.durable = { value, revision };
    }
    return outcome;
  }

  /** Write a record's current value if it is owed. */
  private async flushRecord(unit: RecordUnit): Promise<void> {
    const write = unit.current;
    if (unit.blocked || write.value === null) return;
    if (write.revision <= unit.durable.revision) return;
    const outcome = await this.writeRecordFile(
      unit,
      write.value,
      write.revision,
    );
    if (outcome.kind === "committed") {
      await this.retireAfterCommit(unit);
    } else {
      this.scheduleRetry(unit, () => this.flushRecord(unit));
    }
  }

  private noteOutcome(
    streak: WriteStreak,
    store: string,
    outcome: WriteOutcome,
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
    if (!streak.failing) {
      streak.failing = true;
      this.options.logger.warn(
        "[desktop-state] could not save this store; will retry",
        {
          store,
          error: outcome.kind === "failed" ? outcome.error : "folder sync",
        },
      );
    }
  }

  /** The first certain commit of a device key not yet retired retires it. */
  private async retireAfterCommit(unit: RecordUnit): Promise<void> {
    if (unit.route.scope === "device" && !this.ledger.blocked) {
      if (!this.ledger.retiredOnDisk.has(unit.retireKey)) {
        this.retireInMemory([unit.retireKey]);
        await this.flushLedger();
      }
    }
    this.settleImports();
  }

  /** Save the ledger, and throw unless it holds `keys` on disk afterwards. */
  private async saveLedgerCovering(keys: readonly string[]): Promise<void> {
    if (this.ledger.blocked) return;
    await this.flushLedger();
    if (keys.some((key) => !this.ledger.retiredOnDisk.has(key))) {
      throw new Error("desktop state could not save the retired keys");
    }
  }

  private async flushLedger(): Promise<void> {
    if (this.ledger.blocked || !this.ledgerOwed()) return;
    const written = [...this.ledger.retired].toSorted();
    const outcome = await this.writeStemFile(
      IMPORT_STEM,
      `${JSON.stringify(
        { formatVersion: FORMAT_VERSION, body: written },
        null,
        2,
      )}\n`,
    );
    this.noteOutcome(this.ledger, IMPORT_FILE_NAME, outcome);
    if (outcome.kind !== "committed") {
      this.scheduleRetry(this.ledger, () => this.flushLedger());
      return;
    }
    cancelTimers(this.ledger);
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
    for (const key of this.ledger.retired) {
      if (!this.ledger.retiredOnDisk.has(key)) return true;
    }
    return false;
  }

  /** Retry `job` after the next delay in the streak. */
  private scheduleRetry(streak: WriteStreak, job: () => Promise<void>): void {
    cancelTimers(streak);
    const delay =
      RETRY_DELAYS_MS[
        Math.min(streak.retryAttempt, RETRY_DELAYS_MS.length - 1)
      ] ?? 0;
    streak.retryAttempt += 1;
    streak.retry = this.options.clock.schedule(delay, () => {
      streak.retry = null;
      void this.enqueue(job);
    });
  }

  /** Make sure an ordinary write still owed has a write coming. */
  private ensureRetry(unit: RecordUnit): void {
    if (!isOwed(unit) || unit.blocked) return;
    if (unit.batch !== null || unit.retry !== null) return;
    this.scheduleRetry(unit, () => this.flushRecord(unit));
  }

  /**
   * An ordinary change: served at once and written now (an import) or after
   * the batch. Memory may run ahead of disk for these only.
   */
  private applyOrdinary(
    unit: RecordUnit,
    value: DesktopStateRecordValue,
    requestId: string,
    write: "now" | "batched",
  ): void {
    unit.current = { value, revision: this.nextRevision() };
    this.emitRecord(requestId, unit);
    if (unit.blocked || unit.batch !== null || unit.retry !== null) return;
    if (write === "now") {
      void this.enqueue(() => this.flushRecord(unit));
      return;
    }
    unit.batch = this.options.clock.schedule(BATCH_MS, () => {
      unit.batch = null;
      void this.enqueue(() => this.flushRecord(unit));
    });
  }

  /** A confirmed revision reached disk (or became visible): serve it unless a later write already is. */
  private adoptConfirmed(
    unit: RecordUnit,
    confirmed: Revisioned,
    requestId: string | null,
  ): void {
    if (confirmed.revision <= unit.current.revision) return;
    unit.current = confirmed;
    if (unit.durable.revision >= confirmed.revision) cancelTimers(unit);
    this.emitRecord(requestId, unit);
  }

  /**
   * Drop every held write, import write and retry for a record. A write
   * already queued can still run, but only ahead of the delete that follows
   * it on the queue, and every later write is held behind that delete.
   */
  private dropHeldWork(unit: RecordUnit): void {
    cancelTimers(unit);
    unit.failing = false;
    unit.retryAttempt = 0;
    unit.scanned = true;
    unit.confirmedRevision = null;
    if (unit.importPending !== null) {
      unit.importPending.settle();
      unit.importPending = null;
    }
  }

  private retireInMemory(keys: readonly string[]): void {
    if (this.ledger.blocked) return;
    for (const key of keys) this.ledger.retired.add(key);
  }

  /** Settle the imports whose key reached the ledger on disk. */
  private settleImports(): void {
    for (const unit of this.deviceRecords()) {
      if (
        unit.importPending !== null &&
        this.ledger.retiredOnDisk.has(unit.retireKey)
      ) {
        unit.importPending.settle();
        unit.importPending = null;
      }
    }
  }

  private waitAtMost(ms: number, work: Promise<unknown>): Promise<void> {
    return new Promise((resolve) => {
      const timer = this.options.clock.schedule(ms, () => {
        resolve();
      });
      void work.then(() => {
        timer.cancel();
        resolve();
      });
    });
  }

  private snapshot(requestId: string): DesktopStateSnapshot {
    const records: Record<string, DesktopStateRecord> = {};
    const localStorageKeys: string[] = [];
    const retiredKeys: string[] = [];
    for (const unit of this.deviceRecords()) {
      if (this.servedFromLocalStorage(unit)) {
        localStorageKeys.push(unit.route.key);
      } else {
        records[unit.route.key] = unit.current;
      }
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

  /** No complete scan has decided this key yet: the window keeps it in Local Storage. */
  private servedFromLocalStorage(unit: RecordUnit): boolean {
    return (
      unit.route.scope === "device" &&
      unit.current.value === null &&
      !unit.scanned &&
      !hasFile(unit) &&
      (this.ledger.blocked || !this.isRetired(unit))
    );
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

  private emit(change: DesktopStateChange): void {
    for (const listener of this.changeListeners) listener(change);
  }

  private deviceRecords(): RecordUnit[] {
    return [...this.records.values()].filter(
      (unit) => unit.route.scope === "device",
    );
  }

  private isRetired(unit: RecordUnit): boolean {
    return this.ledger.retired.has(unit.retireKey);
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

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.fileQueue.then(job);
    this.fileQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Run an operation in arrival order. One that `holdsLane` (a delete, a
   * clear) keeps every later operation waiting until it has finished; any
   * other takes effect when it is reached, and later ones do not wait for its
   * file work.
   */
  private admit<T>(holdsLane: boolean, op: () => Promise<T>): Promise<T> {
    if (!holdsLane && this.laneDepth === 0) return op();
    this.laneDepth += 1;
    let result: Promise<T> | null = null;
    const turn = this.arrivalLane.then(async () => {
      const started = op();
      result = started;
      if (holdsLane) await started;
    });
    this.arrivalLane = turn.then(
      () => {
        this.laneDepth -= 1;
      },
      () => {
        this.laneDepth -= 1;
      },
    );
    return turn.then(() => {
      if (result === null)
        throw new Error("desktop state operation did not start");
      return result;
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
    confirmedRevision: null,
    blocked: false,
    batch: null,
    retry: null,
    retryAttempt: 0,
    failing: false,
    scanned: false,
    importPending: null,
  };
}

function newPendingImport(): PendingImport {
  let settle: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { done, settle };
}

function hasFile(unit: RecordUnit): boolean {
  return unit.blocked || unit.durable.value !== null;
}

/** An ordinary write is still owed to disk. */
function isOwed(unit: RecordUnit): boolean {
  return (
    unit.current.value !== null && unit.current.revision > unit.durable.revision
  );
}

function requireMembers(
  unit: RecordUnit,
  kind: "surface-host-selection" | "local-snapshot-clears",
): void {
  if (unit.route.members?.kind !== kind) {
    throw new Error(`${unit.route.key} does not take ${kind} changes`);
  }
}

function cancelTimers(streak: WriteStreak): void {
  streak.batch?.cancel();
  streak.batch = null;
  streak.retry?.cancel();
  streak.retry = null;
}

function envelopeText(value: DesktopStateRecordValue): string {
  return `${JSON.stringify({ formatVersion: FORMAT_VERSION, body: value }, null, 2)}\n`;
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

/** A Local Storage string as a record, or `null` when it is not one. */
function parseRecordText(raw: string): DesktopStateRecordValue | null {
  return asRecordValue(parseJsonText(raw));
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
