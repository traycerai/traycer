import { directoryLogin } from "../host/registered-host-list";
import { DirectLoginRemovals } from "../browser-sessions/direct-login-removals";
import { registerRemoteMcpLogin } from "./remote-mcp-login";
import { showOpenDialog } from "../app/open-dialog";
import { BrowserDesktopControl } from "../browser-sessions/browser-desktop-control";
import { createNativeCaptureDrawSignal } from "../browser-view/capture/native-capture-draw-signal";
import {
  holdBackgroundRendering,
  isBackgroundRenderingRequired,
} from "../windows/background-rendering";
import { localStreamOwnerIdentity } from "@traycer-clients/shared/host-transport/local-stream-owner-identity";
import type { BrowserCookieKey } from "@traycer/protocol/host/browser/contracts";
import type { BrowserSessionsRegistryDeps } from "../browser-sessions/browser-sessions-owner";
import {
  BrowserWindow,
  app,
  dialog,
  powerMonitor,
  screen,
  type BrowserWindowConstructorOptions,
  type IpcMainInvokeEvent,
  type Session,
  type WebContents,
} from "electron";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import {
  browserViewIpcPayload,
  parseReservedChords,
} from "./browser-view-ipc-payload";
import type { IpcManagedWindow } from "./runner-ipc-bridge";
import { BrowserViewManager } from "../browser-view/browser-view-manager";
import { observeNativeTabClosed } from "../browser-view/native-tab-close-observer";
import type {
  BrowserViewGuestAttachResult,
  BrowserViewHomePartitionGate,
  BrowserViewPopupCreateWindowOptions,
  BrowserViewPopupWindow,
  BrowserViewPrimaryJarGate,
  BrowserViewWindow,
} from "../browser-view/browser-view-port";
import { hostPlatformFromProcessPlatform } from "../browser-view/manager/browser-view-chords";
import { pickGuestReset } from "../browser-view/manager/browser-view-guest-rest";
import {
  BROWSER_VIEW_EPHEMERAL_PARTITION,
  browserPrimaryRemovalGeneration,
  browserPrimarySiteRemovedSince,
  browserPrimaryUnsentRemovalSites,
  cancelBrowserViewDownload,
  clearBrowserViewPendingCertificateError,
  discardHeldBrowserViewDownloads,
  durablePrimaryPartition,
  ensureBrowserViewSession,
  ensureBrowserViewSessionForPartition,
  forgetBrowserPrimaryProfileAppliedKeys,
  markBrowserPrimarySiteRemoved,
  noteBrowserPrimaryProfileAppliedKeys,
  onBrowserPrimaryProfileDelta,
  onBrowserPrimarySiteRemoved,
  onBrowserViewCertificateError,
  onBrowserViewDownloadChange,
  onBrowserViewPasskeyRequest,
  partitionForProfile,
  readBrowserViewPendingCertificateError,
  registerBrowserViewWebContents,
  releaseBrowserViewSession,
  setBrowserPrimaryAccount,
  setBrowserViewOnScreenProbe,
  suppressAllBrowserPrimaryProfileDeltas,
  type BrowserSessionProfileRequest,
} from "../browser-view/browser-session";
import { describeLogError, log } from "../app/logger";
import {
  confirmDestructiveInMain,
  type MainConfirmation,
} from "../app/confirm-destructive";
import {
  isBrowserSavedLoginsEnabled,
  setBrowserSavedLoginsEnabled,
  unwrapStoreKey,
  wrapStoreKey,
} from "../browser-view/storage/browser-saved-logins";
import {
  attestDesktopIdentity,
  attestHybridDesktopIdentity,
} from "../browser-view/storage/browser-desktop-identity";
import {
  BrowserPrimaryProfileSnapshotCoordinator,
  captureBrowserOriginLocalStorage,
  captureBrowserPrimaryProfile,
  clearBrowserSite,
  clearBrowserSiteLocalStorage,
  type BrowserPrimaryProfileCaptureResult,
  type BrowserStorageSession,
} from "../browser-view/storage/browser-storage-state";
import {
  applyBrowserObservedProfile,
  BrowserObservedConnectionGovernor,
  traceBrowserObservedProfile,
  type BrowserObservedProfile,
  type BrowserObservedProfileOutcome,
  type BrowserObservedProfileResult,
  type BrowserObservedProfileTarget,
} from "../browser-view/storage/browser-observed-profile";
import { registrableDomainForUrl } from "@traycer/protocol/host/browser/registrable-domain";
import {
  BARRIER_ACTION_TIMEOUT_MS,
  BrowserJarSerializer,
} from "../browser-view/storage/browser-jar-serializer";
import {
  browserForgetLedgerConnectionAck,
  browserForgetLedgerDigestForHost,
  browserForgetLedgerPendingClears,
  isBrowserForgetLedgerPendingAck,
  isHeadlessOriginCookieKey,
  bracketUnclearedForgets,
  markBrowserForgetLedgerCleared,
  onBrowserForgetLedgerChanged,
  onBrowserForgetRecorded,
  recordForgetAllBrowserLogins,
  recordForgetLedgerAck,
  recordForgottenBrowserSite,
  recordHeadlessOriginCookieKeys,
  releaseBrowserForgetLedgerConnection,
  releaseHeadlessOriginCookieKeys,
  selectBrowserForgetLedgerAccount,
  withoutUnclearedForgets,
} from "../browser-view/storage/browser-forget-ledger";
import {
  recordUnansweredPrimaryRemoval,
  retireUnansweredPrimaryRemoval,
  unansweredPrimaryRemovals,
} from "../browser-view/storage/browser-primary-unanswered-removals";
import {
  legacyForgetsForHost,
  recordLegacyForgetAck,
  selectLegacyForgetsAccount,
} from "../browser-view/storage/browser-legacy-jar";
import { trustBrowserCertificate } from "../app/cert-trust";
import {
  isRemoteDebuggingOn,
  readDevToolsActivePort,
} from "../app/remote-debugging-port";
import {
  LOGIN_IMPORT_JAR_BARRIER_TIMEOUT_MS,
  createLoginImportService,
} from "../browser-view/storage/login-import/login-import-runtime";
import { normalizePickedFilePath } from "../browser-view/storage/login-import/sources";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";
import { fetchRegisteredHostsUnpinned } from "@traycer-clients/shared/host-client/remote-fetcher";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { config } from "../../config";
import { BrowserSessionsRegistry } from "../browser-sessions/browser-sessions-owner";
import { readRemoteDesktopDeviceLabel } from "../browser-sessions/remote-device-label";
import { lookup as lookupHost } from "node:dns/promises";
import {
  clearRemoteSiteForUser,
  forgetRemoteLoginsForUser,
  RemoteNetworks,
  type RemoteNetworkAnswer,
} from "../browser-view/remote-network/remote-networks";
import { followRemoteAccount } from "../browser-view/remote-network/remote-account-departure";
import { fetchHostTrustAnchor } from "../browser-view/remote-network/remote-trust-anchor";
import {
  acknowledgeRemotePartitionForget,
  flushPendingRemotePartitionWriteBack,
  followListedMachines,
  isPersistedRemotePartition,
  isRemoteIsolatedPartition,
  isRemotePartition,
  recordPendingRemotePartitionRemovals,
  recordUnansweredRemotePartitionRemoval,
  remotePartitionOwesClear,
  remotePartitionWriterId,
  removeRemotePartitions,
  retireRemotePartitionRemoval,
  setRemotePartitionRemovalHook,
  setRemotePartitionsWipedHook,
  unansweredRemotePartitionRemovals,
} from "../browser-view/remote-network/remote-partition-store";
import {
  createBrowserSessionsHostDirectory,
  openBrowserSessionsTransport,
  openRemoteTunnelSession,
  type BrowserSessionsTransportDeps,
} from "../browser-sessions/browser-sessions-transport";
import { mainSignInBearer } from "../browser-sessions/main-sign-in-bearer";
import type {
  BrowserViewNativeTabCapability,
  LoginImportResult,
  LoginImportScan,
  LoginImportSource,
} from "@traycer-clients/shared/platform/browser-view";
import {
  clearAllAttachmentGrants,
  mintAttachmentGrant,
  releaseAttachmentGrant,
} from "../browser-view/webview-guest-birth";

/**
 * The whole-jar capture reads the one shared `primary` identity, so its
 * session lookup carries no per-tab session id.
 */
const PRIMARY_PROFILE_REQUEST: BrowserSessionProfileRequest = {
  profile: "primary",
  sessionId: "primary",
};

export interface BrowserViewIpcRegistration {
  readonly manager: BrowserViewManager;
  readonly sessions: BrowserSessionsRegistry;
  readonly preparation: BrowserDesktopControl;
  readonly flushRemotePartitions: () => Promise<void>;
}

export function registerBrowserViewIpc(
  bridge: RunnerIpcBridge,
): BrowserViewIpcRegistration {
  // One governor for the process, keyed inside by the host connection each
  // frame arrived on - so every stream's paced attach replay meets the budget
  // it was paced against, and no host can borrow another's.
  const observedConnections = new BrowserObservedConnectionGovernor(() =>
    Date.now(),
  );
  // Everything that writes or empties the `primary` jar queues here, keyed by
  // registrable domain. It is what makes the applier's clear-in-progress check
  // an ordering fact instead of a read that a clear can invalidate before the
  // merge it authorised runs.
  const jarSerializer = new BrowserJarSerializer();
  const primaryProfileSnapshots = new BrowserPrimaryProfileSnapshotCoordinator(
    (origins) =>
      captureBrowserPrimaryProfile(origins, {
        readSaveLogins: isBrowserSavedLoginsEnabled,
        getSession: () => ensureBrowserViewSession(PRIMARY_PROFILE_REQUEST),
      }),
    captureBrowserOriginLocalStorage,
  );
  // The origins a clear can name are the coordinator's: localStorage is not
  // enumerable from the session, so the origins this process has actually
  // visited are the only ones a site clear can reach - including one whose
  // read is still in flight, since the tile that read is from is live there.
  const rememberedClearSiteOrigins = (): readonly string[] =>
    primaryProfileSnapshots.clearableOrigins();
  /**
   * The throwaway `primary` jar owes a clear from the moment one is asked for
   * until a clear asked for no earlier succeeds, and no tab is placed on it
   * meanwhile (see {@link throwawayJarEmptied}): a clear that fails never lets
   * an earlier sign-in into the saving-off period or the account that follows.
   */
  let throwawayJarClearsAsked = 0;
  let throwawayJarClearedThrough = 0;
  let throwawayJarClearing: Promise<unknown> = Promise.resolve();
  const throwawayJarOwesClear = (): boolean =>
    throwawayJarClearedThrough < throwawayJarClearsAsked;
  /**
   * Empties this computer's throwaway `primary` jar: when a saving-off period
   * starts, and when the account changes. No cookie observer watches this
   * jar, so nothing of the clear reaches a host. The clear is owed from this
   * call, however much later `inOrder` starts it.
   */
  const clearThrowawayPrimaryJar = (
    inOrder: (clear: () => Promise<void>) => Promise<void>,
  ): Promise<void> => {
    const asked = ++throwawayJarClearsAsked;
    const clearing = inOrder(async () => {
      const throwawayJar = ensureBrowserViewSessionForPartition(
        BROWSER_VIEW_EPHEMERAL_PARTITION,
      );
      await throwawayJar.clearStorageData();
      await throwawayJar.clearCache();
      throwawayJarClearedThrough = Math.max(throwawayJarClearedThrough, asked);
    });
    throwawayJarClearing = clearing.catch(() => undefined);
    return clearing;
  };
  const warnThrowawayJarClearFailed = (error: unknown): void => {
    log.warn("[browser-view] clearing the throwaway browser jar failed", {
      error: describeLogError(error),
    });
  };
  /**
   * Settles once the throwaway jar owes no clear: after the clear in flight,
   * and after each further try while one is still owed - an account change
   * during a try asks for another. Rejects when a try fails, so the tab
   * waiting on it is refused rather than placed on sign-ins from before.
   */
  const throwawayJarEmptied = async (): Promise<void> => {
    await throwawayJarClearing;
    while (throwawayJarOwesClear()) {
      await clearThrowawayPrimaryJar((clear) => clear()).catch(
        (error: unknown) => {
          warnThrowawayJarClearFailed(error);
          throw error;
        },
      );
    }
  };
  /**
   * The saved-logins toggle, the account-change clear of the throwaway jar
   * and the switch of `primary` to another account's jar, one at a time and
   * each to its end: no outcome depends on when the next one arrived.
   */
  let jarPeriodChain: Promise<unknown> = Promise.resolve();
  const inJarPeriodOrder = <T>(step: () => Promise<T>): Promise<T> => {
    const run = jarPeriodChain.then(step);
    jarPeriodChain = run.catch(() => undefined);
    return run;
  };
  /**
   * The switch of `primary` to another account's jar while it runs: a local
   * `primary` tab placed meanwhile waits for it, so it is never born on the
   * previous account's jar.
   */
  let primaryAccountSwitch: Promise<void> | null = null;
  /**
   * Every jar a `primary` login of the verified account can be sitting in
   * right now, durable one first. Another account's jar never is: a clear or
   * forget under one account leaves another's sign-ins where they are.
   *
   * The account's durable `persist:` jar is always in the list, for the same
   * reason "forget all" used to open it explicitly: it survives the
   * saved-logins pref, so a clear taken while saving is OFF would leave the
   * login on disk and turning the pref back on would restore what the user
   * deleted. When saving is off the live guests are on the EPHEMERAL jar
   * instead, which is not `persist:` but does outlive the toggle for the
   * whole process run - so leaving it out signs nobody out until the app
   * restarts.
   *
   * Sessions are memoised per partition, so the two entries are the very same
   * object whenever the pref leaves `primary` guests on the durable jar, and
   * identity is what collapses the list back to one.
   */
  const primaryProfileJars = (): readonly Session[] => {
    const activeSession = ensureBrowserViewSession(PRIMARY_PROFILE_REQUEST);
    const durable = durablePrimaryPartition();
    if (durable === null) return [activeSession];
    const durableSession = ensureBrowserViewSessionForPartition(durable);
    return activeSession === durableSession
      ? [durableSession]
      : [durableSession, activeSession];
  };
  /**
   * One site gone from every one of those jars, and from the localStorage this
   * process remembers for it.
   *
   * EVERY jar is attempted, whatever the ones before it did: they hold
   * independent copies of the same login, so abandoning the loop on the durable
   * jar's failure would leave the open tile still signed in. The first failure
   * is re-thrown once the loop is done, so the IPC caller still learns the site
   * was not fully cleared.
   *
   * The prune runs last, and ONLY when every jar succeeded. Last, because each
   * clear reads the same remembered origins and pruning first would starve the
   * ones after it. All-or-nothing, because those remembered origins are the
   * only record of which localStorage a clear can name - dropping them while a
   * jar still holds the site would make that site's localStorage unreachable
   * for the rest of the run, retry included.
   */
  const clearBrowserSiteEverywhere = async (domain: string): Promise<void> => {
    // Boxed, so a falsy thrown value still counts as a failure.
    let failure: { readonly error: unknown } | null = null;
    for (const browserSession of primaryProfileJars()) {
      try {
        await clearBrowserSite(
          domain,
          browserSession,
          rememberedClearSiteOrigins,
        );
      } catch (error) {
        failure ??= { error };
        log.warn("[browser-view] clearing one site failed on a jar", {
          domain,
          error: describeLogError(error),
        });
      }
    }
    if (failure !== null) throw failure.error;
    primaryProfileSnapshots.forgetOriginsUnder(domain);
  };
  /**
   * The jar plane's principal, and the ONE reading of it.
   *
   * A signed-in session whose bearer main VERIFIED itself, never one a renderer
   * merely declared. `authSessionSet` is shape-checked and reachable from any
   * code running in a renderer, so an XSS could push an attacker's token and
   * profile and this process would dial the attacker's host and answer a
   * capture with the user's whole jar. Everything the plane speaks for - the
   * dial, the relay attach grant, the store-key wrap, the forget ledger's
   * per-user match - reads from here, so an unverified session is not a
   * degraded principal but no principal at all.
   */
  const jarPlanePrincipal = (): {
    readonly token: string;
    readonly userId: string;
  } | null => {
    const snapshot = bridge.authSession.get();
    const token = snapshot.token;
    const profile = snapshot.profile;
    if (!snapshot.verified || token === null || profile === null) return null;
    return { token, userId: profile.userId };
  };
  /**
   * "Forget all browser logins", the jar half only - the ledger write is the
   * caller's, because a boot reconciliation re-runs this without recording
   * anything new.
   *
   * Everything runs with the cookie-delta observer muted for every domain:
   * `clearStorageData` fires a removal for each cookie, and those deltas would
   * re-create the entries just deleted.
   *
   * The order is the rest of the correctness argument: the localStorage
   * coordinator is reset before the tiles come back, so a recreated tile
   * cannot be re-seeded from an origin remembered pre-forget, and the tiles
   * are recreated last, at their current URLs. Throws if any jar refused, so
   * the caller does not record a clear that did not happen.
   *
   * `forgettingUserId` is the account whose ledger holds the forget: its
   * homes' partitions are forgotten too. False when a switch of account ran
   * from `epoch` on, before the jar was free: the forget then stays pending in
   * that account's ledger, which runs it once the account is current again.
   */
  const forgetEveryBrowserLogin = async (
    forgettingUserId: string | null,
    epoch: number,
  ): Promise<boolean> => {
    // Opened here, outside the suppression: the durable jar must be cleared
    // even with saved logins off or no tile opened this run, and opening it is
    // what installs the observer the suppression mutes.
    const jars = primaryProfileJars();
    // A forget names no site, so it takes the serializer's barrier over every
    // one of them: an observed merge for ANY domain that is mid-flight
    // finishes first, and one that arrives during the forget waits until the
    // jar is empty rather than writing into a clear.
    const forgot = await jarSerializer.runOnEveryDomain(async () => {
      if (!primaryJarServes(forgettingUserId) || primaryJarEpoch !== epoch) {
        return false;
      }
      await suppressAllBrowserPrimaryProfileDeltas(async () => {
        let failure: { readonly error: unknown } | null = null;
        for (const primarySession of jars) {
          try {
            await primarySession.clearStorageData();
          } catch (error) {
            // The tiles still have to be recreated: they are sitting on a jar
            // the host no longer holds a key for, and leaving them there is
            // worse. The other jar still gets its turn for the same reason.
            failure ??= { error };
            log.warn("[browser-view] primary session clear failed", {
              error: describeLogError(error),
            });
          }
        }
        // Remote partitions must be suppressed, cleared, and forgotten BEFORE
        // closing/recreating native tabs: closing a live remote primary guest
        // flushes onPartitionLastTabClosed and emits tabReleased immediately.
        if (forgettingUserId !== null) {
          try {
            await forgetRemoteLoginsForUser(
              forgettingUserId,
              (hostId, forgottenAt) =>
                sessions.sendForgetRemotePartitionCookies(
                  forgettingUserId,
                  hostId,
                  forgottenAt,
                ),
              (hostId, forgottenAt) => {
                sessions.holdRemotePartitionForget(
                  forgettingUserId,
                  hostId,
                  forgottenAt,
                );
              },
            );
          } catch (error) {
            failure ??= { error };
            log.warn("[browser-view] remote partition clear failed", {
              error: describeLogError(error),
            });
          }
        }
        // Unconditional, unlike `clearBrowserSiteEverywhere`'s prune, and for
        // the reason that prune is conditional: a whole-jar clear names no
        // origins, so dropping this memory starves no retry - while KEEPING it
        // after a failed clear would let the next capture upload to the host
        // the very localStorage it just shredded its slice for.
        primaryProfileSnapshots.reset();
        sessions.reportGuestsClosed(
          await manager.recreateNativeTabsOnCurrentPartition(),
          "replaced",
        );
        // Surfaced only once the tiles are back, and surfaced at all so the
        // caller is not told the logins are gone when a jar still holds them.
        if (failure !== null) throw failure.error;
      });
      return true;
    }, BARRIER_ACTION_TIMEOUT_MS);
    log.info(
      forgot
        ? "[browser-view] forgot the saved browser logins"
        : "[browser-view] an account switch overtook forget-all; it stays pending",
    );
    return forgot;
  };
  /**
   * The ONE validated write path a host reaches this jar through.
   *
   * Both doors - the `primaryProfileObserved` frame and the
   * `createElectronTab` storage seed - land here with the same dependencies,
   * so there is exactly one place that decides what a host may write and one
   * set of traces to read afterwards. Only the jar the write targets differs,
   * and with it the removals the write is held to, which is why both are
   * arguments: the observed frame always means the shared `primary` jar,
   * while a seed means the guest's own, and only a seed can be bound for a
   * home's partition.
   */
  const applyHostContributedCookies = async (
    observed: BrowserObservedProfile,
    getTargetJar: () => BrowserObservedProfileTarget,
    isRemovalUnanswered: (domain: string) => boolean,
  ): Promise<BrowserObservedProfileResult> => {
    const result = await applyBrowserObservedProfile(observed, {
      now: () => Date.now(),
      isForgottenPendingAck: isBrowserForgetLedgerPendingAck,
      isRemovalUnanswered,
      isHeadlessOriginKey: isHeadlessOriginCookieKey,
      // Durable ownership precedes the merge; insert marks precede only real
      // writes, so an unchanged replay cannot mask a later desktop edit.
      claimHeadlessOriginKeys: recordHeadlessOriginCookieKeys,
      noteAppliedKeys: noteBrowserPrimaryProfileAppliedKeys,
      // The mirror image, for the keys Chromium refused: the observer mark
      // first (no insert is coming to spend it), then the durable claim.
      releaseHeadlessOriginKeys: async (keys) => {
        forgetBrowserPrimaryProfileAppliedKeys(keys);
        await releaseHeadlessOriginCookieKeys(keys);
      },
      getTargetJar,
      serializeOnDomain: (domain, action) =>
        jarSerializer.runOnDomain(domain, action),
      governor: observedConnections,
    });
    traceBrowserObservedProfile(result, {
      source: observed.source,
      hostId: observed.hostId,
      connectionId: observed.connectionId,
      governor: observedConnections,
    });
    return result;
  };
  /** The shared `primary` jar an observed frame always merges into. */
  const primaryProfileTarget = (): BrowserObservedProfileTarget => {
    const partition = partitionForProfile(
      PRIMARY_PROFILE_REQUEST.profile,
      PRIMARY_PROFILE_REQUEST.sessionId,
    );
    return {
      session: ensureBrowserViewSessionForPartition(partition),
      durableJar: partition === durablePrimaryPartition(),
    };
  };
  const nativeCaptureDrawSignal = createNativeCaptureDrawSignal(
    () => powerMonitor,
  );
  /**
   * Whether a home's write to this desktop's own jar may not land (see
   * `BrowserViewPrimaryJarGate`): the jar is not, or is no longer, the
   * account's the home's stream was opened for, or the write is older than a
   * removal of `site` there - one not yet sent or not yet answered when the
   * write arrived, or one made since.
   */
  const isPrimaryJarWriteStale = (
    gate: BrowserViewPrimaryJarGate,
    site: string,
  ): boolean =>
    !primaryJarServes(gate.userId) ||
    gate.unsentRemovalSites.includes(site) ||
    gate.unansweredRemovalSites?.includes(site) === true ||
    browserPrimarySiteRemovedSince(site, gate.removalGeneration);
  let remoteNetworks: RemoteNetworks | null = null;
  /**
   * Whether a seed bound for a home's partition is older than a removal this
   * desktop made there (see `BrowserViewHomePartitionGate`): a Remove all the
   * home had not answered when the create arrived, or one made since, and
   * the same for a removal of `site`, one not yet sent included.
   */
  const isHomePartitionSeedStale = (
    gate: BrowserViewHomePartitionGate,
    hostId: string,
    site: string,
  ): boolean => {
    if (
      gate.forgetUnanswered ||
      gate.unsentRemovalSites.includes(site) ||
      gate.unansweredRemovalSites?.includes(site) === true
    ) {
      return true;
    }
    const networks = remoteNetworks;
    if (networks === null) return false;
    return (
      networks.forgetEpoch(gate.userId, hostId) !== gate.forgetEpoch ||
      networks.siteRemovedSince(
        gate.userId,
        hostId,
        site,
        gate.removalGeneration,
      )
    );
  };
  const electronWindow = (windowId: string): BrowserWindow | null => {
    const window = bridge.windowRegistry.getRecordById(windowId)?.window;
    return isElectronBrowserWindow(window) ? window : null;
  };
  const directRemovals = new DirectLoginRemovals(bridge);
  const manager = new BrowserViewManager({
    attachRendererGuest: (windowId, request) =>
      requestRendererGuestMount(bridge, windowId, request),
    releaseRendererGuest: (registrationId, windowId) => {
      requestRendererGuestRelease(bridge, registrationId, windowId);
    },
    getWindow: (windowId) =>
      toBrowserViewWindow(
        bridge.windowRegistry.getRecordById(windowId)?.window,
      ),
    isRemoteDebuggingOn,
    getFocusWindow: electronWindow,
    localHostId: () => bridge.options.host.getSnapshot()?.hostId ?? null,
    createPopupWindowOptions: () => createBrowserPopupWindowOptions(),
    createPopupWindow: (input) => createBrowserPopupWindow(input),
    createDevToolsWindow: (windowId) =>
      createBrowserDevToolsWindow(bridge, windowId),
    registerPopupWebContents: (webContents) => {
      registerBrowserViewWebContents(webContents);
    },
    onDownloadChange: onBrowserViewDownloadChange,
    onCertificateError: onBrowserViewCertificateError,
    onPasskeyRequest: onBrowserViewPasskeyRequest,
    // Reached only by a person's Reload, address or reopened task, never by
    // the crash itself, so a page that keeps crashing cannot loop.
    onCrashedGuestReplaced: (capability) => {
      sessions.reportGuestsClosed([capability], "replaced");
    },
    onWindowChange: (listener) => {
      bridge.windowRegistry.on("change", listener);
      return () => {
        bridge.windowRegistry.off("change", listener);
      };
    },
    isWindowShown: (windowId) => isRegisteredWindowShown(bridge, windowId),
    // The registry reports show and hide as `change`, minimize and restore as
    // `geometry`.
    onWindowShownChange: (listener) => {
      bridge.windowRegistry.on("change", listener);
      bridge.windowRegistry.on("geometry", listener);
      return () => {
        bridge.windowRegistry.off("change", listener);
        bridge.windowRegistry.off("geometry", listener);
      };
    },
    // The lock wins over the idle threshold, which is only a required argument.
    isScreenLocked: () => powerMonitor.getSystemIdleState(60) === "locked",
    isWindowHeldDrawing: (windowId) => {
      const window = bridge.windowRegistry.getRecordById(windowId)?.window;
      return (
        isElectronBrowserWindow(window) &&
        !window.isDestroyed() &&
        isBackgroundRenderingRequired(window.webContents)
      );
    },
    guestReset: (windowId) =>
      pickGuestReset(
        process.platform,
        isRegisteredWindowShown(bridge, windowId),
      ),
    holdWindowDrawing: (windowId) => {
      const window = bridge.windowRegistry.getRecordById(windowId)?.window;
      if (!isElectronBrowserWindow(window) || window.isDestroyed()) {
        return { release: () => undefined };
      }
      return holdBackgroundRendering(window.webContents);
    },
    nativeCaptureDrawSignal,
    // Electron's own box for a page dialog, with its buttons, so a relayed
    // dialog the desktop answers looks the same as one it never relayed.
    presentNativeDialog: async (windowId, relayed, signal) => {
      const window = bridge.windowRegistry.getRecordById(windowId)?.window;
      const options = {
        message: relayed.message,
        signal,
        ...(relayed.type === "confirm"
          ? { buttons: ["OK", "Cancel"], defaultId: 0, cancelId: 1 }
          : { buttons: ["OK"], defaultId: -1, cancelId: 0 }),
      };
      const result = isElectronBrowserWindow(window)
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options);
      return result.response === 0;
    },
    displayScaleFactor: (windowId) => {
      const window = bridge.windowRegistry.getRecordById(windowId)?.window;
      if (!isElectronBrowserWindow(window) || window.isDestroyed()) return 1;
      return screen.getDisplayMatching(window.getBounds()).scaleFactor;
    },
    windowZoom: (windowId) => {
      const window = bridge.windowRegistry.getRecordById(windowId)?.window;
      if (!isElectronBrowserWindow(window) || window.isDestroyed()) return 1;
      return window.webContents.getZoomFactor();
    },
    isWindowFocused: (windowId) => {
      const window = bridge.windowRegistry.getRecordById(windowId)?.window;
      return window?.isDestroyed() === false && window.isFocused();
    },
    pointerScreenPoint: () => screen.getCursorScreenPoint(),
    windowScreenPoint: (windowId, point) => {
      const window = bridge.windowRegistry.getRecordById(windowId)?.window;
      if (!isElectronBrowserWindow(window) || window.isDestroyed()) return null;
      const content = window.getContentBounds();
      const zoom = window.webContents.getZoomFactor();
      return {
        x: content.x + point.x * zoom,
        y: content.y + point.y * zoom,
      };
    },
    notifyHostWindowRendererReset: (windowId) => {
      bridge.markRendererUnavailable(windowId);
      // The renderer's tab bindings die with it, so the host-side rebind is
      // inevitable; keeping the streams warm would need a snapshot replay into
      // the fresh renderer and new state every forget path must keep in step.
      // This reproduces what a renderer-owned socket did.
      sessions.closeWindow(windowId);
      directRemovals.closeWindow(windowId);
    },
    send: (windowId, channel, payload) =>
      bridge.safeSendToWindow(windowId, channel, payload),
    resolvePartition: (input) => {
      if (!input.remoteRoute) {
        const localPartition = (): string | Promise<string> => {
          const partition = partitionForProfile(input.profile, input.sessionId);
          if (
            partition !== BROWSER_VIEW_EPHEMERAL_PARTITION ||
            !throwawayJarOwesClear()
          ) {
            return partition;
          }
          return throwawayJarEmptied().then(() => partition);
        };
        const switching = primaryAccountSwitch;
        return input.profile === "primary" && switching !== null
          ? switching.then(localPartition)
          : localPartition();
      }
      const networks = remoteNetworks;
      if (networks === null) {
        throw new Error("The remote browser network is not ready.");
      }
      const ensure = (): Promise<RemoteNetworkAnswer> =>
        input.profile === "isolated"
          ? networks.ensureIsolated(input.hostId, input.sessionId)
          : networks.ensure(input.hostId);
      const resolveRemote = async (): Promise<string> => {
        let answer = await ensure();
        if (
          answer.kind === "ready" &&
          remotePartitionOwesClear(answer.partition)
        ) {
          // An in-memory home jar whose clear failed is tried again before the
          // tab is placed, and the removal takes its network down with it.
          // When the clear fails again, so does the tab.
          const owed = answer.partition;
          await removeRemotePartitions((entry) => entry.partition === owed);
          answer = await ensure();
        }
        if (answer.kind === "unsupported") {
          throw new Error(
            "This computer does not support remote browser tunnels.",
          );
        }
        // A jar that owes a clear again by now takes no tab either.
        if (
          answer.kind !== "ready" ||
          remotePartitionOwesClear(answer.partition)
        ) {
          throw new Error("The remote browser network is not ready.");
        }
        return answer.partition;
      };
      return resolveRemote();
    },
    seedStorageState: async (input, webContents, isWanted) => {
      if (input.seedStorageState === null || input.profile === "isolated") {
        return null;
      }
      // One line per seed that landed nothing, by the tab it was for. The
      // applier traces its own refusals per connection and samples them, so a
      // seed it refuses can leave no line of its own. A seed some of whose
      // cookies landed leaves none.
      const refuseSeed = (
        reason:
          | "no-site"
          | "saving-off"
          | "account-changed"
          | "owned-by-desktop"
          | "nothing-applied"
          | "page-left"
          | BrowserObservedProfileOutcome,
      ): null => {
        log.info("[browser-view] refused a home's sign-in seed for a tab", {
          hostId: input.hostId,
          sessionId: input.sessionId,
          tabId: input.tabId,
          reason,
        });
        return null;
      };
      // The seed's CLAIM. An observed frame names the domain it speaks for and
      // is checked against it; a seed names nothing, so the tab it is being
      // handed to is the claim - the one fact about this write that no sender
      // chose. A tab with no registrable site (`about:blank`, a bare IP form
      // the list cannot place) has no scope to seed into.
      const scope = registrableDomainForUrl(input.requestedUrl);
      if (scope === null) return refuseSeed("no-site");
      // The localStorage half takes the SAME scope, and needs it more than the
      // cookies do: the seed script does `localStorage.clear()` on any origin
      // it matches, so an unfiltered seed hands one tab the authority to wipe
      // and rewrite local state for every site in the host's snapshot.
      const origins = input.seedStorageState.origins.filter(
        (origin) => registrableDomainForUrl(origin.origin) === scope,
      );
      const durablePartition = durablePrimaryPartition();
      const isPrimaryDurable =
        durablePartition !== null &&
        webContents.session ===
          ensureBrowserViewSessionForPartition(durablePartition);
      // Saving off puts a real tab on a throwaway jar - the ephemeral primary
      // one, or an in-memory remote partition - and the person was told its
      // tabs reload signed out. The home's seed would sign them back in, so
      // none lands there. A sign-in on the page itself still does, for as
      // long as the jar lives.
      if (!isPrimaryDurable && !isBrowserSavedLoginsEnabled()) {
        return refuseSeed("saving-off");
      }
      // A home of another account - its stream opened before an account
      // change and not yet restarted - seeds nothing into this jar. The check
      // runs again in the site's queue, with the seed's other gates.
      if (
        isPrimaryDurable &&
        !primaryJarServes(input.seedStorageState.primaryJar.userId)
      ) {
        return refuseSeed("account-changed");
      }
      const networks = remoteNetworks;
      const isObservedRemote =
        !isPrimaryDurable &&
        (networks?.isObservedSession(webContents.session) ?? false);
      const seedTargetSession: BrowserStorageSession = isObservedRemote
        ? wrapObservedRemoteSeedSession(webContents.session, {
            noteAppliedKeys: (keys) => {
              networks?.noteAppliedKeysForSession(webContents.session, keys);
            },
            forgetAppliedKeys: (keys) => {
              networks?.forgetAppliedKeysForSession(webContents.session, keys);
            },
          })
        : webContents.session;
      const { homePartition, primaryJar } = input.seedStorageState;
      const result = await applyHostContributedCookies(
        {
          source: "seed",
          // The STREAM's connection, same provenance an observed frame
          // carries, which the trace and the observed replay budget key on.
          connectionId:
            input.connectionId ?? `seed:${input.hostId}:${input.sessionId}`,
          forgetLedgerAcked: input.seedStorageState.forgetLedgerAcked,
          hostId: input.hostId,
          domain: scope,
          cookies: input.seedStorageState.cookies,
        },
        // The guest's OWN jar, not the resolved `primary` one: an isolated
        // guest is on a throwaway partition, and the custody marks the applier
        // records are only meaningful for the durable jar.
        () => ({
          session: seedTargetSession,
          durableJar: isPrimaryDurable,
        }),
        (site) =>
          !isWanted() ||
          (homePartition === null
            ? isPrimaryDurable && isPrimaryJarWriteStale(primaryJar, site)
            : isHomePartitionSeedStale(homePartition, input.hostId, site)),
      );
      // One verdict for the whole seed. The frame-level refusals are the ones
      // that mean "this write may not land at all" - above all `ledger-unacked`,
      // where the user forgot this site and the sending connection had not
      // acked pruning it when the create arrived. Seeding the localStorage of
      // a site whose cookies were just refused would restore by another door
      // exactly what the forget removed.
      if (result.outcome !== "applied") {
        return refuseSeed(isWanted() ? result.outcome : "page-left");
      }
      // The localStorage half has no per-key merge: installing it runs
      // `clear()` and rewrites the whole origin, which is a DESTRUCTIVE write
      // however add-only the cookie half was. Two shapes therefore refuse it,
      // and both are about what the desktop already owns rather than about
      // what happened to land:
      //
      //  - Any cookie of this seed was refused as `owned-by-desktop`. That
      //    names a site the user's own browsing signed into on this machine,
      //    so its localStorage is the desktop's too - and one unrelated cookie
      //    landing beside the refusal does not buy the right to clear it.
      //  - Nothing landed at all, a seed carrying no cookies included. Then
      //    nothing establishes that this host has anything to say about the
      //    origin, and a clear-and-rewrite would be an arbitrary overwrite of
      //    whatever the desktop holds - the same resurrection by another door
      //    the ledger gate exists to stop.
      //
      // The cost is a localStorage-only login on a cookie-less site never
      // carrying over, which is the fail-closed half of a channel that is
      // add-only by construction (universal-sign-in decision 8).
      if (result.appliedCookies === 0) {
        return refuseSeed(
          result.ownedByDesktopCookies > 0
            ? "owned-by-desktop"
            : "nothing-applied",
        );
      }
      if (result.ownedByDesktopCookies > 0) return null;
      // Retained only for a seed that LANDED, and after the verdict rather
      // than before it. These origins are what a quit capture reads
      // localStorage from and ships to the host, so retaining them for a
      // refused seed hands the forgotten site straight back by the capture
      // door - the one door the ledger gate cannot see. What it costs is
      // nothing: a refused seed wrote no localStorage for the capture to find.
      //
      // Isolated guests are never seeded (the host forces `seedStorageState`
      // to null at the placement seam), so nothing throwaway enters here.
      if (!(remoteNetworks?.isRemoteSession(webContents.session) ?? false)) {
        primaryProfileSnapshots.retainSeededOrigins({ cookies: [], origins });
      }
      return { cookies: [], origins };
    },
    // The gate the seed's cookies passed at provisioning, asked again as the
    // home accepts the tab: a removal of its site since then, a Settings or
    // tab clear or a Remove all included, keeps the seed's localStorage
    // script off the page.
    seedIsStale: (input, webContents) => {
      const scope = registrableDomainForUrl(input.requestedUrl);
      if (scope === null || input.seedStorageState === null) return false;
      const { forgetLedgerAcked, homePartition, primaryJar } =
        input.seedStorageState;
      // A Remove all empties this desktop's jar with its removals unobserved,
      // so only the ledger names it.
      if (
        isBrowserForgetLedgerPendingAck({
          acked: forgetLedgerAcked,
          domain: scope,
        })
      ) {
        return true;
      }
      if (homePartition !== null) {
        return isHomePartitionSeedStale(homePartition, input.hostId, scope);
      }
      const durablePartition = durablePrimaryPartition();
      return (
        durablePartition !== null &&
        webContents.session ===
          ensureBrowserViewSessionForPartition(durablePartition) &&
        isPrimaryJarWriteStale(primaryJar, scope)
      );
    },
    subscribeSiteRemovals: (listener) => {
      const stops = [
        onBrowserPrimarySiteRemoved(listener),
        onBrowserForgetRecorded(listener),
        remoteNetworks?.onRemoval(listener) ?? (() => undefined),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    observePrimaryProfileOrigin: (url, webContents, profile) => {
      // The primary capture reads the shared jar only. Isolated and remote
      // partitions must never enter it.
      if (profile !== "primary") return;
      if (remoteNetworks?.isRemoteSession(webContents.session) ?? false) {
        // A real tab's origins are its partition's own: they name the
        // localStorage that partition's site clears empty.
        remoteNetworks?.noteVisitedOrigin(webContents.session, url);
        return;
      }
      primaryProfileSnapshots.observe(url, webContents);
    },
    // Fire-and-forget on purpose, and safe to be: the clear's completion is
    // owed to whoever next materializes that partition, not to this caller,
    // and the partition release barrier is awaited before the next guest birth.
    releaseSessionStorage: (request) => {
      const release = isRemoteIsolatedPartition(request.partition)
        ? (remoteNetworks?.releaseIsolatedPartition(request.partition) ??
          Promise.resolve())
        : releaseBrowserViewSession(request.partition);
      void release.catch((error: unknown) => {
        log.warn("[browser-view] isolated session release failed", {
          sessionId: request.sessionId,
          error: describeLogError(error),
        });
      });
    },
    onPartitionLastTabClosed: async (partition) => {
      await remoteNetworks?.flushPartition(partition);
    },
    // A home's `primary` jar keeps sign-ins exactly while saving is on. This
    // computer's own is the jar `primary` names now: the verified account's
    // while saving is on, and otherwise the throwaway one.
    isCurrentPrimaryPartition: (partition) =>
      isRemotePartition(partition)
        ? isPersistedRemotePartition(partition) ===
          isBrowserSavedLoginsEnabled()
        : partition ===
          partitionForProfile(
            PRIMARY_PROFILE_REQUEST.profile,
            PRIMARY_PROFILE_REQUEST.sessionId,
          ),
    hostPlatform: hostPlatformFromProcessPlatform(process.platform),
  });
  // A dangerous download is asked about only where a person is looking; the
  // manager owns that reading.
  setBrowserViewOnScreenProbe((webContentsId) =>
    manager.isWebContentsOnScreen(webContentsId),
  );

  /**
   * Forgets this machine recorded but never finished clearing, re-run at
   * startup and whenever an account's ledger becomes the current one.
   *
   * The ledger is written BEFORE the jar is touched, deliberately - that is
   * what refuses an in-flight observation for a site the user just deleted -
   * so a crash in between leaves the ledger claiming a login is gone while the
   * jar still serves it. The jar is the master, so the next whole-jar capture
   * would teach every host the login back, and no host-side prune undoes that.
   *
   * Idempotent by construction: emptying a site twice is emptying it. It runs
   * through the same jar serializer as every other clear, so nothing this
   * process does later can slip underneath it, and the whole-jar capture waits
   * on it explicitly - that is the one jar read that does not queue here.
   */
  const reconcileForgetLedger = async (
    accountId: string | null,
  ): Promise<void> => {
    const pending = browserForgetLedgerPendingClears();
    const forgetAll = pending.forgetAll;
    if (forgetAll === null && pending.domains.length === 0) return;
    log.warn("[browser-view] re-running forgets that did not finish clearing", {
      forgetAll: forgetAll !== null,
      domains: pending.domains.length,
    });
    try {
      if (forgetAll !== null) {
        if (!(await forgetEveryBrowserLogin(accountId, primaryJarEpoch))) {
          return;
        }
        await markBrowserForgetLedgerCleared(forgetAll.revision);
      }
      // Each entry marked with ITS OWN revision, as it completes. Marking the
      // ledger's top instead added a number no completion could ever produce,
      // and the contiguous drain then never advanced past the gap - so every
      // launch re-ran the same forget, forever.
      for (const entry of pending.domains) {
        await jarSerializer.runOnDomain(entry.domain, () =>
          clearBrowserSiteEverywhere(entry.domain),
        );
        await markBrowserForgetLedgerCleared(entry.revision);
      }
    } catch (error) {
      // Left pending on purpose: the next launch tries again, and until it
      // succeeds the ledger keeps telling every host to prune these sites.
      log.warn("[browser-view] re-running an unfinished forget failed", {
        error: describeLogError(error),
      });
    }
  };
  /**
   * The account `primary` browses as (see `followAccountForDurableJar`). The
   * one verified at registration is taken at once - no tab and no jar work
   * exists yet to wait for - so the startup re-run is that account's.
   */
  let followedPrimaryAccountId = jarPlanePrincipal()?.userId ?? null;
  setBrowserPrimaryAccount(followedPrimaryAccountId);
  selectBrowserForgetLedgerAccount(followedPrimaryAccountId);
  selectLegacyForgetsAccount(followedPrimaryAccountId);
  /**
   * The account whose jar, ledger and remembered origins `primary` holds:
   * `followedPrimaryAccountId` once the switch to it has run. Each switch
   * moves the epoch, so work that spans one can tell.
   */
  let primaryJarAccountId = followedPrimaryAccountId;
  let primaryJarEpoch = 0;
  /**
   * Re-run for each account's ledger as it becomes current. After the jar's
   * account and epoch above: the re-run reads both.
   */
  let forgetLedgerReconciled = reconcileForgetLedger(followedPrimaryAccountId);
  /**
   * Whether `primary` is `userId`'s jar, with no switch away from it queued.
   * A home's stream, and an act a person confirmed, reach the jar and the
   * ledger only for the account they are for.
   */
  const primaryJarServes = (userId: string | null): boolean =>
    primaryJarAccountId === userId && followedPrimaryAccountId === userId;
  /** `read` of `userId`'s jar, or null when it is not, or a switch ran under it. */
  const readPrimaryJarOf = async <T>(
    userId: string,
    read: () => Promise<T>,
  ): Promise<T | null> => {
    if (!primaryJarServes(userId)) return null;
    const epoch = primaryJarEpoch;
    const value = await read();
    return primaryJarEpoch === epoch ? value : null;
  };
  /** Settles once no switch of `primary`'s account is queued or running. */
  const primaryAccountSettled = async (): Promise<void> => {
    while (primaryAccountSwitch !== null) await primaryAccountSwitch;
  };
  /** The streams' ledger listeners, told again when `primary` switches. */
  const forgetLedgerListeners = new Set<() => void>();

  /**
   * Every whole-jar capture, read as the ledger says the jar WILL be: a site
   * whose forget is recorded but whose clear has not run yet is left out,
   * and an uncleared forget-all empties it. The boot reconciliation above
   * closes the gap a crash leaves; this closes the one a queue leaves, which
   * the reconciliation cannot reach: the clear a forget queued behind a
   * login import's barrier runs after the import's own push, and that push
   * reads from inside the barrier. See `withoutUnclearedForgets`.
   *
   * The reconciliation itself is NOT awaited in here, and the two lanes
   * below await it before calling this. The behind-barrier lane holds the
   * serializer's read lease for as long as its callback runs, and the
   * reconciliation drives its own clears through that serializer: a lease
   * parked on the reconciliation would have a forget-all requested
   * meanwhile wait on the read, the read wait on the reconciliation, and
   * the reconciliation's `runOnDomain` wait on the forget-all's gate - a
   * cycle only the barrier timer would break.
   */
  const captureLedgeredPrimaryProfile =
    async (): Promise<BrowserPrimaryProfileCaptureResult> => {
      // Bracketing the read, which does not queue on the serializer: a site
      // clear that records, clears and marks itself while the cookies are
      // being read would be in neither a mask taken before (not recorded
      // yet) nor one taken after (already cleared), while the read still
      // holds the cookie it removed. The bracket accumulates every forget
      // recorded while it is open, apart from the ledger's trimmed rows.
      const bracket = bracketUnclearedForgets();
      try {
        const captured = await primaryProfileSnapshots.capture();
        return withoutUnclearedForgets(captured, bracket.close());
      } finally {
        // A read that threw still ends its bracket (`close` is idempotent).
        bracket.close();
      }
    };

  /**
   * The jar plane's own streams. Everything cookie-bearing on
   * `browser.sessions` is produced and consumed right here, beside the jar it
   * is about; the renderer says which streams should exist and sees a
   * cookie-free projection of them.
   */

  // This process's released-host memory learns each local host's process
  // instance, as its pid. The same id under another pid is a restarted host,
  // and nothing the earlier process answered applies to it, including answers
  // still in flight on its sockets. An absent host is not an instance. The
  // snapshot carries no start time, so a pid that the same host id reuses
  // goes unseen.
  const observeHostInstance = (): void => {
    const snapshot = bridge.options.host.getSnapshot();
    if (snapshot !== null)
      processReleasedHosts.observeInstance(
        snapshot.hostId,
        String(snapshot.pid),
      );
  };
  observeHostInstance();
  bridge.options.host.on("change", observeHostInstance);

  const browserSessionsDirectory = createBrowserSessionsHostDirectory({
    authnBaseUrl: () => bridge.options.authnBaseUrl,
    relayBaseUrl: config.relayBaseUrl,
    localHost: () => {
      const snapshot = bridge.options.host.getSnapshot();
      if (snapshot === null) return null;
      return {
        hostId: snapshot.hostId,
        websocketUrl: snapshot.websocketUrl,
        version: snapshot.version,
      };
    },
    login: () => directoryLogin(bridge.authSession),
    listRegisteredHosts: fetchRegisteredHostsUnpinned,
    now: () => Date.now(),
  });
  const signInBearer = mainSignInBearer(jarPlanePrincipal);
  const transportDepsFor = (hostId: string): BrowserSessionsTransportDeps => ({
    authnBaseUrl: () => bridge.options.authnBaseUrl,
    endpoint: () => browserSessionsDirectory.endpoint(hostId),
    liveRow: () => browserSessionsDirectory.peek(hostId),
    confirmRow: (stillWaiting, ended) =>
      browserSessionsDirectory.confirmRows(stillWaiting, ended),
    bearer: signInBearer,
    cloudAuthorized: () => jarPlanePrincipal() !== null,
    appVersion: app.getVersion(),
    hostTokens: bridge.hostTokens,
  });
  registerRemoteMcpLogin(
    bridge,
    browserSessionsDirectory,
    transportDepsFor,
    () => jarPlanePrincipal()?.userId ?? null,
  );
  const openBrowserTransport: BrowserSessionsRegistryDeps["openTransport"] = (
    target,
    userId,
  ) =>
    openBrowserSessionsTransport(
      target,
      userId,
      transportDepsFor(target.hostId),
    );
  const sessions = new BrowserSessionsRegistry({
    directory: browserSessionsDirectory,
    openTransport: openBrowserTransport,
    jar: {
      // Behind the boot reconciliation, and it is the ONE jar read that has
      // to be: every write queues on the jar serializer, but a whole-jar
      // capture does not, and a capture taken before an unfinished forget
      // was re-run would upload to the host exactly the logins the user
      // deleted. The same hole exists at runtime for a forget recorded
      // while its clear is still queued (behind a login import's barrier,
      // typically), and the reconciliation cannot close that one - the
      // import's own push reads from inside the barrier the clear waits
      // on - so the capture is read as the ledger says the jar will be:
      // `captureLedgeredPrimaryProfile`.
      //
      // Read for the stream's own account only, and refused at once while a
      // switch is queued rather than waited for: main's own push reads this
      // lane from inside the login import's barrier, which a queued switch
      // waits behind.
      capturePrimaryProfile: async (userId) => {
        await forgetLedgerReconciled;
        return await readPrimaryJarOf(userId, captureLedgeredPrimaryProfile);
      },
      // A HOST-issued whole-jar read - and the final capture at a window's
      // close or quit - runs behind any whole-jar barrier, and for a moment
      // behind the single-site writes asked for before it, holding the
      // serializer's read lease through the read so no barrier can open
      // under it: taken while the login import writes site by site, it
      // would carry some sites imported and some not, and the host would
      // hold that hybrid until the next capture. The import's own push,
      // inside its barrier, goes straight to the jar.
      //
      // The reconciliation is awaited BEFORE the lease, never under it: it
      // re-runs unfinished forgets through this same serializer, and a
      // lease held across it is a cycle with any barrier requested
      // meanwhile (see `captureLedgeredPrimaryProfile`). `waitMs` bounds
      // those two waits alone; the reconciliation is boot work that is
      // over long before a close or a host's ask, and a quit that lands
      // during it waits for it, which is the shell's own budget's to bound.
      // A switch of `primary`'s account still queued is waited for first, so
      // a home of the account switched to is answered with that account's
      // jar; the read itself is that account's or none.
      capturePrimaryProfileBehindBarrier: async (userId, waitMs) => {
        await primaryAccountSettled();
        await forgetLedgerReconciled;
        const read = await jarSerializer.readBehindBarrier(
          () => readPrimaryJarOf(userId, captureLedgeredPrimaryProfile),
          waitMs,
        );
        return read.ok ? read.value : null;
      },
      // A sign-in a home of another account saw is dropped. The check runs
      // again in the site's queue, where a switch cannot land under it.
      applyObservedProfile: async ({ primaryJar, ...observed }) => {
        if (!primaryJarServes(primaryJar.userId)) return;
        await applyHostContributedCookies(
          { source: "observed", ...observed },
          primaryProfileTarget,
          (site) => isPrimaryJarWriteStale(primaryJar, site),
        );
      },
      wrapStoreKey,
      unwrapStoreKey,
      attestDesktopIdentity,
      attestHybridDesktopIdentity,
      readForgetLedger: (userId, hostId) =>
        primaryJarServes(userId)
          ? browserForgetLedgerDigestForHost(hostId)
          : null,
      readForgetLedgerAck: browserForgetLedgerConnectionAck,
      readRemovalGeneration: browserPrimaryRemovalGeneration,
      readUnsentRemovalSites: browserPrimaryUnsentRemovalSites,
      recordUnansweredPrimaryRemoval,
      unansweredPrimaryRemovals,
      retireUnansweredPrimaryRemoval,
      recordForgetLedgerAck: async ({ userId, ...ack }) => {
        if (primaryJarServes(userId)) await recordForgetLedgerAck(ack);
      },
      releaseForgetLedgerConnection: releaseBrowserForgetLedgerConnection,
      onForgetLedgerChanged: (listener) => {
        const changes = onBrowserForgetLedgerChanged(listener);
        forgetLedgerListeners.add(listener);
        return {
          dispose: () => {
            changes.dispose();
            forgetLedgerListeners.delete(listener);
          },
        };
      },
      readLegacyForgets: (userId, hostId) =>
        primaryJarServes(userId) ? legacyForgetsForHost(hostId) : null,
      recordLegacyForgetAck: async (userId, hostId) => {
        if (primaryJarServes(userId)) await recordLegacyForgetAck(hostId);
      },
      onPrimaryProfileDelta: (listener) => {
        const stop = onBrowserPrimaryProfileDelta(listener);
        return { dispose: stop };
      },
    },
    remotePartitions: {
      flushPartition: async (userId, hostId) => {
        await remoteNetworks?.flushPartitionByHost(userId, hostId);
      },
      forgetEpoch: (userId, hostId) =>
        remoteNetworks?.forgetEpoch(userId, hostId) ?? 0,
      captureCookies: async (userId, hostId) =>
        (await remoteNetworks?.capturePersistedPartitionCookies(
          userId,
          hostId,
        )) ?? null,
      flushPendingWriteBack: (userId, hostId, send) =>
        flushPendingRemotePartitionWriteBack(userId, hostId, send),
      recordPendingRemovals: async ({ userId, hostId, delta }) => {
        await recordPendingRemotePartitionRemovals({
          userId,
          hostId,
          domain: delta.domain,
          removedKeys: delta.removedKeys,
          presentCookies: delta.cookies,
          capturedAt: delta.capturedAt,
        });
      },
      acknowledgeForget: (userId, hostId, forgottenAt) => {
        remoteNetworks?.noteForgetAnswered(userId, hostId, forgottenAt);
        return acknowledgeRemotePartitionForget(userId, hostId, forgottenAt);
      },
      pendingForgetAt: (userId, hostId) =>
        remoteNetworks?.pendingForgetAt(userId, hostId) ?? null,
      removalGeneration: () => remoteNetworks?.removalGeneration() ?? 0,
      unsentRemovalSites: (userId, hostId) =>
        remoteNetworks?.unsentRemovalSites(userId, hostId) ?? [],
      recordUnansweredRemoval: recordUnansweredRemotePartitionRemoval,
      unansweredRemovals: unansweredRemotePartitionRemovals,
      retireRemoval: retireRemotePartitionRemoval,
      writerId: remotePartitionWriterId,
    },
    tabs: manager,
    nativeCapture: manager,
    readDevToolsPort: readDevToolsActivePort,
    // Main's own answer to "who is signed in", never the renderer's - and
    // only once main has verified the bearer that says so.
    userId: () => jarPlanePrincipal()?.userId ?? null,
    localHostId: () => bridge.options.host.getSnapshot()?.hostId ?? null,
    subscribeLocalHostChange: (listener) => {
      bridge.options.host.on("change", listener);
      return () => {
        bridge.options.host.off("change", listener);
      };
    },
    // Every bearer this process is handed. The renderer refreshes the
    // credential and pushes the result here (`authSessionSet`), which is the
    // only rotation signal main gets - and the only thing that reopens a jar
    // stream the host closed at the old token's expiry.
    //
    // It fires on a change to an UNVERIFIED session too, which is what makes
    // one read as a sign-out here: `userId()` answers null, so the streams
    // tear down rather than carrying on under a principal main cannot vouch
    // for.
    subscribeBearerRotation: (listener) => {
      const onChange = (): void => {
        listener();
      };
      bridge.authSession.on("change", onChange);
      return () => {
        bridge.authSession.off("change", onChange);
      };
    },
    closeDepartedAccountGuests: () => {
      void manager.closeDepartedAccountGuests().catch((error: unknown) => {
        log.warn("[browser-view] closing a departed account's guests failed", {
          error: describeLogError(error),
        });
      });
    },
    readDeviceLabel: () => readRemoteDesktopDeviceLabel(null),
    emit: (windowId, envelope) => {
      bridge.safeSendToWindow(
        windowId,
        RunnerHostEvent.browserViewSessionsEvent,
        envelope,
      );
    },
  });

  const desktopControl = new BrowserDesktopControl({
    directory: browserSessionsDirectory,
    openTransport: openBrowserTransport,
    userId: () => jarPlanePrincipal()?.userId ?? null,
    localHostId: () => bridge.options.host.getSnapshot()?.hostId ?? null,
    localHostProcess: () => bridge.options.host.getSnapshot(),
    subscribeLocalHostChange: (listener) => {
      bridge.options.host.on("change", listener);
      return () => {
        bridge.options.host.off("change", listener);
      };
    },
    subscribeBearerRotation: (listener) => {
      bridge.authSession.on("change", listener);
      return () => {
        bridge.authSession.off("change", listener);
      };
    },
    prepare: (epicId, onUnavailable) => {
      const userId = jarPlanePrincipal()?.userId;
      const hostId = bridge.options.host.getSnapshot()?.hostId;
      if (userId === undefined || hostId === undefined) return null;
      const ownerId = bridge.ownership.getOwnerForEpic(epicId);
      const owner =
        ownerId === null ? null : bridge.windowRegistry.getRecordById(ownerId);
      const record = owner ?? bridge.windowRegistry.getMruRecord();
      if (record === null) return null;
      manager.windows.ensureResetListener(record.windowId);
      const release = sessions.acquirePreparation(
        record.windowId,
        {
          scope: { kind: "epic", epicId },
          hostId,
          identityKey: localStreamOwnerIdentity(hostId, userId),
        },
        onUnavailable,
      );
      return release === null ? null : { windowId: record.windowId, release };
    },
  });
  const stopObservingNativeTabClosed = observeNativeTabClosed(
    manager,
    (capability) => {
      sessions.notifyNativeTabClosed(capability);
    },
  );

  /**
   * Real tabs closed with their partition for the account still signed in,
   * which the person still wants: their homes are told once the removal has
   * wiped the partition, so the tab each home places again is born on the jar
   * that is current then, never into the one being wiped.
   */
  const guestsClosedForWipe: BrowserViewNativeTabCapability[] = [];
  /**
   * The real tabs' tunnel network: one listener and credential per remote
   * partition, each connection a stream on main's own session to that
   * computer, opened for main's verified account and main's directory row.
   */
  const createdRemoteNetworks = new RemoteNetworks({
    userId: () => jarPlanePrincipal()?.userId ?? null,
    directory: browserSessionsDirectory,
    openSession: (target, userId) =>
      openRemoteTunnelSession(target, userId, transportDepsFor(target.hostId)),
    closeGuests: async (partitionSession, stillWanted) => {
      const closed = await manager.closeGuestsInSession(partitionSession);
      if (stillWanted) guestsClosedForWipe.push(...closed);
    },
    lookup: (host) => lookupHost(host, { all: true, verbatim: true }),
    fetchTrustAnchor: (hostId) => {
      const principal = jarPlanePrincipal();
      return principal === null
        ? Promise.resolve(null)
        : fetchHostTrustAnchor(
            bridge.options.authnBaseUrl,
            principal.token,
            hostId,
          );
    },
    onPartitionDelta: ({ userId, hostId, delta, justUsed }) =>
      sessions.sendRemotePartitionCookiesDelta(userId, hostId, delta, justUsed),
  });
  remoteNetworks = createdRemoteNetworks;
  setRemotePartitionRemovalHook((partition) =>
    createdRemoteNetworks.removePartition(partition),
  );
  setRemotePartitionsWipedHook(() => {
    const closed = guestsClosedForWipe.splice(0);
    if (closed.length > 0) sessions.reportGuestsClosed(closed, "replaced");
  });
  /**
   * A network belongs to main's verified account: any other state ends it.
   * The data and main's relay sessions go only on a real departure - a
   * sign-out takes every remote partition, an account change every other
   * account's; a session main has merely not verified yet removes nothing.
   */
  const namedAccountId = (): string | null | undefined => {
    const snapshot = bridge.authSession.get();
    return snapshot.status === "signed-out" ? null : snapshot.profile?.userId;
  };
  /**
   * The account the throwaway `primary` jar has been browsed under. It is one
   * jar for every account, so when another account is named - or none, on a
   * sign-out - it is emptied: the next account never browses as this one.
   * A session main has merely not verified yet names no account and changes
   * nothing, nor does a refresh of the same account's sign-in.
   */
  let throwawayJarAccountId = namedAccountId();
  const followAccountForThrowawayJar = (): void => {
    const accountId = namedAccountId();
    if (accountId === undefined) return;
    const previous = throwawayJarAccountId;
    throwawayJarAccountId = accountId;
    if (previous === undefined || previous === accountId) return;
    void clearThrowawayPrimaryJar(inJarPeriodOrder).catch(
      warnThrowawayJarClearFailed,
    );
  };
  bridge.authSession.on("change", followAccountForThrowawayJar);
  /**
   * `primary` browses as main's verified account: on that account's own jar,
   * with its forget ledger, and with the origins remembered for it; with
   * nobody verified, on the throwaway jar. A switch first lets the jar work
   * of the account it leaves finish - a forget, a site clear, an unfinished
   * forget re-running - so none of it lands in the next account's jar or
   * ledger. Then that account's own unfinished forgets re-run, and every
   * `primary` tab is placed again, on the jar `primary` names now.
   */
  const followAccountForDurableJar = (): void => {
    const accountId = jarPlanePrincipal()?.userId ?? null;
    if (accountId === followedPrimaryAccountId) return;
    directRemovals.cancelPending();
    followedPrimaryAccountId = accountId;
    const switchAccount = (): void => {
      setBrowserPrimaryAccount(accountId);
      selectBrowserForgetLedgerAccount(accountId);
      selectLegacyForgetsAccount(accountId);
      primaryProfileSnapshots.reset();
      primaryJarAccountId = accountId;
      primaryJarEpoch += 1;
      // A stream of this account refused its digest while `primary` was the
      // previous account's: it is told now.
      for (const listener of forgetLedgerListeners) listener();
    };
    const switching = inJarPeriodOrder(async () => {
      await forgetLedgerReconciled;
      // Longer than any login import holds the jar, so the switch waits for
      // one to end. Only a wedged jar call outlasts it, and the account
      // moves then anyway: browsing on another account's jar is the worse
      // fault.
      await jarSerializer
        .runOnEveryDomain(async () => {
          switchAccount();
        }, LOGIN_IMPORT_JAR_BARRIER_TIMEOUT_MS + BARRIER_ACTION_TIMEOUT_MS)
        .catch((error: unknown) => {
          log.warn("[browser-view] switched accounts past a held jar", {
            error: describeLogError(error),
          });
          switchAccount();
        });
      forgetLedgerReconciled = reconcileForgetLedger(accountId);
      ensureBrowserViewSession(PRIMARY_PROFILE_REQUEST);
      sessions.reportGuestsClosed(
        await manager.recreateNativeTabsOnCurrentPartition(),
        "replaced",
      );
    }).catch((error: unknown) => {
      log.warn("[browser-view] moving tabs to the account's jar failed", {
        error: describeLogError(error),
      });
    });
    primaryAccountSwitch = switching;
    void switching.then(() => {
      if (primaryAccountSwitch === switching) primaryAccountSwitch = null;
    });
  };
  bridge.authSession.on("change", followAccountForDurableJar);
  const followAccountForRemoteTabs = (): void => {
    followRemoteAccount({
      verifiedUserId: () => jarPlanePrincipal()?.userId ?? null,
      namedAccountId,
      endNetworksExcept: (userId) => {
        createdRemoteNetworks.endNetworksExcept(userId);
      },
      removePartitionsNotOwnedBy: (accountId) =>
        removeRemotePartitions((entry) => entry.userId !== accountId),
    });
  };
  bridge.authSession.on("change", followAccountForRemoteTabs);
  let followedListing: ReadonlySet<string> | null = null;
  const removeProfilesOfGoneMachines = (): void => {
    const userId = jarPlanePrincipal()?.userId ?? null;
    const listed = browserSessionsDirectory.listedHostIds();
    if (userId === null || listed === null || listed === followedListing) {
      return;
    }
    followedListing = listed;
    void followListedMachines(
      userId,
      listed,
      Date.now(),
      () =>
        jarPlanePrincipal()?.userId === userId &&
        browserSessionsDirectory.hasCompleteListing(listed),
    ).catch((error: unknown) => {
      log.warn("[remote-network] following the listed machines failed", {
        error: describeLogError(error),
      });
    });
  };
  const stopFollowingDirectoryForRemoteTabs =
    browserSessionsDirectory.subscribe(() => {
      createdRemoteNetworks.followDirectory();
      removeProfilesOfGoneMachines();
    });

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewCloseRealTabsOfTask,
    async (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      const { epicId } = browserViewIpcPayload.realTabsTask.parse(payload);
      // Closed for good in this window, where the task is no longer editable:
      // their homes must not place them here again.
      sessions.reportGuestsClosed(
        await manager.closeRealTabs(
          windowId,
          sessions.liveTabsOfEpic(windowId, epicId),
        ),
        "closedHere",
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewDirectRemoval,
    (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      manager.windows.ensureResetListener(windowId);
      return directRemovals.handle(windowId, payload, followedPrimaryAccountId);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewSessionsOpen,
    (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      const key = browserViewIpcPayload.sessionsStreamKey.parse(payload);
      manager.windows.ensureResetListener(windowId);
      sessions.open(windowId, key);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewSessionsClose,
    (event, payload) => {
      sessions.close(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.sessionsStreamKey.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewSessionsSend,
    (event, payload) => {
      const input = browserViewIpcPayload.sessionsStreamSend.parse(payload);
      sessions.send(readSenderWindowId(bridge, event), input.key, input.frame);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewAttachSurface,
    (event, payload) => {
      const attached = manager.attachSurface(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.attachSurface.parse(payload),
      );
      if (!attached) throw new Error("Electron browser tab is not available.");
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewDetachSurface,
    (event, payload) => {
      manager.detachSurface(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.detachSurface.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewControlElectronTab,
    async (event, payload) => {
      const controlled = await manager.controlElectronTab(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.electronTabControl.parse(payload),
      );
      if (!controlled)
        throw new Error("Electron browser tab is not available.");
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewGuestViewportResult,
    (event, payload) => {
      return manager.viewport.reportPresentation(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.guestViewportResult.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewGuestDrawHoldApplied,
    (event, payload) => {
      manager.drawHolds.reportApplied(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.guestDrawHoldApplied.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewGuestFrameRehideResult,
    (event, payload) => {
      manager.drawHolds.reportRehide(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.guestFrameRehideResult.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewPagePromptAnswer,
    (event, payload) => {
      manager.answerPagePrompt(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.pagePromptAnswer.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewPasskeyPickerAnswer,
    (event, payload) => {
      manager.answerPasskeyPicker(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.passkeyPickerAnswer.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewGuestHeldInputReport,
    (event, payload) => {
      manager.reportHeldGuestInput(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.guestHeldInputReport.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewGuestPressReport,
    (event, payload) => {
      manager.viewport.answerWindowPress(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.guestPressReport.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewAgentFocusReport,
    (event, payload) => {
      manager.agentFocus.report(
        readSenderWindowId(bridge, event),
        browserViewIpcPayload.agentFocusReport.parse(payload),
      );
    },
  );

  // BT-302/BT-303: the renderer is the source of truth for the guest-focused
  // input policy - which chords outrank guest keystrokes and what each one
  // means. It pushes the whole table at startup.
  bridge.handleInvoke(
    RunnerHostInvoke.browserViewSetReservedChords,
    (event, payload) => {
      manager.chords.setReservedChords(
        readSenderWindowId(bridge, event),
        parseReservedChords(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewFindInPage,
    (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      manager.find.find(
        windowId,
        browserViewIpcPayload.findRequest.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewStopFindInPage,
    (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      manager.find.stop(
        windowId,
        browserViewIpcPayload.findStop.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewCancelDownload,
    (_event, payload) => {
      cancelBrowserViewDownload(
        browserViewIpcPayload.downloadCancel.parse(payload).downloadId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewTrustCertificate,
    async (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      const input = browserViewIpcPayload.certificateTrust.parse(payload);
      if (!manager.canTrustCertificateError(windowId, input)) {
        throw new Error(
          "Browser certificate error is not active for this tile",
        );
      }
      const pending = readBrowserViewPendingCertificateError(
        input.certificateErrorId,
      );
      if (pending === null) {
        throw new Error("Browser certificate error is no longer pending");
      }
      // Trusting a certificate durably widens what this machine accepts as
      // that hostname, so main asks rather than taking the renderer's word for
      // it. The hostname is the pending record's, not the caller's - the
      // caller named an error id.
      if (
        !(await confirmDestructiveInMain({
          title: "Trust this certificate?",
          message: `Always trust the certificate for ${pending.hostname}?`,
          detail:
            "This computer will accept it for that site from now on, including in other apps that read the system trust store.",
          confirmLabel: "Trust",
        }))
      ) {
        log.info("[browser-view] certificate trust was not confirmed");
        return;
      }
      await trustBrowserCertificate(pending.hostname, pending.certificate);
      clearBrowserViewPendingCertificateError(input.certificateErrorId);
      manager.clearCertificateError(windowId, input);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewCapturePage,
    (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      return manager.capturePage(
        windowId,
        browserViewIpcPayload.tileKey.parse(payload),
      );
    },
  );

  // "Clear cookies for this site" (spec §6.5). The manager derives the site
  // from the tile's own current URL; the jars are the shared `primary` ones,
  // which are the only jars a tile menu may reach. A tile with no site to name
  // - a private session, or a non-http(s) page - has nothing to clear.
  //
  // No suppression here: the removals fire the durable jar's own change events,
  // which coalesce into the single delta that tells the host the slice is empty.
  /**
   * "Sign me out of this site", whichever door asked for it: the tile menu and
   * one row of Settings > Browser. THREE steps, in this order, and the order is
   * the correctness argument.
   *
   * The LEDGER first, before the jar is touched and before the clear is even
   * queued: the revision it bumps is what refuses observations for this site
   * from every host that has not yet acked pruning it, so bumping after the
   * clear would leave exactly the window a stale in-flight observation walks
   * through. Then the local jar, queued on the site like every other write to
   * it, so an observed sign-in for the same domain cannot land in the middle of
   * the clear and put back what it is removing. Only then is the clear marked
   * complete.
   *
   * No host frame goes out from here, and none is needed: the ledger write
   * fires the change that pushes a fresh digest onto every live stream, which
   * reaches the hosts that are attached AND the ones that come back later. The
   * Settings row used to send `clearSite` to the attached hosts and do none of
   * these three, so it cleared other machines while this one's jar kept the
   * cookies and the next capture taught them all back.
   *
   * For `accountId`, the account the confirmation was raised under: once
   * `primary` is another account's, or switching to one, nothing is done and
   * the answer is false. A switch that lands after the ledger write leaves
   * the forget pending in that account's ledger, which re-runs it when the
   * account is current again; the clear and its mark run in the site's queue,
   * where no switch lands under them.
   */
  const clearOneSavedLoginSite = async (
    domain: string,
    accountId: string | null,
  ): Promise<boolean> => {
    if (!primaryJarServes(accountId)) return false;
    const epoch = primaryJarEpoch;
    const revision = await recordForgottenBrowserSite(domain);
    const cleared = await jarSerializer.runOnDomain(domain, async () => {
      if (primaryJarEpoch !== epoch) return false;
      await clearBrowserSiteEverywhere(domain);
      await markBrowserForgetLedgerCleared(revision);
      return true;
    });
    if (cleared) {
      log.info("[browser-view] cleared cookies for one site", { domain });
    }
    return cleared;
  };

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewClearSite,
    async (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      const tile = browserViewIpcPayload.tileKey.parse(payload);
      // A real tab's site lives in that tab's own partition, and nowhere a
      // host syncs: its clear reaches that jar alone.
      const realTab = manager.readRealTabClearSiteTarget(windowId, tile);
      if (realTab !== null) {
        if (
          !(await confirmDestructiveInMain(
            clearRealTabSiteConfirmation(realTab.domain),
          ))
        ) {
          log.info("[browser-view] clearing one site was not confirmed");
          return;
        }
        // In the site's queue, so a home's seed for the site lands wholly
        // before the clear or is refused after it.
        await jarSerializer.runOnDomain(realTab.domain, () =>
          createdRemoteNetworks.clearSiteInTab(
            realTab.domain,
            realTab.guestSession,
          ),
        );
        return;
      }
      const domain = manager.readClearSiteTarget(windowId, tile);
      if (domain === null) return;
      // Confirmed for the same reason its two siblings are, and it was the one
      // that was not: a compromised renderer could navigate a tile it owns to
      // any site and then call this, signing the user out of it on every
      // machine with nothing on screen. The tile names the tile; MAIN names the
      // domain in the copy, from the tile's own current URL.
      const accountId = followedPrimaryAccountId;
      if (!(await confirmDestructiveInMain(clearSiteConfirmation(domain)))) {
        log.info("[browser-view] clearing one site was not confirmed");
        return;
      }
      if (!(await clearOneSavedLoginSite(domain, accountId))) {
        log.info("[browser-view] the account changed before one site cleared");
      }
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewStartAnnotation,
    (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      return manager.annotations.start(
        windowId,
        browserViewIpcPayload.annotationStart.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewCancelAnnotation,
    (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      manager.annotations.cancel(
        windowId,
        browserViewIpcPayload.tileKey.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewSetAnnotationTargetChatLabel,
    (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      manager.annotations.setTargetChatLabel(
        windowId,
        browserViewIpcPayload.annotationTargetChatLabel.parse(payload),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewAnnotationAttachResult,
    (event, payload) => {
      const windowId = readSenderWindowId(bridge, event);
      manager.annotations.reportAttachResult(
        windowId,
        browserViewIpcPayload.annotationAttachResult.parse(payload),
      );
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.browserViewSaveLoginsGet, () =>
    isBrowserSavedLoginsEnabled(),
  );

  // Toggling just switches which jar `primary` guests are born into and brings
  // the live tiles back on it at the same URL. Nothing is copied either way:
  // turning saving off leaves the `persist:` jar on disk untouched (that is
  // what "Forget all" is for). A real tab's persisted remote partition is
  // kept the same way: off leaves it on disk unused, and on places the tab
  // back on it, signed in as before.
  //
  // The throwaway jars - this computer's own and each home's in-memory
  // partition - keep one name for the whole run, so a saving-off period
  // starts by emptying them, before the pref flips and while no tab is on
  // them: it starts signed out, whatever an earlier period signed in there.
  // A jar whose clear fails is cleared again before any tab is placed on it,
  // and the tab is refused when that fails too (see `resolvePartition`).
  // Toggles run one at a time, each to its end, so where a tab lands never
  // depends on when the next toggle arrived.
  const setSaveLogins = async (enabled: boolean): Promise<boolean> => {
    if (!enabled && isBrowserSavedLoginsEnabled()) {
      await removeRemotePartitions(
        (entry) => !isPersistedRemotePartition(entry.partition),
      ).catch((error: unknown) => {
        log.warn("[browser-view] clearing the in-memory home jars failed", {
          error: describeLogError(error),
        });
      });
      await clearThrowawayPrimaryJar((clear) => clear()).catch(
        warnThrowawayJarClearFailed,
      );
    }
    // The pref flip takes the whole-jar barrier: the login import writes
    // the durable jar only while saving is ON and re-reads the pref inside
    // its own barrier, so a toggle can no longer slip between that read and
    // the write. The pref only - the tab recreation below runs outside, as
    // it must not queue jar work behind a gate it is itself holding. A
    // toggle confirmed while an import holds the barrier waits its budget
    // and then fails, and is retried after.
    const settled = await jarSerializer.runOnEveryDomain(
      () => setBrowserSavedLoginsEnabled(enabled),
      BARRIER_ACTION_TIMEOUT_MS,
    );
    // Open the target jar first, so the recreated guests attach to an
    // already-hardened session. The pref has flipped, so a real tab's home
    // places it again on the partition the pref names now.
    ensureBrowserViewSession(PRIMARY_PROFILE_REQUEST);
    sessions.reportGuestsClosed(
      await manager.recreateNativeTabsOnCurrentPartition(),
      "replaced",
    );
    // The home networks the tabs left end, their jars kept. The pref has
    // flipped, which is all the person asked for, so a teardown that fails
    // is logged rather than answered as a failed toggle.
    await remoteNetworks
      ?.endNetworksOffCurrentPartition()
      .catch((error: unknown) => {
        log.warn("[browser-view] ending the home networks saving left failed", {
          error: describeLogError(error),
        });
      });
    return settled;
  };
  bridge.handleInvoke(
    RunnerHostInvoke.browserViewSaveLoginsSet,
    (_event, payload): Promise<boolean> => {
      const enabled = browserViewIpcPayload.saveLogins.parse(payload);
      return inJarPeriodOrder(() => setSaveLogins(enabled));
    },
  );

  // The desktop half of "forget all browser logins" (spec §6.5). Driven by
  // Settings, alongside the `forgetLogins` frame each connected host answers by
  // shredding its own slice - and no longer by a fan-out from the host, which
  // was retired because it could only ever reach the hosts that happened to be
  // attached. See {@link forgetEveryBrowserLogin} for the delta-observer
  // suppression this runs under.
  //
  // The order is the whole correctness argument. The LEDGER is written first,
  // before a single cookie goes: its revision is what refuses in-flight
  // observations for every site at once, and it is what a host that was
  // disconnected here prunes from when it comes back. Then the localStorage
  // coordinator is reset before the tiles come back, so a recreated tile cannot
  // be re-seeded from an origin remembered pre-forget, and the tiles are
  // recreated last, at their current URLs.
  bridge.handleInvoke(
    RunnerHostInvoke.browserViewForgetLogins,
    async (): Promise<boolean> => {
      // Main decides, not the renderer: this is the single most destructive
      // action the browser surface has, and it was reachable from any code
      // running in a renderer. The
      // renderer may ASK; a native dialog the renderer cannot draw over or
      // dismiss is what turns the ask into a decision. Before the ledger
      // write, because that is the first irreversible step - it tells every
      // host to prune.
      //
      // For the account the confirmation was raised under, and nothing once
      // `primary` is another account's or switching to one.
      const accountId = followedPrimaryAccountId;
      const epoch = primaryJarEpoch;
      const routes = directRemovals.forAccount(accountId);
      const sendMain =
        accountId === null ? null : sessions.prepareForgetLogins(accountId);
      if (!(await confirmDestructiveInMain(FORGET_ALL_LOGINS_CONFIRMATION))) {
        log.info("[browser-view] forget-all was not confirmed");
        return false;
      }
      if (!primaryJarServes(accountId) || epoch !== primaryJarEpoch) {
        log.info("[browser-view] the account changed before forget-all ran");
        return false;
      }
      const revision = await recordForgetAllBrowserLogins();
      // A switch that lands from here on, up to the forget's turn on the jar,
      // leaves the forget pending in this account's ledger, which re-runs it
      // when the account is current again.
      if (
        (await forgetEveryBrowserLogin(accountId, epoch)) &&
        primaryJarEpoch === epoch
      ) {
        // Only once the jars are actually empty. Recorded after rather than
        // with the forget, so a crash in between leaves the clear pending and
        // the next launch re-runs it.
        await markBrowserForgetLedgerCleared(revision);
      }
      // Once recorded, an interrupted removal is a partial failure.
      if (!primaryJarServes(accountId) || epoch !== primaryJarEpoch) {
        throw new Error("Could not send Remove all after the account changed");
      }
      // Main takes precedence over a window's temporary direct fallback.
      // One request per computer, even across windows and tasks.
      const { connected, sent } = await directRemovals.send(
        routes,
        sendMain?.() ?? new Map(),
      );
      log.info("[browser-view] told the connected hosts to forget", {
        hosts: sent,
        connected,
      });
      if (sent !== connected) {
        throw new Error(
          "Could not send Remove all to every connected computer",
        );
      }
      return true;
    },
  );

  // "Clear" on one row of Settings > Browser. Confirmed here for the same
  // reason forget-all is: a renderer looping the saved-sites list used to
  // reproduce forget-all one domain at a time with no dialog at all. The
  // frame is main's now, so the loop has nothing to send.
  bridge.handleInvoke(
    RunnerHostInvoke.browserViewClearSavedLoginSite,
    async (_event, payload): Promise<boolean> => {
      const domain = browserViewIpcPayload.savedLoginSite.parse(payload).domain;
      const accountId = followedPrimaryAccountId;
      if (!(await confirmDestructiveInMain(clearSiteConfirmation(domain)))) {
        log.info("[browser-view] clearing one saved login was not confirmed");
        return false;
      }
      if (!(await clearOneSavedLoginSite(domain, accountId))) {
        log.info("[browser-view] the account changed before one site cleared");
        return false;
      }
      if (accountId !== null) {
        await jarSerializer.runOnDomain(domain, () =>
          clearRemoteSiteForUser(accountId, domain),
        );
      }
      return true;
    },
  );
  // Import logins from another browser. Every handler answers a result value
  // and never rejects: a rejected invoke's message is logged at WARN and
  // forwarded to Sentry, and nothing on this path - a profile path, a
  // keychain's answer, a cookie - may travel that way. The service holds the
  // paths; the renderer sees opaque ids and registrable domains only.
  // The import's jar write takes the same barrier forget-all does: it
  // touches many sites at once, and a forget confirmed while it runs must
  // wait for it rather than be marked complete under a write that then puts
  // the logins back.
  const loginImport = createLoginImportService({
    serializeJarWrite: (action) =>
      jarSerializer.runOnEveryDomain(
        action,
        LOGIN_IMPORT_JAR_BARRIER_TIMEOUT_MS,
      ),
    // The localStorage half of a site clear, on the durable jar the import
    // writes, followed by the same coordinator prune the site clear does -
    // without it the next capture ships the origins just emptied back to
    // the host. The durable jar only: the import refuses when saving is
    // off, and with it on the durable jar IS the jar the tiles are on.
    clearSiteLocalStorage: async (site, signal) => {
      const durable = durablePrimaryPartition();
      if (durable !== null) {
        // Marked first: a site whose cookies the import only overwrote has no
        // removal for the muted observer or the ledger to name, and a seeded
        // tab committing as it clears would write the home's copy back.
        markBrowserPrimarySiteRemoved(site);
        await clearBrowserSiteLocalStorage(
          site,
          ensureBrowserViewSessionForPartition(durable),
          rememberedClearSiteOrigins,
          signal,
        );
      }
      primaryProfileSnapshots.forgetOriginsUnder(site);
    },
    // The push is main's, exactly like forget-all's frames: a renderer may
    // not mint a jar frame at all. It is needed at all because the import
    // writes with the delta observer muted - the coalesced deltas that carry
    // an ordinary sign-in never fire for it, so without this capture the
    // hosts would not see the imported logins until something else asked
    // for one. Made by the import INSIDE its barrier, so a saved-logins
    // toggle queued behind the import cannot move the capture's jar first.
    // Never rejects: a stream whose capture threw must not turn a committed
    // import into a rejected invoke that the user retries and Sentry
    // records. Zero hosts is an honest answer here - the next capture
    // carries the logins.
    pushJarToHosts: async (importedSites) => {
      try {
        return await sessions.capturePrimaryProfileOnEveryHost(importedSites);
      } catch (error) {
        log.warn("[browser-view] pushing the imported logins failed", {
          error: describeLogError(error),
        });
        return 0;
      }
    },
  });

  bridge.handleInvoke(
    RunnerHostInvoke.browserViewLoginImportListSources,
    (): Promise<readonly LoginImportSource[]> => loginImport.listSources(),
  );

  // The native file dialog runs in main so the renderer never names a path;
  // the picked file is registered under an opaque id like every other source.
  // A dialog that cannot be shown answers like a cancelled one: there is no
  // file, and the OS's reason is not for the renderer or the log.
  bridge.handleInvoke(
    RunnerHostInvoke.browserViewLoginImportPickFile,
    async (event): Promise<LoginImportSource | null> => {
      try {
        const windowId = bridge.resolveSenderWindowId(event);
        const parentWindow =
          windowId === null
            ? undefined
            : bridge.windowRegistry.getRecordById(windowId)?.window;
        const options = {
          title: "Import logins from a cookie file",
          properties: ["openFile" as const],
          filters: [
            { name: "Cookie exports", extensions: ["txt", "json"] },
            { name: "All files", extensions: ["*"] },
          ],
        };
        const result = await showOpenDialog(
          "login",
          isElectronBrowserWindow(parentWindow) ? parentWindow : undefined,
          options,
        );
        const picked = result.canceled ? undefined : result.filePaths[0];
        if (picked === undefined) return null;
        const path = normalizePickedFilePath(picked);
        if (path === null) return null;
        return await loginImport.registerFile(path);
      } catch {
        return null;
      }
    },
  );

  // Payloads are validated with `safeParse`, unlike the neighbours above: a
  // malformed payload here must come back as a blocked result too, because
  // the bridge promises these calls never reject.
  bridge.handleInvoke(
    RunnerHostInvoke.browserViewLoginImportScan,
    (_event, payload): Promise<LoginImportScan> => {
      const parsed = browserViewIpcPayload.loginImportScan.safeParse(payload);
      return loginImport.scan(parsed.success ? parsed.data.sourceId : "");
    },
  );

  // The service's answer is the whole answer, the push to the hosts included:
  // it is made inside the import's barrier (see `pushJarToHosts` above).
  bridge.handleInvoke(
    RunnerHostInvoke.browserViewLoginImportRun,
    (_event, payload): Promise<LoginImportResult> => {
      const parsed = browserViewIpcPayload.loginImportRun.safeParse(payload);
      return loginImport.import(
        parsed.success
          ? parsed.data
          : {
              sourceId: "",
              scanId: "",
              domains: [],
              includeDeviceBound: false,
            },
      );
    },
  );

  bridge.disposeFns.push(() => {
    bridge.options.host.off("change", observeHostInstance);
    // Before the manager goes: no answer can arrive once the plane is down,
    // and an unanswered dangerous download must not stay on disk.
    discardHeldBrowserViewDownloads();
    setBrowserViewOnScreenProbe(() => false);
    desktopControl.dispose();
    bridge.authSession.off("change", followAccountForRemoteTabs);
    bridge.authSession.off("change", followAccountForThrowawayJar);
    bridge.authSession.off("change", followAccountForDurableJar);
    stopFollowingDirectoryForRemoteTabs();
    stopObservingNativeTabClosed();
    createdRemoteNetworks.dispose();
    sessions.dispose();
    manager.dispose();
    clearAllAttachmentGrants();
  });
  return {
    manager,
    sessions,
    preparation: desktopControl,
    flushRemotePartitions: () => createdRemoteNetworks.flushAllPartitions(),
  };
}

function wrapObservedRemoteSeedSession(
  baseSession: BrowserStorageSession,
  observer: {
    readonly noteAppliedKeys: (keys: readonly BrowserCookieKey[]) => void;
    readonly forgetAppliedKeys: (keys: readonly BrowserCookieKey[]) => void;
  },
): BrowserStorageSession {
  return {
    cookies: {
      get: (filter) => baseSession.cookies.get(filter),
      flushStore: () => baseSession.cookies.flushStore(),
      set: async (details) => {
        const cookieName = details.name;
        if (cookieName === undefined) {
          await baseSession.cookies.set(details);
          return;
        }
        const url = new URL(details.url);
        const key: BrowserCookieKey = {
          domain: details.domain ?? url.hostname,
          name: cookieName,
          path: details.path ?? url.pathname,
        };
        observer.noteAppliedKeys([key]);
        try {
          await baseSession.cookies.set(details);
        } catch (error) {
          observer.forgetAppliedKeys([key]);
          throw error;
        }
      },
    },
  };
}

export function requestRendererGuestMount(
  bridge: RunnerIpcBridge,
  windowId: string,
  input: {
    readonly partition: string;
    readonly onAttached: (guest: WebContents) => Promise<void>;
  },
): BrowserViewGuestAttachResult {
  const granted = mintAttachmentGrant({
    windowId,
    partition: input.partition,
    onAttached: input.onAttached,
    onExpired: (release) => {
      bridge.safeSendToWindow(
        windowId,
        RunnerHostEvent.browserViewGuestReleaseRequested,
        release,
      );
    },
  });
  bridge.safeSendToWindow(
    windowId,
    RunnerHostEvent.browserViewGuestMountRequested,
    granted.mount,
  );
  return {
    registrationId: granted.mount.registrationId,
    ready: granted.ready,
  };
}

export function requestRendererGuestRelease(
  bridge: RunnerIpcBridge,
  registrationId: string,
  windowId: string,
): void {
  // The grant may already be gone (the guest's own `destroyed` listener drops
  // it first), so the release IPC is sent unconditionally - the renderer's
  // handler is idempotent, and without it the `<webview>` wrapper leaks.
  releaseAttachmentGrant(registrationId);
  bridge.safeSendToWindow(
    windowId,
    RunnerHostEvent.browserViewGuestReleaseRequested,
    { registrationId },
  );
}

// Chrome-only: the popup ADOPTS the contents Chromium pre-created (see
// createBrowserPopupWindow), and passing `webPreferences` alongside an adopted
// `webContents` is rejected by Electron - the adopted contents already carry
// the opener's hardened prefs, partition and session. That inheritance is the
// fix: it is what preserves `window.opener` and the login the popup's OAuth/SSO
// flow relays through.
function createBrowserPopupWindowOptions(): BrowserWindowConstructorOptions {
  return {
    show: true,
    width: 900,
    height: 700,
    backgroundColor: "#0b0b0d",
    // A native child of a fullscreen BrowserWindow inherits macOS's
    // fullscreen space. Closing that child can leave the owning window's
    // compositor black, so arbitrary web popups must remain top-level native
    // windows. Chromium still retains the original window.opener relationship.
    fullscreen: false,
    fullscreenable: false,
    modal: false,
    kiosk: false,
  };
}

// Adopts `createWindowOptions.webContents` - the popup contents Chromium
// already created - instead of letting `new BrowserWindow` mint fresh ones.
// Adopting is what carries `window.opener` and the inherited session into the
// popup, so a nested OAuth "add account" popup still has the channel it relays
// its params through.
function createBrowserPopupWindow(input: {
  readonly windowOptions: BrowserWindowConstructorOptions;
  readonly createWindowOptions: BrowserViewPopupCreateWindowOptions;
}): BrowserViewPopupWindow {
  const adopted = input.createWindowOptions.webContents;
  const options: BrowserViewPopupCreateWindowOptions =
    adopted === undefined
      ? input.windowOptions
      : { ...input.windowOptions, webContents: adopted };
  return new BrowserWindow(options);
}

function createBrowserDevToolsWindow(
  bridge: RunnerIpcBridge,
  windowId: string,
): BrowserWindow {
  const parentWindow = bridge.windowRegistry.getRecordById(windowId)?.window;
  return new BrowserWindow({
    parent: isElectronBrowserWindow(parentWindow) ? parentWindow : undefined,
    show: true,
    width: 1200,
    height: 800,
    backgroundColor: "#0b0b0d",
    fullscreenable: false,
  });
}

function isElectronBrowserWindow(
  value: IpcManagedWindow | undefined,
): value is BrowserWindow {
  return value instanceof BrowserWindow;
}

function toBrowserViewWindow(
  value: IpcManagedWindow | undefined,
): BrowserViewWindow | null {
  if (!isElectronBrowserWindow(value)) return null;
  return {
    webContents: value.webContents,
    isDestroyed: () => value.isDestroyed(),
  };
}

const FORGET_ALL_LOGINS_CONFIRMATION: MainConfirmation = {
  title: "Remove all website sessions?",
  message:
    "Remove all your saved website sessions here and request removal on your personal computers, sandboxes and connected team computers?",
  detail: "Tabs may reload and interrupt bots.",
  confirmLabel: "Remove all",
};

function clearSiteConfirmation(domain: string): MainConfirmation {
  return {
    title: "Remove this website session?",
    message: `Remove the saved session for ${domain}?`,
    detail:
      "Traycer removes its session data from the shared collection. You may be signed out on connected Traycer hosts. Other sites are untouched.",
    confirmLabel: "Remove",
  };
}

function clearRealTabSiteConfirmation(domain: string): MainConfirmation {
  return {
    title: "Remove this website session?",
    message: `Remove the saved session for ${domain}?`,
    detail:
      "Traycer removes its session data on this device. You may be signed out here. Other sites and other devices are untouched.",
    confirmLabel: "Remove",
  };
}

function readSenderWindowId(
  bridge: RunnerIpcBridge,
  event: IpcMainInvokeEvent,
): string {
  const windowId = bridge.resolveSenderWindowId(event);
  if (windowId === null) {
    throw new Error("Browser view IPC sender window is not registered");
  }
  return windowId;
}

/** Shown and not minimised: covered still counts, as main cannot see it. */
function isRegisteredWindowShown(
  bridge: RunnerIpcBridge,
  windowId: string,
): boolean {
  const window = bridge.windowRegistry.getRecordById(windowId)?.window;
  return (
    isElectronBrowserWindow(window) &&
    !window.isDestroyed() &&
    window.isVisible() &&
    !window.isMinimized()
  );
}
