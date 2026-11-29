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
export const DESKTOP_STATE_IMPORT_FILE_NAME = "import.json";
/** The newest file format this build reads and writes. */
export const DESKTOP_STATE_FORMAT_VERSION = 1;
export const DESKTOP_STATE_BATCH_MS = 100;
/** Retry delays after a failed write; the last one repeats. */
export const DESKTOP_STATE_RETRY_DELAYS_MS: readonly number[] = [
  1_000, 5_000, 30_000,
];
export const DESKTOP_STATE_OPEN_IMPORT_WAIT_MS = 2_000;

const IMPORT_STEM = "import";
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

/** How a file was found at start. */
type FileState = "missing" | "loaded" | "blocked";

/** How one write of a unit ended. */
type CommitOutcome = "committed" | "uncertain" | "failed" | "dropped";

interface CommitWaiter {
  readonly revision: number;
  /** A confirmed save settles on its first failure; an import waits on. */
  readonly settleOnFailure: boolean;
  readonly resolve: (outcome: CommitOutcome) => void;
}

/**
 * One file the queue writes. Memory is authoritative while the app runs;
 * `committedRevision` says how much of it is on disk.
 */
interface Unit {
  readonly stem: string;
  /** Names the store in warnings. */
  readonly label: string;
  revision: number;
  committedRevision: number;
  /** Bumped by a delete or a clear; a write queued under an older epoch is dropped. */
  epoch: number;
  /** Never written this launch: a newer build's file or a read error. */
  blocked: boolean;
  batch: DesktopStateTimer | null;
  retry: DesktopStateTimer | null;
  retryAttempt: number;
  /** In a failure streak, already warned about. */
  failing: boolean;
  waiters: CommitWaiter[];
}

interface RecordUnit extends Unit {
  readonly kind: "record";
  readonly route: DesktopStateRoute;
  /** The account's own id once an operation has named it; `null` for device records. */
  accountId: string | null;
  /** The Local Storage key this record retires under. */
  readonly retireKey: string;
  value: JsonValue | null;
  committedValue: JsonValue | null;
  /** A complete scan has decided this key (imported it or found nothing). */
  scanned: boolean;
  /** The import of a scanned value has not reached the retired list on disk. */
  importPending: boolean;
}

interface ImportUnit extends Unit {
  readonly kind: "import";
  readonly retired: Set<string>;
  readonly retiredOnDisk: Set<string>;
}

type AnyUnit = RecordUnit | ImportUnit;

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
 * All file work runs on one queue. Memory takes a change when it arrives, so
 * results go out in arrival order; the queue writes what memory holds when
 * the write runs, about `DESKTOP_STATE_BATCH_MS` later for an ordinary write.
 */
export class DesktopStateService {
  private readonly options: DesktopStateServiceOptions;
  private readonly routesByKey = new Map<string, DesktopStateRoute>();
  private readonly records = new Map<string, RecordUnit>();
  private readonly importUnit: ImportUnit;
  /** The import list could not be read: nothing is imported or retired this launch. */
  private importBlocked = false;
  private revisionCounter = 0;
  private queue: Promise<void> = Promise.resolve();
  private loaded: Promise<void> | null = null;
  private tmpCounter = 0;
  private readonly importWaiters = new Set<() => void>();
  private readonly changeListeners = new Set<
    (change: DesktopStateChange) => void
  >();

  constructor(options: DesktopStateServiceOptions) {
    this.options = options;
    for (const route of options.routes) {
      if (!FILE_STEM_PATTERN.test(route.file) || route.file === IMPORT_STEM) {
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
      this.routesByKey.set(route.key, route);
    }
    this.importUnit = {
      kind: "import",
      stem: IMPORT_STEM,
      label: DESKTOP_STATE_IMPORT_FILE_NAME,
      revision: 0,
      committedRevision: 0,
      epoch: 0,
      blocked: false,
      batch: null,
      retry: null,
      retryAttempt: 0,
      failing: false,
      waiters: [],
      retired: new Set(),
      retiredOnDisk: new Set(),
    };
    for (const route of options.routes) {
      if (route.scope === "device") {
        this.records.set(
          route.file,
          this.newRecordUnit(route, null, route.file),
        );
      }
    }
  }

  /** Read every file. Runs once, before any window exists. */
  load(): Promise<void> {
    this.loaded ??= this.enqueue(() => this.loadFiles());
    return this.loaded;
  }

  async open(request: DesktopStateOpenRequest): Promise<DesktopStateSnapshot> {
    await this.load();
    const report = request.importReport;
    if (report.kind === "complete" && !this.importBlocked) {
      for (const unit of this.deviceRecords()) {
        if (
          unit.scanned ||
          unit.value !== null ||
          this.isRetired(unit) ||
          this.hasFile(unit)
        ) {
          continue;
        }
        unit.scanned = true;
        const raw = report.values[unit.route.key];
        const value = raw === undefined ? undefined : parseStoredValue(raw);
        if (value === undefined) continue;
        unit.value = value;
        unit.revision = this.nextRevision();
        unit.importPending = true;
        this.emitRecord(request.requestId, unit);
        const epoch = unit.epoch;
        void this.enqueue(() => this.writeUnit(unit, epoch));
      }
    }
    const pending = this.deviceRecords().filter((unit) => unit.importPending);
    if (pending.length > 0) {
      await this.waitAtMost(
        DESKTOP_STATE_OPEN_IMPORT_WAIT_MS,
        Promise.all(pending.map((unit) => this.waitForRetirement(unit))),
      );
    }
    return this.snapshot(request.requestId);
  }

  setItem(request: DesktopStateSetItemRequest): DesktopStateWriteResult {
    const unit = this.recordFor(request.id);
    this.applyOrdinary(unit, request.value, request.requestId);
    return { requestId: request.requestId, record: recordOf(unit) };
  }

  setPins(request: DesktopStateSetPinsRequest): DesktopStateWriteResult {
    const unit = this.recordFor(request.id);
    this.requireMembers(unit, "surface-host-selection");
    const next = updateStateMap(
      unit.value,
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
    return { requestId: request.requestId, record: recordOf(unit) };
  }

  setClearTime(
    request: DesktopStateSetClearTimeRequest,
  ): DesktopStateWriteResult {
    const unit = this.recordFor(request.id);
    this.requireMembers(unit, "local-snapshot-clears");
    const next = updateStateMap(
      unit.value,
      request.version,
      "clearedAtByScope",
      (map) => {
        map[request.scopeKey] = request.clearedAt;
      },
    );
    if (next !== null) this.applyOrdinary(unit, next, request.requestId);
    return { requestId: request.requestId, record: recordOf(unit) };
  }

  markSeen(request: DesktopStateMarkSeenRequest): DesktopStateWriteResult {
    const unit = this.recordFor(request.id);
    const members = unit.route.members;
    if (members?.kind !== "seen") {
      throw new Error(`${unit.route.key} does not take seen marks`);
    }
    const next = updateStateMap(unit.value, request.version, "seen", (map) => {
      if (Object.hasOwn(map, request.markKey)) return;
      const entries = Object.entries(map).filter(
        (entry): entry is [string, number] => typeof entry[1] === "number",
      );
      const kept =
        entries.length < members.cap
          ? entries
          : entries
              .toSorted((a, b) => a[1] - b[1])
              .slice(entries.length - members.cap + 1);
      for (const key of Object.keys(map)) delete map[key];
      for (const [key, at] of kept) map[key] = at;
      map[request.markKey] = request.seenAt;
    });
    if (next !== null) this.applyOrdinary(unit, next, request.requestId);
    return { requestId: request.requestId, record: recordOf(unit) };
  }

  async saveConfirmed(
    request: DesktopStateSaveConfirmedRequest,
  ): Promise<DesktopStateSaveConfirmedResult> {
    const unit = this.recordFor(request.id);
    if (unit.blocked || unit.revision !== request.baseRevision) {
      return {
        requestId: request.requestId,
        saved: false,
        record: recordOf(unit),
      };
    }
    const previous = unit.value;
    unit.value = request.value;
    unit.revision = this.nextRevision();
    const revision = unit.revision;
    this.emitRecord(request.requestId, unit);
    cancelTimer(unit, "batch");
    const outcome = this.waitForCommit(unit, revision, true);
    const epoch = unit.epoch;
    void this.enqueue(() => this.writeUnit(unit, epoch));
    const settled = await outcome;
    if (settled === "committed") {
      return {
        requestId: request.requestId,
        saved: true,
        record: recordOf(unit),
      };
    }
    if (settled === "failed" && unit.revision === revision) {
      // A confirmed save is never retried: memory goes back to what it held
      // before, which is still owed to disk if it was an unsaved write.
      cancelTimer(unit, "retry");
      unit.value = previous;
      unit.revision = this.nextRevision();
      if (sameJson(previous, unit.committedValue)) {
        unit.committedRevision = unit.revision;
      } else {
        this.scheduleRetry(unit);
      }
      this.emitRecord(null, unit);
    }
    return {
      requestId: request.requestId,
      saved: false,
      record: recordOf(unit),
    };
  }

  async removeItem(
    request: DesktopStateRemoveItemRequest,
  ): Promise<DesktopStateRemoveResult> {
    const unit = this.recordFor(request.id);
    this.dropHeldWork(unit);
    unit.value = null;
    unit.revision = this.nextRevision();
    const removedAt = unit.revision;
    this.retireInMemory([unit.retireKey]);
    this.emitRecord(request.requestId, unit);
    const record = recordOf(unit);
    const importEpoch = this.importUnit.epoch;
    await this.enqueue(async () => {
      await this.writeUnit(this.importUnit, importEpoch);
      await this.unlinkIfPresent(this.pathOf(unit.stem));
      unit.blocked = false;
      unit.committedValue = null;
      unit.committedRevision = Math.max(unit.committedRevision, removedAt);
    });
    return { requestId: request.requestId, record, removeLocalStorage: true };
  }

  async clear(
    request: DesktopStateClearRequest,
  ): Promise<DesktopStateClearResult> {
    await this.load();
    const revision = this.nextRevision();
    const retireKeys: string[] = [];
    for (const unit of this.records.values()) {
      this.dropHeldWork(unit);
      unit.value = null;
      unit.revision = revision;
      retireKeys.push(unit.retireKey);
    }
    this.retireInMemory(retireKeys);
    const importEpoch = this.importUnit.epoch;
    await this.enqueue(async () => {
      await this.writeUnit(this.importUnit, importEpoch);
      if (this.importUnit.committedRevision < this.importUnit.revision) {
        throw new Error("desktop state clear could not save the retired keys");
      }
      const names = await this.listDirectory();
      const failed: string[] = [];
      for (const name of names) {
        if (name === DESKTOP_STATE_IMPORT_FILE_NAME) continue;
        try {
          await this.unlinkIfPresent(join(this.options.directory, name));
        } catch (error) {
          this.options.logger.warn(
            "[desktop-state] clear could not delete a file",
            {
              name,
              error,
            },
          );
          failed.push(name);
        }
      }
      if (failed.length > 0) {
        throw new Error(
          `desktop state clear could not delete ${failed.length} file(s)`,
        );
      }
      for (const unit of this.records.values()) {
        unit.blocked = false;
        unit.committedValue = null;
        unit.committedRevision = Math.max(unit.committedRevision, revision);
      }
    });
    this.emit({
      kind: "cleared",
      requestId: request.requestId,
      revision,
    });
    return { requestId: request.requestId, revision };
  }

  /**
   * Write everything received so far, including writes waiting on a retry.
   * The before-quit drain awaits this; a failure is logged naming the stores.
   */
  async flush(): Promise<void> {
    const units: AnyUnit[] = [this.importUnit, ...this.records.values()];
    for (const unit of units) {
      cancelTimer(unit, "batch");
      cancelTimer(unit, "retry");
    }
    await this.enqueue(async () => {
      for (const unit of units) {
        await this.writeUnit(unit, unit.epoch);
      }
    });
    const unsaved = units
      .filter((unit) => !unit.blocked && unit.committedRevision < unit.revision)
      .map((unit) => unit.label);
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
      // Each file's own read below decides its state.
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
          {
            name,
            error,
          },
        );
      }
    }

    const importState = await this.loadUnit(this.importUnit);
    if (importState.kind === "ok") {
      const retired = parseRetiredList(importState.body);
      if (retired === null) {
        await this.setAsideUnreadable(this.importUnit, "bad retired list");
        this.importBlocked = this.importUnit.blocked;
      } else {
        for (const key of retired) {
          this.importUnit.retired.add(key);
          this.importUnit.retiredOnDisk.add(key);
        }
      }
    } else if (importState.kind === "blocked") {
      this.importBlocked = true;
    }

    for (const route of this.options.routes) {
      if (route.scope !== "account") continue;
      const prefix = `${route.file}.`;
      for (const name of names) {
        if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
        const hash = name.slice(prefix.length, -".json".length);
        if (!ACCOUNT_HASH_PATTERN.test(hash)) continue;
        const stem = `${route.file}.${hash}`;
        this.records.set(stem, this.newRecordUnit(route, null, stem));
      }
    }

    for (const unit of this.records.values()) {
      const state = await this.loadUnit(unit);
      if (state.kind !== "ok") continue;
      unit.value = state.body;
      unit.committedValue = state.body;
    }
    // A store set aside above was retired in memory; put that on disk.
    await this.writeUnit(this.importUnit, this.importUnit.epoch);
  }

  /** Read one file into its unit; an unreadable one is set aside. */
  private async loadUnit(
    unit: AnyUnit,
  ): Promise<
    | { readonly kind: FileState }
    | { readonly kind: "ok"; readonly body: JsonValue }
  > {
    const result = await this.readEnvelope(this.pathOf(unit.stem));
    switch (result.kind) {
      case "missing":
        return { kind: "missing" };
      case "ok":
        return { kind: "ok", body: result.body };
      case "unreadable":
        await this.setAsideUnreadable(unit, result.reason);
        return { kind: unit.blocked ? "blocked" : "missing" };
      case "newer":
        unit.blocked = true;
        this.options.logger.warn(
          "[desktop-state] a newer build wrote this store; using defaults",
          { store: unit.label, formatVersion: result.formatVersion },
        );
        return { kind: "blocked" };
      case "error":
        unit.blocked = true;
        this.options.logger.warn(
          "[desktop-state] could not read this store; using defaults",
          { store: unit.label, error: result.error },
        );
        return { kind: "blocked" };
    }
  }

  private async setAsideUnreadable(
    unit: AnyUnit,
    reason: string,
  ): Promise<void> {
    const from = this.pathOf(unit.stem);
    const to = join(
      this.options.directory,
      `${unit.stem}.unreadable-${this.options.clock.now()}.json`,
    );
    try {
      await this.options.fs.rename(from, to);
    } catch (error) {
      unit.blocked = true;
      this.options.logger.warn(
        "[desktop-state] could not set an unreadable store aside; using defaults",
        { store: unit.label, reason, error },
      );
      return;
    }
    this.options.logger.warn(
      "[desktop-state] store was unreadable and was set aside; using defaults",
      { store: unit.label, reason },
    );
    if (unit.kind === "record") {
      // A key whose file was set aside never reads Local Storage again.
      this.retireInMemory([unit.retireKey]);
    }
  }

  private async readEnvelope(path: string): Promise<ReadResult> {
    let raw: string;
    try {
      raw = await this.options.fs.readFile(path);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { kind: "missing" };
      return { kind: "error", error };
    }
    const parsed = parseStoredValue(raw);
    if (parsed === undefined) return { kind: "unreadable", reason: "not JSON" };
    const envelope = asObject(parsed ?? null);
    if (envelope === null) {
      return { kind: "unreadable", reason: "not an object" };
    }
    const formatVersion = envelope.formatVersion;
    if (typeof formatVersion !== "number" || !Number.isInteger(formatVersion)) {
      return { kind: "unreadable", reason: "no format version" };
    }
    if (formatVersion > DESKTOP_STATE_FORMAT_VERSION) {
      return { kind: "newer", formatVersion };
    }
    const body = envelope.body;
    if (formatVersion !== DESKTOP_STATE_FORMAT_VERSION || body === undefined) {
      return { kind: "unreadable", reason: "bad envelope" };
    }
    return { kind: "ok", body };
  }

  /**
   * Write a unit's current memory: temp file and fsync, rename over the old
   * file, fsync the folder. A rename whose folder sync failed is uncertain:
   * the file is read back and what is visible is reported.
   */
  private async writeUnit(unit: AnyUnit, epoch: number): Promise<void> {
    if (unit.epoch !== epoch || unit.blocked) return;
    if (unit.revision <= unit.committedRevision) return;
    if (unit.kind === "record" && unit.value === null) return;
    const revision = unit.revision;
    const retiredList = [...this.importUnit.retired].toSorted();
    const body: JsonValue =
      unit.kind === "record" && unit.value !== null ? unit.value : retiredList;
    const content = `${JSON.stringify(
      { formatVersion: DESKTOP_STATE_FORMAT_VERSION, body },
      null,
      2,
    )}\n`;
    const target = this.pathOf(unit.stem);
    this.tmpCounter += 1;
    const tmp = join(
      this.options.directory,
      `${unit.stem}.${process.pid}.${this.tmpCounter}.tmp`,
    );
    try {
      await this.options.fs.mkdir(this.options.directory);
      await this.options.fs.writeFile(tmp, content);
      await this.options.fs.rename(tmp, target);
    } catch (error) {
      await this.unlinkQuietly(tmp);
      this.onWriteFailed(unit, epoch, revision, error);
      return;
    }
    let outcome: CommitOutcome = "committed";
    try {
      await this.options.fs.syncDirectory(this.options.directory);
    } catch (error) {
      outcome = "uncertain";
      this.options.logger.warn(
        "[desktop-state] folder sync failed after a write; reading it back",
        { store: unit.label, error },
      );
    }
    if (unit.epoch !== epoch) {
      settleWaiters(unit, revision, "dropped", false);
      return;
    }
    if (unit.failing) {
      this.options.logger.info("[desktop-state] store saved again", {
        store: unit.label,
      });
    }
    unit.failing = false;
    unit.retryAttempt = 0;
    cancelTimer(unit, "retry");
    if (outcome === "uncertain") {
      await this.readBack(unit, revision, content);
    } else {
      unit.committedRevision = Math.max(unit.committedRevision, revision);
      if (unit.kind === "record") {
        unit.committedValue = body;
      } else {
        unit.retiredOnDisk.clear();
        for (const key of retiredList) unit.retiredOnDisk.add(key);
      }
    }
    settleWaiters(unit, revision, outcome, false);
    if (unit.kind === "record" && outcome === "committed") {
      await this.retireAfterCommit(unit);
    } else if (unit.kind === "import") {
      this.settleImports();
    }
  }

  private async readBack(
    unit: AnyUnit,
    revision: number,
    written: string,
  ): Promise<void> {
    let visible: string | null;
    try {
      visible = await this.options.fs.readFile(this.pathOf(unit.stem));
    } catch {
      visible = null;
    }
    if (visible === written) {
      unit.committedRevision = Math.max(unit.committedRevision, revision);
      if (unit.kind === "record") unit.committedValue = unit.value;
      return;
    }
    if (unit.kind !== "record") return;
    const read = visible === null ? null : (parseStoredValue(visible) ?? null);
    const body = asObject(read)?.body ?? null;
    unit.committedValue = body;
    if (unit.revision === revision) {
      unit.value = body;
      unit.revision = this.nextRevision();
      unit.committedRevision = unit.revision;
      this.emitRecord(null, unit);
    }
  }

  /** The first certain commit of a key not yet retired retires it. */
  private async retireAfterCommit(unit: RecordUnit): Promise<void> {
    if (this.importBlocked || unit.route.scope !== "device") {
      unit.importPending = false;
    } else if (!this.importUnit.retiredOnDisk.has(unit.retireKey)) {
      this.retireInMemory([unit.retireKey]);
      await this.writeUnit(this.importUnit, this.importUnit.epoch);
    }
    this.settleImports();
  }

  private onWriteFailed(
    unit: AnyUnit,
    epoch: number,
    revision: number,
    error: unknown,
  ): void {
    if (unit.epoch !== epoch) {
      settleWaiters(unit, revision, "dropped", false);
      return;
    }
    if (!unit.failing) {
      unit.failing = true;
      this.options.logger.warn(
        "[desktop-state] could not save this store; will retry",
        {
          store: unit.label,
          error,
        },
      );
    }
    settleWaiters(unit, revision, "failed", true);
    this.scheduleRetry(unit);
  }

  private scheduleRetry(unit: AnyUnit): void {
    cancelTimer(unit, "retry");
    cancelTimer(unit, "batch");
    const delays = DESKTOP_STATE_RETRY_DELAYS_MS;
    const delay = delays[Math.min(unit.retryAttempt, delays.length - 1)] ?? 0;
    unit.retryAttempt += 1;
    const epoch = unit.epoch;
    unit.retry = this.options.clock.schedule(delay, () => {
      unit.retry = null;
      void this.enqueue(() => this.writeUnit(unit, epoch));
    });
  }

  private applyOrdinary(
    unit: RecordUnit,
    value: JsonValue,
    requestId: string,
  ): void {
    unit.value = value;
    unit.revision = this.nextRevision();
    this.emitRecord(requestId, unit);
    if (unit.blocked || unit.batch !== null || unit.retry !== null) return;
    const epoch = unit.epoch;
    unit.batch = this.options.clock.schedule(DESKTOP_STATE_BATCH_MS, () => {
      unit.batch = null;
      void this.enqueue(() => this.writeUnit(unit, epoch));
    });
  }

  /** Drop every held write, import write and retry for a record. */
  private dropHeldWork(unit: RecordUnit): void {
    cancelTimer(unit, "batch");
    cancelTimer(unit, "retry");
    unit.epoch += 1;
    unit.failing = false;
    unit.retryAttempt = 0;
    unit.scanned = true;
    settleWaiters(unit, Number.POSITIVE_INFINITY, "dropped", false);
    if (unit.importPending) {
      unit.importPending = false;
      this.settleImports();
    }
  }

  private retireInMemory(keys: readonly string[]): void {
    if (this.importBlocked) return;
    let changed = false;
    for (const key of keys) {
      if (this.importUnit.retired.has(key)) continue;
      this.importUnit.retired.add(key);
      changed = true;
    }
    if (changed) this.importUnit.revision = this.nextRevision();
  }

  private waitForRetirement(unit: RecordUnit): Promise<void> {
    if (!unit.importPending) return Promise.resolve();
    return new Promise((resolve) => {
      const check = (): void => {
        if (!unit.importPending) {
          this.importWaiters.delete(check);
          resolve();
        }
      };
      this.importWaiters.add(check);
    });
  }

  /** Mark imports whose key reached the retired list on disk, and wake their waiters. */
  private settleImports(): void {
    for (const unit of this.deviceRecords()) {
      if (
        unit.importPending &&
        this.importUnit.retiredOnDisk.has(unit.retireKey)
      ) {
        unit.importPending = false;
      }
    }
    for (const check of [...this.importWaiters]) check();
  }

  private waitForCommit(
    unit: AnyUnit,
    revision: number,
    settleOnFailure: boolean,
  ): Promise<CommitOutcome> {
    return new Promise((resolve) => {
      unit.waiters.push({ revision, settleOnFailure, resolve });
    });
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
    for (const unit of this.deviceRecords()) {
      const servedFromLocalStorage =
        unit.value === null &&
        !unit.scanned &&
        !this.hasFile(unit) &&
        (this.importBlocked || !this.isRetired(unit));
      if (servedFromLocalStorage) {
        localStorageKeys.push(unit.route.key);
      } else {
        records[unit.route.key] = recordOf(unit);
      }
    }
    const retiredKeys = this.deviceRecords()
      .filter((unit) => this.importUnit.retiredOnDisk.has(unit.retireKey))
      .map((unit) => unit.route.key);
    return {
      requestId,
      revision: this.revisionCounter,
      records,
      localStorageKeys,
      retiredKeys,
    };
  }

  private recordFor(id: DesktopStateRecordId): RecordUnit {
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
    const hash = accountHash(id.accountId);
    const stem = `${route.file}.${hash}`;
    let unit = this.records.get(stem);
    if (unit === undefined) {
      unit = this.newRecordUnit(route, id.accountId, stem);
      this.records.set(stem, unit);
    }
    unit.accountId = id.accountId;
    return unit;
  }

  private requireMembers(
    unit: RecordUnit,
    kind: "surface-host-selection" | "local-snapshot-clears",
  ): void {
    if (unit.route.members?.kind !== kind) {
      throw new Error(`${unit.route.key} does not take ${kind} changes`);
    }
  }

  private newRecordUnit(
    route: DesktopStateRoute,
    accountId: string | null,
    stem: string,
  ): RecordUnit {
    const suffix = stem.slice(route.file.length + 1);
    return {
      kind: "record",
      stem,
      label: route.key,
      route,
      accountId,
      retireKey:
        route.scope === "device" ? route.key : `${route.key}@${suffix}`,
      revision: 0,
      committedRevision: 0,
      epoch: 0,
      blocked: false,
      batch: null,
      retry: null,
      retryAttempt: 0,
      failing: false,
      waiters: [],
      value: null,
      committedValue: null,
      scanned: false,
      importPending: false,
    };
  }

  private emitRecord(requestId: string | null, unit: RecordUnit): void {
    const accountId = unit.route.scope === "account" ? unit.accountId : null;
    if (unit.route.scope === "account" && accountId === null) return;
    this.emit({
      kind: "record",
      requestId,
      id: { key: unit.route.key, accountId },
      record: recordOf(unit),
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
    return this.importUnit.retired.has(unit.retireKey);
  }

  private hasFile(unit: RecordUnit): boolean {
    return unit.blocked || unit.committedValue !== null;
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
    const run = this.queue.then(job);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

/** The file stem suffix for an account: no account id appears in a file name. */
export function accountHash(accountId: string): string {
  return createHash("sha256")
    .update(accountId, "utf8")
    .digest("hex")
    .slice(0, ACCOUNT_HASH_LENGTH);
}

function recordOf(unit: RecordUnit): DesktopStateRecord {
  return { value: unit.value, revision: unit.revision };
}

function cancelTimer(unit: AnyUnit, which: "batch" | "retry"): void {
  const timer = unit[which];
  if (timer === null) return;
  timer.cancel();
  unit[which] = null;
}

function settleWaiters(
  unit: AnyUnit,
  revision: number,
  outcome: CommitOutcome,
  failureOnly: boolean,
): void {
  const keep: CommitWaiter[] = [];
  for (const waiter of unit.waiters) {
    const reached = waiter.revision <= revision;
    if (reached && (!failureOnly || waiter.settleOnFailure)) {
      waiter.resolve(outcome);
    } else {
      keep.push(waiter);
    }
  }
  unit.waiters = keep;
}

/** A stored string as JSON, or `undefined` when it is not JSON. */
function parseStoredValue(raw: string): JsonValue | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return parseJsonValue(parsed);
}

function parseRetiredList(body: JsonValue): readonly string[] | null {
  if (!Array.isArray(body)) return null;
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
  current: JsonValue | null,
  version: number,
  field: string,
  edit: (map: Record<string, JsonValue>) => void,
): JsonValue | null {
  const record = asObject(current) ?? { version };
  const state = asObject(record.state ?? null) ?? {};
  const before = asObject(state[field] ?? null) ?? {};
  const map: Record<string, JsonValue> = { ...before };
  edit(map);
  if (sameJson(map, before)) return null;
  return { ...record, state: { ...state, [field]: map } };
}

function asObject(
  value: JsonValue | null,
): { readonly [key: string]: JsonValue } | null {
  if (value === null || typeof value !== "object" || isJsonArray(value)) {
    return null;
  }
  return value;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function sameJson(a: JsonValue | null, b: JsonValue | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = error.code;
  return typeof code === "string" ? code : null;
}
