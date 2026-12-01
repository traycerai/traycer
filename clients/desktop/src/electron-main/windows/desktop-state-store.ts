import {
  applyLandingDraftLineageEdits,
  landingDraftLineageSchema,
  settleSavedLandingUndoOffers,
  type LandingDraftLineageEdit,
  type LandingDraftLineage,
} from "@traycer-clients/shared/landing-draft-lineage";
import { mkdir, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { traycerDataRoot } from "@traycer/protocol/config/data-root";
import { config } from "../../config";
import type {
  OwnershipEntry,
  PerWindowSnapshot,
} from "../../ipc-contracts/window-types";
import {
  parseJsonRecord,
  parseJsonValue,
  parseLandingDrafts,
} from "../../ipc-contracts/window-state-parsers";
import { syncDirectory, writeFileDurably } from "../app/durable-file-write";
import { environmentSubdir } from "../host/host-paths";

const DESKTOP_STATE_VERSION = 2;
/** A failed write is tried again after these delays; the last one repeats. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000, 30_000];
/** Changes within one batch share one write: at most ten writes a second. */
const WRITE_BATCH_MS = 100;
/** While the file cannot be read, one line per this many failed rereads. */
const STILL_UNREADABLE_LOG_EVERY = 10;

/**
 * The state file exists but cannot be read, so nothing is written over it.
 * The change is kept and written once a reread succeeds.
 */
export class DesktopStateFileUnreadableError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "DesktopStateFileUnreadableError";
  }
}

interface DesktopStateStoreLogger {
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

interface DesktopStatePayload {
  readonly version: number;
  readonly windows: Readonly<Record<string, PerWindowSnapshot>>;
  readonly ownership: readonly OwnershipEntry[];
  readonly legacyLandingAccount?: string;
  readonly landingDraftLineage?: LandingDraftLineage;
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
  private readonly logger: DesktopStateStoreLogger;
  private payload: DesktopStatePayload = {
    version: DESKTOP_STATE_VERSION,
    windows: {},
    ownership: [],
  };
  /** Set while the file on disk holds windows this process could not read. */
  private unread: UnreadChanges | null = null;
  private durableLandingDraftLineage: LandingDraftLineage = {};
  private readonly landingLineageListeners = new Set<() => void>();
  /** Whether the windows served are the file's; see `loadedAuthoritatively`. */
  private authoritative = false;
  private dirty = false;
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
        this.durableLandingDraftLineage = this.getLandingDraftLineage();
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
            { err: failed.error },
          );
          this.unread = emptyUnreadChanges();
        }
        break;
      }
      case "error":
        this.logger.error(
          "[desktop-state] could not read the state file; keeping it until it can be read",
          { err: read.error },
        );
        this.unread = emptyUnreadChanges();
        break;
    }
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

  getWindowSnapshots(): Readonly<Record<string, PerWindowSnapshot>> {
    return this.payload.windows;
  }

  getRestorableWindowEntries(): readonly RestorableWindowEntry[] {
    return Object.entries(this.payload.windows)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([windowId, snapshot]) => ({ windowId, snapshot }));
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
    this.payload = {
      ...this.payload,
      windows: { ...this.payload.windows, [windowId]: snapshot },
    };
    this.unread?.windows.set(windowId, snapshot);
    return this.scheduleWrite();
  }

  setWindowSnapshots(
    entries: Readonly<Record<string, PerWindowSnapshot>>,
    lineageEdits: readonly LandingDraftLineageEdit[],
    publication: WindowSnapshotPublication | null,
  ): Promise<void> {
    this.payload = {
      ...this.payload,
      windows: { ...this.payload.windows, ...entries },
      ...(lineageEdits.length === 0
        ? {}
        : {
            landingDraftLineage: applyLandingDraftLineageEdits(
              this.getLandingDraftLineage(),
              lineageEdits,
            ),
          }),
    };
    if (this.unread !== null) {
      for (const [windowId, snapshot] of Object.entries(entries))
        this.unread.windows.set(windowId, snapshot);
      this.unread.landingLineageEdits.push(...lineageEdits);
    }
    if (publication !== null)
      this.owedPublications.set(publication.draftId, publication);
    return this.scheduleWrite();
  }

  deleteWindowSnapshot(windowId: string): void {
    const windows: Record<string, PerWindowSnapshot> = {
      ...this.payload.windows,
    };
    delete windows[windowId];
    this.payload = { ...this.payload, windows };
    this.unread?.windows.set(windowId, null);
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

  /**
   * Answer once a write that holds every change so far is on disk. While the
   * file cannot be read, the retry chain owns the write: a change is kept for
   * it and answered at once, and starts no read of its own.
   */
  private scheduleWrite(): Promise<void> {
    this.dirty = true;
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
        this.retryAttempt = 0;
        this.unreadable = null;
        for (const waiter of waiters) waiter.resolve();
        this.publishDurableSnapshots(publications);
      },
      (err: unknown) => {
        this.dirty = true;
        this.unreadable =
          err instanceof DesktopStateFileUnreadableError ? err : null;
        if (this.retryAttempt === 0) {
          this.logger.error(
            "[desktop-state] could not save the state file; will retry",
            {
              err,
              filePath: this.filePath,
            },
          );
        } else if (
          this.unreadable !== null &&
          this.retryAttempt % STILL_UNREADABLE_LOG_EVERY === 0
        ) {
          this.logger.error(
            "[desktop-state] still cannot read the state file; keeping this launch's changes",
            { attempts: this.retryAttempt, filePath: this.filePath },
          );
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

  private publishDurableSnapshots(
    publications: readonly WindowSnapshotPublication[],
  ): void {
    for (const publication of publications) {
      if (this.owedPublications.get(publication.draftId) !== publication)
        continue;
      this.owedPublications.delete(publication.draftId);
      try {
        publication.publish();
      } catch (err) {
        this.logger.error(
          "[desktop-state] could not publish the saved draft ownership",
          { err },
        );
      }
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
    const directory = dirname(this.filePath);
    await mkdir(directory, { recursive: true });
    this.tmpCounter += 1;
    const tmp = `${this.filePath}.${process.pid}.${this.tmpCounter}.tmp`;
    const written = this.payload;
    try {
      await writeFileDurably(tmp, JSON.stringify(written, null, 2), 0o600);
      await rename(tmp, this.filePath);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
    await syncDirectory(directory);
    const lineage = written.landingDraftLineage;
    if (lineage !== undefined && lineage !== this.durableLandingDraftLineage) {
      this.durableLandingDraftLineage = lineage;
      for (const listener of this.landingLineageListeners) listener();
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
    const windows: Record<string, PerWindowSnapshot> = { ...disk.windows };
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
      windows,
      ownership,
      landingDraftLineage: applyLandingDraftLineageEdits(
        disk.landingDraftLineage ?? {},
        changes.landingLineageEdits,
      ),
    };
    this.unread = null;
    this.authoritative = authoritative;
    this.logger.warn(
      "[desktop-state] read the state file again and kept its windows",
      {
        filePath: this.filePath,
      },
    );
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
      ? { kind: "payload", payload, settledUndo: false }
      : {
          kind: "payload",
          payload: { ...payload, landingDraftLineage: settled },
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
        aside,
      },
    );
    return null;
  }
}

function emptyUnreadChanges(): UnreadChanges {
  return { windows: new Map(), ownership: false, landingLineageEdits: [] };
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
  return {
    version: DESKTOP_STATE_VERSION,
    windows: parseWindowSnapshots(obj.windows),
    ownership: parseOwnershipEntries(obj.ownership),
    landingDraftLineage:
      landingDraftLineageSchema.safeParse(obj.landingDraftLineage).data ?? {},
    ...(typeof obj.legacyLandingAccount === "string"
      ? { legacyLandingAccount: obj.legacyLandingAccount }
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
