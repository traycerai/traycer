import { recoverJsonProperties } from "./recover-json-properties";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { LandingSendStamp } from "@traycer-clients/shared/landing-send-operations";
import {
  applyUndeliveredSendWrites,
  NO_WRITER_JUDGE,
  undeliveredSendImageHashes,
  undeliveredSendRecordPrefix,
  undeliveredSendStoreOf,
  UNDELIVERED_SEND_STORE_NAMES,
  UNDELIVERED_SEND_TOMBSTONE,
  type UndeliveredSendStoreName,
  type UndeliveredSendWrite,
  type UndeliveredSendWriteJudge,
  type UndeliveredSendsRequest,
  type UndeliveredSendsResponse,
} from "@traycer-clients/shared/undelivered-sends-operations";
import { isRecord } from "../browser-view/guards";
import type {
  DesktopStateClock,
  DesktopStateLogger,
  DesktopStateTimer,
} from "./desktop-state-service";
import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";

import {
  accountSendKeys,
  addSurvivingSendParents,
  failedHandoffExpiresAt,
  failedLandingHandoff,
  markImportedInitialChatDeadline,
  normalizeLegacySendHeaders,
  orphanedSendKeys,
  sameLandingHandoffAttempt,
  sendEntryOwnedBy,
} from "./undelivered-send-retirement";

export const UNDELIVERED_SENDS_FILE_NAME = "undelivered-sends.json";
export interface LandingHandoffClaim {
  readonly value: string;
  /** The stamp retired in the same write that saved this failure. */
  readonly deadlineFailed?: true;
}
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
/**
 * Sends windows wrote while the ledger was unread, one file per launch. Not
 * in `UNDELIVERED_SENDS_CLEARED_BY_STORE`: written under generation zero, a
 * journal a clear lists is removed by the service's clear like any file from
 * before it, so a clear accepted before a journal is replayed takes its sends.
 * The store names its journal to every clear before the file exists, so one
 * created after the clear listed the folder is still the clear's.
 */
const HELD_JOURNAL_PREFIX = "undelivered-sends.held-";
const QUARANTINED_FILE_PREFIX = "undelivered-sends.unreadable-";
const HELD_RECOVERY_PREFIX = "undelivered-sends.recovery-";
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
  /** Throws `ENOENT` when there is no directory. */
  readdir(path: string): readonly string[];
  /** A second name for the file at `existing`. */
  link(existing: string, path: string): void;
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
  readdir: (path) => readdirSync(path),
  link: (existing, path) => linkSync(existing, path),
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

/** What the store needs from `DesktopStateService`. */
export interface UndeliveredSendsLedger {
  unreadIndexAllowsSends?(): boolean;
  clearFence(): UndeliveredSendsClearFence | null;
  /** Names every clear accepts beside the files it lists, present or not. */
  removeOnClear(names: () => readonly string[]): () => void;
  /** The live clear revision, known before the ledger is read. */
  liveClearRevision(): number;
  /** An accepted Clear is not yet proven on disk. */
  clearAwaitingProof(): boolean;
  /** An accepted clear has yet to remove this file. */
  clearOwes(name: string): boolean;
  /** The sends' legacy import is marked and not yet proven applied. */
  legacyFamilyPending(family: "sends"): boolean;
  onChange(listener: (change: { readonly kind: string }) => void): () => void;
}

/** What windows wrote while the store could not be judged, for replay. */
interface HeldJournal {
  readonly name: string;
  /**
   * Acceptance order across launches, above every journal on disk when this
   * one was first written; `0` until then. Replay runs in this order: a wall
   * clock can be set back between launches.
   */
  readonly seq: number;
  /** Each key's last value; `null` when it was removed. Replayed as written. */
  readonly writes: ReadonlyMap<string, string | null>;
  /**
   * Each store's last delivered cap. Replayed over the whole store: judged
   * on the held view alone it can trim nothing the file holds.
   */
  readonly caps: ReadonlyMap<UndeliveredSendStoreName, number>;
  /** The stores removed whole before the legacy sends were taken in. */
  readonly wiped: ReadonlySet<UndeliveredSendStoreName>;
}

type ReadyState = {
  readonly kind: "ready";
  readonly entries: ReadonlyMap<string, string>;
  /**
   * The file's receipt that it took the legacy sends in, written in the same
   * rename as them and kept by every later write: a replay of their stage
   * then changes nothing.
   */
  readonly imported: boolean;
  /**
   * Before the receipt: the stores a window removed whole. The legacy
   * sends of those stores came from before the removal and are not taken
   * in; the receipt's write drops the list.
   */
  readonly wipedBeforeImport: ReadonlySet<UndeliveredSendStoreName>;
};

type StoreState =
  | { readonly kind: "unread" }
  | { readonly kind: "held"; readonly reason: string; readonly retry: boolean }
  /**
   * The ledger is unread, so the file cannot be told apart from a cleared
   * one, or the journal's replay did not reach disk. Windows see and write
   * only the sends of this launch's journal; the file's stay hidden.
   */
  | {
      readonly kind: "journaling";
      readonly entries: ReadonlyMap<string, string>;
      readonly journal: HeldJournal;
      readonly retry: boolean;
    }
  | ReadyState;

type WriteOutcome =
  | { readonly kind: "committed" }
  | { readonly kind: "failed"; readonly error: unknown }
  /** Renamed into place, but the folder sync failed. */
  | { readonly kind: "uncertain"; readonly error: unknown };

type LiveRead =
  | { readonly kind: "text"; readonly text: string | null }
  | { readonly kind: "error"; readonly error: unknown };

/** The window asking, or null for a sender that is no window. */
export interface UndeliveredSendsCaller {
  readonly windowId: string | null;
}

export interface UndeliveredSendsAnswer {
  readonly response: UndeliveredSendsResponse;
  /** Keys this call changed, for the other windows to reload. */
  readonly changedKeys: readonly string[];
  /** Keys the delivered cap evicted, for the writer itself to reload. */
  readonly evictedKeys: readonly string[];
}

const NO_RETIRED_ACCOUNTS: ReadonlySet<string> = new Set();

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
  private expiry: DesktopStateTimer | null = null;
  private readonly retiredAccounts = new Set<string>();
  private accountEvidenceReady = (): boolean => true;
  private legacyRetiredAccounts: () => ReadonlySet<string> = () =>
    NO_RETIRED_ACCOUNTS;
  private retryAttempt = 0;
  private unreadableJournalReported = false;
  private writeFailures = 0;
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
  private readonly stopClearNames: () => void;
  /** This launch's journal, named to every clear before it is written. */
  private journalName: string;
  /**
   * The journals the file already holds, written in the same rename as their
   * entries: a journal whose removal did not reach disk is not replayed over
   * what came after it.
   */
  private replayedJournals: readonly string[] = [];
  /** Journals removed since the folder was last proven synced. */
  private readonly unprovenUnlinks = new Set<string>();
  /**
   * A journal write that reached the folder unproven and could not be
   * rolled back: the window was told it was not saved, so nothing is served
   * until the journal it was told of is proven on disk again.
   */
  private undecidedJournal: HeldJournal | null = null;
  /** Held files no longer needed whose removal is not proven yet, across batches. */
  private readonly owedRemovals = new Set<string>();
  /**
   * Journals the file names as merged that go only once a folder sync proves
   * that file: until then the merged write it names may not be durable.
   */
  private readonly owedProof = new Set<string>();
  private cleanup: DesktopStateTimer | null = null;
  private cleanupAttempt = 0;
  /** Windows that removed a record they had read, keyed by tombstone. */
  private readonly tombstoneWriters = new Map<string, string>();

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
    this.journalName = this.newJournalName();
    this.stopClearNames = options.ledger.removeOnClear(() => [
      this.journalName,
      `${this.journalName}.prev`,
    ]);
    this.stopLedger = options.ledger.onChange((change) => {
      if (change.kind === "cleared") this.acceptClear();
      else if (
        change.kind === "ledger-ready" &&
        this.state.kind === "journaling"
      ) {
        this.load();
      }
    });
  }

  setAccountRetirementEvidence(
    ready: () => boolean,
    retiredAccounts: () => ReadonlySet<string>,
  ): void {
    this.accountEvidenceReady = ready;
    this.legacyRetiredAccounts = retiredAccounts;
  }

  accountRetirementEvidenceChanged(): void {
    if (this.accountEvidenceReady() && this.state.kind !== "ready") this.load();
    else this.emitAll();
  }

  /** Read the file. Called once the service has loaded, before any window exists. */
  load(): void {
    if (
      !this.accountEvidenceReady() &&
      this.options.ledger.unreadIndexAllowsSends?.() !== true
    )
      return;
    const fence = this.options.ledger.clearFence();
    if (fence === null) {
      if (this.state.kind !== "journaling") this.startJournal();
      return;
    }
    this.loadWithFence(fence);
  }

  private loadWithFence(fence: UndeliveredSendsClearFence): void {
    const wasServing = this.state.kind === "ready";
    const live = this.readRecoverableLive(fence.cutoff);
    if (live === null) return;
    const { text, parsed } = live;
    // A prior launch's legacy import receipt is usable once proven on disk.
    if (parsed.imported) {
      try {
        this.options.fs.syncDirectory(this.options.directory);
      } catch (error) {
        this.hold("could not prove the file", true, error);
        return;
      }
    }
    let files: readonly string[];
    try {
      files = this.sendDirectoryFiles();
    } catch (error) {
      this.keepJournaling("could not list the held sends", error);
      return;
    }
    const quarantined = this.quarantinedImportReceipt(parsed.imported, files);
    if (quarantined === null) return;
    this.text = text;
    this.replayedJournals = parsed.replayed;
    const base: ReadyState = {
      kind: "ready",
      entries: parsed.entries,
      imported: parsed.imported || quarantined,
      wipedBeforeImport: parsed.wipedBeforeImport,
    };
    const replayed = this.replayJournals(base, fence, files);
    if (replayed === null) return;
    this.state = replayed;
    if (!this.removeRetiredEntries(fence, undefined)) return;
    this.scheduleFailedHandoffExpiry();
    this.tombstoneWriters.clear();
    // A clear's rewrite that never landed: the cleared bytes still leave.
    if (replayed === base && parsed.cleared)
      this.rewriteCleared(fence.generation);
    cancelTimer(this.retry);
    this.retry = null;
    if (this.retryAttempt > 0)
      this.options.logger.info(
        "[desktop-state] undelivered sends served again",
        null,
      );
    this.retryAttempt = 0;
    if (!wasServing) this.emitAll();
  }

  /** Use the same keys for a live sign-out and for its receipt after restart. */
  retireAccount(
    hash: string,
    fence: UndeliveredSendsClearFence,
    stagedSends: Map<string, string>,
  ): void {
    this.retiredAccounts.add(hash);
    this.archiveHeldCopies();
    if (this.state.kind !== "ready") this.loadWithFence(fence);
    if (this.state.kind !== "ready")
      throw new Error("undelivered send retirement is held");
    this.unlinkIfPresent(this.tmpPath);
    this.retireSendCopies(hash, fence, stagedSends, this.state.entries);
    if (
      !this.syncFolder() ||
      this.owedRemovals.size > 0 ||
      this.owedProof.size > 0
    )
      throw new Error("undelivered send retirement is not durable");
  }

  private archiveHeldCopies(): void {
    if (!this.settleUndecidedJournal())
      throw new Error("held sends are not proven saved yet");
    for (const name of this.sendDirectoryFiles()) {
      if (name.endsWith(".tmp") && isSendRecoveryFile(name.slice(0, -4))) {
        this.unlinkIfPresent(join(this.options.directory, name));
        continue;
      }
      if (
        !name.startsWith(HELD_JOURNAL_PREFIX) ||
        this.options.ledger.clearOwes(name)
      )
        continue;
      if (name.endsWith(".json.tmp")) {
        this.unlinkIfPresent(join(this.options.directory, name));
        continue;
      }
      if (!name.endsWith(".json") && !name.endsWith(".json.prev")) continue;
      const read = this.readJournal(name);
      if (read.kind === "error")
        throw new Error("could not read held sends for retirement", {
          cause: read.error,
        });
      if (name.endsWith(".json") && read.kind === "journal") continue;
      if (read.kind === "unreadable" && read.text === null) continue;
      this.options.fs.rename(
        join(this.options.directory, name),
        join(
          this.options.directory,
          `${HELD_RECOVERY_PREFIX}${randomUUID()}.json`,
        ),
      );
    }
  }

  private retireSendCopies(
    hash: string,
    fence: UndeliveredSendsClearFence,
    stagedSends: Map<string, string>,
    active: ReadonlyMap<string, string>,
  ): void {
    const accounts = new Set([hash]);
    const { parents, copies } = this.sendCopyEvidence(active, stagedSends);
    // A pick's parent can be in a different copy. Read every source before
    // deciding whether any copy's ownerless stages can be removed.
    if (!this.removeRetiredEntries(fence, parents))
      throw new Error("undelivered send retirement is held");
    for (const key of orphanedSendKeys(stagedSends, parents))
      stagedSends.delete(key);
    for (const [path, { entries, text }] of copies) {
      for (const key of accountSendKeys(entries, accounts)) entries.delete(key);
      for (const key of orphanedSendKeys(entries, parents)) entries.delete(key);
      const next: ReadyState = {
        kind: "ready",
        entries,
        imported: true,
        wipedBeforeImport: new Set(),
      };
      const recovered = fileText(next, 0, []);
      if (recovered === text) continue;
      const outcome = this.writeTextAt(path, recovered);
      if (outcome.kind !== "committed")
        throw new Error("could not retire quarantined sends", {
          cause: outcome.error,
        });
    }
  }

  private sendCopyEvidence(
    active: ReadonlyMap<string, string>,
    stagedSends: ReadonlyMap<string, string>,
  ): {
    readonly parents: ReadonlySet<string>;
    readonly copies: ReadonlyMap<string, QuarantinedSends>;
  } {
    const live = new Map(active);
    normalizeLegacySendHeaders(live);
    const parents = new Set<string>();
    addSurvivingSendParents(parents, live, this.retiredAccounts);
    addSurvivingSendParents(parents, stagedSends, this.retiredAccounts);
    const copies = new Map<string, QuarantinedSends>();
    for (const name of this.sendDirectoryFiles()) {
      const path = join(this.options.directory, name);
      if (!isSendRecoveryFile(name)) continue;
      const archive = this.readQuarantinedFile(name);
      if (archive === null) continue;
      normalizeLegacySendHeaders(archive.entries);
      addSurvivingSendParents(parents, archive.entries, this.retiredAccounts);
      copies.set(path, archive);
    }
    return { parents, copies };
  }

  private readQuarantinedFile(name: string): QuarantinedSends | null {
    let text: string;
    try {
      text = this.options.fs.readFile(join(this.options.directory, name));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
    return { text, entries: recoverQuarantinedSends(text) };
  }

  resumeAccount(hash: string): void {
    this.retiredAccounts.delete(hash);
  }

  private removeRetiredEntries(
    fence: UndeliveredSendsClearFence,
    survivingParents: ReadonlySet<string> | undefined,
  ): boolean {
    if (this.state.kind !== "ready") return false;
    const current = this.state;
    // Include saved tombstones when removing an account's initial-chat keys.
    const disk =
      this.retiredAccounts.size === 0 ? null : parseFile(this.text, 0);
    const saved = new Map(disk?.kind === "ok" ? disk.entries : current.entries);
    const entries = new Map(current.entries);
    const headers =
      this.retiredAccounts.size === 0
        ? []
        : normalizeLegacySendHeaders(entries);
    if (this.retiredAccounts.size > 0) normalizeLegacySendHeaders(saved);
    const keys = accountSendKeys(saved, this.retiredAccounts);
    for (const key of accountSendKeys(entries, this.retiredAccounts))
      keys.add(key);
    if (survivingParents !== undefined) {
      for (const key of orphanedSendKeys(saved, survivingParents))
        keys.add(key);
      for (const key of orphanedSendKeys(entries, survivingParents))
        keys.add(key);
    }
    const now = this.options.clock.now();
    const landingClaims = this.landingClaims();
    for (const [key, value] of this.withLandingClaims(current.entries)) {
      const expires = failedHandoffExpiresAt(key, value);
      if (expires !== null && expires <= now) keys.add(key);
    }
    const removed = [...keys].filter(
      (key) =>
        saved.has(key) || entries.has(key) || landingClaims?.has(key) === true,
    );
    const changed = [...headers, ...removed];
    if (changed.length === 0) return true;
    for (const key of removed) {
      const claim = landingClaims?.get(key);
      const old = entries.get(key) ?? "";
      if (
        (claim !== undefined && !this.retiredEntry(key, claim.value)) ||
        (landingClaims === null &&
          !this.retiredEntry(key, old) &&
          failedHandoffExpiresAt(key, old) !== null)
      ) {
        entries.set(key, UNDELIVERED_SEND_TOMBSTONE);
      } else {
        entries.delete(key);
      }
    }
    const next = { ...current, entries };
    const text = fileText(next, fence.generation, this.replayedJournals);
    const outcome = this.writeText(text);
    if (outcome.kind !== "committed") {
      this.hold(
        "could not finish undelivered send cleanup",
        true,
        outcome.error,
      );
      this.emitAll();
      return false;
    }
    this.state = next;
    this.text = text;
    for (const key of removed) {
      this.tombstoneWriters.delete(key);
      this.unprovenLandingClaims.delete(key);
    }
    this.emit(changed);
    return true;
  }

  private scheduleFailedHandoffExpiry(): void {
    this.expiry?.cancel();
    this.expiry = null;
    if (this.state.kind !== "ready") return;
    let next = Infinity;
    for (const [key, value] of this.withLandingClaims(this.state.entries)) {
      const timestamp = failedHandoffExpiresAt(key, value);
      if (timestamp !== null) next = Math.min(next, timestamp);
    }
    if (next === Infinity) return;
    this.expiry = this.options.clock.schedule(
      Math.max(0, next - this.options.clock.now()),
      () => {
        this.expiry = null;
        const liveFence = this.options.ledger.clearFence();
        if (
          liveFence !== null &&
          this.removeRetiredEntries(liveFence, undefined)
        )
          this.scheduleFailedHandoffExpiry();
      },
    );
  }

  /** Prepare the batch before main may mark its Chromium source imported. */
  prepareLegacy(
    offered: Readonly<Record<string, string>>,
  ): Readonly<Record<string, string>> | null {
    if (!this.accountEvidenceReady()) return null;
    const { entries, accounts } = this.legacyEntries(offered);
    if (accounts.size > 0 && orphanedSendKeys(entries, new Set()).size > 0) {
      const live = this.readLive();
      if (live.kind === "error") throw live.error;
      if (this.state.kind !== "ready" || live.text !== this.text) this.load();
      if (this.state.kind !== "ready") return null;
      const { parents } = this.sendCopyEvidence(this.state.entries, entries);
      for (const key of orphanedSendKeys(entries, parents)) entries.delete(key);
    }
    return Object.fromEntries(entries);
  }

  private legacyEntries(offered: Readonly<Record<string, string>>): {
    readonly entries: Map<string, string>;
    readonly accounts: ReadonlySet<string>;
  } {
    const entries = new Map(Object.entries(offered));
    normalizeLegacySendHeaders(entries);
    const accounts = this.legacyRetiredAccounts();
    for (const key of accountSendKeys(entries, accounts)) entries.delete(key);
    return { entries, accounts };
  }

  private retiredEntry(key: string, value: string): boolean {
    for (const hash of this.retiredAccounts)
      if (sendEntryOwnedBy(key, value, hash)) return true;
    return false;
  }

  dispose(): void {
    this.expiry?.cancel();
    this.expiry = null;
    this.stopLedger();
    this.stopClearNames();
    cancelTimer(this.cleanup);
    this.cleanup = null;
    cancelTimer(this.retry);
    this.retry = null;
    cancelTimer(this.rewrite);
    this.rewrite = null;
  }

  private landingClaims: () => ReadonlyMap<string, LandingHandoffClaim> | null =
    () => new Map();
  private unprovenLandingClaims = new Set<string>();

  bindLandingClaims(
    read: () => ReadonlyMap<string, LandingHandoffClaim> | null,
  ): void {
    this.landingClaims = read;
  }

  landingClaimSourceChanged(): void {
    this.scheduleFailedHandoffExpiry();
    this.emit([UNDELIVERED_SEND_STORE_NAMES[0]]);
  }

  admitLandingClaim(
    key: string,
    value: string,
    clearRevision: number,
  ): "allowed" | "legacy" | "changed" {
    const fence = this.options.ledger.clearFence();
    if (
      fence === null ||
      fence.revision !== clearRevision ||
      this.retiredEntry(key, value)
    )
      return "changed";
    if (
      !this.accountEvidenceReady() ||
      this.state.kind !== "ready" ||
      this.options.ledger.legacyFamilyPending("sends")
    )
      return "legacy";
    return this.state.entries.has(key) ? "changed" : "allowed";
  }

  hasPromotedLandingClaim(key: string, claim: LandingHandoffClaim): boolean {
    if (this.state.kind !== "ready" || this.unprovenLandingClaims.has(key))
      return false;
    const stored = this.state.entries.get(key);
    return (
      stored !== undefined &&
      (claim.deadlineFailed !== true ||
        stored === claim.value ||
        !sameLandingHandoffAttempt(claim.value, stored))
    );
  }

  /** Read the exact failure to save with the stamp's retirement. */
  prepareLandingDeadlineFailure(
    key: string,
    stamp: LandingSendStamp,
  ): { readonly value: string | null } | null {
    const { response: read } = this.call(
      { kind: "get", key },
      { windowId: null },
    );
    // A missing entry in the launch journal is only a partial answer.
    if (
      read.kind !== "value" ||
      this.state.kind !== "ready" ||
      (this.options.ledger.legacyFamilyPending("sends") && !this.state.imported)
    )
      return null;
    if (this.unprovenLandingClaims.has(key)) {
      if (!this.syncFolder()) return null;
      this.unprovenLandingClaims.delete(key);
    }
    return {
      value:
        read.value === null
          ? null
          : failedLandingHandoff(read.value, stamp, this.options.clock.now()),
    };
  }

  private withLandingClaims(
    entries: ReadonlyMap<string, string>,
  ): ReadonlyMap<string, string> {
    const claims = this.landingClaims();
    if (claims === null || claims.size === 0) return entries;
    const merged = new Map(entries);
    for (const [key, claim] of claims) {
      const stored = merged.get(key);
      if (
        (stored === undefined ||
          (claim.deadlineFailed === true &&
            sameLandingHandoffAttempt(claim.value, stored))) &&
        !this.retiredEntry(key, claim.value)
      )
        merged.set(key, claim.value);
    }
    return merged;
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
    if (
      !this.accountEvidenceReady() ||
      this.state.kind !== "ready" ||
      this.landingClaims() === null
    ) {
      throw new Error("undelivered sends are not readable");
    }
    return undeliveredSendImageHashes(
      this.withLandingClaims(this.state.entries),
    );
  }

  /**
   * The sends' legacy import: each entry put where the store holds nothing
   * at its key, with the file's receipt, in one proven rename. A file whose
   * receipt is already there takes nothing, and no store removed whole
   * before it takes anything. Throws unless the receipt is proven on disk:
   * only then may the stage that holds the batch go.
   */
  applyLegacy(entries: Readonly<Record<string, string>>): void {
    if (!this.accountEvidenceReady())
      throw new Error("account retirements are unread");
    if (this.state.kind !== "ready") this.load();
    const fence = this.options.ledger.clearFence();
    const ready = this.state;
    if (fence === null || ready.kind !== "ready") {
      throw new Error("undelivered sends are not readable");
    }
    // A receipt read back from the file is not proven by this launch.
    if (ready.imported) {
      this.options.fs.syncDirectory(this.options.directory);
      return;
    }
    const next = new Map(ready.entries);
    normalizeLegacySendHeaders(next);
    const storesWithRecords = new Set(
      [...next.keys()]
        .filter((key) => undeliveredSendStoreOf(key) !== key)
        .map(undeliveredSendStoreOf),
    );
    const changed: string[] = [];
    // Publication and scoped retirement check ownerless stages against all
    // copies. Evidence can be outside the batch this replay reads.
    for (const [key, value] of this.legacyEntries(entries).entries) {
      const store = undeliveredSendStoreOf(key);
      if (
        store === null ||
        ready.wipedBeforeImport.has(store) ||
        (next.has(key) && (key !== store || storesWithRecords.has(store)))
      ) {
        continue;
      }
      next.set(key, markImportedInitialChatDeadline(key, value));
      changed.push(key);
    }
    this.commitProven(
      {
        kind: "ready",
        entries: next,
        imported: true,
        wipedBeforeImport: new Set(),
      },
      fence,
    );
    this.pruneTombstoneWriters();
    this.scheduleFailedHandoffExpiry();
    if (changed.length > 0) this.emit(changed);
  }

  /**
   * Make `next` the store's state only once it is proven on disk. A rename
   * whose sync failed is taken back where it can be, and nothing of it is
   * served or written over: memory keeps what was proven, and the import's
   * retry writes it again. Throws unless proven.
   */
  private commitProven(
    next: ReadyState,
    fence: UndeliveredSendsClearFence,
  ): void {
    const text = fileText(next, fence.generation, this.replayedJournals);
    const outcome = this.writeText(text);
    if (outcome.kind === "committed") {
      this.state = next;
      this.text = text;
      this.settleRewrite();
      return;
    }
    if (outcome.kind === "uncertain") {
      if (this.text === null) this.unlinkAt(this.path);
      else this.writeText(this.text);
    }
    throw new Error("the legacy sends could not be saved");
  }

  call(
    request: UndeliveredSendsRequest,
    caller: UndeliveredSendsCaller,
  ): UndeliveredSendsAnswer {
    // The launch journal can serve new handoffs without reading any
    // account records from disk. A sign-out or WAL fault still holds it.
    if (!this.accountEvidenceReady()) {
      if (this.options.ledger.unreadIndexAllowsSends?.() !== true)
        return unavailable("account retirements are unread");
      if (this.state.kind === "unread") this.startJournal();
      if (this.state.kind !== "journaling")
        return unavailable("account retirements are unread");
    }
    // Nothing is read or written under a Clear before its proof, journal
    // included: the Clear's proven change empties the store and its journal.
    if (this.options.ledger.clearAwaitingProof()) {
      return unavailable("a clear is not yet saved");
    }
    // Until the legacy sends and the receipt are on disk, nothing changes
    // the store: a replay of their stage puts back only what is not there.
    if (
      request.kind === "write" &&
      this.options.ledger.legacyFamilyPending("sends") &&
      !(this.state.kind === "ready" && this.state.imported)
    ) {
      return unavailable("earlier sends are still being taken in");
    }
    if (
      request.kind === "write" &&
      request.writes.some(
        (write) =>
          (write.kind === "put" || write.kind === "put-retry") &&
          this.retiredEntry(write.key, write.value),
      )
    )
      return unavailable("the account was retired");
    if (
      (this.state.kind === "held" || this.state.kind === "journaling") &&
      this.state.retry
    )
      this.load();
    if (this.state.kind === "journaling")
      return this.callJournaling(this.state, request, caller.windowId);
    const fence = this.options.ledger.clearFence();
    const ready = this.state;
    if (fence === null || ready.kind !== "ready") {
      return unavailable(ready.kind === "held" ? ready.reason : "not read yet");
    }
    const landingClaims = this.landingClaims();
    if (landingClaims === null && touchesInitialHandoff(request))
      return unavailable("landing Send claims are not readable");
    const liveEntries = this.withLandingClaims(ready.entries);
    switch (request.kind) {
      case "list": {
        const prefix = undeliveredSendRecordPrefix(request.name);
        const entries: Record<string, string> = {};
        for (const [key, value] of liveEntries) {
          if (key === request.name || key.startsWith(prefix))
            entries[key] = value;
        }
        return {
          response: { kind: "list", revision: fence.revision, entries },
          changedKeys: [],
          evictedKeys: [],
        };
      }
      case "get":
        return {
          response: {
            kind: "value",
            revision: fence.revision,
            value: liveEntries.get(request.key) ?? null,
          },
          changedKeys: [],
          evictedKeys: [],
        };
      case "write": {
        // Synchronous from decision to write in the renderer, so a write
        // from below the live revision began before a clear main accepted.
        if (request.clearRevision < fence.revision) {
          return {
            response: { kind: "fenced", revision: fence.revision },
            changedKeys: [],
            evictedKeys: [],
          };
        }
        const applied = applyUndeliveredSendWrites(
          liveEntries,
          request.writes,
          this.judge(caller.windowId),
        );
        const written = {
          response: {
            kind: "written",
            revision: fence.revision,
            outcomes: applied.outcomes,
          },
          changedKeys: applied.changedKeys,
          evictedKeys: applied.evictedKeys,
        } as const;
        // A store removed whole before the receipt is written down even when
        // it held nothing: the legacy sends it held before are not taken in.
        const wipedBeforeImport = ready.imported
          ? ready.wipedBeforeImport
          : withWiped(ready.wipedBeforeImport, request.writes);
        if (
          applied.changedKeys.length === 0 &&
          wipedBeforeImport === ready.wipedBeforeImport
        ) {
          return written;
        }
        // Carry a claim into the normal ledger only when this write
        // owns its next state. Other claims keep their original one-write
        // owner and their image roots.
        const entries = new Map(applied.entries);
        const changed = new Set(applied.changedKeys);
        for (const key of landingClaims?.keys() ?? []) {
          if (changed.has(key)) continue;
          const stored = ready.entries.get(key);
          if (stored === undefined) entries.delete(key);
          else entries.set(key, stored);
        }
        const committed = this.commit(
          {
            kind: "ready",
            entries,
            imported: ready.imported,
            wipedBeforeImport,
          },
          fence,
        );
        if (committed.kind === "refused") return unavailable(committed.reason);
        if (
          applied.changedKeys.some((key) => {
            const value = entries.get(key);
            return (
              value !== undefined && failedHandoffExpiresAt(key, value) !== null
            );
          })
        )
          this.scheduleFailedHandoffExpiry();
        this.markWritten(
          request.writes,
          applied.outcomes,
          applied.changedKeys,
          entries,
          caller.windowId,
        );
        // Memory holds the change the disk shows, so every window is told
        // of it. The answer says it is not proven saved: a value read back
        // afterwards proves nothing.
        if (committed.kind === "unproven") {
          for (const key of changed)
            if (landingClaims?.has(key) === true)
              this.unprovenLandingClaims.add(key);
          return {
            ...undecided("the change could not be proven saved"),
            changedKeys: applied.changedKeys,
            evictedKeys: applied.evictedKeys,
          };
        }
        this.unprovenLandingClaims.clear();
        return written;
      }
    }
  }

  /**
   * Serve this launch's journal. A change is answered once the journal file
   * holds it, so a replay brings back exactly what windows were told.
   */
  private callJournaling(
    held: Extract<StoreState, { kind: "journaling" }>,
    request: UndeliveredSendsRequest,
    windowId: string | null,
  ): UndeliveredSendsAnswer {
    if (!this.settleUndecidedJournal())
      return undecided("an earlier held change is not settled yet");
    const revision = this.options.ledger.liveClearRevision();
    switch (request.kind) {
      case "list": {
        const prefix = undeliveredSendRecordPrefix(request.name);
        const entries: Record<string, string> = {};
        for (const [key, value] of held.entries) {
          if (key === request.name || key.startsWith(prefix))
            entries[key] = value;
        }
        return {
          response: { kind: "list", revision, entries },
          changedKeys: [],
          evictedKeys: [],
        };
      }
      case "get":
        return {
          response: {
            kind: "value",
            revision,
            value: held.entries.get(request.key) ?? null,
          },
          changedKeys: [],
          evictedKeys: [],
        };
      case "write": {
        if (request.clearRevision < revision) {
          return {
            response: { kind: "fenced", revision },
            changedKeys: [],
            evictedKeys: [],
          };
        }
        const applied = applyUndeliveredSendWrites(
          held.entries,
          request.writes,
          this.judge(windowId),
        );
        const written = {
          response: { kind: "written", revision, outcomes: applied.outcomes },
          changedKeys: applied.changedKeys,
          evictedKeys: applied.evictedKeys,
        } as const;
        const caps = new Map(held.journal.caps);
        for (const write of request.writes) {
          if (write.kind === "cap-delivered") caps.set(write.name, write.keep);
        }
        const capsChanged = [...caps].some(
          ([name, keep]) => held.journal.caps.get(name) !== keep,
        );
        const wiped = withWiped(held.journal.wiped, request.writes);
        if (
          applied.changedKeys.length === 0 &&
          !capsChanged &&
          wiped === held.journal.wiped
        ) {
          return written;
        }
        const writes = new Map(held.journal.writes);
        for (const key of applied.changedKeys) {
          writes.set(key, applied.entries.get(key) ?? null);
        }
        const seq = this.journalSeq(held.journal);
        if (seq === null) return unavailable("could not order the held sends");
        const journal = { ...held.journal, seq, writes, caps, wiped };
        const failure = this.writeJournal(held.journal, journal);
        if (failure !== null) return failure;
        this.state = { ...held, entries: applied.entries, journal };
        this.markWritten(
          request.writes,
          applied.outcomes,
          applied.changedKeys,
          applied.entries,
          windowId,
        );
        return written;
      }
    }
  }

  /** Begin this launch's journal; nothing is on disk until a window writes. */
  private startJournal(): void {
    this.state = {
      kind: "journaling",
      entries: new Map(),
      journal: {
        name: this.journalName,
        seq: 0,
        writes: new Map(),
        caps: new Map(),
        wiped: new Set(),
      },
      retry: false,
    };
  }

  private newJournalName(): string {
    const stamp = String(this.options.clock.now()).padStart(16, "0");
    return `${HELD_JOURNAL_PREFIX}${stamp}-${randomUUID()}.json`;
  }

  /**
   * Apply every journal on disk to `base`, oldest first, and remove them.
   * Answers the state to serve, or `null` when it stays journaling: a
   * journal is removed only once the file holds what it carried, and nothing
   * is served from the file until then, so a replay can run again.
   */
  private replayJournals(
    base: ReadyState,
    fence: UndeliveredSendsClearFence,
    directoryFiles: readonly string[],
  ): ReadyState | null {
    const own = this.state.kind === "journaling" ? this.state.journal : null;
    const files = directoryFiles.filter((name) =>
      name.startsWith(HELD_JOURNAL_PREFIX),
    );
    const names = files.filter((name) => name.endsWith(".json")).sort();
    if (!this.settleUndecidedJournal()) {
      this.keepJournaling("held sends are not proven saved yet", null);
      return null;
    }
    // A journal stays named until its removal is proven on disk.
    const replayed = this.replayedJournals.filter(
      (name) => names.includes(name) || this.unprovenUnlinks.has(name),
    );
    this.replayedJournals = replayed;
    // The file holds these; once the folder is proven synced it is durable
    // and they can go.
    const held = replayed.filter((name) => names.includes(name));
    if (held.length > 0)
      this.removeHeldFiles(held.flatMap(withBackup), "after-proof");
    // A journal's kept copy is never replayed; one left by an earlier launch goes.
    const backups = files.filter((name) => name.endsWith(".prev"));
    if (backups.length > 0) this.removeHeldFiles(backups, "now");
    const journals: HeldJournal[] = [];
    for (const name of names) {
      // An accepted clear removes it: its sends came before the clear.
      if (this.options.ledger.clearOwes(name)) continue;
      // The file holds it already.
      if (replayed.includes(name)) continue;
      if (name === own?.name) {
        journals.push(own);
        continue;
      }
      const read = this.readJournal(name);
      if (read.kind === "error") {
        this.keepJournaling("could not read the held sends", read.error);
        return null;
      }
      if (read.kind === "journal") journals.push(read.journal);
    }
    if (journals.length === 0) return base;
    journals.sort(
      (left, right) =>
        left.seq - right.seq || left.name.localeCompare(right.name),
    );
    let entries = new Map(base.entries);
    for (const journal of journals) {
      for (const [key, value] of journal.writes) {
        if (value === null) entries.delete(key);
        else entries.set(key, value);
      }
      entries = new Map(
        applyUndeliveredSendWrites(
          entries,
          [...journal.caps].map(([name, keep]) => ({
            kind: "cap-delivered",
            name,
            keep,
          })),
          NO_WRITER_JUDGE,
        ).entries,
      );
    }
    if (this.retiredAccounts.size > 0) normalizeLegacySendHeaders(entries);
    for (const key of accountSendKeys(entries, this.retiredAccounts))
      entries.delete(key);
    const next: ReadyState = {
      kind: "ready",
      entries,
      imported: base.imported,
      wipedBeforeImport: base.imported
        ? base.wipedBeforeImport
        : new Set([
            ...base.wipedBeforeImport,
            ...journals.flatMap(({ wiped }) => [...wiped]),
          ]),
    };
    const replayedAfter = [...replayed, ...journals.map(({ name }) => name)];
    // Proven before any journal goes: one only renamed into place can still
    // be lost with the folder.
    const text = fileText(next, fence.generation, replayedAfter);
    const outcome = this.writeText(text);
    if (outcome.kind !== "committed") {
      this.keepJournaling(
        "could not prove the replayed held sends saved",
        outcome.error,
      );
      return null;
    }
    this.text = text;
    this.replayedJournals = replayedAfter;
    this.settleRewrite();
    this.removeHeldFiles(
      journals.flatMap(({ name }) => withBackup(name)),
      "now",
    );
    return next;
  }

  /**
   * Remove held files nothing needs any more: journals the proven file
   * holds, and kept copies. `after-proof` files wait for a folder sync that
   * proves the file naming them. Every file owed so far is retried with
   * backoff, that proof sync included, until its removal and the folder sync
   * are proven. A journal that comes back meanwhile is not replayed: the file
   * names it.
   */
  private removeHeldFiles(
    files: readonly string[],
    when: "now" | "after-proof",
  ): void {
    const owed = when === "now" ? this.owedRemovals : this.owedProof;
    for (const file of files) owed.add(file);
    cancelTimer(this.cleanup);
    this.cleanup = null;
    let failure: unknown = null;
    if (this.owedProof.size > 0) {
      try {
        this.options.fs.syncDirectory(this.options.directory);
        this.unprovenUnlinks.clear();
        for (const file of this.owedProof) this.owedRemovals.add(file);
        this.owedProof.clear();
      } catch (error) {
        failure = error;
      }
    }
    const removed: string[] = [];
    for (const file of this.owedRemovals) {
      try {
        this.unlinkIfPresent(join(this.options.directory, file));
        if (file.endsWith(".json")) this.unprovenUnlinks.add(file);
        removed.push(file);
      } catch (error) {
        failure = error;
      }
    }
    try {
      this.options.fs.syncDirectory(this.options.directory);
      this.unprovenUnlinks.clear();
      for (const file of removed) this.owedRemovals.delete(file);
    } catch (error) {
      failure = error;
    }
    if (failure === null) {
      if (this.cleanupAttempt > 0)
        this.options.logger.info(
          "[desktop-state] replayed held sends removed",
          null,
        );
      this.cleanupAttempt = 0;
      return;
    }
    if (this.cleanupAttempt === 0)
      this.options.logger.warn(
        "[desktop-state] could not prove the replayed held sends removed; will retry",
        { error: loggableError(failure) },
      );
    else if (this.cleanupAttempt % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
      this.options.logger.warn(
        "[desktop-state] replayed held sends still not removed",
        {
          retries: this.cleanupAttempt,
          error: loggableError(failure),
        },
      );
    const delay = Math.min(
      RETRY_MAX_MS,
      RETRY_BASE_MS * 2 ** Math.min(this.cleanupAttempt, 5),
    );
    this.cleanupAttempt += 1;
    this.cleanup = this.options.clock.schedule(delay, () => {
      this.cleanup = null;
      this.removeHeldFiles([], "now");
    });
  }

  /** Stay on the held view and retry; a send is never refused for this. */
  private keepJournaling(reason: string, error: unknown): void {
    if (this.state.kind !== "journaling") this.startJournal();
    this.hold(reason, true, error);
  }

  private journalNames(): readonly string[] {
    return this.sendDirectoryFiles()
      .filter(
        (name) =>
          name.startsWith(HELD_JOURNAL_PREFIX) && name.endsWith(".json"),
      )
      .sort();
  }

  private sendDirectoryFiles(): readonly string[] {
    try {
      return this.options.fs.readdir(this.options.directory);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
  }

  private readJournal(
    name: string,
  ):
    | { readonly kind: "journal"; readonly journal: HeldJournal }
    | { readonly kind: "unreadable"; readonly text: string | null }
    | { readonly kind: "error"; readonly error: unknown } {
    let text: string;
    try {
      text = this.options.fs.readFile(join(this.options.directory, name));
    } catch (error) {
      if (errorCode(error) === "ENOENT")
        return { kind: "unreadable", text: null };
      return { kind: "error", error };
    }
    const journal = parseJournal(name, text);
    if (journal === null) {
      // Kept on disk, not replayed: its bytes may still be recovered by hand.
      if (!this.unreadableJournalReported) {
        this.unreadableJournalReported = true;
        this.options.logger.warn(
          "[desktop-state] held undelivered sends were unreadable and were kept",
          null,
        );
      }
      return { kind: "unreadable", text };
    }
    return { kind: "journal", journal };
  }

  /**
   * The journal's acceptance order: its own once written, else one above
   * every other journal on disk. `null` when they could not all be read.
   */
  private journalSeq(journal: HeldJournal): number | null {
    if (journal.seq !== 0) return journal.seq;
    let highest = 0;
    try {
      for (const name of this.journalNames()) {
        if (name === journal.name) continue;
        const read = this.readJournal(name);
        if (read.kind === "error") return null;
        if (read.kind === "journal")
          highest = Math.max(highest, read.journal.seq);
      }
    } catch {
      return null;
    }
    return highest + 1;
  }

  /**
   * Put `next` on disk in place of `previous`, answering `null` once its
   * folder is proven synced. Otherwise the journal windows were last told of
   * is put back by a rename of its kept name, which needs no new bytes, and
   * the change is refused once that is synced. When it cannot be put back or
   * synced the answer is `undecided`, and every call waits until the journal
   * is settled.
   */
  private writeJournal(
    previous: HeldJournal,
    next: HeldJournal,
  ): UndeliveredSendsAnswer | null {
    const path = join(this.options.directory, next.name);
    const kept = `${path}.prev`;
    const existed = !isEmptyJournal(previous);
    try {
      this.unlinkIfPresent(kept);
      if (existed) this.options.fs.link(path, kept);
    } catch (error) {
      this.noteWriteFailure(
        "[desktop-state] could not keep the held sends before a change; refused",
        error,
      );
      return unavailable("the change could not be saved");
    }
    const outcome = this.writeTextAt(path, journalText(next));
    if (
      outcome.kind === "committed" ||
      (outcome.kind === "uncertain" && this.syncFolder())
    ) {
      this.unlinkQuietly(kept);
      this.noteWriteRecovery();
      return null;
    }
    this.noteWriteFailure(
      "[desktop-state] could not save a held undelivered send; refused",
      outcome.error,
    );
    if (outcome.kind === "failed") {
      this.unlinkQuietly(kept);
      return unavailable("the change could not be saved");
    }
    try {
      if (existed) this.options.fs.rename(kept, path);
      else this.unlinkIfPresent(path);
    } catch {
      this.undecidedJournal = previous;
      return undecided("the change could be neither saved nor put back");
    }
    // The failed sync may still have kept the change; only a synced
    // rollback makes the refusal hold across a power loss.
    if (!this.syncFolder()) {
      this.undecidedJournal = previous;
      return undecided("the change could not be proven put back");
    }
    return unavailable("the change could not be saved");
  }

  /** Put back the journal windows were last told of. Answers whether it is on disk. */
  private settleUndecidedJournal(): boolean {
    const previous = this.undecidedJournal;
    if (previous === null) return true;
    const path = join(this.options.directory, previous.name);
    const outcome = isEmptyJournal(previous)
      ? this.unlinkAt(path)
      : this.writeTextAt(path, journalText(previous));
    if (outcome.kind !== "committed") return false;
    this.undecidedJournal = null;
    return true;
  }

  private syncFolder(): boolean {
    try {
      this.options.fs.syncDirectory(this.options.directory);
    } catch {
      return false;
    }
    this.unprovenUnlinks.clear();
    return true;
  }

  private unlinkIfPresent(path: string): void {
    try {
      this.options.fs.unlink(path);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }

  /**
   * Make `next` the store's state once it is on disk, and answer how far it
   * got; memory holds what the disk holds. `unproven`: `next` is in place
   * and could not be put back, so it is the state without being proven
   * durable.
   */
  private commit(
    next: ReadyState,
    fence: UndeliveredSendsClearFence,
  ):
    | { readonly kind: "saved" | "unproven" }
    | { readonly kind: "refused"; readonly reason: string } {
    const text = fileText(next, fence.generation, this.replayedJournals);
    const outcome = this.writeText(text);
    if (outcome.kind === "committed") {
      this.noteWriteRecovery();
      this.state = next;
      this.text = text;
      this.settleRewrite();
      return { kind: "saved" };
    }
    if (outcome.kind === "failed") {
      this.noteWriteFailure(
        "[desktop-state] could not save undelivered sends; refused",
        outcome.error,
      );
      return { kind: "refused", reason: "the change could not be saved" };
    }
    // The new file is in place but not proven durable. Put the old text
    // back, then serve what is there, as a confirmed save does.
    const previous = this.text;
    const rollback =
      previous === null ? this.unlinkAt(this.path) : this.writeText(previous);
    const live = this.readLive();
    let liveText = live.kind === "text" ? live.text : previous;
    if (live.kind === "error" && rollback.kind === "failed") liveText = text;
    if (liveText === text) {
      this.noteWriteFailure(
        "[desktop-state] an undelivered send remains after rollback failed",
        outcome.error,
      );
      this.state = next;
      this.text = text;
      this.settleRewrite();
      return { kind: "unproven" };
    }
    this.text = liveText;
    const parsed = parseFile(liveText, fence.cutoff);
    if (parsed.kind === "ok") {
      this.state = {
        kind: "ready",
        entries: parsed.entries,
        imported:
          parsed.imported ||
          (this.state.kind === "ready" && this.state.imported),
        wipedBeforeImport: parsed.wipedBeforeImport,
      };
      this.pruneTombstoneWriters();
    }
    this.noteWriteFailure(
      "[desktop-state] could not prove undelivered sends saved; rolled back",
      outcome.error,
    );
    return { kind: "refused", reason: "the change could not be proven saved" };
  }

  private noteWriteFailure(message: string, error: unknown): void {
    const retries = this.writeFailures;
    this.writeFailures += 1;
    if (retries === 0)
      this.options.logger.warn(message, { error: loggableError(error) });
    else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
      this.options.logger.warn(
        "[desktop-state] undelivered send writes still held",
        {
          retries,
          error: loggableError(error),
        },
      );
  }

  private noteWriteRecovery(): void {
    if (this.writeFailures === 0) return;
    this.writeFailures = 0;
    this.options.logger.info(
      "[desktop-state] undelivered send writes available again",
      null,
    );
  }

  /**
   * The ledger accepted a clear: empty the store in the same synchronous
   * step, before any later call can be judged. A file that keeps its older
   * generation reads as cleared, so a failed write here still holds.
   */
  private acceptClear(): void {
    const fence = this.options.ledger.clearFence();
    if (fence === null) return;
    // The clear retired the legacy sends with every family not yet taken in.
    const next: ReadyState = {
      kind: "ready",
      entries: new Map<string, string>(),
      imported: true,
      wipedBeforeImport: new Set(),
    };
    cancelTimer(this.retry);
    this.retry = null;
    this.retryAttempt = 0;
    // The clear owns the journal it was told of, written or not: a later one
    // takes a name no clear has.
    this.journalName = this.newJournalName();
    this.undecidedJournal = null;
    this.state = next;
    this.tombstoneWriters.clear();
    cancelTimer(this.rewrite);
    this.rewrite = null;
    this.rewriteCleared(fence.generation);
    this.emitAll();
  }

  private judge(windowId: string | null): UndeliveredSendWriteJudge {
    return {
      removedByWriter: (key) =>
        windowId !== null && this.tombstoneWriters.get(key) === windowId,
    };
  }

  /** Remember which window removed a record it had read. */
  private markWritten(
    writes: readonly UndeliveredSendWrite[],
    outcomes: readonly string[],
    changedKeys: readonly string[],
    entries: ReadonlyMap<string, string>,
    windowId: string | null,
  ): void {
    const forgotten = new Set<string>();
    for (const [index, write] of writes.entries()) {
      if (
        write.kind === "put" &&
        write.value === UNDELIVERED_SEND_TOMBSTONE &&
        write.expected !== null &&
        outcomes[index] === "written"
      )
        forgotten.add(write.key);
    }
    for (const key of changedKeys) {
      if (entries.get(key) === UNDELIVERED_SEND_TOMBSTONE) {
        if (forgotten.has(key) && windowId !== null)
          this.tombstoneWriters.set(key, windowId);
        else this.tombstoneWriters.delete(key);
      } else {
        this.tombstoneWriters.delete(key);
      }
    }
  }

  private pruneTombstoneWriters(): void {
    if (this.state.kind !== "ready") return;
    for (const key of this.tombstoneWriters.keys()) {
      if (this.state.entries.get(key) !== UNDELIVERED_SEND_TOMBSTONE)
        this.tombstoneWriters.delete(key);
    }
  }

  /** Write the store under the clear's generation; until it lands, retry. */
  private rewriteCleared(generation: number): void {
    if (this.state.kind !== "ready") return;
    const text = fileText(this.state, generation, this.replayedJournals);
    const outcome = this.writeText(text);
    if (outcome.kind === "committed") {
      this.text = text;
      this.settleRewrite();
      return;
    }
    // Uncertain too: the cleared bytes could come back with the folder.
    if (outcome.kind === "uncertain") this.text = text;
    if (this.rewriteAttempt === 0)
      this.options.logger.warn(
        "[desktop-state] could not rewrite undelivered sends after a clear; the older file reads as cleared",
        { error: loggableError(outcome.error) },
      );
    else if (this.rewriteAttempt % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
      this.options.logger.warn(
        "[desktop-state] undelivered sends still not rewritten after a clear",
        {
          retries: this.rewriteAttempt,
          error: loggableError(outcome.error),
        },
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
    if (this.rewriteAttempt > 0)
      this.options.logger.info(
        "[desktop-state] undelivered sends rewritten after a clear",
        null,
      );
    this.rewriteAttempt = 0;
  }

  private writeText(text: string): WriteOutcome {
    return this.writeTextAt(this.path, text);
  }

  private writeTextAt(path: string, text: string): WriteOutcome {
    const { fs } = this.options;
    const tmpPath = path === this.path ? this.tmpPath : `${path}.tmp`;
    try {
      const created = fs.mkdir(this.options.directory);
      if (created !== undefined) fs.syncDirectory(dirname(created));
      fs.writeFile(tmpPath, text);
      fs.rename(tmpPath, path);
    } catch (error) {
      this.unlinkQuietly(tmpPath);
      return { kind: "failed", error };
    }
    try {
      fs.syncDirectory(this.options.directory);
    } catch (error) {
      return { kind: "uncertain", error };
    }
    this.unprovenUnlinks.clear();
    return { kind: "committed" };
  }

  private unlinkAt(path: string): WriteOutcome {
    try {
      this.options.fs.unlink(path);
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

  private readRecoverableLive(cutoff: number): ReadableSendsFile | null {
    const read = this.readLive();
    if (read.kind === "error") {
      this.hold("could not read the file", true, read.error);
      return null;
    }
    const parsed = parseFile(read.text, cutoff);
    switch (parsed.kind) {
      case "ok":
        return { text: read.text, parsed };
      case "newer":
        this.hold("a newer build wrote this file", false, null);
        return null;
      case "unreadable":
        return this.setAside(parsed.reason)
          ? { text: null, parsed: EMPTY_SENDS_FILE }
          : null;
    }
  }

  /**
   * A proven quarantine closes legacy import even if a replacement live file
   * carries an older decision.
   */
  private quarantinedImportReceipt(
    imported: boolean,
    files: readonly string[],
  ): boolean | null {
    if (imported || !files.some(isQuarantinedFile)) return false;
    try {
      this.options.fs.syncDirectory(this.options.directory);
      return true;
    } catch (error) {
      this.hold(
        "could not prove the unreadable file was set aside",
        true,
        error,
      );
      return null;
    }
  }

  /** Move an unreadable file aside so its bytes are kept. Answers whether it moved. */
  private setAside(reason: string): boolean {
    const to = join(
      this.options.directory,
      `${QUARANTINED_FILE_PREFIX}${this.options.clock.now()}.json`,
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
    this.state =
      this.state.kind === "journaling"
        ? { ...this.state, retry }
        : { kind: "held", reason, retry };
    if (this.retry !== null) return;
    if (this.retryAttempt === 0)
      this.options.logger.warn("[desktop-state] undelivered sends are held", {
        reason,
        error: loggableError(error),
      });
    else if (this.retryAttempt % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
      this.options.logger.warn(
        "[desktop-state] undelivered sends are still held",
        {
          reason,
          retries: this.retryAttempt,
          error: loggableError(error),
        },
      );
    if (!retry) return;
    const delay = Math.min(
      RETRY_MAX_MS,
      RETRY_BASE_MS * 2 ** Math.min(this.retryAttempt, 5),
    );
    this.retryAttempt += 1;
    this.retry = this.options.clock.schedule(delay, () => {
      this.retry = null;
      if (this.state.kind === "held" || this.state.kind === "journaling")
        this.load();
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
          { error: loggableError(error) },
        );
      }
    }
  }
}

function touchesInitialHandoff(request: UndeliveredSendsRequest): boolean {
  const name = UNDELIVERED_SEND_STORE_NAMES[0];
  if (request.kind === "list") return request.name === name;
  if (request.kind === "get")
    return undeliveredSendStoreOf(request.key) === name;
  return request.writes.some((write) =>
    "key" in write
      ? undeliveredSendStoreOf(write.key) === name
      : write.name === name,
  );
}

function isQuarantinedFile(name: string): boolean {
  return name.startsWith(QUARANTINED_FILE_PREFIX) && name.endsWith(".json");
}

interface QuarantinedSends {
  readonly entries: Map<string, string>;
  readonly text: string;
}

function isSendRecoveryFile(name: string): boolean {
  return (
    isQuarantinedFile(name) ||
    (name.startsWith(HELD_RECOVERY_PREFIX) && name.endsWith(".json"))
  );
}

/** Retain complete records without replaying a damaged journal's commands. */
function recoverQuarantinedSends(text: string): Map<string, string> {
  const parsed = parseFile(text, 0);
  const rows =
    parsed.kind === "ok"
      ? parsed.entries
      : Object.entries({
          ...recoverJsonProperties(text, ["body", "writes"]),
          ...recoverJsonProperties(text, ["body", "entries"]),
        });
  const entries = new Map<string, string>();
  for (const [key, value] of rows) {
    if (
      undeliveredSendStoreOf(key) !== null &&
      typeof value === "string" &&
      isRecoverableSendValue(value)
    )
      entries.set(key, value);
  }
  return entries;
}

function isRecoverableSendValue(value: string): boolean {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed === null || isRecord(parsed);
  } catch {
    return false;
  }
}

interface ValidSendsFile {
  readonly kind: "ok";
  readonly entries: ReadonlyMap<string, string>;
  readonly imported: boolean;
  readonly wipedBeforeImport: ReadonlySet<UndeliveredSendStoreName>;
  /** Written before the clear cutoff: its entries are not served. */
  readonly cleared: boolean;
  readonly replayed: readonly string[];
}

interface ReadableSendsFile {
  readonly text: string | null;
  readonly parsed: ValidSendsFile;
}

const EMPTY_SENDS_FILE: ValidSendsFile = {
  kind: "ok",
  entries: new Map(),
  imported: false,
  wipedBeforeImport: new Set(),
  cleared: false,
  replayed: [],
};

type ParsedFile =
  | ValidSendsFile
  | { readonly kind: "newer" }
  | { readonly kind: "unreadable"; readonly reason: string };

/** A missing file is an empty, unimported store; one below the clear cutoff is cleared. */
function parseFile(text: string | null, cutoff: number): ParsedFile {
  if (text === null) return EMPTY_SENDS_FILE;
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
  const wipedBeforeImport = storeNames(parsed.wipedBeforeImport);
  const replayed = Array.isArray(parsed.replayedJournals)
    ? parsed.replayedJournals.filter(
        (name): name is string => typeof name === "string",
      )
    : [];
  const generation =
    typeof parsed.generation === "number" &&
    Number.isSafeInteger(parsed.generation) &&
    parsed.generation > 0
      ? parsed.generation
      : 0;
  if (generation < cutoff) {
    return {
      kind: "ok",
      entries: new Map(),
      imported,
      wipedBeforeImport,
      cleared: true,
      replayed,
    };
  }
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(body.entries)) {
    if (typeof value !== "string" || undeliveredSendStoreOf(key) === null) {
      return { kind: "unreadable", reason: "bad entry" };
    }
    entries.set(key, value);
  }
  return {
    kind: "ok",
    entries,
    imported,
    wipedBeforeImport,
    cleared: false,
    replayed,
  };
}

function fileText(
  state: ReadyState,
  generation: number,
  replayedJournals: readonly string[],
): string {
  return `${JSON.stringify({
    formatVersion: FORMAT_VERSION,
    generation,
    imported: state.imported,
    ...(state.wipedBeforeImport.size === 0
      ? {}
      : { wipedBeforeImport: [...state.wipedBeforeImport] }),
    ...(replayedJournals.length === 0 ? {} : { replayedJournals }),
    body: { entries: Object.fromEntries(state.entries) },
  })}\n`;
}

/**
 * A journal is a record envelope under generation zero, so the service's
 * clear reads it as written before any clear.
 */
function journalText(journal: HeldJournal): string {
  return `${JSON.stringify({
    formatVersion: FORMAT_VERSION,
    generation: 0,
    body: {
      seq: journal.seq,
      writes: Object.fromEntries(journal.writes),
      caps: Object.fromEntries(journal.caps),
      ...(journal.wiped.size === 0 ? {} : { wiped: [...journal.wiped] }),
    },
  })}\n`;
}

function parseJournal(name: string, text: string): HeldJournal | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isRecord(parsed) ||
    parsed.formatVersion !== FORMAT_VERSION ||
    !isRecord(parsed.body) ||
    !isRecord(parsed.body.writes)
  )
    return null;
  const writes = new Map<string, string | null>();
  for (const [key, value] of Object.entries(parsed.body.writes)) {
    if (undeliveredSendStoreOf(key) === null) return null;
    if (value !== null && typeof value !== "string") return null;
    writes.set(key, value);
  }
  const caps = new Map<UndeliveredSendStoreName, number>();
  const rawCaps = parsed.body.caps;
  if (!isRecord(rawCaps)) return null;
  for (const [key, keep] of Object.entries(rawCaps)) {
    const name = undeliveredSendStoreOf(key);
    if (name !== key || typeof keep !== "number" || !Number.isSafeInteger(keep))
      return null;
    caps.set(name, keep);
  }
  const seq = parsed.body.seq;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1)
    return null;
  return { name, seq, writes, caps, wiped: storeNames(parsed.body.wiped) };
}

function unavailable(reason: string): UndeliveredSendsAnswer {
  return {
    response: { kind: "unavailable", reason },
    changedKeys: [],
    evictedKeys: [],
  };
}

function undecided(reason: string): UndeliveredSendsAnswer {
  return {
    response: { kind: "undecided", reason },
    changedKeys: [],
    evictedKeys: [],
  };
}

function withBackup(name: string): readonly string[] {
  return [name, `${name}.prev`];
}

/** Nothing written yet: there is no file to put back. */
function isEmptyJournal(journal: HeldJournal): boolean {
  return (
    journal.writes.size === 0 &&
    journal.caps.size === 0 &&
    journal.wiped.size === 0
  );
}

/** The store names a list holds; anything else in it is dropped. */
function storeNames(value: unknown): ReadonlySet<UndeliveredSendStoreName> {
  const names = new Set<UndeliveredSendStoreName>();
  if (!Array.isArray(value)) return names;
  for (const item of value) {
    const name = typeof item === "string" ? undeliveredSendStoreOf(item) : null;
    if (name !== null && name === item) names.add(name);
  }
  return names;
}

/** `wiped` with every store `writes` removes whole; `wiped` itself when none is new. */
function withWiped(
  wiped: ReadonlySet<UndeliveredSendStoreName>,
  writes: readonly UndeliveredSendWrite[],
): ReadonlySet<UndeliveredSendStoreName> {
  const added = writes.flatMap((write) =>
    write.kind === "remove-store" && !wiped.has(write.name) ? [write.name] : [],
  );
  return added.length === 0 ? wiped : new Set([...wiped, ...added]);
}

function cancelTimer(timer: DesktopStateTimer | null): void {
  timer?.cancel();
}

function errorCode(error: unknown): string | null {
  return isRecord(error) && typeof error.code === "string" ? error.code : null;
}
