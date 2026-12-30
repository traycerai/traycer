import {
  landingTiming,
  type LandingWriteTiming,
} from "../desktop-state/landing-write-timing";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { appendTaskTabItems, reconcileTaskTabLayout } from "./task-tab-layout";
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
import { isDeepStrictEqual } from "node:util";
import { traycerDataRoot } from "@traycer/protocol/config/data-root";
import { config } from "../../config";
import type {
  JsonValue,
  OwnershipEntry,
  PerWindowLandingDraft,
  PerWindowSnapshot,
  PerWindowStateUpdateAcknowledgement,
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
import {
  clearClosedLandingSelection,
  isLandingDraftOpenHere,
  isLandingDraftRoute,
  keepFrontLandingDraftOpen,
  projectLandingLayout,
  retainLandingPlacements,
  selectRoutedLandingDraft,
  stripShowsTabs,
} from "./landing-layout";

const DESKTOP_STATE_VERSION = 2;
/** A failed write is tried again after these delays; the last one repeats. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000, 30_000];
/** Changes share one write unless a drain needs the batch sooner. */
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

/** A confirmation may prove a retired source across an unrelated save. Its recovery waits for the file. */
export type LandingReturnFile = "settled-file" | "busy-file";

export type PendingLandingReturnLookup =
  | { readonly kind: "held" }
  | { readonly kind: "absent" }
  | {
      readonly kind: "saved";
      readonly windowId: string;
      readonly saved: PerWindowLandingDraft;
      readonly live: PerWindowLandingDraft;
    };

interface DesktopStatePayload {
  readonly version: number;
  readonly windows: Readonly<Record<string, PerWindowSnapshot>>;
  readonly ownership: readonly OwnershipEntry[];
  readonly landingByAccount?: Readonly<Record<string, AccountLandingSection>>;
  readonly legacyLandingAccount?: string;
  readonly landingDraftLineage?: LandingDraftLineage;
  /**
   * The import ledger's clear generation the landing drafts were written
   * under; a file from before it has none and reads as generation 0.
   */
  readonly landingClearGeneration?: number;
  /** Draft identities written while the index could not supply a generation. */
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
  unreadIndexAllowsSends?(): boolean;
  onChange(listener: (change: { readonly kind: string }) => void): () => void;
}

type LandingRows = Pick<
  PerWindowSnapshot,
  "landingDrafts" | "activeLandingDraftId"
>;

export type StagedLandingMirror = (
  windowId: string,
  draft: PerWindowLandingDraft,
) => boolean;

interface LocatedLandingDraft {
  readonly windowId: string;
  readonly draft: PerWindowLandingDraft;
}

type TaskWindow = Pick<
  PerWindowSnapshot,
  | "epicTabs"
  | "activeTabId"
  | "canvasByTabId"
  | "tabStripLayout"
  | "activeRoute"
>;

interface AccountLandingWindow extends LandingRows {
  readonly tasks?: TaskWindow;
  readonly placements: readonly JsonValue[];
  readonly activeRoute: string | null;
}

interface AccountLandingSection {
  readonly windows: Readonly<Record<string, AccountLandingWindow>>;
  readonly lineage: LandingDraftLineage;
  readonly pendingLandingWrites?: Readonly<Record<string, string>>;
  readonly pendingLineageWrites?: Readonly<Record<string, string>>;
}

function hasStoredLandingWindow(
  window: AccountLandingWindow | undefined,
): boolean {
  return (
    window !== undefined &&
    (window.tasks !== undefined ||
      window.landingDrafts.length > 0 ||
      window.activeLandingDraftId !== null ||
      window.placements.length > 0 ||
      window.activeRoute !== null)
  );
}

interface PendingLandingClaim {
  readonly owner: string;
  readonly windows: Readonly<Record<string, AccountLandingWindow>>;
  readonly lineage: LandingDraftLineage;
}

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
  // Pre-account task state stays in its original disk windows until an
  // account mounts. Unlike drafts, these rows have no ownership evidence and
  // never enter the claim path.
  private unownedTasks: Record<string, TaskWindow> = {};
  private readonly retiredAccounts = new Set<string>();
  private accountEvidenceReady = (): boolean => true;
  private readonly logger: DesktopStateStoreLogger;
  private payload: DesktopStatePayload = {
    version: DESKTOP_STATE_VERSION,
    windows: {},
    ownership: [],
  };
  private landingOwner: string | null = null;
  private landingOwnerIndexHeld = false;
  private landingIsolated = false;
  private unclaimedLanding: Record<string, PerWindowSnapshot> = {};
  private unclaimedLineage: LandingDraftLineage = {};
  private pendingLandingClaims: PendingLandingClaim[] = [];
  private landingClaimOwner: (() => string | null) | null = null;
  private durableLandingSections: DesktopStatePayload["landingByAccount"] = {};
  /** The landing sections and Clear generation captured for the write in progress. */
  private writingLanding: {
    readonly sections: DesktopStatePayload["landingByAccount"];
    readonly clearGeneration: number;
  } | null = null;
  /** Set while the file on disk holds windows this process could not read. */
  private unread: UnreadChanges | null = null;
  private durableText: string | null = null;
  private renamedText: string | null = null;
  private durableLandingDraftLineage: LandingDraftLineage = {};
  private durableLandingGeneration = 0;
  /** The stash import's receipt as the file on disk holds it. */
  private durableLegacyStash: number | null = null;
  private readonly landingLineageListeners = new Set<() => void>();
  private landingLineageWaiting = false;
  private clearFence: LandingClearFence | null = null;
  private heldLanding: HeldLandingRows | null = null;
  private landingSweepWaiting = false;
  private readonly indexWriteId = newPendingIndexWriteId();
  private readonly savedIndexWriteIds = new Set<string>();
  private readonly landingRestoreListeners = new Set<
    (restored: ReadonlyMap<string, readonly string[]>, durable: boolean) => void
  >();
  private readonly landingClaimListeners = new Set<(owner: string) => void>();
  /** Whether the windows served are the file's; see `loadedAuthoritatively`. */
  private authoritative = false;
  /** Applied to the windows a file read late brings back, before any write. */
  private recoveredWindowFilter:
    | ((windowId: string, snapshot: PerWindowSnapshot) => PerWindowSnapshot)
    | null = null;
  private readonly recoveredListeners = new Set<() => void>();
  private readonly savedListeners = new Set<
    (changeCount: number, sweepReady: boolean) => void
  >();
  private readonly stagedRemovals = new Map<string, symbol>();
  private durableRecoveryWrites: ReadonlySet<string> = new Set();
  private durableWindows: DesktopStatePayload["windows"] = {};
  private readonly offeredRecoveryUpgrades = new Set<string>();
  private readonly acknowledgedRecoveryUpgrades = new Set<string>();
  private readonly recoveryReceiptCandidates = new Map<
    string,
    {
      readonly candidate: LandingRecoveryReceiptCandidate;
      readonly owner: string | null;
    }
  >();
  private landingRecoveryClaims: (() => ReadonlySet<string> | null) | null =
    null;
  private landingRecoveryWritten: (() => void) | null = null;
  /** A late read made the file authoritative; its write is not yet on disk. */
  private recoveryUnwritten = false;
  private dirty = false;
  private changes = 0;
  private queued: Array<
    PromiseWithResolvers<void> & { timings?: LandingWriteTiming[] }
  > = [];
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
        this.durableLandingSections = read.payload.landingByAccount;
        this.durableLandingGeneration =
          read.payload.landingClearGeneration ?? 0;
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
      const hadHeldRows = this.heldLanding !== null;
      if (change.kind === "cleared") this.dropLandingRows();
      else {
        const changed = this.admitArchivedLanding();
        if (hadHeldRows) this.judgeHeldLanding();
        if ((!hadHeldRows && this.rebaseLandingGeneration("stored")) || changed)
          void this.scheduleWrite().catch(() => undefined);
      }
      if (this.landingSweepWaiting && this.landingSweepReady()) {
        this.landingSweepWaiting = false;
        if (!hadHeldRows || change.kind === "cleared")
          for (const listener of this.landingRestoreListeners)
            listener(new Map(), false);
      }
      this.releaseLandingLineageWait();
    });
    if (this.unread === null) {
      const sectionsChanged = this.admitArchivedLanding();
      const previousWindows = this.payload.windows;
      const windows = this.admitLandingRows(
        previousWindows,
        this.payload.landingClearGeneration ?? 0,
        this.payload.pendingLandingWrites ?? {},
      );
      this.payload = { ...this.payload, windows };
      const rebased = this.rebaseLandingGeneration("stored");
      if (
        windows !== previousWindows ||
        this.payload.pendingLandingWrites !== undefined ||
        sectionsChanged ||
        rebased
      ) {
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
      (draft) =>
        isLandingDraftOpenHere(draft) &&
        (held.activeLandingDraftId === null ||
          held.activeLandingDraftId === draft.id) &&
        isLandingDraftRoute(route, draft.id),
    )?.id;
  }

  /** Hear the held landing drafts the ledger let back, by window. */
  onLandingRowsRestored(
    listener: (
      restored: ReadonlyMap<string, readonly string[]>,
      durable: boolean,
    ) => void,
  ): () => void {
    this.landingRestoreListeners.add(listener);
    return () => {
      this.landingRestoreListeners.delete(listener);
    };
  }

  onDurableLandingClaim(listener: (owner: string) => void): () => void {
    this.landingClaimListeners.add(listener);
    return () => this.landingClaimListeners.delete(listener);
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

  onWindowFileSaved(
    listener: (changeCount: number, sweepReady: boolean) => void,
  ): () => void {
    this.savedListeners.add(listener);
    return () => {
      this.savedListeners.delete(listener);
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

  landingSweepReady(): boolean {
    return (
      this.authoritative &&
      this.unread === null &&
      !this.indexUnread() &&
      this.heldLanding === null &&
      (this.clearFence === null || this.clearFence.clearFence() !== null)
    );
  }

  landingRowsJudged(): boolean {
    return (
      this.unread === null &&
      !this.indexUnread() &&
      this.heldLanding === null &&
      (this.clearFence === null || this.clearFence.clearFence() !== null)
    );
  }

  waitForLandingSweep(): void {
    this.landingSweepWaiting = true;
  }

  setAccountRetirementEvidence(ready: () => boolean): void {
    this.accountEvidenceReady = ready;
  }

  /**
   * Seal the departing account's section, its task tabs and landing drafts
   * alike, until it signs in again. A Clear removes its drafts and keeps its
   * task tabs, as for every account.
   */
  async retireAccount(hash: string): Promise<void> {
    this.retiredAccounts.add(hash);
    if (this.landingOwner === hash) this.sealLandingAccount();
    // A section sealed by an earlier unmount may still be in memory only, its
    // tasks still pre-account rows on disk that the next account would take.
    if (this.payload.landingByAccount?.[hash] !== undefined) {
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
      const text = desktopStateFileText({
        ...payload,
        landingByAccount: payload.landingByAccount ?? {},
      });
      if (!savedJsonEquals(raw, text))
        await this.writeWindowFile(path, text, []);
    }
    await syncDirectory(directory);
  }

  resumeAccount(hash: string): void {
    this.retiredAccounts.delete(hash);
  }

  getWindowSnapshots(): Readonly<Record<string, PerWindowSnapshot>> {
    return this.payload.windows;
  }

  /** Reconcile every private landing copy before acknowledging a delivery. */
  reconcileLandingCopies(
    reconcile: (
      windowId: string,
      snapshot: PerWindowSnapshot,
    ) => PerWindowSnapshot,
  ): void {
    this.unclaimedLanding = Object.fromEntries(
      Object.entries(this.unclaimedLanding).map(([id, snapshot]) => [
        id,
        this.reconcileLandingWindow(id, snapshot, reconcile),
      ]),
    );
    this.pendingLandingClaims = this.pendingLandingClaims.map((claim) => {
      const windows = this.reconcileLandingSection(claim.windows, reconcile);
      return windows === claim.windows ? claim : { ...claim, windows };
    });
    if (this.heldLanding !== null) {
      const held = this.heldLanding;
      this.heldLanding = {
        ...held,
        windows: new Map(
          [...held.windows].map(([id, rows]) => {
            const kept = reconcile(id, {
              ...emptyPerWindowSnapshot(),
              ...rows,
            });
            return [
              id,
              {
                landingDrafts: kept.landingDrafts,
                activeLandingDraftId: kept.activeLandingDraftId,
              },
            ];
          }),
        ),
      };
    }
    const sections = Object.fromEntries(
      Object.entries(this.payload.landingByAccount ?? {}).map(
        ([owner, section]) => [
          owner,
          {
            ...section,
            windows: this.reconcileLandingSection(section.windows, reconcile),
          },
        ],
      ),
    );
    this.payload = {
      ...this.payload,
      windows: Object.fromEntries(
        Object.entries(this.payload.windows).map(([id, snapshot]) => [
          id,
          this.landingIsolated
            ? this.reconcileLandingWindow(id, snapshot, reconcile)
            : reconcile(id, snapshot),
        ]),
      ),
      ...(this.payload.landingByAccount === undefined
        ? {}
        : { landingByAccount: sections }),
    };
  }

  private reconcileLandingWindow(
    windowId: string,
    snapshot: PerWindowSnapshot,
    reconcile: (
      windowId: string,
      snapshot: PerWindowSnapshot,
    ) => PerWindowSnapshot,
  ): PerWindowSnapshot {
    const kept = reconcile(windowId, snapshot);
    if (kept === snapshot) return snapshot;
    const split = splitLandingSnapshot(kept);
    const ids = new Set(kept.landingDrafts.map((draft) => draft.id));
    return {
      ...kept,
      tabStripLayout: split.neutral.tabStripLayout,
      landingPlacements: retainLandingPlacements(split.landing.placements, ids),
      activeRoute:
        kept.activeLandingDraftId !== null &&
        isLandingDraftRoute(kept.activeRoute, kept.activeLandingDraftId)
          ? kept.activeRoute
          : split.neutral.activeRoute,
    };
  }

  private reconcileLandingSection(
    windows: Readonly<Record<string, AccountLandingWindow>>,
    reconcile: (
      windowId: string,
      snapshot: PerWindowSnapshot,
    ) => PerWindowSnapshot,
  ): Readonly<Record<string, AccountLandingWindow>> {
    let changed = false;
    const result = Object.fromEntries(
      Object.entries(windows).map(([id, landing]) => {
        const snapshot = {
          ...emptyPerWindowSnapshot(),
          ...landing,
          landingPlacements: landing.placements,
        };
        const kept = reconcile(id, snapshot);
        if (kept === snapshot) return [id, landing];
        changed = true;
        const ids = new Set(kept.landingDrafts.map((draft) => draft.id));
        return [
          id,
          {
            ...landing,
            landingDrafts: kept.landingDrafts,
            activeLandingDraftId: kept.activeLandingDraftId,
            activeRoute:
              kept.activeLandingDraftId !== null &&
              isLandingDraftRoute(
                landing.activeRoute,
                kept.activeLandingDraftId,
              )
                ? landing.activeRoute
                : null,
            placements: retainLandingPlacements(landing.placements, ids),
          },
        ];
      }),
    );
    return changed ? result : windows;
  }

  /** Keep ownerless disk rows private until a verified account can claim them. */
  isolateLanding(): void {
    if (this.landingIsolated) return;
    this.landingIsolated = true;
    const lineage = this.payload.landingDraftLineage ?? {};
    const fence = this.clearFence?.clearFence() ?? null;
    this.unclaimedLineage =
      fence === null
        ? lineage
        : this.admittedLandingLineage(
            lineage,
            this.payload.landingClearGeneration ?? 0,
            this.payload.pendingLandingWrites ?? {},
            fence.cutoff,
          );
    const windows = { ...this.payload.windows };
    for (const [id, snapshot] of Object.entries(windows)) {
      const { neutral, landing } = splitLandingSnapshot(snapshot);
      if (
        hasLandingRows(snapshot) ||
        landing.placements.length > 0 ||
        this.heldLanding?.windows.has(id) === true
      )
        this.intakeUnclaimed(id, snapshot);
      const tasks = taskWindow(neutral);
      if (tasks !== undefined) this.unownedTasks[id] = tasks;
      windows[id] = emptyWindowAtRevision(neutral);
    }
    this.payload = { ...this.payload, windows, landingDraftLineage: {} };
  }

  followLandingClaimOwner(owner: () => string | null): () => void {
    this.landingClaimOwner = owner;
    return () => {
      if (this.landingClaimOwner === owner) this.landingClaimOwner = null;
    };
  }

  private intakeUnclaimed(windowId: string, snapshot: PerWindowSnapshot): void {
    snapshot = selectRoutedLandingDraft(clearClosedLandingSelection(snapshot));
    if (
      snapshot.landingPlacements !== undefined &&
      snapshot.activeLandingDraftId !== null &&
      snapshot.activeRoute?.startsWith("/draft/") !== true
    )
      snapshot = {
        ...snapshot,
        activeRoute: `/draft/${encodeURIComponent(snapshot.activeLandingDraftId)}`,
      };
    const current = this.unclaimedLanding[windowId];
    if (current === undefined) {
      this.unclaimedLanding[windowId] = snapshot;
      return;
    }
    const present = new Set(current.landingDrafts.map(({ id }) => id));
    this.unclaimedLanding[windowId] = {
      ...snapshot,
      landingDrafts: [
        ...current.landingDrafts,
        ...snapshot.landingDrafts.filter(({ id }) => !present.has(id)),
      ],
      activeLandingDraftId:
        current.activeLandingDraftId ?? snapshot.activeLandingDraftId,
      activeRoute: current.activeRoute?.startsWith("/draft/")
        ? current.activeRoute
        : snapshot.activeRoute?.startsWith("/draft/")
          ? snapshot.activeRoute
          : (current.activeRoute ?? snapshot.activeRoute),
      tabStripLayout: current.tabStripLayout ?? snapshot.tabStripLayout,
      ...(current.landingPlacements !== undefined ||
      snapshot.landingPlacements !== undefined
        ? {
            landingPlacements: mergeLandingWindow(
              splitLandingSnapshot(current).landing,
              splitLandingSnapshot(snapshot).landing,
            ).placements,
          }
        : {}),
    };
  }

  private sealLandingAccount(): void {
    const owner = this.landingOwner;
    if (owner === null) return;
    let claimChanged = false;
    this.pendingLandingClaims = this.pendingLandingClaims.map((claim) => {
      if (claim.owner !== owner) return claim;
      let changed = false;
      const windows = Object.fromEntries(
        Object.entries(claim.windows).map(([id, landing]) => {
          if (
            landing.activeRoute === null ||
            !isSelectedNeutralRoute(this.payload.windows[id]?.activeRoute)
          )
            return [id, landing];
          changed = true;
          return [id, { ...landing, activeRoute: null }];
        }),
      );
      if (!changed) return claim;
      claimChanged = true;
      return { ...claim, windows };
    });
    const windows: Record<string, PerWindowSnapshot> = {};
    const landing: Record<string, AccountLandingWindow> = {
      ...this.payload.landingByAccount?.[owner]?.windows,
    };
    for (const [id, snapshot] of Object.entries(this.payload.windows)) {
      const split = splitAccountWindow(snapshot);
      windows[id] = split.neutral;
      if (hasStoredLandingWindow(split.landing)) {
        landing[id] = this.landingOwnerIndexHeld
          ? mergeLandingWindow(split.landing, landing[id] ?? split.landing)
          : split.landing;
      } else if (!this.landingOwnerIndexHeld) delete landing[id];
      if (
        this.landingOwnerIndexHeld &&
        isSelectedNeutralRoute(snapshot.activeRoute) &&
        landing[id] !== undefined
      )
        landing[id] = { ...landing[id], activeRoute: null };
    }
    const section = {
      ...this.payload.landingByAccount?.[owner],
      windows: landing,
      lineage: this.landingOwnerIndexHeld
        ? {
            ...this.payload.landingByAccount?.[owner]?.lineage,
            ...this.payload.landingDraftLineage,
          }
        : (this.payload.landingDraftLineage ?? {}),
    };
    this.payload = {
      ...this.payload,
      windows,
      landingDraftLineage: {},
      landingByAccount: { ...this.payload.landingByAccount, [owner]: section },
    };
    this.landingOwner = null;
    this.landingOwnerIndexHeld = false;
    if (claimChanged) void this.scheduleWrite().catch(() => undefined);
  }

  /** Reserve eligible legacy rows for the verified account present now. */
  claimUnclaimedLanding(hash: string): Promise<void> {
    if (
      !this.authoritative ||
      this.indexUnread() ||
      this.heldLanding !== null ||
      !this.accountEvidenceReady() ||
      this.clearFence?.clearFence() === null ||
      this.retiredAccounts.has(hash) ||
      (!Object.values(this.unclaimedLanding).some(hasLandingRows) &&
        Object.keys(this.unclaimedLineage).length === 0)
    )
      return Promise.resolve();
    const windows: Record<string, AccountLandingWindow> = {};
    for (const [id, snapshot] of Object.entries(this.unclaimedLanding)) {
      if (!hasLandingRows(snapshot)) continue;
      // The build that wrote these rows opened a tab for every draft the
      // account held, so its open rows are not the person's own tabs.
      const landing = keepFrontLandingDraftOpen(
        splitLandingSnapshot(snapshot).landing,
      );
      const neutralRoute = this.payload.windows[id]?.activeRoute;
      windows[id] = {
        ...landing,
        activeRoute:
          neutralRoute != null && neutralRoute !== "/"
            ? null
            : (landing.activeRoute ??
              (landing.activeLandingDraftId === null
                ? null
                : buildDraftInitialRoute(landing.activeLandingDraftId))),
      };
      delete this.unclaimedLanding[id];
    }
    this.pendingLandingClaims.push({
      owner: hash,
      windows,
      lineage: this.unclaimedLineage,
    });
    this.unclaimedLineage = {};
    return this.scheduleWrite();
  }

  async mountLandingAccount(
    hash: string | null,
    verified: () => boolean,
    admitted: () => boolean,
  ): Promise<boolean> {
    this.isolateLanding();
    if (hash !== null && !admitted()) return false;
    if (this.landingOwner !== hash) this.sealLandingAccount();
    if (hash === null) return true;
    if (!this.authoritative && this.unread !== null)
      await this.setWindowSnapshots({}, [], null);
    const readyToMount = (): boolean =>
      this.indexUnread()
        ? this.clearFence?.unreadIndexAllowsSends?.() === true
        : this.accountEvidenceReady() && this.clearFence?.clearFence() !== null;
    // Quarantine has no legacy rows to claim, but sections created in this
    // launch remain available to their owners after an account switch.
    const quarantined = !this.authoritative && this.unread === null;
    const indexUnread = this.indexUnread();
    let startupIndexHeld = indexUnread
      ? this.clearFence?.unreadIndexAllowsSends?.() === true
      : this.heldLanding !== null;
    if (
      (!this.authoritative && !quarantined) ||
      this.retiredAccounts.has(hash) ||
      !readyToMount()
    )
      throw new Error("Landing drafts are not ready for account admission");
    if (!admitted()) return false;
    if (!startupIndexHeld && verified()) await this.claimUnclaimedLanding(hash);
    await this.flush();
    if (!admitted()) return false;
    if (!readyToMount())
      throw new Error("Landing drafts are not ready for account admission");
    if (this.indexUnread() || this.heldLanding !== null)
      startupIndexHeld = true;
    if (startupIndexHeld && !this.indexUnread() && this.heldLanding === null) {
      startupIndexHeld = false;
      if (verified()) await this.claimUnclaimedLanding(hash);
      await this.flush();
      if (!admitted()) return false;
      if (!readyToMount())
        throw new Error("Landing drafts are not ready for account admission");
      if (this.indexUnread() || this.heldLanding !== null)
        startupIndexHeld = true;
    }
    if (
      this.landingOwner === hash &&
      (startupIndexHeld || !this.landingOwnerIndexHeld)
    )
      return true;
    if (startupIndexHeld) {
      this.landingOwner = hash;
      this.landingOwnerIndexHeld = true;
      this.showTabsBeforeDrafts(hash);
      return true;
    }
    const section = this.payload.landingByAccount?.[hash];
    const windows = { ...this.payload.windows };
    const unowned = this.takeUnownedTasks();
    const saved = { ...section?.windows };
    for (const id of Object.keys(unowned))
      saved[id] ??= splitLandingSnapshot(
        windows[id] ?? emptyPerWindowSnapshot(),
      ).landing;
    for (const [id, landing] of Object.entries(saved)) {
      const neutral = windows[id] ?? emptyPerWindowSnapshot();
      const merged = this.landingOwnerIndexHeld
        ? mergeLandingWindow(splitAccountWindow(neutral).landing, landing)
        : landing;
      const own = merged.tasks ?? neutral;
      const tasks = withHeldTabs(own, unowned[id]);
      windows[id] = {
        ...neutral,
        ...tasks,
        landingDrafts: merged.landingDrafts,
        activeLandingDraftId: merged.activeLandingDraftId,
        neutralActiveRoute: tasks.activeRoute ?? null,
        activeRoute:
          this.landingOwnerIndexHeld &&
          isSelectedNeutralRoute(neutral.activeRoute)
            ? neutral.activeRoute
            : (merged.activeRoute ?? tasks.activeRoute),
        landingPlacements: merged.placements,
      };
    }
    this.payload = {
      ...this.payload,
      windows: repairDuplicateTabsAcrossWindows(windows).windows,
      landingDraftLineage: this.landingOwnerIndexHeld
        ? { ...section?.lineage, ...this.payload.landingDraftLineage }
        : (section?.lineage ?? {}),
    };
    this.landingOwner = hash;
    this.landingOwnerIndexHeld = false;
    return true;
  }

  /**
   * The mounted account's tabs, while its drafts wait for the import index.
   * They leave the section, so that the later mount brings back no tab the
   * person closed in between.
   */
  private showTabsBeforeDrafts(hash: string): void {
    const section = this.payload.landingByAccount?.[hash];
    const windows = { ...this.payload.windows };
    const unowned = this.takeUnownedTasks();
    const held = { ...section?.windows };
    for (const id of new Set([...Object.keys(held), ...Object.keys(unowned)])) {
      const live = windows[id] ?? emptyPerWindowSnapshot();
      const landing = held[id];
      const tasks = withHeldTabs(landing?.tasks ?? live, unowned[id]);
      const route = tasks.activeRoute ?? null;
      windows[id] = {
        ...live,
        ...tasks,
        neutralActiveRoute: route,
        // A held draft that was in front comes back to the front.
        activeRoute: landing?.activeRoute == null ? route : null,
      };
      if (landing !== undefined) held[id] = { ...landing, tasks: undefined };
    }
    this.payload = {
      ...this.payload,
      windows: repairDuplicateTabsAcrossWindows(windows).windows,
      ...(section === undefined
        ? {}
        : {
            landingByAccount: {
              ...this.payload.landingByAccount,
              [hash]: { ...section, windows: held },
            },
          }),
    };
  }

  /**
   * Tabs saved before accounts name no owner: the first mount takes them,
   * verified or not, after any tabs its windows already hold, and its next
   * write moves them into its section.
   */
  private takeUnownedTasks(): Readonly<Record<string, TaskWindow>> {
    const unowned = Object.fromEntries(
      Object.entries(this.unownedTasks).filter(([, tasks]) =>
        showsTasks(tasks),
      ),
    );
    this.unownedTasks = {};
    return unowned;
  }

  allLandingRoots(): readonly unknown[] {
    return [
      this.unownedTasks,
      this.unclaimedLanding,
      this.unclaimedLineage,
      this.pendingLandingClaims,
      [...(this.heldLanding?.windows.values() ?? [])],
      this.payload.landingByAccount,
      this.durableLandingSections,
      this.writingLanding?.sections,
    ];
  }

  /**
   * Whether the later mount puts the window's held draft in front of its tabs.
   * It does not once the person has gone to something else, in this start or
   * in one before it.
   */
  private bringsHeldDraftToFront(
    windowId: string,
    held: AccountLandingWindow,
  ): boolean {
    return (
      held.activeRoute !== null &&
      !isSelectedNeutralRoute(this.payload.windows[windowId]?.activeRoute)
    );
  }

  hasPendingLandingRoute(windowId: string, owner: string | null): boolean {
    const owned =
      owner === null
        ? undefined
        : this.payload.landingByAccount?.[owner]?.windows[windowId];
    if (
      owned !== undefined &&
      (this.landingOwner === owner && this.landingOwnerIndexHeld
        ? this.bringsHeldDraftToFront(windowId, owned)
        : this.indexUnread() || this.heldLanding !== null) &&
      mayHavePendingLandingSelection(
        owned.activeLandingDraftId,
        owned.landingDrafts,
      )
    )
      return true;
    const legacy = this.unclaimedLanding[windowId];
    if (
      legacy !== undefined &&
      mayHavePendingLandingSelection(
        legacy.activeLandingDraftId,
        legacy.landingDrafts,
      )
    )
      return true;
    const held = this.heldLanding?.windows.get(windowId);
    if (
      (legacy?.activeRoute?.startsWith("/draft/") === true &&
        !legacy.landingDrafts.some(
          (draft) =>
            isLandingDraftRoute(legacy.activeRoute, draft.id) &&
            !isLandingDraftOpenHere(draft),
        )) ||
      (held !== undefined &&
        mayHavePendingLandingSelection(
          held.activeLandingDraftId,
          held.landingDrafts,
        ))
    )
      return true;
    return this.pendingLandingClaims.some((claim) => {
      const window = claim.windows[windowId];
      return (
        (owner === null || claim.owner === owner) &&
        window !== undefined &&
        mayHavePendingLandingSelection(
          window.activeLandingDraftId,
          window.landingDrafts,
        )
      );
    });
  }

  durableWindowSnapshots(): Readonly<Record<string, PerWindowSnapshot>> | null {
    return this.loadedAuthoritatively() &&
      !this.indexUnread() &&
      !this.dirty &&
      this.inFlight === null
      ? this.payload.windows
      : null;
  }

  async savePendingLandingReturn(
    windowId: string,
    snapshot: PerWindowSnapshot,
  ): Promise<void> {
    await this.setWindowSnapshots({ [windowId]: snapshot }, [], null);
    await this.settleLandingWrite();
  }

  /** Only this removal may account for the absence checked after the save. */
  async saveStagedLandingRemoval(
    draftId: string,
    remove: () => Promise<PerWindowStateUpdateAcknowledgement>,
  ): Promise<boolean> {
    const proof = Symbol();
    this.stagedRemovals.set(draftId, proof);
    try {
      const trace = landingTiming.getStore();
      const receipt = await remove();
      trace?.mark("receiptMs");
      if (receipt.landingRejected || this.stagedRemovals.get(draftId) !== proof)
        return false;
      await this.settleLandingWrite();
      trace?.mark("settledMs");
      return this.stagedRemovals.get(draftId) === proof;
    } finally {
      if (this.stagedRemovals.get(draftId) === proof)
        this.stagedRemovals.delete(draftId);
    }
  }

  async settleLandingWrite(): Promise<void> {
    // Receipts resolve before the write clears inFlight.
    await this.inFlight;

    // A saved listener may have queued an edit during the write. Join
    // just that batch. A further edit keeps the exact readback on hold.
    if (this.inFlight === null) {
      const next = this.queued.at(0);
      if (next === undefined) return;
      const trace = landingTiming.getStore();
      if (trace && !trace.done) {
        trace.count("settleJoins");
        (next.timings ??= []).push(trace);
      }
      await next.promise;
    }
    await this.inFlight;
  }

  /**
   * The same lookup for a retired staged source. While a window write is
   * queued or running, only a `busy-file` caller (an active retirement,
   * confirmation or driver proof) may prove it, and only if the batch in
   * flight saves it retired.
   */
  lookupRetiredLandingSource(
    accountId: string,
    draftId: string,
    file: LandingReturnFile,
  ): PendingLandingReturnLookup {
    const row = this.lookupPendingLandingReturn(accountId, draftId);
    if (this.durableWindowSnapshots() !== null) return row;
    if (file === "settled-file" || row.kind !== "absent")
      return { kind: "held" };
    const writing =
      this.writingLanding?.sections?.[credentialAccountHash(accountId)];
    const savesRetired =
      this.inFlight === null || writing?.lineage[draftId]?.status === "retired";
    return savesRetired ? row : { kind: "held" };
  }

  /**
   * A returned send needs exactly one saved copy in its own account. An
   * unrelated window write may be queued or running: the answer then has to
   * hold in every state the file has or can reach.
   */
  lookupPendingLandingReturn(
    accountId: string,
    draftId: string,
  ): PendingLandingReturnLookup {
    return this.lookupLandingSource(accountId, draftId, null);
  }

  lookupLandingSource(
    accountId: string,
    draftId: string,
    mirror: StagedLandingMirror | null,
  ): PendingLandingReturnLookup {
    const owner = credentialAccountHash(accountId);
    const busy = this.durableWindowSnapshots() === null;
    const fence = this.clearFence?.clearFence();
    if (
      !this.landingSweepReady() ||
      !this.accountEvidenceReady() ||
      this.landingOwner !== owner ||
      this.landingOwnerIndexHeld ||
      fence == null ||
      this.durableLandingGeneration < fence.generation ||
      (busy && !this.busyFileKnown(owner, draftId, fence.generation))
    )
      return { kind: "held" };

    const section = this.durableLandingSections?.[owner];
    if (
      Object.hasOwn(this.payload.pendingLandingWrites ?? {}, draftId) ||
      Object.hasOwn(section?.pendingLandingWrites ?? {}, draftId) ||
      locateLandingDraft(this.unclaimedLanding, draftId, null) !== null ||
      this.pendingLandingClaims.some(
        (claim) =>
          claim.owner === owner &&
          locateLandingDraft(claim.windows, draftId, null) !== null,
      )
    )
      return { kind: "held" };

    const saved = locateLandingDraft(section?.windows ?? {}, draftId, mirror);
    const live = locateLandingDraft(this.payload.windows, draftId, mirror);
    if (
      this.writingLanding !== null &&
      !isDeepStrictEqual(
        locateLandingDraft(
          this.writingLanding.sections?.[owner]?.windows ?? {},
          draftId,
          mirror,
        ),
        live,
      )
    )
      return { kind: "held" };
    if (saved === null && live === null) return { kind: "absent" };
    if (
      saved === null ||
      live === null ||
      saved === "duplicate" ||
      live === "duplicate" ||
      saved.windowId !== live.windowId
    )
      return { kind: "held" };
    return {
      kind: "saved",
      windowId: saved.windowId,
      saved: saved.draft,
      live: live.draft,
    };
  }

  /**
   * While a window write is queued or running, the file holds the saved rows
   * or the captured batch in flight, and each later batch is built from the
   * live rows. A write or sync that failed, a Clear in motion, a claim or a
   * pending write of `draftId` leaves the file's next state open.
   */
  private busyFileKnown(
    owner: string,
    draftId: string,
    clearGeneration: number,
  ): boolean {
    return (
      this.landingIsolated &&
      this.retryAttempt === 0 &&
      this.unreadable === null &&
      this.pendingLandingClaims.length === 0 &&
      this.durableLandingGeneration === clearGeneration &&
      (this.payload.landingClearGeneration ?? 0) === clearGeneration &&
      (this.inFlight === null ||
        this.writingLanding?.clearGeneration === clearGeneration) &&
      [
        this.durableLandingSections?.[owner],
        this.payload.landingByAccount?.[owner],
        this.writingLanding?.sections?.[owner],
      ].every(
        (section) =>
          !Object.hasOwn(section?.pendingLandingWrites ?? {}, draftId) &&
          !Object.hasOwn(section?.pendingLineageWrites ?? {}, draftId),
      )
    );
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
      this.recoveryReceiptCandidates.set(candidate.token, {
        candidate,
        owner: this.landingOwner,
      });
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
        containsLandingRecovery(
          this.landingOwner === null
            ? this.durableWindows
            : (this.durableLandingSections?.[this.landingOwner]?.windows ?? {}),
          candidate,
        )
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

  /** Whether this account's durable window file still holds an unconfirmed offer. */
  hasDurableLandingRecoveryOffer(
    accountId: string,
    candidate: Pick<
      LandingRecoveryReceiptCandidate,
      "windowId" | "draftId" | "fingerprint"
    >,
  ): boolean | null {
    if (this.durableWindowSnapshots() === null || !this.landingSweepReady())
      return null;
    const fence = this.clearFence?.clearFence();
    if (fence != null && this.durableLandingGeneration < fence.generation)
      return null;
    if (
      Object.hasOwn(this.payload.pendingLandingWrites ?? {}, candidate.draftId)
    )
      return null;
    if (!this.landingIsolated)
      return containsLandingRecovery(this.durableWindows, candidate);

    const owner = credentialAccountHash(accountId);
    const section = this.durableLandingSections?.[owner];
    if (Object.hasOwn(section?.pendingLandingWrites ?? {}, candidate.draftId))
      return null;
    if (containsLandingRecovery(section?.windows ?? {}, candidate)) return true;
    if (
      containsLandingRecovery(this.unclaimedLanding, candidate) ||
      this.pendingLandingClaims.some(
        (claim) =>
          claim.owner === owner &&
          containsLandingRecovery(claim.windows, candidate),
      )
    )
      return null;
    return false;
  }

  getRestorableWindowEntries(): readonly RestorableWindowEntry[] {
    return Object.entries(this.restorableWindowSnapshots())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([windowId, snapshot]) => ({ windowId, snapshot }));
  }

  /**
   * Once an account is mounted, a window kept only for another account's
   * landing rows stays in its section and reopens for that account alone.
   */
  private restorableWindowSnapshots(): Record<string, PerWindowSnapshot> {
    const owner = this.landingOwner;
    const sections = this.payload.landingByAccount ?? {};
    const windows = { ...this.payload.windows };
    for (const id of this.storedRestorableWindowIds(owner, sections))
      windows[id] ??= emptyPerWindowSnapshot();
    if (owner === null) return windows;
    for (const [id, snapshot] of Object.entries(windows))
      if (this.hiddenForMountedOwner(id, snapshot, owner, sections))
        delete windows[id];
    return windows;
  }

  private storedRestorableWindowIds(
    owner: string | null,
    sections: Readonly<Record<string, AccountLandingSection>>,
  ): readonly string[] {
    const ids: string[] = [];
    for (const [hash, section] of Object.entries(sections))
      if (owner === null || hash === owner)
        for (const [id, landing] of Object.entries(section.windows))
          if (hasStoredLandingWindow(landing)) ids.push(id);
    for (const claim of this.pendingLandingClaims)
      ids.push(...Object.keys(claim.windows));
    for (const [id, tasks] of Object.entries(this.unownedTasks))
      if (showsTasks(tasks)) ids.push(id);
    return ids;
  }

  private hiddenForMountedOwner(
    id: string,
    snapshot: PerWindowSnapshot,
    owner: string,
    sections: Readonly<Record<string, AccountLandingSection>>,
  ): boolean {
    return (
      snapshot.epicTabs.length === 0 &&
      !hasLandingRows(snapshot) &&
      (snapshot.activeRoute ?? null) === null &&
      !showsTasks(this.unownedTasks[id]) &&
      this.unclaimedLanding[id] === undefined &&
      this.heldLanding?.windows.has(id) !== true &&
      !this.pendingLandingClaims.some(
        (claim) => claim.windows[id] !== undefined,
      ) &&
      !hasStoredLandingWindow(sections[owner]?.windows[id]) &&
      Object.entries(sections).some(
        ([hash, section]) =>
          hash !== owner && hasStoredLandingWindow(section.windows[id]),
      )
    );
  }

  getOwnershipEntries(): readonly OwnershipEntry[] {
    return this.landingIsolated
      ? ownershipFromWindowSnapshots(this.payload.windows)
      : this.payload.ownership;
  }

  private retainsLandingWindow(windowId: string): boolean {
    return (
      showsTasks(this.unownedTasks[windowId]) ||
      this.unclaimedLanding[windowId] !== undefined ||
      this.heldLanding?.windows.has(windowId) === true ||
      this.pendingLandingClaims.some(
        (claim) => claim.windows[windowId] !== undefined,
      ) ||
      Object.entries(this.payload.landingByAccount ?? {}).some(
        ([owner, section]) =>
          owner !== this.landingOwner &&
          hasStoredLandingWindow(section.windows[windowId]),
      )
    );
  }

  reconcileRestoredWindows(
    reconciliation: DesktopStateRestoredWindowsReconciliation,
  ): DesktopStateRestoredWindowsReconciliationResult {
    const liveWindowIds = new Set(reconciliation.liveWindowIds);
    const sortedWindowEntries = Object.entries(
      this.restorableWindowSnapshots(),
    ).sort(([left], [right]) => left.localeCompare(right));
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
      windows: {
        ...Object.fromEntries(
          sortedWindowEntries
            .filter(
              ([windowId]) =>
                !liveWindowIds.has(windowId) &&
                this.retainsLandingWindow(windowId),
            )
            .map(([windowId]) => [windowId, emptyPerWindowSnapshot()]),
        ),
        ...repairedWindows.windows,
      },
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

  getDurableLandingDraftLineage(accountId: string | null): LandingDraftLineage {
    if (!this.landingIsolated) return this.durableLandingDraftLineage;
    if (accountId !== null)
      return this.getDurableLandingDraftLineageForOwner(
        credentialAccountHash(accountId),
      );
    if (this.landingIsolated && this.landingOwner === null) return {};
    return this.landingOwner === null
      ? this.durableLandingDraftLineage
      : (this.durableLandingSections?.[this.landingOwner]?.lineage ?? {});
  }

  getDurableLandingDraftLineageForOwner(owner: string): LandingDraftLineage {
    if (this.landingIsolated) {
      if (!this.durableLandingLineageReady()) {
        this.landingLineageWaiting = true;
        return {};
      }
      return this.durableLandingSections?.[owner]?.lineage ?? {};
    }
    return {};
  }

  onDurableLandingLineage(listener: () => void): () => void {
    this.landingLineageListeners.add(listener);
    return () => {
      this.landingLineageListeners.delete(listener);
    };
  }

  private releaseLandingLineageWait(): void {
    if (!this.landingLineageWaiting || !this.durableLandingLineageReady())
      return;
    this.landingLineageWaiting = false;
    for (const listener of this.landingLineageListeners) listener();
  }

  private durableLandingLineageReady(): boolean {
    const fence = this.clearFence?.clearFence();
    return (
      this.landingSweepReady() &&
      (fence == null || this.durableLandingGeneration >= fence.generation) &&
      Object.values(this.durableLandingSections ?? {}).every(
        (section) =>
          Object.keys(section.pendingLineageWrites ?? {}).length === 0,
      )
    );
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

  /** Put the legacy stash through the same unclaimed intake as window rows. */
  stageUnclaimedLanding(
    windowId: string,
    rows: PerWindowSnapshot["landingDrafts"],
    generation: number,
  ): Promise<void> {
    const neutral = this.payload.windows[windowId] ?? emptyPerWindowSnapshot();
    const incoming = { ...emptyPerWindowSnapshot(), landingDrafts: rows };
    this.intakeUnclaimed(windowId, incoming);
    this.payload = {
      ...this.payload,
      windows: { ...this.payload.windows, [windowId]: neutral },
      legacyStash: generation,
      ...(this.indexUnread()
        ? {
            pendingLandingWrites: {
              ...this.payload.pendingLandingWrites,
              ...Object.fromEntries(
                rows.map(({ id }) => [id, this.indexWriteId]),
              ),
            },
          }
        : {}),
    };
    return this.answerWrite([incoming], null);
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
    return this.answerWrite([snapshot], null);
  }

  setWindowSnapshots(
    entries: Readonly<Record<string, PerWindowSnapshot>>,
    lineageEdits: readonly LandingDraftLineageEdit[],
    publication: WindowSnapshotPublication | null,
  ): Promise<void> {
    const indexUnread = this.indexUnread();
    const judgmentHeld =
      this.heldLanding !== null || this.landingOwnerIndexHeld;
    if ((indexUnread || judgmentHeld) && this.landingOwner !== null) {
      const owner = this.landingOwner;
      const section = this.payload.landingByAccount?.[owner] ?? {
        windows: {},
        lineage: {},
      };
      const previousMarkers = section.pendingLandingWrites ?? {};
      const changedIds = Object.entries(entries).flatMap(
        ([windowId, snapshot]) => {
          const previous = this.payload.windows[windowId];
          const present = new Set(
            previous?.landingDrafts.map((draft) => draft.id) ?? [],
          );
          return snapshot.landingDrafts.flatMap((draft) =>
            indexUnread || !present.has(draft.id) ? [draft.id] : [],
          );
        },
      );
      const pending = {
        ...previousMarkers,
        ...Object.fromEntries(
          changedIds
            .filter((id) => !Object.hasOwn(previousMarkers, id))
            .map((id) => [id, this.indexWriteId]),
        ),
      };
      const previousLineageMarkers = section.pendingLineageWrites ?? {};
      const pendingLineageWrites = {
        ...previousLineageMarkers,
        ...Object.fromEntries(
          lineageEdits
            .flatMap((edit) =>
              edit.kind === "link"
                ? [edit.draftId, edit.predecessor]
                : [edit.draftId],
            )
            .filter((id) => !Object.hasOwn(previousLineageMarkers, id))
            .map((id) => [id, this.indexWriteId]),
        ),
      };
      this.payload = {
        ...this.payload,
        landingByAccount: {
          ...this.payload.landingByAccount,
          [owner]: {
            ...section,
            pendingLandingWrites: pending,
            pendingLineageWrites,
          },
        },
      };
    }
    const lineage = this.getLandingDraftLineage();
    let nextLineage = applyLandingDraftLineageEdits(lineage, lineageEdits);
    // An independently kept copy shares the pick without replacing its
    // predecessor. The submitted draft must still get its own retirement.
    for (const snapshot of Object.values(entries)) {
      for (const row of snapshot.landingDrafts) {
        if (
          !row.closedOnThisDevice ||
          !row.localContentEditId ||
          !row.runSettingsKey ||
          row.runSettingsKey === row.id ||
          Object.hasOwn(nextLineage, row.id)
        )
          continue;
        nextLineage = {
          ...nextLineage,
          [row.id]: { key: row.runSettingsKey, status: "live", sequence: 0 },
        };
      }
    }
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
    // Invalidate synchronously. A later edit can remove a replacement again
    // before either snapshot reaches disk, even within the same write batch.
    if (this.stagedRemovals.size > 0)
      for (const { landingDrafts } of written)
        for (const { id } of landingDrafts) this.stagedRemovals.delete(id);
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

  /**
   * A closing window's drafts that still wait for the import index go, closed,
   * to `heir`, a window of the same account that stays open.
   */
  handOverHeldDrafts(windowId: string, heir: string): void {
    const owner = this.landingOwner;
    if (owner === null || !this.landingOwnerIndexHeld) return;
    const section = this.payload.landingByAccount?.[owner];
    if (section === undefined) return;
    const { [windowId]: held, ...windows } = section.windows;
    if (held === undefined) return;
    const handed = {
      landingDrafts: held.landingDrafts.map((draft) => ({
        ...draft,
        closedOnThisDevice: true as const,
      })),
      activeLandingDraftId: null,
      activeRoute: null,
      placements: [],
    };
    this.payload = {
      ...this.payload,
      landingByAccount: {
        ...this.payload.landingByAccount,
        [owner]: {
          ...section,
          windows: {
            ...windows,
            [heir]: mergeLandingWindow(windows[heir], handed),
          },
        },
      },
    };
  }

  /** `keepLanding` keeps the mounted account's drafts under this window. */
  deleteWindowSnapshot(windowId: string, keepLanding: boolean): void {
    // Tabs saved before accounts stay held until an account takes them.
    const windows: Record<string, PerWindowSnapshot> = {
      ...this.payload.windows,
    };
    const sections = { ...this.payload.landingByAccount };
    const owner = this.landingOwner;
    // Only rows are kept; a window with none goes as any closed window does.
    const kept =
      keepLanding && this.landingIsolated
        ? keptLandingRows(
            splitLandingSnapshot(windows[windowId] ?? emptyPerWindowSnapshot())
              .landing,
            owner === null ? undefined : sections[owner]?.windows[windowId],
          )
        : null;
    if (
      kept === null &&
      this.landingIsolated &&
      owner !== null &&
      sections[owner] !== undefined
    ) {
      const section = sections[owner];
      const landing = { ...section.windows };
      // Drafts still held for the window stay with it when no other took them.
      if (
        !this.landingOwnerIndexHeld ||
        (landing[windowId]?.landingDrafts.length ?? 0) === 0
      )
        delete landing[windowId];
      sections[owner] = { ...section, windows: landing };
    }
    const retained =
      this.landingIsolated &&
      (kept !== null || this.retainsLandingWindow(windowId));
    // The writer rebuilds the mounted section from these rows, so the window
    // keeps them, with nothing else, until its account mounts it again.
    if (retained)
      windows[windowId] = {
        ...emptyPerWindowSnapshot(),
        ...(kept === null
          ? {}
          : {
              landingDrafts: kept.landingDrafts,
              landingPlacements: [...kept.placements],
            }),
      };
    else delete windows[windowId];
    this.payload = {
      ...this.payload,
      windows,
      ...(this.landingIsolated ? { landingByAccount: sections } : {}),
    };
    this.unread?.windows.set(windowId, retained ? windows[windowId] : null);
    if (
      !this.landingIsolated &&
      this.heldLanding?.windows.has(windowId) === true
    ) {
      const held = new Map(this.heldLanding.windows);
      held.delete(windowId);
      this.heldLanding = { ...this.heldLanding, windows: held };
    }
    void this.scheduleWrite().catch(() => undefined);
  }

  setOwnershipEntries(entries: readonly OwnershipEntry[]): void {
    if (this.landingIsolated) return;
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
    const timing = landingTiming.getStore();
    if (timing && !timing.done) {
      timing.mark("queuedMs");
      timing.count("waits");
      if (this.inFlight !== null) timing.count("busy");
      this.queued.push({ ...waiter, timings: [timing] });
    } else this.queued.push(waiter);
    this.startBatch();
    return waiter.promise;
  }

  /** Bring forward only the queued batch. Its original receipts answer the drain. */
  requestWrite(stillWaiting: () => boolean): void {
    const batch = this.queued[0];
    if (batch === undefined || !stillWaiting()) return;
    if (this.inFlight === null) {
      this.startWrite();
      return;
    }
    // Let the active write's receipts reach their IPC handlers first. If that
    // answered this window, leave the next window's edits on their timer.
    void this.inFlight.then(() => {
      setImmediate(() => {
        if (this.queued[0] === batch && stillWaiting()) this.startWrite();
      });
    });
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
    // Timer context can belong to a different write. Attribute the batch
    // to its actual receipts, once per participating attempt.
    const traces = new Set<LandingWriteTiming>();
    for (const waiter of waiters)
      for (const trace of waiter.timings ?? []) traces.add(trace);
    for (const trace of traces) {
      trace.mark("batchMs");
      trace.count("batches");
      if (waiters.length > 1) trace.count("joinedBatches");
    }
    const publications = [...this.owedPublications.values()];
    const writtenChanges = this.changes;
    const sweepReady = this.landingSweepReady();
    this.dirty = false;
    this.inFlight = this.persist(traces).then(
      () => {
        if (this.retryAttempt > 0)
          this.logger.info?.("[desktop-state] state file saved again", null);
        this.retryAttempt = 0;
        this.unreadable = null;
        for (const listener of this.savedListeners) {
          try {
            listener(writtenChanges, sweepReady);
          } catch (error) {
            this.logger.error(
              "[desktop-state] could not settle a saved window",
              {
                error: loggableError(error),
              },
            );
          }
        }
        for (const waiter of waiters) waiter.resolve();
        for (const publication of publications)
          this.publishSnapshot(publication);
        if (this.recoveryUnwritten) {
          this.recoveryUnwritten = false;
          for (const listener of [...this.recoveredListeners]) listener();
        }
      },
      (err: unknown) => {
        for (const trace of traces) trace.count("failures");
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

  private async persist(
    traces: ReadonlySet<LandingWriteTiming>,
  ): Promise<void> {
    if (this.unread !== null) await this.mergeUnreadFile(this.unread);
    this.pruneLandingRecoveryWrites();
    const owner = this.landingOwner;
    const claims = [...this.pendingLandingClaims];
    const snapshot = this.writtenPayload(claims);
    const matching = [...this.recoveryReceiptCandidates.values()].flatMap(
      ({ candidate, owner }) => {
        const windows =
          owner === null
            ? snapshot.windows
            : (snapshot.landingByAccount?.[owner]?.windows ?? {});
        return containsLandingRecovery(windows, candidate) ? [candidate] : [];
      },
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
    const pending = new Set([
      ...Object.values(written.pendingLandingWrites ?? {}),
      ...Object.values(written.landingByAccount ?? {}).flatMap((section) => [
        ...Object.values(section.pendingLandingWrites ?? {}),
        ...Object.values(section.pendingLineageWrites ?? {}),
      ]),
    ]);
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
    this.writingLanding = {
      sections: written.landingByAccount,
      clearGeneration: written.landingClearGeneration ?? 0,
    };
    try {
      await this.writeWindowFile(
        this.filePath,
        desktopStateFileText(written),
        traces,
      );
    } finally {
      this.writingLanding = null;
    }
    const previousSections = this.durableLandingSections;
    const previousGeneration = this.durableLandingGeneration;
    this.durableLandingSections = written.landingByAccount;
    this.durableLandingGeneration = written.landingClearGeneration ?? 0;
    const sectionsChanged = Object.entries(written.landingByAccount ?? {}).some(
      ([account, section]) =>
        section.lineage !== previousSections?.[account]?.lineage,
    );
    const lineage =
      owner === null
        ? written.landingDraftLineage
        : written.landingByAccount?.[owner]?.lineage;
    const lineageChanged =
      lineage !== undefined && lineage !== this.durableLandingDraftLineage;
    if (
      this.landingIsolated &&
      (sectionsChanged ||
        lineageChanged ||
        previousGeneration !== this.durableLandingGeneration)
    )
      this.landingLineageWaiting = true;
    this.completeLandingClaims(claims);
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
    if (lineageChanged) {
      this.durableLandingDraftLineage = lineage;
    }
    if (
      !this.landingIsolated &&
      (sectionsChanged ||
        lineageChanged ||
        previousGeneration !== this.durableLandingGeneration)
    ) {
      for (const listener of this.landingLineageListeners) listener();
    }
    this.releaseLandingLineageWait();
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

  private async writeWindowFile(
    path: string,
    text: string,
    traces: Iterable<LandingWriteTiming>,
  ): Promise<void> {
    const live = path === this.filePath;
    if (live && savedJsonEquals(this.durableText, text)) {
      for (const trace of traces) trace.count("unchanged");
      return;
    }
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
    if (process.platform !== "win32")
      for (const trace of traces) {
        trace.mark("syncMs");
        trace.count("syncs");
      }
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
        this.durableLegacyStash = read.payload.legacyStash ?? null;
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
    const currentFence = this.clearFence?.clearFence() ?? null;
    if (currentFence !== null) {
      this.admitArchivedLanding();
      if (this.heldLanding !== null) this.judgeHeldLanding();
      else this.rebaseLandingGeneration("stored");
    }
    const admitted = this.admitLandingRows(
      disk.windows,
      disk.landingClearGeneration ?? 0,
      disk.pendingLandingWrites ?? {},
    );
    const recovered: Record<string, PerWindowSnapshot> = {};
    for (const [windowId, snapshot] of Object.entries(admitted)) {
      if (!this.landingIsolated) {
        recovered[windowId] = snapshot;
        continue;
      }
      const eligible =
        currentFence !== null && !this.indexUnread()
          ? (this.recoveredWindowFilter?.(windowId, snapshot) ?? snapshot)
          : snapshot;
      const split = splitLandingSnapshot(eligible);
      if (
        hasLandingRows(eligible) ||
        this.heldLanding?.windows.has(windowId) === true
      )
        this.intakeUnclaimed(windowId, eligible);
      const tasks = taskWindow(split.neutral);
      if (tasks !== undefined) this.unownedTasks[windowId] = tasks;
      recovered[windowId] = emptyWindowAtRevision(split.neutral);
    }
    if (this.landingIsolated) {
      const fence = this.clearFence?.clearFence() ?? null;
      const diskLineage = disk.landingDraftLineage ?? {};
      this.unclaimedLineage = {
        ...(fence === null
          ? diskLineage
          : this.admittedLandingLineage(
              diskLineage,
              disk.landingClearGeneration ?? 0,
              disk.pendingLandingWrites ?? {},
              fence.cutoff,
            )),
        ...this.unclaimedLineage,
      };
    }
    const unchanged = Object.fromEntries(
      Object.entries(recovered).filter(
        ([windowId]) => !changes.windows.has(windowId),
      ),
    );
    const filter = this.recoveredWindowFilter;
    const windows: Record<string, PerWindowSnapshot> =
      filter === null
        ? { ...unchanged }
        : Object.fromEntries(
            Object.entries(unchanged).map(([windowId, snapshot]) => [
              windowId,
              filter(windowId, snapshot),
            ]),
          );
    for (const [windowId, snapshot] of changes.windows) {
      if (snapshot === null) {
        const inDiskSection = Object.entries(disk.landingByAccount ?? {}).some(
          ([owner, section]) =>
            owner !== this.landingOwner &&
            hasStoredLandingWindow(section.windows[windowId]),
        );
        if (
          this.landingIsolated &&
          (this.retainsLandingWindow(windowId) || inDiskSection)
        )
          windows[windowId] = emptyPerWindowSnapshot();
        else delete windows[windowId];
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
    const sections = Object.fromEntries(
      Object.entries(disk.landingByAccount ?? {}).map(([hash, section]) => {
        for (const marker of Object.values(section.pendingLandingWrites ?? {}))
          this.savedIndexWriteIds.add(marker);
        for (const marker of Object.values(section.pendingLineageWrites ?? {}))
          this.savedIndexWriteIds.add(marker);
        const admittedSection =
          currentFence === null
            ? section
            : this.admitLandingSection(
                section,
                disk.landingClearGeneration ?? 0,
                currentFence.cutoff,
              );
        const filteredWindows =
          this.recoveredWindowFilter === null ||
          currentFence === null ||
          this.indexUnread()
            ? admittedSection.windows
            : this.reconcileLandingSection(
                admittedSection.windows,
                this.recoveredWindowFilter,
              );
        if (currentFence === null)
          return [hash, { ...admittedSection, windows: filteredWindows }];
        const {
          pendingLandingWrites: _pending,
          pendingLineageWrites: _lineagePending,
          ...judged
        } = admittedSection;
        return [hash, { ...judged, windows: filteredWindows }];
      }),
    );
    for (const [hash, section] of Object.entries(
      this.payload.landingByAccount ?? {},
    )) {
      const prior = sections[hash];
      const pendingLandingWrites = {
        ...prior?.pendingLandingWrites,
        ...section.pendingLandingWrites,
      };
      const pendingLineageWrites = {
        ...prior?.pendingLineageWrites,
        ...section.pendingLineageWrites,
      };
      sections[hash] = {
        windows: { ...prior?.windows, ...section.windows },
        lineage: { ...prior?.lineage, ...section.lineage },
        ...(Object.keys(pendingLandingWrites).length === 0
          ? {}
          : { pendingLandingWrites }),
        ...(Object.keys(pendingLineageWrites).length === 0
          ? {}
          : { pendingLineageWrites }),
      };
    }
    const { pendingLandingWrites: diskPending, ...diskWithoutPending } = disk;
    const pendingLandingWrites = {
      ...diskPending,
      ...this.payload.pendingLandingWrites,
    };
    const diskLineage =
      currentFence === null
        ? (disk.landingDraftLineage ?? {})
        : this.admittedLandingLineage(
            disk.landingDraftLineage ?? {},
            disk.landingClearGeneration ?? 0,
            diskPending ?? {},
            currentFence.cutoff,
          );
    this.payload = {
      ...diskWithoutPending,
      version: DESKTOP_STATE_VERSION,
      ...(currentFence === null
        ? Object.keys(pendingLandingWrites).length === 0
          ? {}
          : { pendingLandingWrites }
        : { landingClearGeneration: currentFence.generation }),
      windows,
      ownership,
      landingByAccount: sections,
      landingRecoveryWrites: [
        ...(disk.landingRecoveryWrites ?? []),
        ...(this.payload.landingRecoveryWrites ?? []),
      ],
      landingDraftLineage: this.landingIsolated
        ? this.payload.landingDraftLineage
        : applyLandingDraftLineageEdits(
            diskLineage,
            changes.landingLineageEdits,
          ),
    };
    this.admitArchivedLanding();
    this.unread = null;
    this.authoritative = authoritative;
    const owner = this.landingClaimOwner?.() ?? null;
    if (owner !== null)
      void this.claimUnclaimedLanding(owner).catch(() => undefined);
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
          activeLandingDraftId:
            snapshot.activeLandingDraftId ??
            snapshot.landingDrafts.find(
              (draft) =>
                isLandingDraftOpenHere(draft) &&
                isLandingDraftRoute(snapshot.activeRoute, draft.id),
            )?.id ??
            null,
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
      (draft) =>
        draft.id === snapshot.activeLandingDraftId &&
        isLandingDraftOpenHere(draft),
    )
      ? snapshot.activeLandingDraftId
      : null;
    return landingDrafts.length === snapshot.landingDrafts.length &&
      activeLandingDraftId === snapshot.activeLandingDraftId
      ? snapshot
      : { ...snapshot, landingDrafts, activeLandingDraftId };
  }

  private admittedLandingLineage(
    lineage: LandingDraftLineage,
    generation: number,
    pending: Readonly<Record<string, string>>,
    cutoff: number,
  ): LandingDraftLineage {
    const kept = Object.entries(lineage).filter(([id]) => {
      const marker = Object.hasOwn(pending, id) ? pending[id] : undefined;
      return marker === undefined
        ? generation >= cutoff
        : this.clearFence?.indexWriteWasCleared?.(marker) === false;
    });
    return kept.length === Object.keys(lineage).length
      ? lineage
      : Object.fromEntries(kept);
  }

  /** Apply the same Clear fence to inactive sections before any can be mounted. */
  private admitArchivedLanding(): boolean {
    const sectionMarkers = Object.values(
      this.payload.landingByAccount ?? {},
    ).flatMap((section) => [
      ...Object.values(section.pendingLandingWrites ?? {}),
      ...Object.values(section.pendingLineageWrites ?? {}),
    ]);
    for (const marker of sectionMarkers) this.savedIndexWriteIds.add(marker);
    const fence = this.clearFence?.clearFence() ?? null;
    if (fence === null) return false;
    const generation = this.payload.landingClearGeneration ?? 0;
    const pending = this.payload.pendingLandingWrites ?? {};
    if (
      generation >= fence.cutoff &&
      Object.keys(pending).length === 0 &&
      Object.values(this.payload.landingByAccount ?? {}).every(
        (section) =>
          Object.keys(section.pendingLandingWrites ?? {}).length === 0 &&
          Object.keys(section.pendingLineageWrites ?? {}).length === 0,
      )
    )
      return false;
    let changed = false;
    const sections = Object.fromEntries(
      Object.entries(this.payload.landingByAccount ?? {}).map(
        ([hash, section]) => {
          const admitted = this.admitLandingSection(
            section,
            generation,
            fence.cutoff,
          );
          if (admitted !== section) changed = true;
          return [hash, admitted];
        },
      ),
    );
    let windows = this.payload.windows;
    let lineage = this.payload.landingDraftLineage;
    if (this.landingOwnerIndexHeld) {
      const ownerPending =
        this.landingOwner === null
          ? pending
          : (this.payload.landingByAccount?.[this.landingOwner]
              ?.pendingLandingWrites ?? {});
      const admittedLineage = this.admittedLandingLineage(
        lineage ?? {},
        generation,
        this.landingOwner === null
          ? pending
          : (this.payload.landingByAccount?.[this.landingOwner]
              ?.pendingLineageWrites ?? {}),
        fence.cutoff,
      );
      if (admittedLineage !== lineage && lineage !== undefined) changed = true;
      lineage = admittedLineage;
      windows = Object.fromEntries(
        Object.entries(windows).map(([id, snapshot]) => {
          const admitted = this.admittedLandingRows(
            snapshot,
            generation,
            ownerPending,
            fence.cutoff,
          );
          const ids = new Set(admitted.landingDrafts.map((draft) => draft.id));
          const placements =
            admitted.landingPlacements === undefined
              ? undefined
              : retainLandingPlacements(admitted.landingPlacements, ids);
          const activeRoute =
            admitted.activeRoute?.startsWith("/draft/") === true &&
            (admitted.activeLandingDraftId === null ||
              !isLandingDraftRoute(
                admitted.activeRoute,
                admitted.activeLandingDraftId,
              ))
              ? (admitted.neutralActiveRoute ?? null)
              : admitted.activeRoute;
          if (
            admitted === snapshot &&
            activeRoute === admitted.activeRoute &&
            (placements === undefined ||
              (placements.length === admitted.landingPlacements?.length &&
                placements.every(
                  (placement, index) =>
                    placement === admitted.landingPlacements?.[index],
                )))
          )
            return [id, snapshot];
          changed = true;
          return [
            id,
            {
              ...admitted,
              activeRoute,
              ...(placements === undefined
                ? {}
                : { landingPlacements: placements }),
            },
          ];
        }),
      );
    }
    if (changed)
      this.payload = {
        ...this.payload,
        windows,
        landingByAccount: sections,
        landingDraftLineage: lineage,
      };
    // Even when every row survives, a durable rewrite must retire its markers.
    return changed || sectionMarkers.length > 0;
  }

  private admitLandingSection(
    section: AccountLandingSection,
    generation: number,
    cutoff: number,
  ): AccountLandingSection {
    const pending = section.pendingLandingWrites ?? {};
    const lineage = this.admittedLandingLineage(
      section.lineage,
      generation,
      section.pendingLineageWrites ?? {},
      cutoff,
    );
    let changed = lineage !== section.lineage;
    const windows = Object.fromEntries(
      Object.entries(section.windows).map(([id, snapshot]) => {
        const admitted = this.admittedLandingRows(
          snapshot,
          generation,
          pending,
          cutoff,
        );
        const ids = new Set(admitted.landingDrafts.map((draft) => draft.id));
        const placements = retainLandingPlacements(admitted.placements, ids);
        const activeRoute =
          admitted.activeLandingDraftId !== null &&
          isLandingDraftRoute(
            admitted.activeRoute,
            admitted.activeLandingDraftId,
          )
            ? admitted.activeRoute
            : null;
        if (
          admitted === snapshot &&
          placements.length === admitted.placements.length &&
          placements.every(
            (placement, index) => placement === admitted.placements[index],
          ) &&
          activeRoute === admitted.activeRoute
        )
          return [id, snapshot];
        changed = true;
        return [
          id,
          {
            ...admitted,
            activeRoute,
            placements,
          },
        ];
      }),
    );
    return changed ? { ...section, windows, lineage } : section;
  }

  /** Rebase only after each held contribution has been judged at its old fence. */
  private rebaseLandingGeneration(rootRows: "stored" | "merged"): boolean {
    const fence = this.clearFence?.clearFence() ?? null;
    if (fence === null || this.heldLanding !== null) return false;
    const generation = this.payload.landingClearGeneration ?? 0;
    const pending = this.payload.pendingLandingWrites ?? {};
    let changed =
      generation !== fence.generation || Object.keys(pending).length > 0;
    let windows = this.payload.windows;
    let mountedLineage = this.payload.landingDraftLineage;
    if (!this.landingIsolated) {
      // The merge already judged the held rows. Its live rows were created
      // during the hold and do not belong to the old file generation.
      if (rootRows === "stored") {
        windows = this.admitLandingRows(windows, generation, pending);
        if (windows !== this.payload.windows) changed = true;
      }
      if (mountedLineage !== undefined) {
        const admittedLineage = this.admittedLandingLineage(
          mountedLineage,
          generation,
          pending,
          fence.cutoff,
        );
        if (admittedLineage !== mountedLineage) changed = true;
        mountedLineage = admittedLineage;
      }
    }
    const unclaimed: Record<string, PerWindowSnapshot> = {};
    for (const [id, snapshot] of Object.entries(this.unclaimedLanding)) {
      const admitted = this.admittedLandingRows(
        snapshot,
        generation,
        pending,
        fence.cutoff,
      );
      if (admitted !== snapshot) changed = true;
      if (!hasLandingRows(admitted)) continue;
      const split = splitLandingSnapshot(admitted);
      const ids = new Set(admitted.landingDrafts.map((draft) => draft.id));
      unclaimed[id] = {
        ...admitted,
        tabStripLayout: split.neutral.tabStripLayout,
        landingPlacements: retainLandingPlacements(
          split.landing.placements,
          ids,
        ),
        activeRoute:
          admitted.activeLandingDraftId !== null &&
          isLandingDraftRoute(
            admitted.activeRoute,
            admitted.activeLandingDraftId,
          )
            ? admitted.activeRoute
            : split.neutral.activeRoute,
      };
    }
    this.unclaimedLanding = unclaimed;
    const lineage = this.admittedLandingLineage(
      this.unclaimedLineage,
      generation,
      pending,
      fence.cutoff,
    );
    if (lineage !== this.unclaimedLineage) changed = true;
    this.unclaimedLineage = lineage;
    const sections = Object.fromEntries(
      Object.entries(this.payload.landingByAccount ?? {}).map(
        ([id, section]) => {
          const { pendingLandingWrites, pendingLineageWrites, ...rest } =
            section;
          if (
            pendingLandingWrites !== undefined ||
            pendingLineageWrites !== undefined
          )
            changed = true;
          return [id, rest];
        },
      ),
    );
    const { pendingLandingWrites: _pending, ...payload } = this.payload;
    this.payload = {
      ...payload,
      windows,
      ...(mountedLineage === undefined
        ? {}
        : { landingDraftLineage: mountedLineage }),
      ...(this.payload.landingByAccount === undefined
        ? {}
        : { landingByAccount: sections }),
      landingClearGeneration: fence.generation,
    };
    return changed;
  }

  /** The ledger can say now: the held drafts go, or come back. */
  private judgeHeldLanding(): void {
    const held = this.heldLanding;
    const fence = this.clearFence?.clearFence() ?? null;
    if (held === null || fence === null) return;
    this.unclaimedLineage = this.admittedLandingLineage(
      this.unclaimedLineage,
      held.generation,
      held.pending,
      fence.cutoff,
    );
    const restored = new Map<string, readonly string[]>();
    for (const windowId of held.windows.keys()) {
      if (this.heldLandingRoute(windowId) !== undefined)
        restored.set(windowId, []);
    }
    this.heldLanding = null;
    const windows = { ...this.payload.windows };
    for (const [windowId, heldRows] of held.windows) {
      const current = windows[windowId] ?? emptyPerWindowSnapshot();
      const rows = this.admittedLandingRows(
        heldRows,
        held.generation,
        held.pending,
        fence.cutoff,
      );
      if (this.landingIsolated) {
        const prior =
          this.unclaimedLanding[windowId] ?? emptyPerWindowSnapshot();
        const present = new Set(prior.landingDrafts.map(({ id }) => id));
        const added = rows.landingDrafts.filter(({ id }) => !present.has(id));
        if (added.length === 0 && prior.landingDrafts.length === 0) {
          delete this.unclaimedLanding[windowId];
          continue;
        }
        this.intakeUnclaimed(windowId, {
          ...prior,
          landingDrafts: added,
          activeLandingDraftId:
            prior.activeLandingDraftId ?? rows.activeLandingDraftId,
        });
        restored.set(
          windowId,
          added.map(({ id }) => id),
        );
        continue;
      }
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
    this.payload = {
      ...this.payload,
      windows,
      pendingLandingWrites: {
        ...held.pending,
        ...this.payload.pendingLandingWrites,
      },
    };
    this.rebaseLandingGeneration("merged");
    void this.scheduleWrite().catch(() => undefined);
    for (const listener of this.landingRestoreListeners)
      listener(restored, false);
  }

  /** A clear the ledger holds removed every landing draft written before it. */
  private dropLandingRows(): void {
    const wasHeld = this.heldLanding !== null;
    this.heldLanding = null;
    const hadUnclaimed =
      Object.keys(this.unclaimedLanding).length > 0 ||
      Object.keys(this.unclaimedLineage).length > 0 ||
      this.pendingLandingClaims.length > 0;
    this.unclaimedLanding = {};
    this.unclaimedLineage = {};
    this.pendingLandingClaims = [];
    const windows = Object.fromEntries(
      Object.entries(this.payload.windows).map(([id, snapshot]) => [
        id,
        clearLandingSnapshot(snapshot),
      ]),
    );
    if (this.unread !== null) {
      for (const [windowId, snapshot] of this.unread.windows) {
        if (snapshot !== null)
          this.unread.windows.set(windowId, clearLandingSnapshot(snapshot));
      }
    }
    const changed =
      Object.entries(windows).some(
        ([id, snapshot]) => snapshot !== this.payload.windows[id],
      ) ||
      Object.keys(this.payload.landingByAccount ?? {}).length > 0 ||
      Object.keys(this.payload.landingDraftLineage ?? {}).length > 0;
    const generation =
      this.clearFence?.clearFence()?.generation ??
      this.payload.landingClearGeneration ??
      0;
    const generationChanged =
      generation !== (this.payload.landingClearGeneration ?? 0);
    const { pendingLandingWrites: _pending, ...payload } = this.payload;
    this.payload = {
      ...payload,
      windows,
      landingByAccount: sectionTasks(this.payload.landingByAccount ?? {}),
      landingDraftLineage: {},
      landingClearGeneration: generation,
    };
    if (wasHeld || hadUnclaimed || changed || generationChanged)
      void this.scheduleWrite().catch(() => undefined);
  }

  /**
   * The payload as written now, in the same step that reads the ledger's
   * generation for it: a write taken before a clear is stamped before it.
   * Held drafts are written back under the generation they were read with.
   */
  private writtenPayload(
    claims: readonly PendingLandingClaim[],
  ): DesktopStatePayload {
    const payload = this.writtenPayloadWithHeldRows();
    if (!this.landingIsolated) return payload;
    const windows: Record<string, PerWindowSnapshot> = {};
    const owner = this.landingOwner;
    const section =
      owner === null ? undefined : payload.landingByAccount?.[owner];
    const landing = { ...section?.windows };
    for (const id of new Set([
      ...Object.keys(payload.windows),
      ...Object.keys(this.unownedTasks),
      ...Object.keys(this.unclaimedLanding),
      ...Object.values(payload.landingByAccount ?? {}).flatMap((section) =>
        Object.entries(section.windows).flatMap(([id, landing]) =>
          hasStoredLandingWindow(landing) ? [id] : [],
        ),
      ),
      ...claims.flatMap((claim) => Object.keys(claim.windows)),
    ])) {
      const live = this.payload.windows[id] ?? emptyPerWindowSnapshot();
      const split = splitAccountWindow(live);
      const unowned = { ...split.neutral, ...this.unownedTasks[id] };
      if (owner !== null) {
        if (hasStoredLandingWindow(split.landing))
          landing[id] = this.landingOwnerIndexHeld
            ? mergeLandingWindow(split.landing, landing[id] ?? split.landing)
            : split.landing;
        else if (!this.landingOwnerIndexHeld) delete landing[id];
      }
      const legacy = this.unclaimedLanding[id];
      const held = this.heldLanding?.windows.get(id);
      const legacyRows = legacy?.landingDrafts ?? [];
      const legacyIds = new Set(legacyRows.map((row) => row.id));
      const rows = [
        ...legacyRows,
        ...(held?.landingDrafts ?? []).filter((row) => !legacyIds.has(row.id)),
      ];
      const selected = [
        legacy?.activeLandingDraftId,
        held?.activeLandingDraftId,
      ].find(
        (candidate) =>
          candidate != null &&
          rows.some(
            (row) => row.id === candidate && isLandingDraftOpenHere(row),
          ),
      );
      windows[id] =
        legacy === undefined && held === undefined
          ? unowned
          : {
              ...unowned,
              landingDrafts: rows,
              activeLandingDraftId: selected ?? null,
              landingPlacements:
                legacy === undefined
                  ? []
                  : retainLandingPlacements(
                      splitLandingSnapshot(legacy).landing.placements,
                      new Set(rows.map((row) => row.id)),
                    ),
            };
    }
    const sections = { ...payload.landingByAccount };
    if (owner !== null)
      sections[owner] = {
        ...section,
        windows: landing,
        lineage: this.landingOwnerIndexHeld
          ? { ...section?.lineage, ...payload.landingDraftLineage }
          : (payload.landingDraftLineage ?? {}),
      };
    for (const claim of claims) {
      const windows =
        owner !== null && claim.owner !== owner
          ? claim.windows
          : keepNeutralSelection(claim.windows, payload.windows);
      sections[claim.owner] = mergeLandingClaim(sections[claim.owner], {
        ...claim,
        windows,
      });
    }
    if (owner !== null && this.landingOwnerIndexHeld) {
      const owned = sections[owner];
      if (owned !== undefined) {
        const ownedWindows = { ...owned.windows };
        for (const [id, live] of Object.entries(this.payload.windows)) {
          const saved = ownedWindows[id];
          if (saved !== undefined && isSelectedNeutralRoute(live.activeRoute))
            ownedWindows[id] = { ...saved, activeRoute: null };
        }
        sections[owner] = { ...owned, windows: ownedWindows };
      }
    }
    return {
      ...payload,
      windows,
      ownership: [],
      landingDraftLineage: this.unclaimedLineage,
      landingByAccount: sections,
    };
  }

  private completeLandingClaims(claims: readonly PendingLandingClaim[]): void {
    if (!claims.some((claim) => this.pendingLandingClaims.includes(claim)))
      return;
    const restored = new Map<string, readonly string[]>();
    let mountedClaim: string | null = null;
    const sections = { ...this.payload.landingByAccount };
    const windows = { ...this.payload.windows };
    let lineage = this.payload.landingDraftLineage ?? {};
    for (const claim of claims) {
      if (!this.pendingLandingClaims.includes(claim)) continue;
      this.pendingLandingClaims = this.pendingLandingClaims.filter(
        (entry) => entry !== claim,
      );
      sections[claim.owner] = mergeLandingClaim(
        sections[claim.owner],
        this.landingOwner === null
          ? {
              ...claim,
              windows: keepNeutralSelection(claim.windows, windows),
            }
          : claim,
      );
      for (const id of Object.keys(claim.windows))
        windows[id] ??= emptyPerWindowSnapshot();
      if (this.landingOwner !== claim.owner) continue;
      mountedClaim = claim.owner;
      lineage = { ...claim.lineage, ...lineage };
      for (const [id, incoming] of Object.entries(claim.windows)) {
        const current = windows[id] ?? emptyPerWindowSnapshot();
        const existing = splitLandingSnapshot(current).landing;
        const present = new Set(
          existing.landingDrafts.map((draft) => draft.id),
        );
        const merged = mergeLandingWindow(existing, incoming);
        windows[id] = {
          ...current,
          revision: (current.revision ?? 0) + 1,
          landingDrafts: merged.landingDrafts,
          activeLandingDraftId: merged.activeLandingDraftId,
          neutralActiveRoute:
            current.neutralActiveRoute ??
            (current.activeRoute?.startsWith("/draft/") === true
              ? null
              : (current.activeRoute ?? null)),
          activeRoute: isSelectedNeutralRoute(current.activeRoute)
            ? current.activeRoute
            : (merged.activeRoute ?? current.activeRoute),
          landingPlacements: merged.placements,
        };
        restored.set(id, [
          ...new Set([
            ...(restored.get(id) ?? []),
            ...incoming.landingDrafts
              .filter((draft) => !present.has(draft.id))
              .map((draft) => draft.id),
          ]),
        ]);
      }
    }
    this.payload = {
      ...this.payload,
      windows,
      landingByAccount: sections,
      landingDraftLineage: lineage,
    };
    if (restored.size > 0)
      for (const listener of this.landingRestoreListeners)
        listener(restored, true);
    if (mountedClaim !== null)
      for (const listener of this.landingClaimListeners) listener(mountedClaim);
  }

  private writtenPayloadWithHeldRows(): DesktopStatePayload {
    const held = this.heldLanding;
    if (held !== null) {
      const windows = { ...this.payload.windows };
      const pending = new Map(
        Object.entries({
          ...held.pending,
          ...this.payload.pendingLandingWrites,
        }),
      );
      if (held.startupIndexUnread && !this.landingIsolated) {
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
      const rows = this.landingIsolated
        ? [...held.windows.values(), ...Object.values(this.unclaimedLanding)]
        : Object.values(windows);
      const pendingLandingWrites = Object.fromEntries(
        [
          ...rows.flatMap((snapshot) =>
            snapshot.landingDrafts.map(({ id }) => id),
          ),
          ...Object.keys(this.unclaimedLineage),
          ...(!this.landingIsolated
            ? Object.keys(this.payload.landingDraftLineage ?? {})
            : []),
        ].flatMap((key) => {
          const marker = pending.get(key);
          return marker === undefined ? [] : [[key, marker] as const];
        }),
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
    // A mounted section can remain unjudged after the index becomes readable;
    // its original generation and pending markers still govern that image.
    if (this.landingOwnerIndexHeld) return this.payload;
    const fence = this.clearFence?.clearFence() ?? null;
    if (fence === null) return this.payload;
    const { pendingLandingWrites: _pending, ...payload } = this.payload;
    const landingByAccount =
      this.payload.landingByAccount === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(this.payload.landingByAccount).map(
              ([owner, section]) => {
                const {
                  pendingLandingWrites: _pending,
                  pendingLineageWrites: _lineagePending,
                  ...rest
                } = section;
                return [owner, rest];
              },
            ),
          );
    return {
      ...payload,
      landingByAccount,
      landingClearGeneration: fence.generation,
    };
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
    let payload: DesktopStatePayload;
    try {
      payload = parseDesktopStatePayload(parsed);
    } catch (error) {
      return { kind: "error", error };
    }
    const lineage = payload.landingDraftLineage ?? {};
    const savedRows = new Set(
      Object.values(payload.windows).flatMap((snapshot) =>
        snapshot.landingDrafts.map(({ id }) => id),
      ),
    );
    const settled = settleSavedLandingUndoOffers(lineage, savedRows);
    let settledUndo = settled !== lineage;
    const sections = Object.fromEntries(
      Object.entries(payload.landingByAccount ?? {}).map(([hash, section]) => {
        const rows = new Set(
          Object.values(section.windows).flatMap(({ landingDrafts }) =>
            landingDrafts.map(({ id }) => id),
          ),
        );
        const next = settleSavedLandingUndoOffers(section.lineage, rows);
        if (next !== section.lineage) settledUndo = true;
        return [hash, { ...section, lineage: next }];
      }),
    );
    return !settledUndo
      ? { kind: "payload", payload, text: raw, settledUndo: false }
      : {
          kind: "payload",
          payload: {
            ...payload,
            landingDraftLineage: settled,
            landingByAccount: sections,
          },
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

function locateLandingDraft(
  windows: Readonly<Record<string, LandingRows>>,
  draftId: string,
  mirror: StagedLandingMirror | null,
): LocatedLandingDraft | "duplicate" | null {
  let found: LocatedLandingDraft | null = null;
  for (const [windowId, snapshot] of Object.entries(windows)) {
    for (const draft of snapshot.landingDrafts) {
      if (draft.id !== draftId || mirror?.(windowId, draft)) continue;
      if (found !== null) return "duplicate";
      found = { windowId, draft };
    }
  }
  return found;
}

/** Only the exact document in the serialized window batch can establish an offer. */
function containsLandingRecovery(
  windows: Readonly<Record<string, LandingRows>>,
  {
    windowId,
    draftId,
    fingerprint,
  }: Pick<
    LandingRecoveryReceiptCandidate,
    "windowId" | "draftId" | "fingerprint"
  >,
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

/** The rows a closing window keeps: its own, else its account section's. */
function keptLandingRows(
  live: AccountLandingWindow,
  saved: AccountLandingWindow | undefined,
): AccountLandingWindow | null {
  if (live.landingDrafts.length > 0) return live;
  return saved !== undefined && saved.landingDrafts.length > 0 ? saved : null;
}

/** What a Clear leaves of a section: its task tabs, no drafts. */
function accountSectionTasks(
  section: AccountLandingSection,
): AccountLandingSection | undefined {
  const windows: Record<string, AccountLandingWindow> = {};
  for (const [id, { tasks }] of Object.entries(section.windows))
    if (showsTasks(tasks))
      windows[id] = {
        tasks,
        landingDrafts: [],
        activeLandingDraftId: null,
        activeRoute: null,
        placements: [],
      };
  return Object.keys(windows).length > 0 ? { windows, lineage: {} } : undefined;
}

/** What a Clear leaves of each account's section: its task tabs, no drafts. */
function sectionTasks(
  sections: Readonly<Record<string, AccountLandingSection>>,
): Record<string, AccountLandingSection> {
  const kept: Record<string, AccountLandingSection> = {};
  for (const [hash, section] of Object.entries(sections)) {
    const tasks = accountSectionTasks(section);
    if (tasks !== undefined) kept[hash] = tasks;
  }
  return kept;
}

function emptyWindowAtRevision(snapshot: PerWindowSnapshot): PerWindowSnapshot {
  return { ...emptyPerWindowSnapshot(), revision: snapshot.revision ?? 0 };
}

function showsTasks(tasks: TaskWindow | undefined): tasks is TaskWindow {
  return (
    tasks !== undefined &&
    (tasks.epicTabs.length > 0 ||
      stripShowsTabs(tasks.tabStripLayout) ||
      tasks.activeRoute != null)
  );
}

/**
 * A window's own tasks with the held ones it lacks added after them, the
 * person's selection kept; the held ones alone when it has no task or strip tab.
 */
function withHeldTabs(
  own: TaskWindow,
  held: TaskWindow | undefined,
): TaskWindow {
  if (
    held === undefined ||
    (own.epicTabs.length === 0 && !stripShowsTabs(own.tabStripLayout))
  )
    return held ?? own;
  const ids = new Set(own.epicTabs.map(({ id }) => id));
  const added = held.epicTabs.filter(({ id }) => !ids.has(id));
  return {
    ...own,
    epicTabs: [...own.epicTabs, ...added],
    canvasByTabId: { ...held.canvasByTabId, ...own.canvasByTabId },
    tabStripLayout: appendTaskTabItems(
      own.tabStripLayout ?? null,
      held.tabStripLayout ?? null,
      new Set(added.map(({ id }) => id)),
      {
        epicTabIds: own.epicTabs.map(({ id }) => id),
        activeTabId: own.activeTabId,
      },
    ),
  };
}

function taskWindow(snapshot: PerWindowSnapshot): TaskWindow | undefined {
  const { epicTabs, activeTabId, canvasByTabId, tabStripLayout, activeRoute } =
    snapshot;
  return epicTabs.length ||
    activeTabId !== null ||
    Object.keys(canvasByTabId).length ||
    tabStripLayout != null ||
    activeRoute != null
    ? { epicTabs, activeTabId, canvasByTabId, tabStripLayout, activeRoute }
    : undefined;
}

function splitAccountWindow(snapshot: PerWindowSnapshot): {
  readonly neutral: PerWindowSnapshot;
  readonly landing: AccountLandingWindow;
} {
  const { neutral, landing } = splitLandingSnapshot(snapshot);
  return {
    neutral: emptyWindowAtRevision(snapshot),
    landing: { ...landing, tasks: taskWindow(neutral) },
  };
}

function splitLandingSnapshot(snapshot: PerWindowSnapshot): {
  readonly neutral: PerWindowSnapshot;
  readonly landing: AccountLandingWindow;
} {
  snapshot = clearClosedLandingSelection(snapshot);
  const { landingPlacements, neutralActiveRoute, ...rest } = snapshot;
  const layout =
    landingPlacements === undefined
      ? projectLandingLayout(snapshot.tabStripLayout ?? null)
      : {
          layout: snapshot.tabStripLayout ?? null,
          placements: landingPlacements,
        };
  const draftRoute = snapshot.activeRoute?.startsWith("/draft/") === true;
  return {
    neutral: {
      ...rest,
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: layout.layout,
      activeRoute:
        neutralActiveRoute !== undefined
          ? neutralActiveRoute?.startsWith("/draft/") === true
            ? null
            : neutralActiveRoute
          : draftRoute
            ? null
            : snapshot.activeRoute,
    },
    landing: {
      landingDrafts: snapshot.landingDrafts,
      activeLandingDraftId: snapshot.activeLandingDraftId,
      activeRoute: draftRoute ? (snapshot.activeRoute ?? null) : null,
      placements: layout.placements,
    },
  };
}

function isSelectedNeutralRoute(route: string | null | undefined): boolean {
  return route != null && route !== "/" && !route.startsWith("/draft/");
}

/** A route the window selected outside drafts wins over a claimed draft route. */
function keepNeutralSelection(
  claimed: Readonly<Record<string, AccountLandingWindow>>,
  windows: Readonly<Record<string, PerWindowSnapshot>>,
): Readonly<Record<string, AccountLandingWindow>> {
  return Object.fromEntries(
    Object.entries(claimed).map(([id, incoming]) => [
      id,
      isSelectedNeutralRoute(windows[id]?.activeRoute)
        ? { ...incoming, activeRoute: null }
        : incoming,
    ]),
  );
}

function mayHavePendingLandingSelection(
  draftId: string | null | undefined,
  drafts: readonly PerWindowLandingDraft[],
): boolean {
  if (draftId == null) return false;
  const draft = drafts.find(({ id }) => id === draftId);
  return draft === undefined || isLandingDraftOpenHere(draft);
}

function mergeLandingWindow(
  current: AccountLandingWindow | undefined,
  incoming: AccountLandingWindow,
): AccountLandingWindow {
  current ??= {
    landingDrafts: [],
    activeLandingDraftId: null,
    activeRoute: null,
    placements: [],
  };
  const ids = new Set(current.landingDrafts.map(({ id }) => id));
  const drafts = [
    ...current.landingDrafts,
    ...incoming.landingDrafts.filter(({ id }) => !ids.has(id)),
  ];
  const selected =
    [current.activeLandingDraftId, incoming.activeLandingDraftId].find(
      (id) =>
        id !== null &&
        drafts.some((row) => row.id === id && isLandingDraftOpenHere(row)),
    ) ?? null;
  const route =
    selected === current.activeLandingDraftId
      ? current.activeRoute
      : incoming.activeRoute;
  const placementIds = new Set(
    current.placements.flatMap((entry) =>
      isRecord(entry) && isRecord(entry.ref) && typeof entry.ref.id === "string"
        ? [entry.ref.id]
        : [],
    ),
  );
  return {
    tasks: current.tasks ?? incoming.tasks,
    landingDrafts: drafts,
    activeLandingDraftId: selected,
    activeRoute:
      selected === null || (route === null && incoming.activeRoute === null)
        ? null
        : buildDraftInitialRoute(selected),
    placements: [
      ...current.placements,
      ...incoming.placements.filter(
        (entry) =>
          !isRecord(entry) ||
          !isRecord(entry.ref) ||
          typeof entry.ref.id !== "string" ||
          !placementIds.has(entry.ref.id),
      ),
    ],
  };
}

function mergeLandingClaim(
  section: AccountLandingSection | undefined,
  claim: PendingLandingClaim,
): AccountLandingSection {
  const windows = { ...section?.windows };
  for (const [id, incoming] of Object.entries(claim.windows))
    windows[id] = mergeLandingWindow(windows[id], incoming);
  return {
    ...section,
    windows,
    lineage: { ...claim.lineage, ...section?.lineage },
  };
}

function withoutLandingDrafts(snapshot: PerWindowSnapshot): PerWindowSnapshot {
  snapshot = clearClosedLandingSelection(snapshot);
  return {
    ...snapshot,
    revision: (snapshot.revision ?? 0) + 1,
    landingDrafts: [],
    activeLandingDraftId: null,
  };
}

function clearLandingSnapshot(snapshot: PerWindowSnapshot): PerWindowSnapshot {
  const { neutral, landing } = splitLandingSnapshot(snapshot);
  if (
    !hasLandingRows(snapshot) &&
    landing.placements.length === 0 &&
    landing.activeRoute === null &&
    !projectLandingLayout(snapshot.tabStripLayout ?? null).hasDraft
  )
    return snapshot;
  return { ...neutral, revision: (snapshot.revision ?? 0) + 1 };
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
  return {
    windows: new Map(),
    ownership: false,
    landingLineageEdits: [],
  };
}

function recoverWindowArchive(raw: string): DesktopStatePayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = recoverJsonProperties(raw, []);
  }
  return parseDesktopStatePayload(parsed);
}

/**
 * The file as saved, marked `severalDraftTabs`: the open drafts of its account
 * sections are tabs the person opened, and the next read keeps every one. A
 * file without the mark can hold a tab for every draft the account had, so
 * its sections are read with one open draft per window.
 */
function desktopStateFileText(payload: DesktopStatePayload): string {
  return JSON.stringify({ ...payload, severalDraftTabs: true }, null, 2);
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
  if ("landingByAccount" in obj && !isRecord(obj.landingByAccount))
    throw new Error("Saved account drafts are unreadable");
  const lineage = landingDraftLineageSchema.safeParse(
    obj.landingDraftLineage,
  ).data;
  return {
    version: DESKTOP_STATE_VERSION,
    windows: parseWindowSnapshots(obj.windows),
    ownership: parseOwnershipEntries(obj.ownership),
    ...(isRecord(obj.landingByAccount)
      ? {
          landingByAccount: parseLandingAccounts(
            obj.landingByAccount,
            obj.severalDraftTabs === true,
          ),
        }
      : {}),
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

function parseLandingAccounts(
  value: Record<string, unknown>,
  severalDraftTabs: boolean,
): Readonly<Record<string, AccountLandingSection>> {
  return Object.fromEntries(
    Object.entries(value).flatMap(([hash, raw]) => {
      if (!isRecord(raw) || !isRecord(raw.windows))
        throw new Error("Saved account drafts are unreadable");
      const windows = Object.fromEntries(
        Object.entries(raw.windows).flatMap(([id, entry]) => {
          if (!isRecord(entry) || !Array.isArray(entry.landingDrafts))
            throw new Error("Saved account drafts are unreadable");
          const snapshot = parsePerWindowSnapshot(entry);
          const placements = parseJsonValue(entry.placements);
          if (
            snapshot.landingDrafts.length !== entry.landingDrafts.length ||
            !Array.isArray(placements) ||
            (entry.activeRoute != null && typeof entry.activeRoute !== "string")
          )
            throw new Error("Saved account drafts are unreadable");
          const landing = {
            landingDrafts: snapshot.landingDrafts,
            activeLandingDraftId: snapshot.activeLandingDraftId,
            activeRoute: snapshot.activeRoute ?? null,
            tasks: isRecord(entry.tasks)
              ? taskWindow(parsePerWindowSnapshot(entry.tasks))
              : undefined,
            placements: Array.isArray(placements) ? placements : [],
          };
          return [
            [
              id,
              severalDraftTabs
                ? landing
                : keepFrontLandingDraftOpen(selectRoutedLandingDraft(landing)),
            ],
          ];
        }),
      );
      const lineage = landingDraftLineageSchema.safeParse(raw.lineage);
      if (!lineage.success)
        throw new Error("Saved account draft lineage is unreadable");
      if (
        raw.pendingLandingWrites !== undefined &&
        (!isRecord(raw.pendingLandingWrites) ||
          Object.values(raw.pendingLandingWrites).some(
            (marker) =>
              typeof marker !== "string" ||
              !PENDING_INDEX_WRITE_ID.test(marker),
          ))
      )
        throw new Error("Saved account draft markers are unreadable");
      if (
        raw.pendingLineageWrites !== undefined &&
        (!isRecord(raw.pendingLineageWrites) ||
          Object.values(raw.pendingLineageWrites).some(
            (marker) =>
              typeof marker !== "string" ||
              !PENDING_INDEX_WRITE_ID.test(marker),
          ))
      )
        throw new Error("Saved account lineage markers are unreadable");
      return [
        [
          hash,
          {
            windows,
            lineage: lineage.data,
            ...(isRecord(raw.pendingLandingWrites)
              ? {
                  pendingLandingWrites: Object.fromEntries(
                    Object.entries(raw.pendingLandingWrites).flatMap(
                      ([id, marker]) =>
                        typeof marker === "string"
                          ? [[id, marker] as const]
                          : [],
                    ),
                  ),
                }
              : {}),
            ...(isRecord(raw.pendingLineageWrites)
              ? {
                  pendingLineageWrites: Object.fromEntries(
                    Object.entries(raw.pendingLineageWrites).flatMap(
                      ([id, marker]) =>
                        typeof marker === "string"
                          ? [[id, marker] as const]
                          : [],
                    ),
                  ),
                }
              : {}),
          },
        ],
      ];
    }),
  );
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
  const placements = parseJsonValue(obj.landingPlacements);
  if ("landingPlacements" in obj && !Array.isArray(placements))
    throw new Error("Saved draft placements are unreadable");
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
    ...(Array.isArray(placements) ? { landingPlacements: placements } : {}),
    tabStripLayout: withoutRetiredLayoutFields(
      parseJsonValue(obj.tabStripLayout) ?? null,
    ),
    activeRoute: typeof obj.activeRoute === "string" ? obj.activeRoute : null,
  };
}

/**
 * A saved tab layout without the personal groups and per-tab group choices
 * older builds kept in it. Nothing reads them any more, and they name the
 * account that saved them, so they are dropped as a snapshot loads - before
 * any renderer, or the next account, can see them - and leave the file at the
 * next save.
 */
function withoutRetiredLayoutFields(
  layout: JsonValue | null,
): JsonValue | null {
  if (!isRecord(layout)) return layout;
  const { groups: _groups, customizations: _customizations, ...rest } = layout;
  return rest;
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
          reconcileTaskTabLayout(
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
            openTabIds,
          ),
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
