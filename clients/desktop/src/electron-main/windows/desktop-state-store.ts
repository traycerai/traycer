import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { savedJsonEquals } from "../app/json-file-store";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { isRecord } from "../browser-view/guards";
import {
  applyLandingDraftLineageEdits,
  landingDraftLineageSchema,
  settleSavedLandingUndoOffers,
  type LandingDraftLineageEdit,
  type LandingDraftLineage,
} from "@traycer-clients/shared/landing-draft-lineage";
import { mkdir, readFile, readdir, rename, unlink } from "node:fs/promises";
import { recoverJsonProperties } from "../desktop-state/recover-json-properties";
import {
  newPendingIndexWriteId,
  PENDING_INDEX_WRITE_ID,
  type PendingIndexWriteLedger,
} from "../desktop-state/pending-index-write";
import { basename, dirname, join } from "node:path";
import { traycerDataRoot } from "@traycer/protocol/config/data-root";
import { config } from "../../config";
import type {
  JsonValue,
  OwnershipEntry,
  PerWindowSnapshot,
} from "../../ipc-contracts/window-types";
import {
  parseJsonRecord,
  parseJsonValue,
  parseLandingDrafts,
} from "../../ipc-contracts/window-state-parsers";
import { syncDirectory, writeFileDurably } from "../app/durable-file-write";
import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import { environmentSubdir } from "../host/host-paths";
import { buildDraftInitialRoute } from "../ipc/ipc-parsers";

const ORGANIZATION_LAYOUT_FIELDS = ["groups", "customizations"] as const;

function layoutRows(value: JsonValue | undefined): [string, JsonValue][] {
  return isRecord(value) ? Object.entries<JsonValue>(value) : [];
}

function organizationOwner(row: unknown): string | null {
  return isRecord(row) && typeof row.organizationOwnerId === "string"
    ? row.organizationOwnerId
    : null;
}

const DESKTOP_STATE_VERSION = 2;
/** A failed write is tried again after these delays; the last one repeats. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000, 30_000];
/** Changes within one batch share one write: at most ten writes a second. */
const WRITE_BATCH_MS = 100;

/**
 * The state file exists but cannot be read, so nothing is written over it.
 * The change is kept and written once a reread succeeds.
 */
export class DesktopStateFileUnreadableError extends Error {
  constructor(cause: unknown) {
    super("The state file could not be read", { cause });
    this.name = "DesktopStateFileUnreadableError";
  }
}

interface DesktopStateStoreLogger {
  info?(message: string, meta: unknown): void;
  warn(message: string, meta: unknown): void;
  error(message: string, meta: unknown): void;
}

interface WindowSnapshotPublication {
  /** A newer publication of the same draft supersedes the old one. */
  readonly draftId: string;
  readonly publish: () => void;
}

export interface DesktopStateStoreOptions {
  readonly filePath: string;
  readonly logger: DesktopStateStoreLogger;
}

export interface RestorableWindowEntry {
  readonly windowId: string;
  readonly snapshot: PerWindowSnapshot;
}

export interface DesktopStateRestoredWindowsReconciliation {
  readonly liveWindowIds: readonly string[];
}

export interface DesktopStateRestoredWindowsReconciliationResult {
  readonly changed: boolean;
  readonly restoredWindowIds: readonly string[];
  readonly restoredEpicIds: readonly string[];
  readonly prunedOwnershipCount: number;
  readonly removedDuplicateTabCount: number;
}

export interface LandingRecoveryReceiptCandidate {
  readonly token: string;
  readonly windowId: string;
  readonly draftId: string;
  readonly fingerprint: string;
  readonly upgrade?: true;
}

/** A window's tabs, kept for one person while another is signed in. */
export interface ParkedWindowTabs {
  readonly epicTabs: PerWindowSnapshot["epicTabs"];
  readonly activeTabId: string | null;
  readonly canvasByTabId: PerWindowSnapshot["canvasByTabId"];
  readonly tabStripLayout: JsonValue | null;
  readonly activeRoute: string | null;
}

interface DesktopStatePayload {
  readonly version: number;
  readonly windows: Readonly<Record<string, PerWindowSnapshot>>;
  readonly ownership: readonly OwnershipEntry[];
  /**
   * The account hash whose tabs `windows` hold; `null` while nobody is
   * signed in. A file from before tabs had an owner has none, and the first
   * person to sign in keeps what it holds.
   */
  readonly windowsAccount?: string | null;
  /** Every other person's tabs, by account hash and then window. */
  readonly parkedWindows?: Readonly<
    Record<string, Readonly<Record<string, ParkedWindowTabs>>>
  >;
  readonly legacyLandingAccount?: string;
  readonly landingDraftLineage?: LandingDraftLineage;
  /**
   * The import ledger's clear generation the landing drafts were written
   * under; a file from before it has none and reads as generation 0.
   */
  readonly landingClearGeneration?: number;
  /** Draft IDs written while the index could not supply a generation. */
  readonly pendingLandingWrites?: Readonly<Record<string, string>>;
  /** Main-issued transfer claims saved in the same write as their drafts. */
  readonly landingRecoveryWrites?: readonly string[];
  /**
   * The ledger generation of the legacy prompt stash's import this file
   * took, written in the same write as its rows: a replay of the stash's
   * stage then puts nothing back.
   */
  readonly legacyStash?: number;
}

/** What the window file needs from the import ledger's clear state. */
export interface LandingClearFence extends PendingIndexWriteLedger {
  /** `null` while the ledger cannot be read. */
  clearFence(): {
    readonly generation: number;
    readonly cutoff: number;
  } | null;
  onChange(listener: (change: { readonly kind: string }) => void): () => void;
}

type LandingRows = Pick<
  PerWindowSnapshot,
  "landingDrafts" | "activeLandingDraftId"
>;

/** The file's landing drafts while the ledger cannot say whether a clear removed them. */
interface HeldLandingRows {
  readonly generation: number;
  readonly pending: Readonly<Record<string, string>>;
  readonly startupIndexUnread: boolean;
  readonly windows: ReadonlyMap<string, LandingRows>;
}

/**
 * What this launch changed while the file could not be read: written over
 * the file's own windows once a read succeeds, never in place of them.
 */
interface UnreadChanges {
  readonly windows: Map<string, PerWindowSnapshot | null>;
  ownership: boolean;
  readonly landingLineageEdits: LandingDraftLineageEdit[];
}

type FileRead =
  | {
      readonly kind: "payload";
      readonly payload: DesktopStatePayload;
      readonly text: string;
      readonly settledUndo: boolean;
    }
  | { readonly kind: "missing" }
  | { readonly kind: "unparsable" }
  | { readonly kind: "error"; readonly error: unknown };

export function resolveDesktopStateFilePath(): string {
  // Environment-scoped: each environment keeps its own set of open windows/tabs
  // so a staging/dev window never auto-restores a tab opened in another
  // environment's session. Such a foreign-environment epic tab would have the
  // host connect collab for an epic whose credential context this environment
  // can't establish, and tearing it down crashes the connecting socket. The
  // epic data under ~/.traycer/epics stays shared - only the window/tab state
  // is per-environment. production → ~/.traycer/desktop-windows.json;
  // dev/staging nest under their name.
  const base = environmentSubdir(traycerDataRoot(), config.environment);
  return join(base, "desktop-windows.json");
}

/**
 * The windows and tabs to restore, in one file. Each change is acknowledged
 * once a write that holds it is on disk (temp file fsynced, renamed, folder
 * fsynced). Changes that arrive while a write is running share the next one;
 * a failed write rejects the changes it carried and is retried until one
 * lands. A file that cannot be read is never written over with an empty
 * payload: its windows wait on disk until a later read merges them.
 */
export class DesktopStateStore {
  private readonly filePath: string;
  private readonly retiredOrganizations = new Set<string>();
  private accountEvidenceReady = (): boolean => true;
  private organizationLayoutRevision = 0;
  private organizationLayoutProjected = false;
  private readonly logger: DesktopStateStoreLogger;
  private payload: DesktopStatePayload = {
    version: DESKTOP_STATE_VERSION,
    windows: {},
    ownership: [],
  };
  /** Set while the file on disk holds windows this process could not read. */
  private unread: UnreadChanges | null = null;
  private durableText: string | null = null;
  private renamedText: string | null = null;
  private durableLandingDraftLineage: LandingDraftLineage = {};
  /** The stash import's receipt as the file on disk holds it. */
  private durableLegacyStash: number | null = null;
  private readonly landingLineageListeners = new Set<() => void>();
  private clearFence: LandingClearFence | null = null;
  private heldLanding: HeldLandingRows | null = null;
  private readonly indexWriteId = newPendingIndexWriteId();
  private readonly savedIndexWriteIds = new Set<string>();
  private readonly landingRestoreListeners = new Set<
    (restored: ReadonlyMap<string, readonly string[]>) => void
  >();
  /** Whether the windows served are the file's; see `loadedAuthoritatively`. */
  private authoritative = false;
  /** Applied to the windows a file read late brings back, before any write. */
  private recoveredWindowFilter:
    | ((windowId: string, snapshot: PerWindowSnapshot) => PerWindowSnapshot)
    | null = null;
  private readonly recoveredListeners = new Set<() => void>();
  private durableRecoveryWrites: ReadonlySet<string> = new Set();
  private durableWindows: DesktopStatePayload["windows"] = {};
  private readonly offeredRecoveryUpgrades = new Set<string>();
  private readonly acknowledgedRecoveryUpgrades = new Set<string>();
  private readonly recoveryReceiptCandidates = new Map<
    string,
    LandingRecoveryReceiptCandidate
  >();
  private landingRecoveryClaims: (() => ReadonlySet<string> | null) | null =
    null;
  private landingRecoveryWritten: (() => void) | null = null;
  /** A late read made the file authoritative; its write is not yet on disk. */
  private recoveryUnwritten = false;
  private dirty = false;
  private changes = 0;
  private queued: Array<PromiseWithResolvers<void>> = [];
  private readonly owedPublications = new Map<
    string,
    WindowSnapshotPublication
  >();
  private inFlight: Promise<void> | null = null;
  private batchTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private retryAttempt = 0;
  /**
   * The last reread of an unreadable file failed. Its retry chain owns every
   * attempt: a change made meanwhile is kept and refused at once, so a burst
   * of changes rereads the file once per retry, not once per change.
   */
  private unreadable: DesktopStateFileUnreadableError | null = null;
  private tmpCounter = 0;

  constructor(options: DesktopStateStoreOptions) {
    this.filePath = options.filePath;
    this.logger = options.logger;
  }

  async load(): Promise<void> {
    const read = await this.readFileState();
    switch (read.kind) {
      case "payload":
        this.payload = read.payload;
        this.durableWindows = read.payload.windows;
        this.durableText = read.text;
        this.durableRecoveryWrites = new Set(
          read.payload.landingRecoveryWrites,
        );
        this.durableLandingDraftLineage = this.getLandingDraftLineage();
        this.durableLegacyStash = read.payload.legacyStash ?? null;
        this.authoritative = true;
        if (read.settledUndo) void this.scheduleWrite().catch(() => undefined);
        break;
      case "missing":
        this.authoritative = true;
        break;
      case "unparsable": {
        const failed = await this.setAside();
        if (failed !== null) {
          this.logger.error(
            "[desktop-state] could not set the unreadable state file aside",
            { err: loggableError(failed.error) },
          );
          this.unread = emptyUnreadChanges();
        }
        break;
      }
      case "error":
        this.logger.error(
          "[desktop-state] could not read the state file; keeping it until it can be read",
          { err: loggableError(read.error) },
        );
        this.unread = emptyUnreadChanges();
        break;
    }
  }

  /**
   * Judge the landing drafts by the import ledger's clear state from now on.
   * A clear is acknowledged once the ledger holds it, before this file is
   * written, so the file's drafts are trusted only when they were written
   * under the ledger's last clear or later: older ones are not served, and
   * while the ledger cannot be read they are held, neither served nor lost.
   * Bound before any window reads the store.
   */
  bindClearFence(fence: LandingClearFence): () => void {
    this.clearFence = fence;
    const stopClearNames = fence.removeOnClear?.(() => [this.indexWriteId]);
    const stop = fence.onChange((change) => {
      if (change.kind === "cleared") this.dropLandingRows();
      else if (this.heldLanding !== null) this.judgeHeldLanding();
    });
    if (this.unread === null) {
      const windows = this.admitLandingRows(
        this.payload.windows,
        this.payload.landingClearGeneration ?? 0,
        this.payload.pendingLandingWrites ?? {},
      );
      if (
        windows !== this.payload.windows ||
        this.payload.pendingLandingWrites !== undefined
      ) {
        this.payload = { ...this.payload, windows };
        if (this.heldLanding === null)
          void this.scheduleWrite().catch(() => undefined);
      }
    }
    return () => {
      stop();
      stopClearNames?.();
    };
  }

  heldLandingRoute(windowId: string): string | undefined {
    const held = this.heldLanding?.windows.get(windowId);
    const route = this.payload.windows[windowId]?.activeRoute;
    return held?.landingDrafts.find(
      ({ id, closed }) =>
        closed !== true &&
        (held.activeLandingDraftId === null ||
          held.activeLandingDraftId === id) &&
        buildDraftInitialRoute(id) === route,
    )?.id;
  }

  /** Hear the held landing drafts the ledger let back, by window. */
  onLandingRowsRestored(
    listener: (restored: ReadonlyMap<string, readonly string[]>) => void,
  ): () => void {
    this.landingRestoreListeners.add(listener);
    return () => {
      this.landingRestoreListeners.delete(listener);
    };
  }

  /**
   * Pass every window a file read late brings back through `filter` before
   * it is written or served. Bound before any window reads the store.
   */
  filterRecoveredWindows(
    filter: (
      windowId: string,
      snapshot: PerWindowSnapshot,
    ) => PerWindowSnapshot,
  ): void {
    this.recoveredWindowFilter = filter;
  }

  /** Hear when a file that could not be read at launch is read and written. */
  onRecovered(listener: () => void): () => void {
    this.recoveredListeners.add(listener);
    return () => {
      this.recoveredListeners.delete(listener);
    };
  }

  /**
   * Whether the window snapshots this store serves are the file's: `false`
   * before `load` finishes, while a file that could not be read waits for a
   * reread, and for the rest of a launch that set an unparsable file aside
   * and serves no windows in its place.
   */
  loadedAuthoritatively(): boolean {
    return this.authoritative;
  }

  setAccountRetirementEvidence(ready: () => boolean): void {
    this.accountEvidenceReady = ready;
  }

  accountRetirementEvidenceChanged(): boolean {
    if (!this.organizationLayoutProjected) return false;
    this.organizationLayoutRevision += 1;
    return true;
  }

  projectOrganizationLayout(snapshot: PerWindowSnapshot): PerWindowSnapshot {
    this.organizationLayoutProjected = true;
    const projected = this.accountEvidenceReady()
      ? this.withoutRetiredOrganizations(snapshot)
      : this.filterOrganizationOwners(snapshot, () => true);
    return this.organizationLayoutRevision === 0
      ? projected
      : {
          ...projected,
          organizationLayoutRevision: this.organizationLayoutRevision,
        };
  }

  admitOrganizationLayout(
    proposed: JsonValue | null,
    current: PerWindowSnapshot,
    revision: number,
  ): JsonValue | null | undefined {
    if (
      this.accountEvidenceReady() &&
      revision === this.organizationLayoutRevision
    )
      return proposed;
    // A queued layout can still update tabs, but cannot replace the account
    // fields the document had not reconciled when it authored the layout.
    if (!isRecord(proposed)) return current.tabStripLayout;
    const saved = current.tabStripLayout;
    const next = { ...proposed };
    for (const field of ORGANIZATION_LAYOUT_FIELDS) {
      const offered = proposed[field];
      const prior = isRecord(saved) ? saved[field] : undefined;
      const priorOrganizations = layoutRows(prior).filter(
        ([, row]) => organizationOwner(row) !== null,
      );
      if (!isRecord(offered) && priorOrganizations.length === 0) continue;
      next[field] = Object.fromEntries([
        ...layoutRows(offered).filter(
          ([, row]) => organizationOwner(row) === null,
        ),
        ...priorOrganizations,
      ]);
    }
    return next;
  }

  async retireAccount(hash: string): Promise<void> {
    if (!this.retiredOrganizations.has(hash))
      this.organizationLayoutRevision += 1;
    this.retiredOrganizations.add(hash);
    let changed = this.dropParkedWindows((account) => account === hash);
    const windows = Object.fromEntries(
      Object.entries(this.payload.windows).map(([id, snapshot]) => {
        const next = this.withoutRetiredOrganizations(snapshot);
        if (next !== snapshot) {
          this.unread?.windows.set(id, next);
          changed = true;
        }
        return [id, next];
      }),
    );
    if (changed) this.payload = { ...this.payload, windows };
    if (changed || this.unread !== null) {
      // A late read is filtered before its snapshot is written or served.
      this.dirty = true;
      this.changes += 1;
    }
    const directory = dirname(this.filePath);
    let names: readonly string[];
    try {
      names = await readdir(directory);
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
      names = [];
    }
    // The live file is the authority. Only remove temps observed before its
    // durable flush, so a concurrent newer write keeps its own temporary.
    await this.flush();
    await this.retireWindowCopies(directory, names);
  }

  private isWindowArchive(name: string): boolean {
    return (
      name.startsWith(`${basename(this.filePath, ".json")}.unreadable-`) &&
      name.endsWith(".json")
    );
  }

  private async retireWindowCopies(
    directory: string,
    names: readonly string[],
  ): Promise<void> {
    const liveTempPrefix = `${basename(this.filePath)}.`;
    const archivePrefix = `${basename(this.filePath, ".json")}.unreadable-`;
    for (const name of names) {
      if (
        !name.endsWith(".tmp") ||
        (!name.startsWith(liveTempPrefix) && !name.startsWith(archivePrefix))
      )
        continue;
      try {
        await unlink(join(directory, name));
      } catch (error) {
        if (!isRecord(error) || error.code !== "ENOENT") throw error;
      }
    }
    let current: readonly string[];
    try {
      current = await readdir(directory);
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return;
      throw error;
    }
    // The flush can discover a new quarantine while rereading the live file.
    for (const name of current) {
      if (!this.isWindowArchive(name)) continue;
      const path = join(directory, name);
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch (error) {
        if (isRecord(error) && error.code === "ENOENT") continue;
        throw error;
      }
      const payload = recoverWindowArchive(raw);
      const windows = Object.fromEntries(
        Object.entries(payload.windows).map(([id, snapshot]) => [
          id,
          this.withoutRetiredOrganizations(snapshot),
        ]),
      );
      const text = JSON.stringify({ ...payload, windows }, null, 2);
      if (!savedJsonEquals(raw, text)) await this.writeWindowFile(path, text);
    }
    await syncDirectory(directory);
  }

  resumeAccount(hash: string): void {
    this.retiredOrganizations.delete(hash);
  }

  withoutRetiredOrganizations(snapshot: PerWindowSnapshot): PerWindowSnapshot {
    if (this.retiredOrganizations.size === 0) return snapshot;
    return this.filterOrganizationOwners(snapshot, (owner) =>
      this.retiredOrganizations.has(credentialAccountHash(owner)),
    );
  }

  private filterOrganizationOwners(
    snapshot: PerWindowSnapshot,
    remove: (owner: string) => boolean,
  ): PerWindowSnapshot {
    const layout = snapshot.tabStripLayout;
    if (!isRecord(layout)) return snapshot;
    let next = layout;
    for (const field of ORGANIZATION_LAYOUT_FIELDS) {
      const rows = layoutRows(layout[field]);
      const kept = rows.filter(([, row]) => {
        const owner = organizationOwner(row);
        return owner === null || !remove(owner);
      });
      if (rows.length !== kept.length)
        next = { ...next, [field]: Object.fromEntries(kept) };
    }
    return next === layout
      ? snapshot
      : {
          ...snapshot,
          tabStripLayout: next,
        };
  }

  getWindowSnapshots(): Readonly<Record<string, PerWindowSnapshot>> {
    return this.payload.windows;
  }

  durableWindowSnapshots(): Readonly<Record<string, PerWindowSnapshot>> | null {
    return this.loadedAuthoritatively() &&
      !this.indexUnread() &&
      !this.dirty &&
      this.inFlight === null
      ? this.payload.windows
      : null;
  }

  bindLandingRecoveryWrites(
    claims: () => ReadonlySet<string> | null,
    onWritten: () => void,
  ): void {
    this.landingRecoveryClaims = claims;
    this.landingRecoveryWritten = onWritten;
  }

  recordLandingRecoveryWrites(
    candidates: readonly LandingRecoveryReceiptCandidate[],
  ): void {
    for (const candidate of candidates)
      this.recoveryReceiptCandidates.set(candidate.token, candidate);
  }

  /**
   * The current batch can edit or remove the document. Its owner can only
   * acknowledge an upgrade that an earlier window write saved in full.
   */
  acknowledgeLandingRecoveryWrites(
    candidates: readonly LandingRecoveryReceiptCandidate[],
  ): boolean {
    let accepted = true;
    for (const candidate of candidates) {
      if (this.durableRecoveryWrites.has(candidate.token)) continue;
      if (
        this.offeredRecoveryUpgrades.has(candidate.token) ||
        containsLandingRecovery(this.durableWindows, candidate)
      ) {
        this.acknowledgedRecoveryUpgrades.add(candidate.token);
      } else {
        accepted = false;
      }
    }
    return accepted;
  }

  hasDurableLandingRecoveryWrite(token: string): boolean | null {
    if (this.durableRecoveryWrites.has(token)) return true;
    return this.durableWindowSnapshots() === null ? null : false;
  }

  getRestorableWindowEntries(): readonly RestorableWindowEntry[] {
    return Object.entries(this.payload.windows)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([windowId, snapshot]) => ({
        windowId,
        snapshot: this.projectOrganizationLayout(snapshot),
      }));
  }

  getOwnershipEntries(): readonly OwnershipEntry[] {
    return this.payload.ownership;
  }

  reconcileRestoredWindows(
    reconciliation: DesktopStateRestoredWindowsReconciliation,
  ): DesktopStateRestoredWindowsReconciliationResult {
    const liveWindowIds = new Set(reconciliation.liveWindowIds);
    const sortedWindowEntries = Object.entries(this.payload.windows).sort(
      ([left], [right]) => left.localeCompare(right),
    );
    const liveWindowEntries = sortedWindowEntries.filter(([windowId]) =>
      liveWindowIds.has(windowId),
    );
    const repairedWindows = repairDuplicateTabsAcrossWindows(
      Object.fromEntries(liveWindowEntries),
    );
    const nextOwnership = ownershipFromWindowSnapshots(repairedWindows.windows);
    const nextPayload = {
      ...this.payload,
      version: DESKTOP_STATE_VERSION,
      windows: repairedWindows.windows,
      ownership: nextOwnership,
    };
    const prunedOwnershipCount = Math.max(
      this.payload.ownership.length - nextOwnership.length,
      0,
    );
    const changed =
      JSON.stringify(this.payload) !== JSON.stringify(nextPayload);
    if (changed) {
      this.payload = nextPayload;
      void this.scheduleWrite().catch(() => undefined);
    }

    return {
      changed,
      restoredWindowIds: liveWindowEntries.map(([windowId]) => windowId),
      restoredEpicIds: Object.values(repairedWindows.windows).flatMap(
        (snapshot) => snapshot.epicTabs.map((entry) => entry.epicId),
      ),
      prunedOwnershipCount,
      removedDuplicateTabCount: repairedWindows.removedDuplicateTabCount,
    };
  }

  getLandingDraftLineage(): LandingDraftLineage {
    return this.payload.landingDraftLineage ?? {};
  }

  getDurableLandingDraftLineage(): LandingDraftLineage {
    return this.durableLandingDraftLineage;
  }

  onDurableLandingLineage(listener: () => void): () => void {
    this.landingLineageListeners.add(listener);
    return () => {
      this.landingLineageListeners.delete(listener);
    };
  }

  /**
   * The generation of the stash import the file on disk holds; `null`
   * without one. A receipt only carried by a write still owed is not one.
   */
  getDurableLegacyStash(): number | null {
    return this.durableLegacyStash;
  }

  /** Carried by the next write, with the rows the stash import put. */
  recordLegacyStash(generation: number): void {
    this.payload = { ...this.payload, legacyStash: generation };
  }

  /** `undefined` until a person has claimed the tabs of a file from before owners. */
  getWindowsAccount(): string | null | undefined {
    return this.payload.windowsAccount;
  }

  getParkedWindows(
    hash: string,
  ): Readonly<Record<string, ParkedWindowTabs>> | undefined {
    return this.payload.parkedWindows?.[hash];
  }

  /** Every parked window, for the persisted image roots. */
  allParkedWindows(): readonly ParkedWindowTabs[] {
    return Object.values(this.payload.parkedWindows ?? {}).flatMap((windows) =>
      Object.values(windows),
    );
  }

  /**
   * Hands the windows to `account`: `entries` are the windows as that person
   * sees them, `parked` the outgoing person's tabs (keyed by their hash), and
   * `account`'s own parked tabs leave the parked set. One write.
   */
  switchWindowsAccount(
    account: string | null,
    entries: Readonly<Record<string, PerWindowSnapshot>>,
    parked: {
      readonly hash: string;
      readonly windows: Readonly<Record<string, ParkedWindowTabs>>;
    } | null,
  ): Promise<void> {
    const parkedWindows = { ...this.payload.parkedWindows };
    if (account !== null) delete parkedWindows[account];
    if (parked !== null && Object.keys(parked.windows).length > 0)
      parkedWindows[parked.hash] = parked.windows;
    else if (parked !== null) delete parkedWindows[parked.hash];
    this.payload = {
      ...this.payload,
      windowsAccount: account,
      parkedWindows,
    };
    return this.setWindowSnapshots(entries, [], null).catch((err: unknown) => {
      // Main already serves the switched windows; only the file is behind, and
      // the next write carries the switch. Said here, or a launch that serves
      // the earlier person's tabs again has no trace of why.
      this.logger.warn(
        "[desktop-state] could not save the windows' switch to another person",
        { file: basename(this.filePath), err: loggableError(err) },
      );
    });
  }

  /** A Clear of local app state leaves no one's parked tabs behind. */
  clearParkedWindows(): Promise<void> {
    if (!this.dropParkedWindows(() => true)) return Promise.resolve();
    return this.scheduleWrite();
  }

  private dropParkedWindows(drop: (hash: string) => boolean): boolean {
    const parked = this.payload.parkedWindows;
    if (parked === undefined) return false;
    const kept = Object.fromEntries(
      Object.entries(parked).filter(([hash]) => !drop(hash)),
    );
    if (Object.keys(kept).length === Object.keys(parked).length) return false;
    this.payload = { ...this.payload, parkedWindows: kept };
    return true;
  }

  getLegacyLandingAccount(): string | null {
    return this.payload.legacyLandingAccount ?? null;
  }

  claimLegacyLandingAccount(hash: string): Promise<void> {
    if (this.payload.legacyLandingAccount === undefined)
      this.payload = { ...this.payload, legacyLandingAccount: hash };
    return this.scheduleWrite();
  }

  setWindowSnapshot(
    windowId: string,
    snapshot: PerWindowSnapshot,
  ): Promise<void> {
    snapshot = this.withoutRetiredOrganizations(snapshot);
    this.payload = {
      ...this.payload,
      windows: { ...this.payload.windows, [windowId]: snapshot },
    };
    this.unread?.windows.set(windowId, snapshot);
    return this.answerWrite([snapshot], null);
  }

  setWindowSnapshots(
    entries: Readonly<Record<string, PerWindowSnapshot>>,
    lineageEdits: readonly LandingDraftLineageEdit[],
    publication: WindowSnapshotPublication | null,
  ): Promise<void> {
    entries = Object.fromEntries(
      Object.entries(entries).map(([id, snapshot]) => [
        id,
        this.withoutRetiredOrganizations(snapshot),
      ]),
    );
    const lineage = this.getLandingDraftLineage();
    const nextLineage = applyLandingDraftLineageEdits(lineage, lineageEdits);
    this.payload = {
      ...this.payload,
      windows: { ...this.payload.windows, ...entries },
      ...(nextLineage === lineage ? {} : { landingDraftLineage: nextLineage }),
    };
    if (this.unread !== null) {
      for (const [windowId, snapshot] of Object.entries(entries))
        this.unread.windows.set(windowId, snapshot);
      this.unread.landingLineageEdits.push(...lineageEdits);
    }
    return this.answerWrite(Object.values(entries), publication);
  }

  /**
   * Startup writes carry a pending marker until the index can judge them.
   * An unproven Clear still prevents a durable acknowledgement.
   */
  private answerWrite(
    written: readonly PerWindowSnapshot[],
    publication: WindowSnapshotPublication | null,
  ): Promise<void> {
    if (publication !== null)
      this.owedPublications.set(publication.draftId, publication);
    const pending = this.scheduleWrite();
    if (this.indexUnread()) {
      if (publication !== null) this.publishSnapshot(publication);
      return pending;
    }
    if (
      this.clearFence === null ||
      this.clearFence.clearFence() !== null ||
      !written.some(hasLandingRows)
    )
      return pending;
    return pending.then(() => {
      throw new Error(
        "landing drafts are not proven saved while the import ledger cannot be read",
      );
    });
  }

  deleteWindowSnapshot(windowId: string): void {
    const windows: Record<string, PerWindowSnapshot> = {
      ...this.payload.windows,
    };
    delete windows[windowId];
    this.payload = { ...this.payload, windows };
    this.unread?.windows.set(windowId, null);
    if (this.heldLanding?.windows.has(windowId) === true) {
      const held = new Map(this.heldLanding.windows);
      held.delete(windowId);
      this.heldLanding = { ...this.heldLanding, windows: held };
    }
    void this.scheduleWrite().catch(() => undefined);
  }

  setOwnershipEntries(entries: readonly OwnershipEntry[]): void {
    this.payload = { ...this.payload, ownership: entries };
    if (this.unread !== null) this.unread.ownership = true;
    void this.scheduleWrite().catch(() => undefined);
  }

  /** Write every change now. Rejects when the last of them is not on disk. */
  async flush(): Promise<void> {
    while (this.inFlight !== null) {
      await this.inFlight;
    }
    if (!this.dirty) return;
    const waiter = Promise.withResolvers<void>();
    this.queued.push(waiter);
    this.startWrite();
    await waiter.promise;
  }

  /** Grows with every change the file is asked to hold, saved or not. */
  changeCount(): number {
    return this.changes;
  }

  /** No change waits to be written and no write is running. */
  isDrained(): boolean {
    return !this.dirty && this.inFlight === null;
  }

  /**
   * Answer once a write that holds every change so far is on disk. While the
   * file cannot be read, the retry chain owns the write: a change is kept for
   * it and answered at once, and starts no read of its own.
   */
  private scheduleWrite(): Promise<void> {
    this.dirty = true;
    this.changes += 1;
    if (this.unreadable !== null) return Promise.reject(this.unreadable);
    const waiter = Promise.withResolvers<void>();
    this.queued.push(waiter);
    this.startBatch();
    return waiter.promise;
  }

  private startBatch(): void {
    if (this.inFlight !== null || this.batchTimer !== null) return;
    this.batchTimer = setTimeout(() => {
      this.batchTimer = null;
      this.startWrite();
    }, WRITE_BATCH_MS);
  }

  private indexUnread(): boolean {
    return this.clearFence?.unreadIndexRevision?.() != null;
  }

  private startWrite(): void {
    if (this.inFlight !== null || !this.dirty) return;
    if (this.batchTimer !== null) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.cancelRetry();
    const waiters = this.queued.splice(0);
    const publications = [...this.owedPublications.values()];
    this.dirty = false;
    this.inFlight = this.persist().then(
      () => {
        if (this.retryAttempt > 0)
          this.logger.info?.("[desktop-state] state file saved again", null);
        this.retryAttempt = 0;
        this.unreadable = null;
        for (const waiter of waiters) waiter.resolve();
        for (const publication of publications)
          this.publishSnapshot(publication);
        if (this.recoveryUnwritten) {
          this.recoveryUnwritten = false;
          for (const listener of [...this.recoveredListeners]) listener();
        }
      },
      (err: unknown) => {
        this.dirty = true;
        this.unreadable =
          err instanceof DesktopStateFileUnreadableError ? err : null;
        if (this.retryAttempt === 0) {
          this.logger.error(
            "[desktop-state] could not save the state file; will retry",
            {
              err: loggableError(err),
            },
          );
        } else if (this.retryAttempt % DESKTOP_STATE_FAULT_LOG_EVERY === 0) {
          this.logger.error("[desktop-state] state file write still held", {
            retries: this.retryAttempt,
            err: loggableError(err),
          });
        }
        this.scheduleRetry();
        for (const waiter of waiters) waiter.reject(err);
      },
    );
    void this.inFlight.finally(() => {
      this.inFlight = null;
      const unreadable = this.unreadable;
      if (unreadable === null) {
        // A change answered while the file was unreadable queued no waiter
        // but is still owed; a failed write leaves it to the retry instead.
        if (this.queued.length > 0 || (this.dirty && this.retryTimer === null))
          this.startBatch();
        return;
      }
      // Changes made during the failed read wait for the retry with the rest.
      for (const waiter of this.queued.splice(0)) waiter.reject(unreadable);
    });
  }

  private publishSnapshot(publication: WindowSnapshotPublication): void {
    if (this.owedPublications.get(publication.draftId) !== publication) return;
    this.owedPublications.delete(publication.draftId);
    try {
      publication.publish();
    } catch (err) {
      this.logger.error("[desktop-state] could not publish draft ownership", {
        err: loggableError(err),
      });
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    const delay =
      RETRY_DELAYS_MS[
        Math.min(this.retryAttempt, RETRY_DELAYS_MS.length - 1)
      ] ?? 1_000;
    this.retryAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.startWrite();
    }, delay);
  }

  private cancelRetry(): void {
    if (this.retryTimer === null) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private async persist(): Promise<void> {
    if (this.unread !== null) await this.mergeUnreadFile(this.unread);
    this.pruneLandingRecoveryWrites();
    const snapshot = this.writtenPayload();
    const matching = [...this.recoveryReceiptCandidates.values()].filter(
      (candidate) => containsLandingRecovery(snapshot.windows, candidate),
    );
    const tokens = [
      ...new Set([
        ...matching.flatMap(({ token, upgrade }) =>
          upgrade === true ? [] : [token],
        ),
        ...this.acknowledgedRecoveryUpgrades,
      ]),
    ].filter((token) => !snapshot.landingRecoveryWrites?.includes(token));
    const written =
      tokens.length === 0
        ? snapshot
        : {
            ...snapshot,
            landingRecoveryWrites: [
              ...(snapshot.landingRecoveryWrites ?? []),
              ...tokens,
            ],
          };
    const pending = new Set(Object.values(written.pendingLandingWrites ?? {}));
    if (
      pending.has(this.indexWriteId) &&
      !this.savedIndexWriteIds.has(this.indexWriteId)
    ) {
      const ledger = this.clearFence;
      if (ledger?.savePendingIndexWrite === undefined)
        throw new Error("cannot mark pending window edits");
      await ledger.savePendingIndexWrite(this.indexWriteId);
      this.savedIndexWriteIds.add(this.indexWriteId);
    }
    await this.writeWindowFile(this.filePath, JSON.stringify(written, null, 2));
    if (this.loadedAuthoritatively() && !this.indexUnread()) {
      this.durableWindows = written.windows;
      for (const { token, upgrade } of matching) {
        if (upgrade === true) this.offeredRecoveryUpgrades.add(token);
        this.recoveryReceiptCandidates.delete(token);
      }
      for (const token of tokens)
        this.acknowledgedRecoveryUpgrades.delete(token);
    }
    if (tokens.length > 0) {
      this.payload = {
        ...this.payload,
        landingRecoveryWrites: [
          ...(this.payload.landingRecoveryWrites ?? []),
          ...tokens,
        ],
      };
    }
    if (this.loadedAuthoritatively() && !this.indexUnread()) {
      this.durableRecoveryWrites = new Set(written.landingRecoveryWrites);
      if (this.durableRecoveryWrites.size > 0) {
        try {
          this.landingRecoveryWritten?.();
        } catch (err) {
          this.logger.error(
            "[desktop-state] could not settle landing recovery",
            {
              err: loggableError(err),
            },
          );
        }
      }
    }
    for (const marker of this.savedIndexWriteIds) {
      if (pending.has(marker)) continue;
      await this.clearFence?.removePendingIndexWrite?.(marker);
      this.savedIndexWriteIds.delete(marker);
    }
    this.durableLegacyStash = written.legacyStash ?? null;
    const lineage = written.landingDraftLineage;
    if (lineage !== undefined && lineage !== this.durableLandingDraftLineage) {
      this.durableLandingDraftLineage = lineage;
      for (const listener of this.landingLineageListeners) listener();
    }
  }

  private pruneLandingRecoveryWrites(): void {
    const { landingRecoveryWrites, ...payload } = this.payload;
    if (
      landingRecoveryWrites === undefined &&
      this.recoveryReceiptCandidates.size === 0 &&
      this.offeredRecoveryUpgrades.size === 0 &&
      this.acknowledgedRecoveryUpgrades.size === 0
    )
      return;
    const claims = this.landingRecoveryClaims?.();
    if (claims === undefined || claims === null) return;
    for (const token of this.recoveryReceiptCandidates.keys())
      if (!claims.has(token)) this.recoveryReceiptCandidates.delete(token);
    for (const tokens of [
      this.offeredRecoveryUpgrades,
      this.acknowledgedRecoveryUpgrades,
    ])
      for (const token of tokens) if (!claims.has(token)) tokens.delete(token);
    if (landingRecoveryWrites === undefined) return;
    const pending = landingRecoveryWrites.filter((token) => claims.has(token));
    this.payload =
      pending.length === 0
        ? payload
        : { ...payload, landingRecoveryWrites: pending };
  }

  private async writeWindowFile(path: string, text: string): Promise<void> {
    const live = path === this.filePath;
    if (live && savedJsonEquals(this.durableText, text)) return;
    const directory = dirname(path);
    if (!live || !savedJsonEquals(this.renamedText, text)) {
      await mkdir(directory, { recursive: true });
      this.tmpCounter += 1;
      const tmp = `${path}.${process.pid}.${this.tmpCounter}.tmp`;
      try {
        await writeFileDurably(tmp, text, 0o600);
        await rename(tmp, path);
      } catch (err) {
        await unlink(tmp).catch(() => undefined);
        throw err;
      }
      if (live) {
        this.durableText = null;
        this.renamedText = text;
      }
    }
    await syncDirectory(directory);
    if (live) {
      this.durableText = this.renamedText;
      this.renamedText = null;
    }
  }

  /**
   * Read the file a launch could not, and put this launch's changes over its
   * windows. A read that fails again fails the write: the file keeps them.
   */
  private async mergeUnreadFile(changes: UnreadChanges): Promise<void> {
    const read = await this.readFileState();
    let disk: DesktopStatePayload;
    let authoritative = true;
    switch (read.kind) {
      case "payload":
        disk = read.payload;
        this.durableText = read.text;
        break;
      case "missing":
        disk = { version: DESKTOP_STATE_VERSION, windows: {}, ownership: [] };
        break;
      case "unparsable": {
        // Bytes that cannot be moved aside are kept, like a file that cannot
        // be read: the same retry chain owns the write.
        const failed = await this.setAside();
        if (failed !== null)
          throw new DesktopStateFileUnreadableError(failed.error);
        disk = { version: DESKTOP_STATE_VERSION, windows: {}, ownership: [] };
        authoritative = false;
        break;
      }
      case "error":
        throw new DesktopStateFileUnreadableError(read.error);
    }
    const unchanged = Object.fromEntries(
      Object.entries(disk.windows).filter(
        ([windowId]) => !changes.windows.has(windowId),
      ),
    );
    const admitted = this.admitLandingRows(
      unchanged,
      disk.landingClearGeneration ?? 0,
      disk.pendingLandingWrites ?? {},
    );
    const filter = this.recoveredWindowFilter;
    const windows: Record<string, PerWindowSnapshot> =
      filter === null
        ? { ...admitted }
        : Object.fromEntries(
            Object.entries(admitted).map(([windowId, snapshot]) => [
              windowId,
              filter(windowId, snapshot),
            ]),
          );
    for (const [windowId, snapshot] of changes.windows) {
      if (snapshot === null) {
        delete windows[windowId];
      } else {
        windows[windowId] = snapshot;
      }
    }
    const ownership = changes.ownership
      ? [
          ...this.payload.ownership,
          ...disk.ownership.filter(
            (entry) =>
              !changes.windows.has(entry.windowId) &&
              !this.payload.ownership.some((own) => own.tabId === entry.tabId),
          ),
        ]
      : disk.ownership;
    this.payload = {
      ...disk,
      version: DESKTOP_STATE_VERSION,
      windows: Object.fromEntries(
        Object.entries(windows).map(([id, snapshot]) => [
          id,
          this.withoutRetiredOrganizations(snapshot),
        ]),
      ),
      ownership,
      landingRecoveryWrites: [
        ...(disk.landingRecoveryWrites ?? []),
        ...(this.payload.landingRecoveryWrites ?? []),
      ],
      landingDraftLineage: applyLandingDraftLineageEdits(
        disk.landingDraftLineage ?? {},
        changes.landingLineageEdits,
      ),
    };
    this.unread = null;
    this.authoritative = authoritative;
    this.recoveryUnwritten = authoritative;
    this.logger.warn(
      "[desktop-state] read the state file again and kept its windows",
      {
        file: basename(this.filePath),
      },
    );
  }

  /**
   * `windows` as they may be served, from a file written under `generation`:
   * without their landing drafts when a clear came after it, and while the
   * ledger cannot say, with those drafts held.
   */
  private admitLandingRows(
    windows: Readonly<Record<string, PerWindowSnapshot>>,
    generation: number,
    pending: Readonly<Record<string, string>>,
  ): Readonly<Record<string, PerWindowSnapshot>> {
    if (this.clearFence === null) return windows;
    for (const id of Object.values(pending)) this.savedIndexWriteIds.add(id);
    const fence = this.clearFence.clearFence();
    if (fence !== null) {
      if (generation >= fence.cutoff && Object.keys(pending).length === 0)
        return windows;
      return Object.fromEntries(
        Object.entries(windows).map(([id, snapshot]) => [
          id,
          this.admittedLandingRows(snapshot, generation, pending, fence.cutoff),
        ]),
      );
    }
    const held = new Map(this.heldLanding?.windows ?? []);
    for (const [windowId, snapshot] of Object.entries(windows)) {
      if (hasLandingRows(snapshot))
        held.set(windowId, {
          landingDrafts: snapshot.landingDrafts,
          activeLandingDraftId: snapshot.activeLandingDraftId,
        });
    }
    this.heldLanding = {
      generation: Math.min(
        generation,
        this.heldLanding?.generation ?? generation,
      ),
      pending: { ...this.heldLanding?.pending, ...pending },
      startupIndexUnread: this.indexUnread(),
      windows: held,
    };
    return withoutLandingRows(windows);
  }

  private admittedLandingRows<T extends LandingRows>(
    snapshot: T,
    generation: number,
    pending: Readonly<Record<string, string>>,
    cutoff: number,
  ): T {
    const landingDrafts = snapshot.landingDrafts.filter(({ id }) => {
      const marker = Object.hasOwn(pending, id) ? pending[id] : undefined;
      return marker === undefined
        ? generation >= cutoff
        : this.clearFence?.indexWriteWasCleared?.(marker) === false;
    });
    const activeLandingDraftId = landingDrafts.some(
      ({ id }) => id === snapshot.activeLandingDraftId,
    )
      ? snapshot.activeLandingDraftId
      : null;
    return landingDrafts.length === snapshot.landingDrafts.length &&
      activeLandingDraftId === snapshot.activeLandingDraftId
      ? snapshot
      : { ...snapshot, landingDrafts, activeLandingDraftId };
  }

  /** The ledger can say now: the held drafts go, or come back. */
  private judgeHeldLanding(): void {
    const held = this.heldLanding;
    const fence = this.clearFence?.clearFence() ?? null;
    if (held === null || fence === null) return;
    const restored = new Map<string, readonly string[]>();
    for (const windowId of held.windows.keys()) {
      if (this.heldLandingRoute(windowId) !== undefined)
        restored.set(windowId, []);
    }
    this.heldLanding = null;
    const windows = { ...this.payload.windows };
    for (const [windowId, heldRows] of held.windows) {
      const current = windows[windowId];
      if (current === undefined) continue;
      const rows = this.admittedLandingRows(
        heldRows,
        held.generation,
        held.pending,
        fence.cutoff,
      );
      const present = new Set(current.landingDrafts.map(({ id }) => id));
      const added = rows.landingDrafts.filter(({ id }) => !present.has(id));
      if (added.length === 0) continue;
      windows[windowId] = {
        ...current,
        revision: (current.revision ?? 0) + 1,
        landingDrafts: [...current.landingDrafts, ...added],
        activeLandingDraftId:
          current.activeLandingDraftId ?? rows.activeLandingDraftId,
      };
      restored.set(
        windowId,
        added.map(({ id }) => id),
      );
    }
    this.payload = { ...this.payload, windows };
    void this.scheduleWrite().catch(() => undefined);
    for (const listener of this.landingRestoreListeners) listener(restored);
  }

  /** A clear the ledger holds removed every landing draft written before it. */
  private dropLandingRows(): void {
    const wasHeld = this.heldLanding !== null;
    this.heldLanding = null;
    const windows = withoutLandingRows(this.payload.windows);
    if (this.unread !== null) {
      for (const [windowId, snapshot] of this.unread.windows) {
        if (snapshot !== null && hasLandingRows(snapshot))
          this.unread.windows.set(windowId, withoutLandingDrafts(snapshot));
      }
    }
    const changed = windows !== this.payload.windows;
    if (changed) this.payload = { ...this.payload, windows };
    if (wasHeld || changed) void this.scheduleWrite().catch(() => undefined);
  }

  /**
   * The payload as written now, in the same step that reads the ledger's
   * generation for it: a write taken before a clear is stamped before it.
   * Held drafts are written back under the generation they were read with.
   */
  private writtenPayload(): DesktopStatePayload {
    const held = this.heldLanding;
    if (held !== null) {
      const windows = { ...this.payload.windows };
      const pending = new Map(Object.entries(held.pending));
      if (held.startupIndexUnread) {
        for (const { landingDrafts } of Object.values(windows)) {
          for (const { id } of landingDrafts)
            pending.set(id, this.indexWriteId);
        }
      }
      for (const [windowId, rows] of held.windows) {
        const current = windows[windowId];
        if (current === undefined) continue;
        const present = new Set(current.landingDrafts.map(({ id }) => id));
        windows[windowId] = {
          ...current,
          landingDrafts: [
            ...current.landingDrafts,
            ...rows.landingDrafts.filter(({ id }) => !present.has(id)),
          ],
          activeLandingDraftId:
            current.activeLandingDraftId ?? rows.activeLandingDraftId,
        };
      }
      const { pendingLandingWrites: _pending, ...payload } = this.payload;
      const pendingLandingWrites = Object.fromEntries(
        Object.values(windows).flatMap(({ landingDrafts }) =>
          landingDrafts.flatMap(({ id }) => {
            const marker = pending.get(id);
            return marker === undefined ? [] : [[id, marker] as const];
          }),
        ),
      );
      return {
        ...payload,
        windows,
        landingClearGeneration: held.generation,
        ...(Object.keys(pendingLandingWrites).length === 0
          ? {}
          : { pendingLandingWrites }),
      };
    }
    const fence = this.clearFence?.clearFence() ?? null;
    if (fence === null) return this.payload;
    const { pendingLandingWrites: _pending, ...payload } = this.payload;
    return { ...payload, landingClearGeneration: fence.generation };
  }

  private async readFileState(): Promise<FileRead> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return { kind: "missing" };
      }
      return { kind: "error", error: err };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { kind: "unparsable" };
    }
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return { kind: "unparsable" };
    }
    const payload = parseDesktopStatePayload(parsed);
    const lineage = payload.landingDraftLineage ?? {};
    const savedRows = new Set(
      Object.values(payload.windows).flatMap((snapshot) =>
        snapshot.landingDrafts.map(({ id }) => id),
      ),
    );
    const settled = settleSavedLandingUndoOffers(lineage, savedRows);
    return settled === lineage
      ? { kind: "payload", payload, text: raw, settledUndo: false }
      : {
          kind: "payload",
          payload: { ...payload, landingDraftLineage: settled },
          text: raw,
          settledUndo: true,
        };
  }

  /**
   * Rename an unparsable file aside, so the empty payload owns the name.
   * Answers why it could not, or `null`.
   */
  private async setAside(): Promise<{ readonly error: unknown } | null> {
    const aside = join(
      dirname(this.filePath),
      `${basename(this.filePath, ".json")}.unreadable-${Date.now()}.json`,
    );
    try {
      await rename(this.filePath, aside);
    } catch (error) {
      return { error };
    }
    this.logger.warn(
      "[desktop-state] state file was unreadable and was set aside",
      {
        aside: basename(aside),
      },
    );
    return null;
  }
}

/** Only the exact document in the serialized window batch can establish an offer. */
function containsLandingRecovery(
  windows: DesktopStatePayload["windows"],
  { windowId, draftId, fingerprint }: LandingRecoveryReceiptCandidate,
): boolean {
  return (
    windows[windowId]?.landingDrafts.some(
      (draft) =>
        draft.id === draftId &&
        landingDraftContentFingerprint(draft.content) === fingerprint,
    ) === true
  );
}

function hasLandingRows(snapshot: PerWindowSnapshot): boolean {
  return (
    snapshot.landingDrafts.length > 0 || snapshot.activeLandingDraftId !== null
  );
}

function withoutLandingDrafts(snapshot: PerWindowSnapshot): PerWindowSnapshot {
  return {
    ...snapshot,
    revision: (snapshot.revision ?? 0) + 1,
    landingDrafts: [],
    activeLandingDraftId: null,
  };
}

/** `windows` itself when none holds a landing draft. */
function withoutLandingRows(
  windows: Readonly<Record<string, PerWindowSnapshot>>,
): Readonly<Record<string, PerWindowSnapshot>> {
  if (!Object.values(windows).some(hasLandingRows)) return windows;
  return Object.fromEntries(
    Object.entries(windows).map(([windowId, snapshot]) => [
      windowId,
      hasLandingRows(snapshot) ? withoutLandingDrafts(snapshot) : snapshot,
    ]),
  );
}

function emptyUnreadChanges(): UnreadChanges {
  return { windows: new Map(), ownership: false, landingLineageEdits: [] };
}

function recoverWindowArchive(raw: string): DesktopStatePayload {
  try {
    return parseDesktopStatePayload(JSON.parse(raw));
  } catch {
    return parseDesktopStatePayload(recoverJsonProperties(raw, []));
  }
}

function parseDesktopStatePayload(value: unknown): DesktopStatePayload {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {
      version: DESKTOP_STATE_VERSION,
      windows: {},
      ownership: [],
    };
  }

  const obj = value as Record<string, unknown>;
  const lineage = landingDraftLineageSchema.safeParse(
    obj.landingDraftLineage,
  ).data;
  return {
    version: DESKTOP_STATE_VERSION,
    windows: parseWindowSnapshots(obj.windows),
    ownership: parseOwnershipEntries(obj.ownership),
    ...(lineage === undefined ? {} : { landingDraftLineage: lineage }),
    ...(typeof obj.landingClearGeneration === "number" &&
    Number.isSafeInteger(obj.landingClearGeneration) &&
    obj.landingClearGeneration >= 0
      ? { landingClearGeneration: obj.landingClearGeneration }
      : {}),
    ...(isRecord(obj.pendingLandingWrites)
      ? {
          pendingLandingWrites: Object.fromEntries(
            Object.entries(obj.pendingLandingWrites).flatMap(([id, marker]) =>
              typeof marker === "string" && PENDING_INDEX_WRITE_ID.test(marker)
                ? [[id, marker] as const]
                : [],
            ),
          ),
        }
      : {}),
    ...(Array.isArray(obj.landingRecoveryWrites)
      ? {
          landingRecoveryWrites: obj.landingRecoveryWrites.filter(
            (token): token is string => typeof token === "string",
          ),
        }
      : {}),
    ...(typeof obj.windowsAccount === "string" || obj.windowsAccount === null
      ? { windowsAccount: obj.windowsAccount }
      : {}),
    ...(isRecord(obj.parkedWindows)
      ? { parkedWindows: parseParkedWindows(obj.parkedWindows) }
      : {}),
    ...(typeof obj.legacyLandingAccount === "string"
      ? { legacyLandingAccount: obj.legacyLandingAccount }
      : {}),
    ...(typeof obj.legacyStash === "number" &&
    Number.isSafeInteger(obj.legacyStash) &&
    obj.legacyStash >= 0
      ? { legacyStash: obj.legacyStash }
      : {}),
  };
}

function parseWindowSnapshots(
  value: unknown,
): Readonly<Record<string, PerWindowSnapshot>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, PerWindowSnapshot> = {};
  for (const [windowId, snapshot] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (windowId.length === 0) {
      continue;
    }
    out[windowId] = parsePerWindowSnapshot(snapshot);
  }
  return out;
}

function parseParkedWindows(
  value: Record<string, unknown>,
): Readonly<Record<string, Readonly<Record<string, ParkedWindowTabs>>>> {
  return Object.fromEntries(
    Object.entries(value).flatMap(([hash, windows]) => {
      if (hash.length === 0) return [];
      const parsed = Object.fromEntries(
        Object.entries(parseWindowSnapshots(windows)).map(
          ([windowId, snapshot]) => [windowId, parkedWindowTabs(snapshot)],
        ),
      );
      return Object.keys(parsed).length === 0 ? [] : [[hash, parsed]];
    }),
  );
}

/** The tab fields of a window, as they are parked. */
export function parkedWindowTabs(
  snapshot: PerWindowSnapshot,
): ParkedWindowTabs {
  return {
    epicTabs: snapshot.epicTabs,
    activeTabId: snapshot.activeTabId,
    canvasByTabId: snapshot.canvasByTabId,
    tabStripLayout: snapshot.tabStripLayout ?? null,
    activeRoute: snapshot.activeRoute ?? null,
  };
}

function parseOwnershipEntries(value: unknown): readonly OwnershipEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    if (entry === null || typeof entry !== "object") {
      return [];
    }
    const obj = entry as Record<string, unknown>;
    if (
      typeof obj.tabId !== "string" ||
      typeof obj.epicId !== "string" ||
      typeof obj.windowId !== "string"
    ) {
      return [];
    }
    return [{ tabId: obj.tabId, epicId: obj.epicId, windowId: obj.windowId }];
  });
}

function parsePerWindowSnapshot(value: unknown): PerWindowSnapshot {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return emptyPerWindowSnapshot();
  }
  const obj = value as Record<string, unknown>;
  const landingDrafts = parseLandingDrafts(obj.landingDrafts);
  const activeLandingDraftId =
    typeof obj.activeLandingDraftId === "string"
      ? obj.activeLandingDraftId
      : null;
  return {
    revision:
      typeof obj.revision === "number" &&
      Number.isSafeInteger(obj.revision) &&
      obj.revision >= 0
        ? obj.revision
        : 0,
    epicTabs: parseEpicTabs(obj.epicTabs),
    activeTabId: typeof obj.activeTabId === "string" ? obj.activeTabId : null,
    canvasByTabId: parseJsonRecord(obj.canvasByTabId),
    landingDrafts,
    activeLandingDraftId,
    tabStripLayout: parseJsonValue(obj.tabStripLayout) ?? null,
    activeRoute: typeof obj.activeRoute === "string" ? obj.activeRoute : null,
  };
}

function emptyPerWindowSnapshot(): PerWindowSnapshot {
  return {
    revision: 0,
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    tabStripLayout: null,
    activeRoute: null,
  };
}

function ownershipFromWindowSnapshots(
  windows: Readonly<Record<string, PerWindowSnapshot>>,
): readonly OwnershipEntry[] {
  const seen = new Set<string>();
  return Object.entries(windows)
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([windowId, snapshot]) =>
      snapshot.epicTabs.flatMap((tab) => {
        if (seen.has(tab.id)) {
          return [];
        }
        seen.add(tab.id);
        return [{ tabId: tab.id, epicId: tab.epicId, windowId }];
      }),
    );
}

function repairDuplicateTabsAcrossWindows(
  windows: Readonly<Record<string, PerWindowSnapshot>>,
): {
  readonly windows: Readonly<Record<string, PerWindowSnapshot>>;
  readonly removedDuplicateTabCount: number;
} {
  const seen = new Set<string>();
  let removedDuplicateTabCount = 0;
  const repaired = Object.fromEntries(
    Object.entries(windows)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([windowId, snapshot]) => {
        const epicTabs = snapshot.epicTabs.flatMap((tab) => {
          if (seen.has(tab.id)) {
            removedDuplicateTabCount += 1;
            return [];
          }
          seen.add(tab.id);
          return [tab];
        });
        const openTabIds = new Set(epicTabs.map((tab) => tab.id));
        const canvasByTabId = Object.fromEntries(
          Object.entries(snapshot.canvasByTabId).filter(([tabId]) =>
            openTabIds.has(tabId),
          ),
        );
        return [
          windowId,
          {
            ...snapshot,
            epicTabs,
            activeTabId:
              snapshot.activeTabId !== null &&
              openTabIds.has(snapshot.activeTabId)
                ? snapshot.activeTabId
                : null,
            canvasByTabId,
          },
        ];
      }),
  );
  return { windows: repaired, removedDuplicateTabCount };
}

function parseEpicTabs(value: unknown): PerWindowSnapshot["epicTabs"] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  return value.flatMap((entry) => {
    if (entry === null || typeof entry !== "object") {
      return [];
    }
    const obj = entry as Record<string, unknown>;
    if (
      typeof obj.id !== "string" ||
      typeof obj.epicId !== "string" ||
      typeof obj.name !== "string"
    ) {
      return [];
    }
    // The tab's identity is id + epicId; an empty name is a legitimate
    // untitled tab (the renderer derives the shown title). Only drop entries
    // missing structural identity, not empty-named ones.
    if (obj.id.length === 0 || obj.epicId.length === 0) {
      return [];
    }
    if (seen.has(obj.id)) {
      return [];
    }
    seen.add(obj.id);
    const surfaceMode = parseEpicSurfaceMode(obj.surfaceMode);
    return [
      surfaceMode === null
        ? { id: obj.id, epicId: obj.epicId, name: obj.name }
        : { id: obj.id, epicId: obj.epicId, name: obj.name, surfaceMode },
    ];
  });
}

function parseEpicSurfaceMode(
  value: unknown,
): { readonly kind: "phase-migration"; readonly phaseId: string } | null {
  if (!isPlainRecord(value)) return null;
  if (
    value.kind === "phase-migration" &&
    typeof value.phaseId === "string" &&
    value.phaseId.length > 0
  ) {
    return { kind: "phase-migration", phaseId: value.phaseId };
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
