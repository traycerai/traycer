import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  applyUndeliveredSendWrites,
  undeliveredSendImageHashes,
  undeliveredSendRecordPrefix,
  undeliveredSendStoreOf,
  UNDELIVERED_SEND_STORE_NAMES,
  UNDELIVERED_SEND_TOMBSTONE,
  type UndeliveredSendsRequest,
  type UndeliveredSendsResponse,
} from "@traycer-clients/shared/undelivered-sends-operations";
import { isRecord } from "../browser-view/guards";
import type {
  DesktopStateClock,
  DesktopStateLogger,
  DesktopStateTimer,
} from "./desktop-state-service";

export const UNDELIVERED_SENDS_FILE_NAME = "undelivered-sends.json";
const TMP_FILE_NAME = `${UNDELIVERED_SENDS_FILE_NAME}.tmp`;
/**
 * Files a clear leaves to this store. Unlinking them from the service's
 * clear could delete a send written after the clear; the store empties its
 * file itself under the new generation, and an older one reads as cleared.
 * Set-aside unreadable copies stay with the service's clear.
 */
export const UNDELIVERED_SENDS_CLEARED_BY_STORE: ReadonlySet<string> = new Set([
  UNDELIVERED_SENDS_FILE_NAME,
  TMP_FILE_NAME,
]);
/** The record envelope `DesktopStateService` writes, so its clear keeps a current file. */
const FORMAT_VERSION = 1;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/** Synchronous file work; tests wrap it to fail one step. */
export interface UndeliveredSendsFs {
  /** Throws `ENOENT` when there is no file. */
  readFile(path: string): string;
  /** Create, write and fsync. */
  writeFile(path: string, data: string): void;
  rename(from: string, to: string): void;
  syncDirectory(path: string): void;
  unlink(path: string): void;
  /** The first directory this call created, or `undefined` when it was there. */
  mkdir(path: string): string | undefined;
}

export const nodeUndeliveredSendsFs: UndeliveredSendsFs = {
  readFile: (path) => readFileSync(path, "utf8"),
  writeFile: (path, data) => {
    const fd = openSync(path, "w", 0o600);
    try {
      writeSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  },
  rename: (from, to) => renameSync(from, to),
  syncDirectory: (path) => {
    // Windows cannot open a directory to sync it; its rename is already durable.
    if (process.platform === "win32") return;
    const fd = openSync(path, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  },
  unlink: (path) => unlinkSync(path),
  mkdir: (path) => mkdirSync(path, { recursive: true, mode: 0o700 }),
};

/**
 * The ledger's clear state. `revision` is the live clear revision a window's
 * write is judged against; `generation` stamps a written file; a file below
 * `cutoff` was cleared. `null` while the ledger is unread.
 */
export interface UndeliveredSendsClearFence {
  readonly revision: number;
  readonly generation: number;
  readonly cutoff: number;
}

/**
 * The import ledger's key for the one-time import from Local Storage. The
 * file's own `imported` mark is written in the same rename as the import and
 * puts the key back after a crash before the ledger had it, as a route's
 * envelope mark does.
 */
export const UNDELIVERED_SENDS_IMPORT_KEY = "undelivered-sends:imported";

/** What the store needs from `DesktopStateService`. */
export interface UndeliveredSendsLedger {
  clearFence(): UndeliveredSendsClearFence | null;
  retireImportKey(key: string): void;
  importKeyRetired(key: string): boolean;
  onChange(listener: (change: { readonly kind: string }) => void): () => void;
}

type StoreState =
  | { readonly kind: "unread" }
  /** The ledger is unread: a file cannot be told apart from a cleared one. */
  | { readonly kind: "awaiting-ledger" }
  | { readonly kind: "held"; readonly reason: string; readonly retry: boolean }
  | {
      readonly kind: "ready";
      readonly entries: ReadonlyMap<string, string>;
      readonly imported: boolean;
    };

type WriteOutcome =
  | { readonly kind: "committed" }
  | { readonly kind: "failed"; readonly error: unknown }
  /** Renamed into place, but the folder sync failed. */
  | { readonly kind: "uncertain"; readonly error: unknown };

type LiveRead =
  | { readonly kind: "text"; readonly text: string | null }
  | { readonly kind: "error"; readonly error: unknown };

export interface UndeliveredSendsAnswer {
  readonly response: UndeliveredSendsResponse;
  /** Keys this call changed, for the other windows to reload. */
  readonly changedKeys: readonly string[];
}

/**
 * The desktop's only copy of a message a person sent before it was
 * delivered: initial-chat handoffs, staged sandbox creates and pending
 * sandbox sends, by their Local Storage keys.
 *
 * Every call runs whole inside one synchronous IPC turn of the main
 * process, so two windows are serialized and each compare-and-set judges the
 * live entries. A change is answered only once its file is renamed into
 * place and the folder is synced; nothing is answered from memory the disk
 * does not hold. An unreadable file is never served as empty.
 */
export class UndeliveredSendsStore {
  private readonly path: string;
  private readonly tmpPath: string;
  private state: StoreState = { kind: "unread" };
  /** The text this process last saw on disk; `null` when there was no file. */
  private text: string | null = null;
  private retry: DesktopStateTimer | null = null;
  private retryAttempt = 0;
  /**
   * A clear's empty rewrite did not reach disk. The older file reads as
   * cleared meanwhile; the rewrite is retried so its bytes still leave.
   */
  private rewrite: DesktopStateTimer | null = null;
  private rewriteAttempt = 0;
  private readonly changeListeners = new Set<
    (keys: readonly string[]) => void
  >();
  private readonly stopLedger: () => void;

  constructor(
    private readonly options: {
      readonly directory: string;
      readonly fs: UndeliveredSendsFs;
      readonly clock: DesktopStateClock;
      readonly logger: DesktopStateLogger;
      readonly ledger: UndeliveredSendsLedger;
    },
  ) {
    this.path = join(options.directory, UNDELIVERED_SENDS_FILE_NAME);
    this.tmpPath = join(options.directory, TMP_FILE_NAME);
    this.stopLedger = options.ledger.onChange((change) => {
      if (change.kind === "cleared") this.acceptClear();
      else if (
        change.kind === "ledger-ready" &&
        this.state.kind === "awaiting-ledger"
      ) {
        this.load();
      }
    });
  }

  /** Read the file. Called once the service has loaded, before any window exists. */
  load(): void {
    const fence = this.options.ledger.clearFence();
    if (fence === null) {
      this.state = { kind: "awaiting-ledger" };
      return;
    }
    const wasServing = this.state.kind === "ready";
    const read = this.readLive();
    if (read.kind === "error") {
      this.hold("could not read the file", true, read.error);
      return;
    }
    const parsed = parseFile(read.text, fence.cutoff);
    switch (parsed.kind) {
      case "ok":
        this.text = read.text;
        if (parsed.imported) this.retireImport();
        this.state = {
          kind: "ready",
          // No window can have seen a record from before this load, so a
          // tombstone has nothing left to fence.
          entries: withoutTombstones(parsed.entries),
          imported: this.options.ledger.importKeyRetired(
            UNDELIVERED_SENDS_IMPORT_KEY,
          ),
        };
        // A clear's rewrite that never landed: the cleared bytes still leave.
        if (parsed.cleared) this.rewriteCleared(fence.generation);
        break;
      case "newer":
        this.hold("a newer build wrote this file", false, null);
        return;
      case "unreadable":
        if (!this.setAside(parsed.reason)) return;
        this.text = null;
        // The file is written only after the import, so it was imported.
        this.retireImport();
        this.state = { kind: "ready", entries: new Map(), imported: true };
        break;
    }
    cancelTimer(this.retry);
    this.retry = null;
    this.retryAttempt = 0;
    if (!wasServing) this.emitAll();
  }

  dispose(): void {
    this.stopLedger();
    cancelTimer(this.retry);
    this.retry = null;
    this.settleRewrite();
  }

  onChange(listener: (keys: readonly string[]) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  /**
   * The image hashes these sends name. Throws while the store is unread or
   * held, which makes image collection hold.
   */
  rootHashes(): Iterable<string> {
    if (this.state.kind !== "ready") {
      throw new Error("undelivered sends are not readable");
    }
    return undeliveredSendImageHashes(this.state.entries);
  }

  call(request: UndeliveredSendsRequest): UndeliveredSendsAnswer {
    if (this.state.kind === "held" && this.state.retry) this.load();
    const fence = this.options.ledger.clearFence();
    const ready = this.state;
    if (fence === null || ready.kind !== "ready") {
      return unavailable(ready.kind === "held" ? ready.reason : "not read yet");
    }
    switch (request.kind) {
      case "list": {
        const prefix = undeliveredSendRecordPrefix(request.name);
        const entries: Record<string, string> = {};
        for (const [key, value] of ready.entries) {
          if (key === request.name || key.startsWith(prefix))
            entries[key] = value;
        }
        return {
          response: { kind: "list", revision: fence.revision, entries },
          changedKeys: [],
        };
      }
      case "get":
        return {
          response: {
            kind: "value",
            revision: fence.revision,
            value: ready.entries.get(request.key) ?? null,
          },
          changedKeys: [],
        };
      case "import": {
        if (ready.imported)
          return { response: { kind: "imported" }, changedKeys: [] };
        const entries = new Map(ready.entries);
        const changed: string[] = [];
        for (const [key, value] of Object.entries(request.entries)) {
          if (undeliveredSendStoreOf(key) === null || entries.has(key))
            continue;
          entries.set(key, value);
          changed.push(key);
        }
        const committed = this.commit(
          { kind: "ready", entries, imported: true },
          fence,
        );
        if (committed !== null) return unavailable(committed);
        this.retireImport();
        return { response: { kind: "imported" }, changedKeys: changed };
      }
      case "write": {
        // Synchronous from decision to write in the renderer, so a write
        // from below the live revision began before a clear main accepted.
        if (request.clearRevision < fence.revision) {
          return {
            response: { kind: "fenced", revision: fence.revision },
            changedKeys: [],
          };
        }
        const applied = applyUndeliveredSendWrites(
          ready.entries,
          request.writes,
        );
        const written = {
          response: {
            kind: "written",
            revision: fence.revision,
            outcomes: applied.outcomes,
          },
          changedKeys: applied.changedKeys,
        } as const;
        if (applied.changedKeys.length === 0) return written;
        const committed = this.commit(
          { kind: "ready", entries: applied.entries, imported: ready.imported },
          fence,
        );
        return committed === null ? written : unavailable(committed);
      }
    }
  }

  /**
   * Make `next` the store's state once it is on disk. Answers `null` when it
   * is, or why it is not; then memory holds what the disk holds.
   */
  private commit(
    next: Extract<StoreState, { kind: "ready" }>,
    fence: UndeliveredSendsClearFence,
  ): string | null {
    const text = fileText(next, fence.generation);
    const outcome = this.writeText(text);
    if (outcome.kind === "committed") {
      this.state = next;
      this.text = text;
      this.settleRewrite();
      return null;
    }
    if (outcome.kind === "failed") {
      this.options.logger.warn(
        "[desktop-state] could not save undelivered sends; refused",
        { error: outcome.error },
      );
      return "the change could not be saved";
    }
    // The new file is in place but not proven durable. Put the old text
    // back, then serve what is there, as a confirmed save does.
    const previous = this.text;
    const rollback =
      previous === null ? this.unlinkText() : this.writeText(previous);
    const live = this.readLive();
    let liveText = live.kind === "text" ? live.text : previous;
    if (live.kind === "error" && rollback.kind === "failed") liveText = text;
    if (liveText === text) {
      this.options.logger.warn(
        "[desktop-state] an undelivered send remains after rollback failed",
        { error: outcome.error },
      );
      this.state = next;
      this.text = text;
      this.settleRewrite();
      return null;
    }
    this.text = liveText;
    const parsed = parseFile(liveText, fence.cutoff);
    if (parsed.kind === "ok") {
      this.state = {
        kind: "ready",
        entries: parsed.entries,
        imported: parsed.imported,
      };
    }
    this.options.logger.warn(
      "[desktop-state] could not prove undelivered sends saved; rolled back",
      { error: outcome.error },
    );
    return "the change could not be proven saved";
  }

  /**
   * The ledger accepted a clear: empty the store in the same synchronous
   * step, before any later call can be judged. A file that keeps its older
   * generation reads as cleared, so a failed write here still holds.
   */
  private acceptClear(): void {
    const fence = this.options.ledger.clearFence();
    if (fence === null) return;
    // A clear also sweeps Local Storage: nothing there may be imported after it.
    const next = {
      kind: "ready",
      entries: new Map<string, string>(),
      imported: true,
    } as const;
    cancelTimer(this.retry);
    this.retry = null;
    this.retryAttempt = 0;
    this.retireImport();
    this.state = next;
    this.settleRewrite();
    this.rewriteCleared(fence.generation);
    this.emitAll();
  }

  private retireImport(): void {
    this.options.ledger.retireImportKey(UNDELIVERED_SENDS_IMPORT_KEY);
  }

  /** Write the store under the clear's generation; until it lands, retry. */
  private rewriteCleared(generation: number): void {
    if (this.state.kind !== "ready") return;
    const text = fileText(this.state, generation);
    const outcome = this.writeText(text);
    if (outcome.kind === "committed") {
      this.text = text;
      this.settleRewrite();
      return;
    }
    // Uncertain too: the cleared bytes could come back with the folder.
    if (outcome.kind === "uncertain") this.text = text;
    this.options.logger.warn(
      "[desktop-state] could not rewrite undelivered sends after a clear; the older file reads as cleared",
      { error: outcome.error },
    );
    const delay = Math.min(
      RETRY_MAX_MS,
      RETRY_BASE_MS * 2 ** Math.min(this.rewriteAttempt, 5),
    );
    this.rewriteAttempt += 1;
    this.rewrite = this.options.clock.schedule(delay, () => {
      this.rewrite = null;
      const fence = this.options.ledger.clearFence();
      if (fence !== null) this.rewriteCleared(fence.generation);
    });
  }

  /** A write of the whole store under the live generation owes no rewrite. */
  private settleRewrite(): void {
    cancelTimer(this.rewrite);
    this.rewrite = null;
    this.rewriteAttempt = 0;
  }

  private writeText(text: string): WriteOutcome {
    const { fs } = this.options;
    try {
      const created = fs.mkdir(this.options.directory);
      if (created !== undefined) fs.syncDirectory(dirname(created));
      fs.writeFile(this.tmpPath, text);
      fs.rename(this.tmpPath, this.path);
    } catch (error) {
      this.unlinkQuietly(this.tmpPath);
      return { kind: "failed", error };
    }
    try {
      fs.syncDirectory(this.options.directory);
    } catch (error) {
      return { kind: "uncertain", error };
    }
    return { kind: "committed" };
  }

  private unlinkText(): WriteOutcome {
    try {
      this.options.fs.unlink(this.path);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") return { kind: "failed", error };
    }
    try {
      this.options.fs.syncDirectory(this.options.directory);
    } catch (error) {
      return { kind: "uncertain", error };
    }
    return { kind: "committed" };
  }

  private readLive(): LiveRead {
    try {
      return { kind: "text", text: this.options.fs.readFile(this.path) };
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { kind: "text", text: null };
      return { kind: "error", error };
    }
  }

  /** Move an unreadable file aside so its bytes are kept. Answers whether it moved. */
  private setAside(reason: string): boolean {
    const to = join(
      this.options.directory,
      `undelivered-sends.unreadable-${this.options.clock.now()}.json`,
    );
    try {
      this.options.fs.rename(this.path, to);
      this.options.fs.syncDirectory(this.options.directory);
    } catch (error) {
      this.hold("could not set an unreadable file aside", true, error);
      return false;
    }
    this.options.logger.warn(
      "[desktop-state] undelivered sends were unreadable and were set aside",
      { reason },
    );
    return true;
  }

  /** Serve nothing until the file reads. Only a transient failure retries. */
  private hold(reason: string, retry: boolean, error: unknown): void {
    this.state = { kind: "held", reason, retry };
    this.options.logger.warn("[desktop-state] undelivered sends are held", {
      reason,
      error,
    });
    if (!retry || this.retry !== null) return;
    const delay = Math.min(
      RETRY_MAX_MS,
      RETRY_BASE_MS * 2 ** Math.min(this.retryAttempt, 5),
    );
    this.retryAttempt += 1;
    this.retry = this.options.clock.schedule(delay, () => {
      this.retry = null;
      if (this.state.kind === "held") this.load();
    });
  }

  private unlinkQuietly(path: string): void {
    try {
      this.options.fs.unlink(path);
    } catch {
      /* Nothing names a leftover temp file; the next write replaces it. */
    }
  }

  private emitAll(): void {
    this.emit([...UNDELIVERED_SEND_STORE_NAMES]);
  }

  private emit(keys: readonly string[]): void {
    for (const listener of this.changeListeners) {
      try {
        listener(keys);
      } catch (error) {
        this.options.logger.error(
          "[desktop-state] an undelivered sends listener failed",
          { error },
        );
      }
    }
  }
}

type ParsedFile =
  | {
      readonly kind: "ok";
      readonly entries: ReadonlyMap<string, string>;
      readonly imported: boolean;
      /** Written before the clear cutoff: its entries are not served. */
      readonly cleared: boolean;
    }
  | { readonly kind: "newer" }
  | { readonly kind: "unreadable"; readonly reason: string };

/** A missing file is an empty, unimported store; one below the clear cutoff is cleared. */
function parseFile(text: string | null, cutoff: number): ParsedFile {
  if (text === null) {
    return { kind: "ok", entries: new Map(), imported: false, cleared: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "unreadable", reason: "not JSON" };
  }
  if (!isRecord(parsed) || typeof parsed.formatVersion !== "number") {
    return { kind: "unreadable", reason: "no format version" };
  }
  if (parsed.formatVersion > FORMAT_VERSION) return { kind: "newer" };
  const body = parsed.body;
  if (
    parsed.formatVersion !== FORMAT_VERSION ||
    !isRecord(body) ||
    !isRecord(body.entries)
  ) {
    return { kind: "unreadable", reason: "bad envelope" };
  }
  const imported = parsed.imported === true;
  const generation =
    typeof parsed.generation === "number" &&
    Number.isSafeInteger(parsed.generation) &&
    parsed.generation > 0
      ? parsed.generation
      : 0;
  if (generation < cutoff) {
    return { kind: "ok", entries: new Map(), imported, cleared: true };
  }
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(body.entries)) {
    if (typeof value !== "string" || undeliveredSendStoreOf(key) === null) {
      return { kind: "unreadable", reason: "bad entry" };
    }
    entries.set(key, value);
  }
  return { kind: "ok", entries, imported, cleared: false };
}

function fileText(
  state: Extract<StoreState, { kind: "ready" }>,
  generation: number,
): string {
  return `${JSON.stringify({
    formatVersion: FORMAT_VERSION,
    generation,
    imported: state.imported,
    body: { entries: Object.fromEntries(state.entries) },
  })}\n`;
}

function withoutTombstones(
  entries: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  return new Map(
    [...entries].filter(([, value]) => value !== UNDELIVERED_SEND_TOMBSTONE),
  );
}

function unavailable(reason: string): UndeliveredSendsAnswer {
  return { response: { kind: "unavailable", reason }, changedKeys: [] };
}

function cancelTimer(timer: DesktopStateTimer | null): void {
  timer?.cancel();
}

function errorCode(error: unknown): string | null {
  return isRecord(error) && typeof error.code === "string" ? error.code : null;
}
