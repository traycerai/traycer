import type {
  BrowserViewNativeTabCapability,
  BrowserViewNativeTabKey,
} from "@traycer-clients/shared/platform/browser-view";
import type { BrowserStorageState } from "@traycer/protocol/host/browser/contracts";
import { describeLogError, log } from "../../app/logger";
import {
  pendingBrowserViewPartitionRelease,
  type BrowserSessionProfile,
} from "../browser-session";
import type {
  BrowserViewEnsureTab,
  BrowserViewGuestAttachRequest,
  BrowserViewGuestAttachResult,
  BrowserViewNativeTabTransfer,
  BrowserViewWebContents,
} from "../browser-view-port";
import { browserLocalStorageSeedScript } from "../storage/browser-storage-state";
import type {
  BrowserViewEntry,
  BrowserViewNativeIdentity,
} from "./browser-view-entry";
import {
  nativeBrowserSessionKey as nativeSessionKey,
  nativeBrowserViewGuestKey as nativeGuestKey,
  type BrowserViewEntryRegistry,
} from "./browser-view-entry-registry";
import type { BrowserViewWindowAttachment } from "./browser-view-window-attachment";
import type { BrowserViewDebugSessions } from "./debug-session-for";
import { NativeBrowserViewLifecycle } from "./native-browser-view-lifecycle";

interface BrowserViewProvisioningOptions {
  readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
  readonly windows: BrowserViewWindowAttachment;
  readonly debugSessions: BrowserViewDebugSessions;
  readonly resolvePartition: (
    input: BrowserViewEnsureTab,
  ) => string | Promise<string>;
  readonly createEntryFromWebContents: (
    requestedUrl: string,
    identity: BrowserViewNativeIdentity,
    profile: BrowserSessionProfile,
    partition: string,
    webContents: BrowserViewWebContents,
  ) => BrowserViewEntry;
  readonly attachRendererGuest: (
    windowId: string,
    request: BrowserViewGuestAttachRequest,
  ) => BrowserViewGuestAttachResult;
  readonly releaseRendererGuest: (
    registrationId: string,
    windowId: string,
  ) => void;
  readonly seedStorageState: (
    input: BrowserViewEnsureTab,
    webContents: BrowserViewWebContents,
    isWanted: () => boolean,
  ) => Promise<BrowserStorageState | null>;
  readonly seedIsStale: (
    input: BrowserViewEnsureTab,
    webContents: BrowserViewWebContents,
  ) => boolean;
  /** Subscribes to every removal of a site this desktop makes. */
  readonly subscribeSiteRemovals: (listener: () => void) => () => void;
  readonly closeEntry: (entry: BrowserViewEntry) => Promise<void>;
  /**
   * Retry the release skipped for a failed replacement. Registered siblings
   * still keep the partition.
   */
  readonly releaseIsolatedSessionStorage: (entry: BrowserViewEntry) => void;
  readonly navigate: (entry: BrowserViewEntry, url: string) => Promise<void>;
  readonly emitStatus: (entry: BrowserViewEntry) => void;
  /** The manager owns the transfer listeners. */
  readonly notifyNativeTabTransferred: (
    transfer: BrowserViewNativeTabTransfer,
  ) => void;
}

/**
 * Provision the host's guest and settle its lifecycle independently of the
 * caller's tile.
 */
export class BrowserViewProvisioning {
  private readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
  private readonly windows: BrowserViewWindowAttachment;
  private readonly debugSessions: BrowserViewDebugSessions;
  private readonly resolvePartition: (
    input: BrowserViewEnsureTab,
  ) => string | Promise<string>;
  private readonly createEntryFromWebContents: (
    requestedUrl: string,
    identity: BrowserViewNativeIdentity,
    profile: BrowserSessionProfile,
    partition: string,
    webContents: BrowserViewWebContents,
  ) => BrowserViewEntry;
  private readonly attachRendererGuest: (
    windowId: string,
    request: BrowserViewGuestAttachRequest,
  ) => BrowserViewGuestAttachResult;
  private readonly releaseRendererGuest: (
    registrationId: string,
    windowId: string,
  ) => void;
  private readonly seedStorageState: (
    input: BrowserViewEnsureTab,
    webContents: BrowserViewWebContents,
    isWanted: () => boolean,
  ) => Promise<BrowserStorageState | null>;
  private readonly seedIsStale: (
    input: BrowserViewEnsureTab,
    webContents: BrowserViewWebContents,
  ) => boolean;
  private readonly subscribeSiteRemovals: (listener: () => void) => () => void;
  private readonly seededInputs = new WeakMap<
    BrowserViewEntry,
    BrowserViewEnsureTab
  >();
  private readonly closeEntry: (entry: BrowserViewEntry) => Promise<void>;
  private readonly releaseIsolatedSessionStorage: (
    entry: BrowserViewEntry,
  ) => void;
  private readonly navigate: (
    entry: BrowserViewEntry,
    url: string,
  ) => Promise<void>;
  private readonly emitStatus: (entry: BrowserViewEntry) => void;
  private readonly notifyNativeTabTransferred: (
    transfer: BrowserViewNativeTabTransfer,
  ) => void;
  /**
   * Occupies a guest key for the whole async mint so a same-window second
   * ensure joins the in-flight incarnation. A later ensure from a different
   * window supersedes that mint instead of inheriting its guest.
   */
  private readonly inFlightEnsures = new Map<string, InFlightEnsure>();
  /**
   * Keep skipped isolated releases by session because all its tabs share one
   * partition. A third window may supersede a replacement without knowing
   * which entry skipped release. Any entry from the session can supply it.
   *
   * Wait for sibling ensures too. Before onAttached, their guests are
   * invisible to the registry and a release could clear their partition.
   */
  private readonly owedIsolatedReleases = new Map<string, BrowserViewEntry>();

  constructor(options: BrowserViewProvisioningOptions) {
    this.entries = options.entries;
    this.windows = options.windows;
    this.debugSessions = options.debugSessions;
    this.resolvePartition = options.resolvePartition;
    this.createEntryFromWebContents = options.createEntryFromWebContents;
    this.attachRendererGuest = options.attachRendererGuest;
    this.releaseRendererGuest = options.releaseRendererGuest;
    this.seedStorageState = options.seedStorageState;
    this.seedIsStale = options.seedIsStale;
    this.subscribeSiteRemovals = options.subscribeSiteRemovals;
    this.closeEntry = options.closeEntry;
    this.releaseIsolatedSessionStorage = options.releaseIsolatedSessionStorage;
    this.navigate = options.navigate;
    this.emitStatus = options.emitStatus;
    this.notifyNativeTabTransferred = options.notifyNativeTabTransferred;
  }

  ensureTab(
    windowId: string,
    input: BrowserViewEnsureTab,
  ): Promise<BrowserViewNativeTabCapability> {
    const startedAt = Date.now();
    const guestKey = nativeGuestKey(input);
    const existing = this.entries.getGuest(guestKey);
    if (existing !== undefined) {
      if (existing.closePromise !== null) {
        return existing.closePromise.then(() =>
          this.ensureTab(windowId, input),
        );
      }
      if (existing.identity.lifecycleWindowId !== windowId) {
        return this.replaceNativeGuestForWindow(
          guestKey,
          existing,
          windowId,
          input,
        );
      }
      return this.restoreExistingNativeTab(windowId, input, existing);
    }
    const inFlight = this.inFlightEnsures.get(guestKey);
    if (inFlight !== undefined) {
      if (inFlight.windowId === windowId) return inFlight.promise;
      this.supersedeInFlightEnsure(guestKey, inFlight);
    }

    logEnsureStage(input, startedAt, "manager_started", "started", null);
    const lifecycle = new NativeBrowserViewLifecycle();
    const sessionKey = nativeSessionKey(input);
    const record: InFlightEnsure = {
      windowId,
      sessionKey,
      registrationId: null,
      entry: null,
      lifecycle,
      promise: lifecycle.provisioned,
    };
    // Record before minting so even guests waiting for a partition clear defer
    // release and synchronous failures follow the same cleanup path.
    this.inFlightEnsures.set(guestKey, record);
    void record.promise
      .finally(() => {
        if (this.inFlightEnsures.get(guestKey) === record) {
          this.inFlightEnsures.delete(guestKey);
        }
        // Even a failed or superseded ensure may be the last one holding
        // up the session's deferred release.
        this.settleOwedIsolatedRelease(record.sessionKey);
      })
      .catch(() => undefined);
    try {
      const resolved = this.resolvePartition(input);
      if (typeof resolved === "string") {
        this.scheduleGuestBirthWithPartition(
          guestKey,
          windowId,
          input,
          resolved,
          startedAt,
          record,
        );
      } else {
        void this.resolveAndBeginGuestBirth(
          guestKey,
          windowId,
          input,
          resolved,
          startedAt,
          record,
        );
      }
    } catch (error) {
      record.lifecycle.failProvisioning(error);
    }
    return record.promise;
  }

  private scheduleGuestBirthWithPartition(
    guestKey: string,
    windowId: string,
    input: BrowserViewEnsureTab,
    partition: string,
    startedAt: number,
    record: InFlightEnsure,
  ): void {
    if (pendingBrowserViewPartitionRelease(partition) === null) {
      this.beginGuestBirth(
        guestKey,
        windowId,
        input,
        partition,
        startedAt,
        record,
      );
      return;
    }
    log.info("[browser-view] native tab ensure awaiting partition release", {
      kind: "electron_tab_create",
      hostId: input.hostId,
      sessionId: input.sessionId,
      tabId: input.tabId,
    });
    void this.beginGuestBirthAfterRelease(
      guestKey,
      windowId,
      input,
      partition,
      startedAt,
      record,
    );
  }

  private async resolveAndBeginGuestBirth(
    guestKey: string,
    windowId: string,
    input: BrowserViewEnsureTab,
    resolved: Promise<string>,
    startedAt: number,
    record: InFlightEnsure,
  ): Promise<void> {
    try {
      const partition = await resolved;
      if (this.inFlightEnsures.get(guestKey) !== record) return;
      if (pendingBrowserViewPartitionRelease(partition) === null) {
        this.beginGuestBirth(
          guestKey,
          windowId,
          input,
          partition,
          startedAt,
          record,
        );
        return;
      }
      log.info("[browser-view] native tab ensure awaiting partition release", {
        kind: "electron_tab_create",
        hostId: input.hostId,
        sessionId: input.sessionId,
        tabId: input.tabId,
      });
      await this.beginGuestBirthAfterRelease(
        guestKey,
        windowId,
        input,
        partition,
        startedAt,
        record,
      );
    } catch (error) {
      if (this.inFlightEnsures.get(guestKey) === record) {
        record.lifecycle.failProvisioning(error);
      }
    }
  }

  /**
   * Another window can supersede this ensure during the wait. Check identity
   * before attaching or the rejected promise would leave an unowned guest.
   */
  private beginGuestBirth(
    guestKey: string,
    windowId: string,
    input: BrowserViewEnsureTab,
    partition: string,
    startedAt: number,
    record: InFlightEnsure,
  ): void {
    if (this.inFlightEnsures.get(guestKey) !== record) return;
    try {
      this.ensureAttachedGuestTab(
        windowId,
        input,
        partition,
        record.lifecycle,
        startedAt,
        record,
      );
    } catch (error) {
      record.lifecycle.failProvisioning(error);
    }
  }

  /**
   * Wait for the isolated partition's clear before creating a guest. Electron
   * reuses the jar for the same session ID, so a pending clear could erase
   * the new guest's cookies and localStorage.
   *
   * Recheck after each wait because another registered sibling may close and
   * start a fresh clear. The barrier never rejects, so even a failed clear
   * lets the guest proceed.
   */
  private async beginGuestBirthAfterRelease(
    guestKey: string,
    windowId: string,
    input: BrowserViewEnsureTab,
    partition: string,
    startedAt: number,
    record: InFlightEnsure,
  ): Promise<void> {
    let pending = pendingBrowserViewPartitionRelease(partition);
    while (pending !== null) {
      const awaited = pending;
      await awaited;
      const next = pendingBrowserViewPartitionRelease(partition);
      // The release normally removes its barrier in finally before we resume.
      // Stop on the same settled promise to avoid spinning if microtask
      // ordering differs.
      pending = next === awaited ? null : next;
    }
    this.beginGuestBirth(
      guestKey,
      windowId,
      input,
      partition,
      startedAt,
      record,
    );
  }

  /**
   * Once all ensures settle, recheck the registry. A live sibling keeps the
   * partition until its own close.
   */
  private settleOwedIsolatedRelease(sessionKey: string): void {
    const owed = this.owedIsolatedReleases.get(sessionKey);
    if (owed === undefined) return;
    if (this.hasEnsureForSession(sessionKey)) return;
    this.owedIsolatedReleases.delete(sessionKey);
    owed.succeededByReplacement = false;
    this.releaseIsolatedSessionStorage(owed);
  }

  /**
   * The partition barrier delays new guests during a clear. Conversely, delay
   * a new clear while a guest may already use the jar but still lack a
   * registry entry. Return true to take over the caller's release and retry it
   * on settlement, even if the guest fails to attach.
   */
  deferIsolatedReleaseWhileEnsuring(
    entry: BrowserViewEntry,
    sessionKey: string,
  ): boolean {
    if (!this.hasEnsureForSession(sessionKey)) return false;
    this.owedIsolatedReleases.set(sessionKey, entry);
    return true;
  }

  /** Is a guest for this tab being ensured, in any window? */
  hasEnsureInFlight(key: BrowserViewNativeTabKey): boolean {
    return this.inFlightEnsures.has(nativeGuestKey(key));
  }

  /** Is any guest of this session still being born? */
  private hasEnsureForSession(sessionKey: string): boolean {
    for (const record of this.inFlightEnsures.values()) {
      if (record.sessionKey === sessionKey) return true;
    }
    return false;
  }

  private supersedeInFlightEnsure(
    guestKey: string,
    inFlight: InFlightEnsure,
  ): void {
    this.inFlightEnsures.delete(guestKey);
    const entry = inFlight.entry;
    if (entry !== null) {
      // A live registered entry normally goes through
      // replaceNativeGuestForWindow, and closing a closed entry is harmless.
      // Mark it here too so either route preserves the successor's partition
      // and records the skipped release.
      entry.succeededByReplacement = true;
      this.owedIsolatedReleases.set(inFlight.sessionKey, entry);
      void this.closeEntry(entry).catch((cleanupError: unknown) => {
        log.warn("[browser-view] native tab cleanup failed", {
          error: describeLogError(cleanupError),
          guestKey: entry.guestKey,
        });
      });
    } else if (inFlight.registrationId !== null) {
      this.releaseRendererGuest(inFlight.registrationId, inFlight.windowId);
    }
    inFlight.lifecycle.failProvisioning(
      new Error("native tab ensure superseded by another window"),
    );
  }

  private ensureAttachedGuestTab(
    windowId: string,
    input: BrowserViewEnsureTab,
    partition: string,
    lifecycle: NativeBrowserViewLifecycle,
    startedAt: number,
    record: InFlightEnsure,
  ): void {
    const key = {
      hostId: input.hostId,
      sessionId: input.sessionId,
      tabId: input.tabId,
    };
    let prepared: {
      readonly provisioned: BrowserViewNativeTabCapability;
      readonly seedScriptId: string | null;
    } | null = null;
    const mount = this.attachRendererGuest(windowId, {
      partition,
      onAttached: async (guest) => {
        const identity: BrowserViewNativeIdentity = {
          key,
          registrationId: mount.registrationId,
          lifecycleWindowId: windowId,
          ensuredOnConnectionId: input.connectionId,
          lifecycle,
        };
        const entry = this.createEntryFromWebContents(
          input.requestedUrl,
          identity,
          input.profile,
          partition,
          guest,
        );
        record.entry = entry;
        this.windows.ensureResetListener(windowId);
        logEnsureStage(input, startedAt, "entry_created", "ok", null);
        try {
          prepared = await this.initializeNativeTab(entry, input, startedAt);
        } catch (error) {
          logEnsureStage(
            input,
            startedAt,
            "manager_settled",
            "failed",
            error instanceof Error ? error.name : typeof error,
          );
          try {
            await this.closeEntry(entry);
          } catch (cleanupError) {
            log.warn("[browser-view] native tab cleanup failed", {
              error: describeLogError(cleanupError),
              guestKey: entry.guestKey,
            });
          }
          throw error;
        }
      },
    });
    record.registrationId = mount.registrationId;
    void mount.ready.then(
      () => {
        if (prepared === null) {
          lifecycle.failProvisioning(
            new Error("webview guest attached without a provisioned entry"),
          );
          return;
        }
        lifecycle.completeProvisioning(
          prepared.provisioned,
          prepared.seedScriptId,
        );
      },
      (error: unknown) => {
        const pending = record.entry;
        const cleanup =
          pending === null
            ? Promise.resolve()
            : this.closeEntry(pending).catch((cleanupError: unknown) => {
                log.warn("[browser-view] native tab cleanup failed", {
                  error: describeLogError(cleanupError),
                  guestKey: pending.guestKey,
                });
              });
        return cleanup.then(() => {
          lifecycle.failProvisioning(error);
        });
      },
    );
  }

  /**
   * After host acceptance, remove a stale seed before navigating or abort if
   * removal fails. Watch for site removals during load too, since the script
   * runs when the response commits the first document. Remove it afterward to
   * prevent replay.
   */
  async navigateAccepted(entry: BrowserViewEntry): Promise<void> {
    const seedInput = this.seededInputs.get(entry);
    this.seededInputs.delete(entry);
    const stopFollowingRemovals =
      seedInput === undefined
        ? () => undefined
        : this.subscribeSiteRemovals(() => {
            if (this.seedIsStale(seedInput, entry.webContents)) {
              void this.removeSeedScript(entry);
            }
          });
    try {
      if (
        seedInput !== undefined &&
        this.seedIsStale(seedInput, entry.webContents) &&
        !(await this.removeSeedScript(entry))
      ) {
        log.warn(
          "[browser-view] kept a seeded tab off its page: its stale seed's script could not be removed",
          {
            sessionId: entry.identity.key.sessionId,
            tabId: entry.identity.key.tabId,
          },
        );
        return;
      }
      await this.navigate(entry, entry.requestedUrl);
    } finally {
      stopFollowingRemovals();
      await this.removeSeedScript(entry);
      // The script is gone, so the debugger the seed needed can go with it.
      entry.seedLease?.release();
      entry.seedLease = null;
    }
  }

  /** Drops the entry's seed script, if it still has one: false when that failed. */
  private async removeSeedScript(entry: BrowserViewEntry): Promise<boolean> {
    const seedScriptId = entry.identity.lifecycle.takeSeedScriptId();
    if (seedScriptId === null) return true;
    try {
      await this.debugSessions
        .ensure(entry)
        .removeScriptBeforeNavigation(seedScriptId);
      return true;
    } catch (error) {
      log.warn("[browser-view] failed to remove native tab seed script", {
        error: describeLogError(error),
        sessionId: entry.identity.key.sessionId,
        tabId: entry.identity.key.tabId,
      });
      return false;
    }
  }

  private async restoreExistingNativeTab(
    windowId: string,
    input: BrowserViewEnsureTab,
    entry: BrowserViewEntry,
  ): Promise<BrowserViewNativeTabCapability> {
    // Before the first await: a key-scoped release handled right behind this
    // create must already see the guest as this connection's.
    entry.identity.ensuredOnConnectionId = input.connectionId;
    await entry.identity.lifecycle.provisioned;
    if (!isNativeTabAvailable(this.entries, entry)) {
      await this.closeEntry(entry);
      return this.ensureTab(windowId, input);
    }
    try {
      await entry.debugSession?.enableWhileLeased();
      const provisioned = this.resolveNativeTabProvisioned(entry);
      // A renderer reload destroys the guest, so the availability check above
      // re-ensures a dead one and a surviving entry only needs the state the
      // new renderer could not have observed replayed.
      this.emitStatus(entry);
      return provisioned;
    } catch (error) {
      log.warn("[browser-view] native tab debugger recovery failed", {
        error: describeLogError(error),
        guestKey: entry.guestKey,
      });
      await this.closeEntry(entry);
      return this.ensureTab(windowId, input);
    }
  }

  /**
   * Replace the guest whenever the window differs, regardless of the create
   * reason. Electron cannot move a live <webview> between renderer DOMs. The
   * host keeps the tab identity and restores the URL on move. The shared
   * partition survives, but scroll position and unsaved input are lost.
   *
   * Notify the old window before close so ElectronTabs retires its binding
   * through tabReleased, stops answering view and CDP requests and can accept
   * a move back. Its old registration cannot affect the new guest. Supersede
   * any pending ensure so its caller sees the failure. Close releases the
   * surface, PiP lease and renderer guest and sets closePromise synchronously,
   * so the next ensure waits before attaching.
   *
   * Mark the old entry before close to preserve the isolated partition. Track
   * the skipped release across third-window takeovers and sibling moves until
   * the last ensure settles, even on failure.
   */
  private replaceNativeGuestForWindow(
    guestKey: string,
    entry: BrowserViewEntry,
    windowId: string,
    input: BrowserViewEnsureTab,
  ): Promise<BrowserViewNativeTabCapability> {
    this.notifyNativeTabTransferred({
      key: entry.identity.key,
      previousRegistrationId: entry.identity.registrationId,
      toWindowId: windowId,
    });
    entry.succeededByReplacement = true;
    const sessionKey = nativeSessionKey(entry.identity.key);
    this.owedIsolatedReleases.set(sessionKey, entry);
    const inFlight = this.inFlightEnsures.get(guestKey);
    if (inFlight !== undefined && inFlight.entry === entry) {
      this.supersedeInFlightEnsure(guestKey, inFlight);
    } else {
      void this.closeEntry(entry).catch((cleanupError: unknown) => {
        log.warn("[browser-view] native tab cleanup failed", {
          error: describeLogError(cleanupError),
          guestKey: entry.guestKey,
        });
      });
    }
    const replacement = this.ensureTab(windowId, input);
    void replacement.catch(() => {
      // Deliberately repeat the in-flight finally so settlement is independent
      // of handler ordering. A duplicate call costs a map lookup and any
      // pending successor still defers release.
      this.settleOwedIsolatedRelease(sessionKey);
    });
    return replacement;
  }

  private async initializeNativeTab(
    entry: BrowserViewEntry,
    input: BrowserViewEnsureTab,
    startedAt: number,
  ): Promise<{
    readonly provisioned: BrowserViewNativeTabCapability;
    readonly seedScriptId: string | null;
  }> {
    // The script is built from what the seed path RETURNED, never from the
    // host's raw frame: the localStorage half is narrowed to the tab's own
    // site there, and refused outright when the cookie half was refused.
    const seeded = await this.seedStorageState(
      input,
      entry.webContents,
      () => true,
    );
    const seedScript = browserLocalStorageSeedScript(seeded);
    await this.activateNativeTabTarget(entry, input, startedAt);
    const seedScriptId =
      seedScript === null
        ? null
        : await this.installSeedScript(entry, seedScript);
    if (seedScriptId !== null) this.seededInputs.set(entry, input);
    const provisioned = this.resolveNativeTabProvisioned(entry);
    logEnsureStage(input, startedAt, "manager_settled", "ok", null);
    return { provisioned, seedScriptId };
  }

  /**
   * Only seeded tabs need a debugger at birth. Register the seed script
   * before the first navigation and hold the lease through cleanup in
   * navigateAccepted. Failure or close also releases it.
   */
  private async installSeedScript(
    entry: BrowserViewEntry,
    seedScript: string,
  ): Promise<string> {
    const debugSession = this.debugSessions.ensure(entry);
    const lease = debugSession.acquire();
    entry.seedLease = lease;
    try {
      await lease.ready();
      return await debugSession.installScriptBeforeNavigation(seedScript);
    } catch (error) {
      entry.seedLease = null;
      lease.release();
      throw error;
    }
  }

  private async activateNativeTabTarget(
    entry: BrowserViewEntry,
    input: BrowserViewEnsureTab,
    startedAt: number,
  ): Promise<void> {
    // The renderer creates the guest at about:blank, but Page CDP does not
    // accept commands until the first document target has loaded. This
    // internal navigation establishes that target before storage seeding; it
    // is deliberately suppressed from browser-session state and history.
    entry.internalNavigation = true;
    try {
      await entry.webContents.loadURL("about:blank");
    } finally {
      entry.webContents.navigationHistory?.clear();
      entry.internalNavigation = false;
    }
    logEnsureStage(input, startedAt, "target_activated", "ok", null);
  }

  private resolveNativeTabProvisioned(
    entry: BrowserViewEntry,
  ): BrowserViewNativeTabCapability {
    if (!isNativeTabAvailable(this.entries, entry)) {
      throw new Error("Native browser tab is no longer available.");
    }
    return {
      ...entry.identity.key,
      registrationId: entry.identity.registrationId,
    };
  }
}

/** The guest is still this key's incarnation, alive, and has a live renderer. */
export function isNativeTabAvailable(
  entries: BrowserViewEntryRegistry<BrowserViewEntry>,
  entry: BrowserViewEntry,
): boolean {
  return (
    entries.isCurrent(entry) &&
    entry.status !== "dead" &&
    !entry.webContents.isDestroyed()
  );
}

interface InFlightEnsure {
  readonly windowId: string;
  /** Sibling ensures share the partition and defer its release. */
  readonly sessionKey: string;
  registrationId: string | null;
  entry: BrowserViewEntry | null;
  readonly lifecycle: NativeBrowserViewLifecycle;
  readonly promise: Promise<BrowserViewNativeTabCapability>;
}

function logEnsureStage(
  input: BrowserViewEnsureTab,
  startedAt: number,
  stage:
    | "manager_started"
    | "entry_created"
    | "target_activated"
    | "manager_settled",
  outcome: "started" | "ok" | "failed",
  cause: string | null,
): void {
  log.info("[browser-view] native tab ensure stage", {
    kind: "electron_tab_create",
    stage,
    outcome,
    cause,
    hostId: input.hostId,
    sessionId: input.sessionId,
    tabId: input.tabId,
    durationMs: Date.now() - startedAt,
  });
}
