import { publishRegistrations } from "../ipc/host-delivery";
import { automaticUpdatePermission } from "../host/automatic-update-policy";
import { listVolume } from "@traycer/protocol/common/list-volume";
import { bindDesktopAccountRetirement } from "../desktop-state/desktop-account-retirement";
import { observeHostPqKeySignals } from "@traycer-clients/shared/host-client/host-key-pin";
import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  imagesLegacyApplier,
  sendsLegacyApplier,
  stashLegacyApplier,
} from "../desktop-state/legacy-appliers";
import { SandboxArtifactServer } from "../app/sandbox-artifact-server";
import { createHostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import { createHostTokenFilePersistence } from "@traycer-clients/shared/auth/host-token-file";
import { mintHostTokenViaHttp } from "@traycer-clients/shared/host-transport/remote/grant-client";
import { app, BrowserWindow, dialog, safeStorage } from "electron";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { DesktopConnectorAttemptStore } from "../auth/connector-attempt-store";
import { registerConnectorAttemptIpc } from "../ipc/connector-attempt-ipc";
import type { Event as ElectronEvent } from "electron";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { describeLogError, initLogger, log } from "../app/logger";
import {
  DRAFT_IMAGES_DIRECTORY_NAME,
  DraftImageStore,
  hexHashesIn,
} from "../draft-images/draft-image-store";
import { admitClientProcess } from "@traycer-clients/shared/host-lock/data-migration-admission";
import { MigrationAdmissionError } from "@traycer/protocol/config/data-migration-admission";
import {
  currentDataRootResolution,
  dataRootPlatformOf,
} from "@traycer/protocol/config/data-root";
import {
  describeDefaultDataRootFinding,
  inspectDefaultDataRoot,
  type DefaultDataRootFinding,
} from "@traycer/protocol/config/data-root-default-check";
import { configureAppIdentity } from "../app/app-identity";
import { installDesktopDeskPresence } from "../app/desktop-desk-presence";
import type { DeskPresenceReporter } from "../app/desk-presence";
import {
  findJumplistCommandInArgv,
  registerJumplistCommandHandling,
} from "../app/jumplist-commands";
import { ConnectorAppLinkInbox } from "../ipc/connector-app-link-ipc";
import { ConnectorLinkInbox } from "../ipc/connector-link-ipc";
import { ConnectorReturnInbox } from "../ipc/connector-return-ipc";
import { WebhookLinkInbox } from "../ipc/webhook-link-ipc";
import { webhookLinkPressStorage } from "../app/webhook-link-presses";
import type { WindowLink } from "@traycer-clients/shared/platform/app-link";
import { WebhookLinkPresses } from "@traycer-clients/shared/platform/webhook-link";
import { registerDeepLinkHandling } from "../auth/deep-link";
import { createMainWindow, loadMainWindow } from "../windows/window-factory";
import {
  DesktopTrayController,
  resolveTrayIconPath,
  buildTrayAssetContext,
  loadTrayIconImage,
  type TrayManagedWindow,
} from "../tray/tray";
import {
  canReachHostWebsocketUrl,
  HostLifecycle,
  type HostStartupError,
} from "../host/host-lifecycle";
import {
  DESKTOP_LOCK_POLL_INTERVAL_MS,
  DESKTOP_LOCK_WAIT_MS,
  HostController,
} from "../host/host-controller";
import {
  cliLockPath,
  getHostFsLayout,
  labelForEnvironment,
  smAppServiceAgentLabelId,
} from "../host/host-paths";
import { backfillSubstrateOwnerAtLaunch } from "../host/substrate-backfill-contender";
import { recordInstalledDesktopApp } from "../host/desktop-app-record";
import { HostLifecyclePolicyStore } from "../host/host-lifecycle-policy";
import { probeLocalHostActivity } from "../host/host-state";
import {
  HOST_LIFECYCLE_OBSERVATION_POLL_MS,
  HostLifecycleService,
} from "../host/host-lifecycle-transitions";
import {
  localHostCapabilityForMode,
  setAppliedLocalHostCapability,
} from "../host/local-host-capability";
import { ownProcessStartIdentityAsync } from "../host/process-identity";
import type { LocalHostCapability } from "../../ipc-contracts/host-lifecycle-types";
import {
  startLocalHostLanes,
  type LocalHostLaneStarters,
} from "./local-host-lanes";
import { readPublishedHostProcessLiveness } from "../host/host-process-liveness";
import { createHostRecoveryGovernor } from "../host/host-recovery-governor";
import {
  refreshRegistryUpdateState,
  setActiveEnvironment,
} from "../ipc/host-management-ipc";
import { onHostControllerStatusBroadcast } from "../ipc/host-controller-status-broadcast";
import {
  QUIT_HOST_MUTATION_DRAIN_TIMEOUT_MS,
  runUpdateInstallQuitSequence,
} from "./update-install-quit";
import {
  QUIT_STOP_DEADLINE_MS,
  QUIT_STOPPING_REVEAL_DELAY_MS,
  QuitTransactions,
} from "./quit-transaction";
import {
  askHostQuitNatively,
  confirmQuitAndStopHost,
} from "./host-quit-native-dialog";
import {
  ensureReachableAfterStayOpen,
  revealHiddenWindowForStopping,
} from "./quit-stay-open";
import { RunnerIpcBridge } from "../ipc/register-runner-ipc";
import { readCrossWindowUnsyncableReport } from "../ipc/lifecycle-ipc";
import {
  CLOSE_TO_TRAY_NOTICE_FILE_NAME,
  CloseToTray,
  createCloseToTrayNoticeOnce,
  HiddenToTrayWindows,
  parseCloseToTrayNoticeState,
  registryCloseToTrayWindows,
  type CloseToTrayNoticeState,
} from "../windows/close-to-tray";
import { voiceLiveWindows } from "../windows/voice-live-windows";
import { appIconBadgeWindows } from "../windows/app-icon-badge-windows";
import { installAppIconBadgeOutput } from "../app/app-icon-badge";
import { createJsonFileStore } from "../app/json-file-store";
import { trayHostLifecyclePresentation } from "../tray/tray-host-lifecycle";
import {
  createElectronVoiceTrayView,
  VoiceTrayItems,
} from "../tray/voice-tray-items";
import {
  probeLinuxTrayHost,
  trayVisibleAtClose,
} from "../tray/linux-tray-host";
import {
  applyHostUpdateMenuState,
  armLocalHostBootOnSignIn,
  refreshHostRegistryIfNotRemoved,
  refreshHostUpdateMenuState,
  runLaunchHostConvergeReconcile,
  signedInGateFromAuthSession,
  type HostUpdateMenuSurface,
  type SignedInGate,
} from "./host-launch-converge";
import type { IpcHostController } from "../ipc/runner-ipc-bridge";
import { respawnIfDown } from "./host-health-respawn";
import { bootstrapHostWithInstallState } from "./host-install-state";
import {
  checkForUpdatesAfterResume,
  checkForUpdatesNow,
  disarmQuitInstall,
  installAutoUpdater,
  isInstallingUpdate,
} from "../app/updater";
import {
  isRelocationRelaunchPending,
  isUpdateBlockedByLocation,
  maybePromptRelocateToApplications,
  registerRelocationExitGate,
  UPDATE_BLOCKED_LOCATION_REASON,
} from "../app/relocate-to-applications";
import {
  WindowRegistry,
  type RegistryManagedWindow,
} from "../windows/window-registry";
import {
  DesktopStateStore,
  resolveDesktopStateFilePath,
} from "../windows/desktop-state-store";
import {
  DESKTOP_STATE_DIRECTORY_NAME,
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
} from "../desktop-state/desktop-state-service";
import { DESKTOP_STATE_ROUTES } from "../desktop-state/desktop-state-routes";
import {
  nodeUndeliveredSendsFs,
  UndeliveredSendsStore,
} from "../desktop-state/undelivered-sends-store";
import { LandingSendStore } from "../desktop-state/landing-send-store";
import { draftRecordImageRoots } from "../desktop-state/draft-record-image-roots";
import { QUIT_STATE_FLUSH_TIMEOUT_MS, QuitGate } from "./quit-gate";
import { quitStateFlushes } from "./quit-state-flushes";
import { DesktopStateAdmissions } from "../desktop-state/desktop-state-admissions";
import {
  createWindowZoomController,
  loadInitialZoomPercentSync,
  zoomPercentToFactor,
  type WindowZoomController,
} from "../windows/window-zoom";
import {
  createWindowGeometryPersistence,
  createWindowGeometryStore,
  installPrimaryWindowGeometryPersistence,
  loadInitialWindowGeometrySync,
  resolvePrimaryWindowPlacement,
  resolveSecondaryWindowPlacement,
  type WindowGeometryPersistence,
} from "../windows/window-geometry";
import { EpicWindowOwnership } from "../windows/epic-window-ownership";
import { PerWindowState } from "../windows/per-window-state";
import {
  DesktopAuthSession,
  type VerifiedDesktopAuthSessionSnapshot,
} from "../auth/desktop-auth-session";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { FileTokenStore } from "../auth/file-token-store";
import { DesktopSupportService } from "../app/support";
import { MenuController } from "../menu/menu-controller";
import { initialRouteForRestoredWindow } from "./window-initial-route";
import { ShellQuitState } from "./shell-quit-state";
import { planActivateWithoutLiveWindow } from "./activate-window-plan";
import type { RestorableWindowEntry } from "../windows/desktop-state-store";
import { readResolutionTestDisplay } from "../windows/resolution-test-env";
import { installNotificationActivationHandler } from "../notifications";
import {
  initCrashReporter,
  installGlobalErrorHandlers,
  installProcessGoneListeners,
  logGpuInfo,
} from "../app/crash-reporter";
import { suppressWslKernelCoreDumps } from "../app/core-dump-guard";
import { pruneStaleCrashDumps } from "../app/crash-dump-prune";
import { startRendererMemorySampler } from "../app/diagnostics";
import {
  configureAppUserModelId,
  configureV8CodeCache,
  configureV8HeapSize,
  installPowerMonitorListeners,
  trimUnusedChromiumFeatures,
} from "../app/lifecycle";
import {
  acceptKeyringlessKeystore,
  browserSavedLoginsFilePath,
  initBrowserSavedLogins,
} from "../browser-view/storage/browser-saved-logins";
import {
  browserForgetLedgerFilePath,
  flushBrowserForgetLedger,
  initBrowserForgetLedger,
} from "../browser-view/storage/browser-forget-ledger";
import {
  browserPrimaryUnansweredRemovalsFilePath,
  initBrowserPrimaryUnansweredRemovals,
} from "../browser-view/storage/browser-primary-unanswered-removals";
import {
  flushLegacyBrowserForgets,
  keepLegacyBrowserForgets,
  retireLegacyBrowserJar,
} from "../browser-view/storage/browser-legacy-jar";
import { installProductionProxyAuthHandler } from "../app/proxy-auth";
import {
  browserRemotePartitionsFilePath,
  initRemotePartitionStore,
} from "../browser-view/remote-network/remote-partition-store";
import { installDesktopHostKeyPins } from "../host/host-key-pins";
import {
  installCertificateErrorHandler,
  setPendingCertificateEmitter,
} from "../app/cert-trust";
import {
  installAppProtocolHandler,
  registerAppScheme,
} from "../app/app-protocol";
import { installSandboxProtocolHandler } from "../app/sandbox-protocol";
import { applyHardwareAccelerationPreference } from "../app/gpu-acceleration";
import { applyRemoteDebuggingPortPreference } from "../app/remote-debugging-port";
import { configureHostResolverDoH } from "../app/host-resolver";
import { configureUserAgent, preconnectTraycerHosts } from "../app/network";
import {
  installScreenMonitor,
  readDisplayTopology,
} from "../app/screen-monitor";
import { installTrackpadScrollPhaseMonitor } from "../app/trackpad-scroll-phase-monitor";
import { hardenDefaultSession } from "../app/security";
import {
  getRegisteredAccelerator,
  initGlobalShortcutsRegistry,
  onGlobalShortcutsChange,
  reconcileGlobalShortcuts,
  type ShortcutTargetWindow,
} from "../app/shortcuts";
import { hydrateGlobalShortcutIntents } from "../app/global-shortcuts-preferences";
import { enableSpellCheck } from "../app/spell-check";
import { installWindowsJumplistTasks } from "../app/recent-documents";
import {
  installAccessibilityThemeForwarder,
  installDownloadObserver,
} from "../app/resilience";
import {
  defaultReconcileCliDeps,
  runLaunchTimeCliReconciliation,
} from "../cli/cli-reconcile";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";
import {
  resolveDesktopConfig,
  type DesktopConfig,
} from "../config/desktop-config";
import { installHostWakeRecovery } from "./host-wake-recovery";
import { startHostHealthMonitor } from "../host/host-health-monitor";
import {
  publishLocalHostUnresponsive,
  setLocalHostStillUnresponsiveCheck,
} from "../host/local-host-unresponsive";
import { startPendingLoginItemRevisionMonitor } from "../host/pending-login-item-revision-monitor";
import { hostManagesHostLoginItem } from "../app/host-login-item";
import { retireCompetingCliRegistrationWithContender } from "../host/launch-repair-contender";
import { DESKTOP_APP_NAME } from "../../config";

// Per-window fresh-snapshot query budget during `before-quit`. Each renderer,
// on receiving `getFreshUnsyncedSnapshot`, first AWAITS its per-window
// projection flush (open epic tabs / pane layout / drafts -> main's
// `PerWindowState`) and only then replies. Main applies a projected patch as
// it arrives, so the `desktopStateStore.flush()` that follows writes the latest
// layout whether or not the reply makes this budget. A flush that sends
// something answers after main's write batch (at most 100ms) and one write
// with two fsyncs (a few ms on a local disk), plus two local IPC round-trips
// over a small JSON payload; 300ms leaves room for that. It is deliberately
// NOT larger: the ceiling exists to bound how long quit hangs when a renderer
// is frozen (where no timeout would help), and the cached ambient snapshot is
// the fail-safe fallback on timeout.
const QUIT_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS = 300;

// How long the quit waits to learn whether a local host is running before it
// asks what to do with it. A pid.json read and a loopback presence probe
// answer in milliseconds; past this the quit asks as if the host were up.
const QUIT_HOST_LIVENESS_TIMEOUT_MS = 2_000;

// How long the quit waits for a recording of the music to finish while its
// save channels are still up: the window's last second of audio, its log's end
// and its close are local IPC and a small write, well under this. A disk that
// stalls past it leaves the files closed as they stand, which still open.
const QUIT_SOUNDTRACK_RECORDING_TIMEOUT_MS = 2_000;

/**
 * A relaunch is intended when this quit hands over to another instance: the
 * updater's `quitAndInstall`, or the macOS move to /Applications, which
 * relaunches the moved copy and quits this one from inside the call.
 */
function isRelaunchIntendedQuit(): boolean {
  return isInstallingUpdate() || isRelocationRelaunchPending();
}

/**
 * Whether a local host is running, for the quit's "no prompt for a dead
 * host": a fresh pid.json read with its presence probe, bounded. A read that
 * cannot tell - it timed out or failed - answers `true`, so a live host is
 * never skipped.
 */
async function isLocalHostRunningForQuit(
  host: HostLifecycle,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const unknown = new Promise<"unknown">((resolve) => {
    timer = setTimeout(() => {
      resolve("unknown");
    }, QUIT_HOST_LIVENESS_TIMEOUT_MS);
  });
  try {
    const read = await Promise.race([host.reloadSnapshotFromDisk(), unknown]);
    if (read === "unknown") return true;
    return read !== null;
  } catch {
    return true;
  } finally {
    clearTimeout(timer);
  }
}

// The credentials lock is held for at most one bounded refresh, so a host
// token write waits as long as a credentials write does.
const HOST_TOKENS_LOCK_WAIT_MS = 12_000;
const HOST_TOKENS_LOCK_POLL_MS = 50;

/**
 * Phased desktop boot.
 *
 * Run pre-ready setup, await admission and Electron readiness, then run the
 * ready and window phases before deferred work. Sign-in gates first install and
 * boot retries. Launch reconciliation can still restart an installed host. The
 * CLI registers the service unless Desktop manages the macOS login item. Log
 * phase and duration for each timed step to locate stalls.
 */
export async function runDesktopStartup(): Promise<void> {
  const testHooks = desktopStartupTestHooks;
  const deferredPlan =
    testHooks === null
      ? await runProductionStartupPhases()
      : await runTestStartupPhases(testHooks);

  // There is deliberately one startup → deferred handoff. Tests may replace
  // expensive Electron phases, but they never get a separate convergence
  // branch: removing this production call therefore leaves the composition
  // test red rather than silently exercising a test-only equivalent.
  runDeferred(deferredPlan.state, deferredPlan.services, () =>
    deferredPlan.runBackground(),
  );
}

interface BootState {
  readonly connectorReturns: ConnectorReturnInbox;
  readonly connectorAppLinks: ConnectorAppLinkInbox;
  readonly connectorLinks: ConnectorLinkInbox;
  readonly webhookLinks: WebhookLinkInbox;
  readonly sandboxArtifacts: SandboxArtifactServer;
  readonly config: DesktopConfig;
  // Set when a browser-return deep link arrives before the bridge is installed;
  // drained once the window phase exposes a renderer. Coalesced - the signal is
  // a payload-free nudge, so repeated cold-start arrivals collapse.
  pendingAuthReturnSignal: boolean;
  /** The newest link that arrived before `openAppLink` was set. */
  pendingAppLink: WindowLink | null;
  openAppLink: ((link: WindowLink) => void) | null;
  bridge: RunnerIpcBridge | null;
}

export interface DesktopStartupTestHooks {
  readonly config: DesktopConfig;
  runPreReady(): void;
  whenReady(): Promise<void>;
  runOnReady(): Promise<void>;
  runWindowPhase(): Promise<{
    readonly hostController: IpcHostController;
    readonly menu: HostUpdateMenuSurface;
    readonly signedIn: SignedInGate;
    readonly localHostCapability: LocalHostCapability;
  }>;
  runDeferredBackground(): void;
}

let desktopStartupTestHooks: DesktopStartupTestHooks | null = null;

/** Test-only phase replacement used to exercise `runDesktopStartup`'s real
 * handoff into `runDeferred` without constructing an Electron window. */
export function __setDesktopStartupTestHooks(
  hooks: DesktopStartupTestHooks | null,
): void {
  desktopStartupTestHooks = hooks;
}

// Single delivery path for the browser-return signal: focus + nudge the
// renderer's device poll if the bridge is ready, otherwise mark it pending for
// the window phase to drain. Payload-free - the token arrives over the poll.
function deliverAuthReturnSignal(state: BootState): void {
  if (state.bridge !== null) {
    state.bridge.deliverAuthReturnSignal();
  } else {
    state.pendingAuthReturnSignal = true;
  }
}

interface AppServices {
  readonly host: HostLifecycle;
  readonly hostController: HostController;
  readonly menu: MenuController;
  readonly windowRegistry: WindowRegistry;
  readonly zoomController: WindowZoomController;
  readonly deskPresence: DeskPresenceReporter;
  /** Consent gate for booting the local host; see `armLocalHostBootOnSignIn`. */
  readonly signedIn: SignedInGate;
  /**
   * Whether this instance runs the local-host lanes, pinned at boot from the
   * lifecycle policy. `none` skips every one of them for the life of the
   * process.
   */
  readonly localHostCapability: LocalHostCapability;
  /** The lifecycle mode surface; the quit transaction writes verdicts through it. */
  readonly hostLifecycle: HostLifecycleService;
  /**
   * Settles once the launch presence record is on disk (at once in `none`
   * mode, which publishes none). The mutation lane already waits on it; lanes
   * that spawn the CLI outside that lane wait on it themselves.
   */
  readonly launchPresence: Promise<void>;
}

interface DeferredStartupPlan {
  readonly state: BootState;
  readonly services: {
    readonly hostController: IpcHostController;
    readonly menu: HostUpdateMenuSurface;
    readonly signedIn: SignedInGate;
    readonly localHostCapability: LocalHostCapability;
  };
  runBackground(): void;
}

async function runTestStartupPhases(
  testHooks: DesktopStartupTestHooks,
): Promise<DeferredStartupPlan> {
  initLogger();
  const state: BootState = {
    sandboxArtifacts: new SandboxArtifactServer(
      (windowId, channel, request) =>
        state.bridge?.safeSendToWindow(windowId, channel, request) ?? false,
    ),
    config: testHooks.config,
    connectorReturns: new ConnectorReturnInbox(),
    connectorAppLinks: new ConnectorAppLinkInbox(),
    connectorLinks: new ConnectorLinkInbox(),
    webhookLinks: new WebhookLinkInbox(),
    pendingAuthReturnSignal: false,
    pendingAppLink: null,
    openAppLink: null,
    bridge: null,
  };
  testHooks.runPreReady();
  await testHooks.whenReady();
  await testHooks.runOnReady();
  const services = await testHooks.runWindowPhase();
  return {
    state,
    services,
    runBackground: testHooks.runDeferredBackground,
  };
}

async function runProductionStartupPhases(): Promise<DeferredStartupPlan> {
  initLogger();
  const config = resolveDesktopConfig();
  const state: BootState = {
    sandboxArtifacts: new SandboxArtifactServer(
      (windowId, channel, request) =>
        state.bridge?.safeSendToWindow(windowId, channel, request) ?? false,
    ),
    config,
    connectorReturns: new ConnectorReturnInbox(),
    connectorAppLinks: new ConnectorAppLinkInbox(),
    connectorLinks: new ConnectorLinkInbox(),
    webhookLinks: new WebhookLinkInbox(),
    pendingAuthReturnSignal: false,
    pendingAppLink: null,
    openAppLink: null,
    bridge: null,
  };

  runPreReady(state);
  // Started once the deep-link handler is registered (an `open-url` must not
  // be missed while this awaits) and settled before on-ready, whose steps are
  // the first to read or write under the data root.
  // Its failure is held as a value so it cannot surface as an unhandled
  // rejection while `whenReady` is pending.
  const admission = admitDesktopProcess().then(
    () => null,
    (error: unknown) => error,
  );
  await app.whenReady();
  const admissionFailure = await admission;
  if (admissionFailure !== null) throw admissionFailure;
  noticeDefaultDataRoot();
  await runOnReady(state);
  log.info("[desktop] app ready", {
    platform: process.platform,
    environment: config.environment,
  });
  const services = await runWindowPhase(state);
  return {
    state,
    services,
    runBackground: () => runDeferredBackground(state, services),
  };
}

/**
 * Admit this Desktop process against the data-migration startup barrier.
 * A refusal (a migration in progress, or a location record its journal does
 * not back) tells the user why and exits before anything under the data root
 * is touched; it throws so no later phase runs while the exit lands.
 */
async function admitDesktopProcess(): Promise<void> {
  let message: string;
  let code: string;
  try {
    const result = await admitClientProcess({
      component: "desktop",
      build: app.getVersion(),
      // Never block boot on the start-identity read (a PowerShell spawn on
      // Windows); the entry is completed in the background.
      identityWaitMs: 0,
    });
    if (result.kind === "admitted") return;
    message = result.decision.message;
    code = result.decision.code;
  } catch (error) {
    // Admission could not be decided (a busy or unusable bootstrap folder):
    // starting anyway would be the unchecked gap admission exists to close.
    message =
      error instanceof MigrationAdmissionError
        ? error.message
        : "Traycer could not check whether a data migration is in progress. Try again in a moment.";
    code =
      error instanceof MigrationAdmissionError
        ? error.code
        : "admission-failed";
  }
  log.error("[desktop] data migration gate refused startup - quitting", {
    code,
  });
  dialog.showErrorBox("Traycer cannot start yet", message);
  app.exit(1);
  throw new Error(`desktop startup refused: ${code}`);
}

/**
 * A populated default data folder beside the configured one. A migration's
 * retained backup is expected until `traycer data cleanup` and is only
 * logged; anything else (most likely an older Traycer version booted the
 * default folder) gets a non-blocking warning. Bounded identity check, never
 * blocks startup and never changes either folder. The log line carries no
 * path.
 */
function noticeDefaultDataRoot(): void {
  let finding: DefaultDataRootFinding;
  try {
    finding = inspectDefaultDataRoot({
      homeDir: homedir(),
      platform: dataRootPlatformOf(process.platform),
      resolution: currentDataRootResolution(),
    });
  } catch {
    return;
  }
  if (finding.kind === "none") return;
  log.warn(
    "[desktop] default data folder is populated beside the configured one",
    {
      finding: finding.kind,
    },
  );
  const detail = describeDefaultDataRootFinding(finding);
  if (finding.kind !== "unexpected" || detail === null) return;
  void dialog.showMessageBox({
    type: "warning",
    title: "Traycer",
    message: "Traycer found data in its default folder",
    detail,
    buttons: ["OK"],
  });
}

// Wrap a step in timing + a best-effort boundary. A non-fatal step throwing
// must not abort boot; the failure is logged and the next step proceeds.
async function timed(
  phase: string,
  step: string,
  run: () => void | Promise<void>,
): Promise<void> {
  const start = performance.now();
  try {
    await run();
  } catch (err) {
    log.warn("[startup] step failed", { phase, step, err });
  } finally {
    // INFO: a packaged build's log is the only record of where its start
    // went. One line per on-ready and deferred step, names and times only.
    const end = performance.now();
    log.info("[startup] step", {
      phase,
      step,
      ms: Math.round(end - start),
      msSinceStart: Math.round(end),
    });
  }
}

// Pre-ready: command-line switches, scheme registration, hardware
// acceleration toggle, V8 heap, and crash collection all run before
// Chromium initializes. These are synchronous in-process Electron calls
// (three documented sync-filesystem exceptions: the GPU and debugging-port
// preference reads in app/gpu-acceleration.ts and
// app/remote-debugging-port.ts, and the memory-backed /proc write in
// app/core-dump-guard.ts, which must land before Chromium spawns children).
export function runPreReady(state: BootState): void {
  trimUnusedChromiumFeatures();
  configureV8HeapSize();
  // No `setWebRTCIPHandlingPolicy` call, deliberately - full write-up in
  // `traycer-host`'s `BROWSER_CAPTURE_HELPER_PERMISSIONS`
  // (browser-capture-helper.ts).
  applyHardwareAccelerationPreference();
  applyRemoteDebuggingPortPreference(state.config.environment);
  suppressWslKernelCoreDumps();
  // `initCrashReporter()` must run before `registerAppScheme()`. When a
  // Sentry DSN is configured, `SentryElectron.init()` makes its own raw
  // `protocol.registerSchemesAsPrivileged([sentry-ipc])` call and only
  // afterwards replaces that method with a Proxy that merges every later
  // registration into its own. Electron keeps only the last RAW call, so
  // registering `app` first (before Sentry) gets silently discarded -
  // `app://renderer` loses its secure/cors/fetch privileges and becomes a
  // non-secure context, disabling `navigator.clipboard`/`crypto.subtle` in
  // the renderer. Registering `app` after Sentry lets its Proxy fold it in
  // alongside `sentry-ipc`. Do not reorder these two calls.
  initCrashReporter();
  installGlobalErrorHandlers();
  registerAppScheme();
  installProcessGoneListeners();

  registerDeepLinkHandling(
    () => deliverAuthReturnSignal(state),
    (delivery) => state.connectorReturns.receive(delivery),
    (link) => state.connectorLinks.receive(link),
    (link) => {
      if (
        link.kind !== "taskLink" &&
        link.kind !== "chatLink" &&
        link.kind !== "connectorLink"
      )
        state.connectorAppLinks.receive(link);
      else if (state.openAppLink === null) state.pendingAppLink = link;
      else state.openAppLink(link);
    },
    (link, live) => state.webhookLinks.receive(link, live),
  );
}

// Post-ready configuration. These steps are independent of one another, so
// they run concurrently - each individually timed.
async function runOnReady(state: BootState): Promise<void> {
  // Pin the active host environment before the bridge (and its
  // host-management / ensure handlers) is installed in the window phase.
  // Synchronous and ordering-sensitive, so done first.
  setActiveEnvironment(state.config.environment);
  app.once(
    "will-quit",
    listVolume.start(
      "desktop",
      app.getVersion(),
      () => BrowserWindow.getFocusedWindow() !== null,
      (interval) => log.info("[list volume]", interval),
    ),
  );

  await Promise.all([
    timed("on-ready", "app-protocol", () => installAppProtocolHandler()),
    timed("on-ready", "sandbox-protocol", () =>
      installSandboxProtocolHandler(state.sandboxArtifacts),
    ),
    timed("on-ready", "app-identity", () => configureAppIdentity(state.config)),
    timed("on-ready", "app-user-model-id", () => configureAppUserModelId()),
    timed("on-ready", "v8-code-cache", () => configureV8CodeCache()),
    timed("on-ready", "user-agent", () => configureUserAgent()),
    timed("on-ready", "host-resolver-doh", () => configureHostResolverDoH()),
    timed("on-ready", "harden-session", () => hardenDefaultSession()),
    // Before anything is wrapped: a Linux desktop with no keyring keeps keys
    // under safeStorage's fixed key, as Chrome does there.
    timed("on-ready", "browser-keystore", () => acceptKeyringlessKeystore()),
    // One file read: whether this machine saves browser logins. On by default.
    timed("on-ready", "browser-saved-logins", () =>
      initBrowserSavedLogins(browserSavedLoginsFilePath()),
    ),
    // The index of real tabs' remote partitions, which a sign-out removes even
    // when they were not opened in this run.
    timed("on-ready", "browser-remote-partitions", () =>
      initRemotePartitionStore(browserRemotePartitionsFilePath()),
    ),
    // The second: which logins the user has forgotten, and how far each host
    // has confirmed it pruned them (universal-sign-in ticket 04). It has to be
    // read before any host stream can attach, because an unloaded ledger reads
    // as "nothing was ever forgotten" - the one wrong answer this file has.
    timed("on-ready", "browser-forget-ledger", () =>
      initBrowserForgetLedger(browserForgetLedgerFilePath()),
    ),
    // The sign-outs from this desktop's own jar each home has not answered:
    // read before any host stream can attach, so each connection holds them.
    timed("on-ready", "browser-primary-unanswered-removals", () =>
      initBrowserPrimaryUnansweredRemovals(
        browserPrimaryUnansweredRemovalsFilePath(),
      ),
    ),
    // Once, on the first start where each account has its own jar: the jar
    // every account shared, and its ledger, go. What that ledger still owes,
    // and to which accounts, is kept first, and read on every start before
    // any host stream can attach. The clear is not awaited: no account browses on
    // that jar, so nothing waits for it to empty.
    timed("on-ready", "browser-legacy-jar", async () => {
      await keepLegacyBrowserForgets(state.config.environment);
      void retireLegacyBrowserJar(state.config.environment).catch(
        (error: unknown) => {
          log.warn("[browser-view] retiring the shared browser jar failed", {
            error: describeLogError(error),
          });
        },
      );
    }),
    timed("on-ready", "spell-check", () => enableSpellCheck()),
    timed("on-ready", "notification-handler", () =>
      installNotificationActivationHandler(),
    ),
    timed("on-ready", "proxy-auth", () => installProductionProxyAuthHandler()),
    timed("on-ready", "cert-handler", () => installCertificateErrorHandler()),
    // Before any host list is fetched: an unbacked pin store is a pass-through,
    // and a registry answer that slipped through before the install would pin
    // (or admit) a key nothing checked.
    timed("on-ready", "host-key-pins", () => installDesktopHostKeyPins()),
    timed("on-ready", "jumplist", () => installWindowsJumplistTasks()),
    timed("on-ready", "download-observer", () => installDownloadObserver()),
    timed("on-ready", "preconnect", () => preconnectTraycerHosts()),
    timed("on-ready", "gpu-info", () => logGpuInfo()),
    timed("on-ready", "crash-dump-prune", () => pruneStaleCrashDumps()),
    timed("on-ready", "global-shortcuts-preferences", () =>
      hydrateGlobalShortcutIntents().then(() => undefined),
    ),
  ]);
}

// Window phase - inherently sequential + stateful: build the services,
// create + load the window (first paint), install the IPC bridge + menu,
// and wire app-lifecycle handlers. No host work here; the host is
// provisioned post-auth via the ensure IPC.
async function runWindowPhase(state: BootState): Promise<AppServices> {
  const { config } = state;
  const appDisplayName = app.getName();
  const devWindowTitle =
    appDisplayName === DESKTOP_APP_NAME ? null : appDisplayName;

  const desktopStateStore = new DesktopStateStore({
    filePath: resolveDesktopStateFilePath(),
    logger: log,
  });
  await desktopStateStore.load();
  const authSession = new DesktopAuthSession();
  const desktopStateAdmissions = new DesktopStateAdmissions(authSession);
  // A released computer main remembered was the person's who signed out.
  authSession.on("change", (session) => {
    if (session.status !== "signed-in") processReleasedHosts.forgetAll();
  });
  // Owner of the single machine-local credentials file (tech plan §3). ENV-scoped
  // (shared across dev slots + the CLI), never slot-scoped. The bridge disposes it.
  const authTokenStore = new FileTokenStore({
    environment: config.environment,
    authnBaseUrl: config.authnBaseUrl,
    watchImpl: undefined,
  });
  // Before any window exists: every window's first read is this snapshot.
  const desktopStateService = new DesktopStateService({
    directory: join(app.getPath("userData"), DESKTOP_STATE_DIRECTORY_NAME),
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock: systemDesktopStateClock,
    logger: log,
  });
  const draftImageStore = new DraftImageStore({
    directory: join(
      app.getPath("userData"),
      DESKTOP_STATE_DIRECTORY_NAME,
      DRAFT_IMAGES_DIRECTORY_NAME,
    ),
    logger: log,
    ledger: desktopStateService,
    clock: systemDesktopStateClock,
  });
  const undeliveredSends = new UndeliveredSendsStore({
    directory: join(app.getPath("userData"), DESKTOP_STATE_DIRECTORY_NAME),
    fs: nodeUndeliveredSendsFs,
    clock: systemDesktopStateClock,
    logger: log,
    ledger: desktopStateService,
  });
  // Every legacy family's destination takes its apply through the service's
  // one publication; a family a crash left staged is finished before any
  // window is served (`recoverLegacy`, once the windows' state exists).
  desktopStateService.registerLegacyFamily(
    "sends",
    sendsLegacyApplier(undeliveredSends),
  );
  desktopStateService.registerLegacyFamily(
    "images",
    imagesLegacyApplier(draftImageStore),
  );
  const landingSends = new LandingSendStore({
    directory: join(app.getPath("userData"), DESKTOP_STATE_DIRECTORY_NAME),
    fs: nodeUndeliveredSendsFs,
    clock: systemDesktopStateClock,
    logger: log,
    ledger: desktopStateService,
  });
  let livePerWindowState: PerWindowState | null = null;
  const stopSharedAccountRetirement = bindDesktopAccountRetirement(
    desktopStateService,
    authSession,
    {
      undelivered: undeliveredSends,
      landing: landingSends,
      windows: desktopStateStore,
      liveWindows: () => livePerWindowState,
    },
  );
  await desktopStateService.load();
  // Bind the Clear fence before any window can read its landing rows.
  desktopStateStore.bindClearFence(desktopStateService);
  await draftImageStore.load().catch((error: unknown) => {
    log.warn("[draft-images] could not load the store", {
      error: loggableError(error),
    });
  });
  undeliveredSends.load();
  landingSends.load();
  // A send not yet delivered keeps its images; unread or held, collection holds.
  draftImageStore.registerPersistedImageRootSource(() =>
    undeliveredSends.rootHashes(),
  );
  draftImageStore.registerPersistedImageRootSource(() =>
    landingSends.chatDraftRootHashes(),
  );

  const launchDisplay =
    readResolutionTestDisplay(process.env) ??
    readDisplayTopology().displays.find((display) => display.primary) ??
    null;
  const initialZoomPercent = loadInitialZoomPercentSync(launchDisplay ?? null);
  let currentWindowGeometry = loadInitialWindowGeometrySync();
  const windowGeometryStore = createWindowGeometryStore();
  const windowGeometryPersistence =
    createWindowGeometryPersistence(windowGeometryStore);
  // Set on the first before-quit pass. Ordinary window close remains a
  // separate lifecycle and takes one final browser capture first.
  const shellQuitState = new ShellQuitState();
  let appExitAuthorized = false;
  const approvedNativeCloses = new Set<string>();
  let zoomController: WindowZoomController | null = null;
  let windowRegistry: WindowRegistry | null = null;
  // Built once the tray and the lifecycle service exist; until then a close
  // is an ordinary close.
  let closeToTray: CloseToTray | null = null;
  async function requestWindowClose(
    windowId: string,
    authorize: () => boolean,
    close: (nativeClose: boolean) => void,
  ): Promise<void> {
    const bridge = state.bridge;
    const window = windowRegistry?.getWindowById(windowId);
    if (window == null || window.isDestroyed()) return;
    if (bridge === null || appExitAuthorized) {
      if (authorize()) close(false);
      return;
    }
    if (shellQuitState.isQuitting()) return;
    if (bridge.windowCloseAttempts.has(windowId)) {
      bridge.quitDecisions.retryAcknowledgedDecision(windowId);
      return;
    }
    const completion = Promise.withResolvers<void>();
    bridge.windowCloseAttempts.set(windowId, completion.promise);
    let closing = false;
    const attempt = bridge.unsyncedExitGate.createAttempt({
      kind: "close-window",
      windowId,
      timeoutMs: QUIT_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS,
      askNatively: async () => {
        if (window.isDestroyed() || shellQuitState.isQuitting()) return false;
        const { response } = await dialog.showMessageBox(window, {
          type: "warning",
          message: "You have unsynced changes.",
          buttons: ["Close anyway", "Keep open"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        return response === 0;
      },
    });
    try {
      const outcome = await attempt.check();
      if (outcome === "cancelled") return;
      const nativeClose = outcome === "native-close";
      if (
        shellQuitState.isQuitting() ||
        windowRegistry?.getWindowById(windowId) !== window ||
        window.isDestroyed()
      )
        return;
      closing = true;
      if (!nativeClose) {
        await bridge.requestWindowUnsyncedSnapshots(
          windowId,
          QUIT_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS,
          { reviewOnly: false },
        );
      }
      const ownsBrowserGuests =
        bridge.needsFinalBrowserCaptureForWindow(windowId);
      if (ownsBrowserGuests) {
        await bridge
          .captureFinalBrowserStateForWindow(windowId)
          .catch((error: unknown) => {
            log.warn(
              "[desktop] final browser capture failed during window close",
              { windowId, error },
            );
          });
      }
      closing =
        windowRegistry?.getWindowById(windowId) === window &&
        !window.isDestroyed() &&
        authorize();
      if (!closing) return;
      const guestsClosed = ownsBrowserGuests
        ? bridge.closeBrowserGuestsForWindow(windowId)
        : Promise.resolve();
      close(nativeClose);
      await guestsClosed.catch((error: unknown) => {
        log.warn("[desktop] closing a window's browser tabs failed", {
          windowId,
          error,
        });
      });
    } finally {
      if (!closing) attempt.restorePresentation();
      bridge.windowCloseAttempts.delete(windowId);
      completion.resolve();
    }
  }

  function onWindowClose(windowId: string, event: ElectronEvent): void {
    if (appExitAuthorized || approvedNativeCloses.has(windowId)) return;
    // Electron's native updater can close windows before emitting before-quit.
    // The install IPC has already approved this teardown under the update policy.
    if (isInstallingUpdate()) {
      shellQuitState.markQuitting();
      return;
    }
    if (closeToTray?.interceptClose(windowId, event) === true) return;
    if (state.bridge === null || windowRegistry === null) return;
    const window = windowRegistry.getWindowById(windowId);
    if (window === null) return;
    event.preventDefault();
    const close = (nativeClose: boolean): void => {
      if (nativeClose) {
        window.destroy();
        return;
      }
      approvedNativeCloses.add(windowId);
      try {
        window.close();
      } finally {
        approvedNativeCloses.delete(windowId);
      }
    };
    void requestWindowClose(windowId, () => true, close).catch(
      (error: unknown) => {
        log.warn("[desktop] window close failed", { windowId, error });
      },
    );
  }
  installAppIconBadgeOutput(
    appIconBadgeWindows,
    (windowId) => windowRegistry?.getWindowById(windowId) ?? null,
  );
  windowRegistry = new WindowRegistry({
    beforeForceClose: requestWindowClose,
    createWindow: (request) => {
      const zoomFactor =
        zoomController?.getZoomFactor() ??
        zoomPercentToFactor(initialZoomPercent);
      const sourceWindow = windowRegistry?.getMruRecord()?.window ?? null;
      const isPrimaryWindow = sourceWindow === null;
      const placement =
        sourceWindow === null
          ? resolvePrimaryWindowPlacement({
              saved: currentWindowGeometry,
              topology: readDisplayTopology(),
            })
          : resolveSecondaryWindowPlacement({
              sourceWindow,
              topology: readDisplayTopology(),
            });
      const createdWindow = createMainWindow({
        devWindowTitle,
        preloadPath: config.preloadPath,
        windowId: request.windowId,
        zoomFactor,
        placement,
      });
      if (isPrimaryWindow) {
        installPrimaryWindowGeometryPersistence(
          createdWindow,
          windowGeometryPersistence,
          (state) => {
            currentWindowGeometry = state;
          },
          () =>
            appExitAuthorized ||
            approvedNativeCloses.has(request.windowId) ||
            isInstallingUpdate(),
        );
      }
      createdWindow.on("close", (event) => {
        onWindowClose(request.windowId, event);
      });
      return createdWindow;
    },
    loadWindow: (createdWindow) => loadMainWindow(createdWindow),
  });
  const createdZoomController = createWindowZoomController(
    windowRegistry,
    initialZoomPercent,
  );
  zoomController = createdZoomController;

  desktopStateStore.isolateLanding();
  const restorableWindowEntries =
    desktopStateStore.getRestorableWindowEntries();
  if (restorableWindowEntries.length > 0) {
    const reconciliation = desktopStateStore.reconcileRestoredWindows({
      liveWindowIds: restorableWindowEntries.map((entry) => entry.windowId),
    });
    log.info("[desktop-state] reconciled startup state to live windows", {
      restoredWindowIds: reconciliation.restoredWindowIds,
      restoredEpicCount: reconciliation.restoredEpicIds.length,
      prunedOwnershipCount: reconciliation.prunedOwnershipCount,
      removedDuplicateTabCount: reconciliation.removedDuplicateTabCount,
    });
  }

  const ownership = new EpicWindowOwnership(desktopStateStore);
  const perWindowState = new PerWindowState(desktopStateStore);
  perWindowState.on("change", ({ snapshot }) => {
    if (snapshot.landingAccountChanged === true) ownership.restoreMountedTabs();
  });
  const stopLandingAccounts = perWindowState.followAccounts(
    desktopStateAdmissions,
  );
  livePerWindowState = perWindowState;
  // Before any window reads its drafts: a delivered draft is never served.
  perWindowState.bindDeliveredLandingDrafts(landingSends);
  perWindowState.followAcceptedClear(() =>
    desktopStateService.publishedClearRevision(),
  );
  desktopStateService.registerLegacyFamily(
    "stash",
    stashLegacyApplier(perWindowState),
  );
  await desktopStateService.recoverLegacy();
  const deskPresence = installDesktopDeskPresence(
    desktopStateService,
    windowRegistry,
  );
  const syncWindowSession = (
    session: VerifiedDesktopAuthSessionSnapshot,
  ): void => {
    deskPresence.syncAuth(session);
    if (session.verified) perWindowState.refreshLandingAccounts();
  };
  authSession.on("change", syncWindowSession);
  deskPresence.syncAuth(authSession.get());
  // After recovery: a recovered stash can give a window its first saved
  // drafts, and it opens with the rest. A blank window only when there is
  // none to restore.
  for (const entry of desktopStateStore.getRestorableWindowEntries()) {
    windowRegistry.createWithId({
      windowId: entry.windowId,
      initialRoute: initialRouteForRestoredWindow(
        perWindowState,
        entry.windowId,
      ),
      beforeLoad: null,
    });
  }
  if (windowRegistry.records().length === 0) {
    windowRegistry.createWithId({
      windowId: randomUUID(),
      initialRoute: null,
      beforeLoad: null,
    });
  }

  // Every window's landing drafts and canvases, as main holds them and as the
  // file has them: never narrower than either.
  draftImageStore.registerPersistedImageRootSource(() => {
    if (!desktopStateStore.loadedAuthoritatively()) {
      throw new Error("desktop-windows.json has not loaded authoritatively");
    }
    const roots = new Set<string>();
    hexHashesIn(perWindowState.allSnapshots(), roots);
    hexHashesIn(desktopStateStore.getWindowSnapshots(), roots);
    hexHashesIn(desktopStateStore.allLandingRoots(), roots);
    return roots;
  });
  // Every unsent draft's images, as the draft records name them.
  draftImageStore.registerPersistedImageRootSource(() =>
    draftRecordImageRoots(desktopStateService),
  );
  // The person's host-only tokens, in the file beside the credentials file and
  // written under its lock. Main is the only writer on this machine's desktop.
  const hostTokens = createHostTokenSource({
    persistence: createHostTokenFilePersistence({
      environment: config.environment,
      lockWaitMs: HOST_TOKENS_LOCK_WAIT_MS,
      lockPollIntervalMs: HOST_TOKENS_LOCK_POLL_MS,
    }),
    mint: (hostId, signInToken, signal) =>
      mintHostTokenViaHttp(config.authnBaseUrl, hostId, signInToken, signal),
    // Main's own verified copy of the person's sign-in, which every window
    // already sends it: a mint spends nothing authn has not confirmed.
    signIn: (userId) => {
      const session = authSession.get();
      return session.verified && session.profile?.userId === userId
        ? session.token
        : null;
    },
    now: Date.now,
  });

  const hostLabel = labelForEnvironment(config.environment);
  const hostLayout = getHostFsLayout(config.environment);
  // The host lifecycle policy, read ONCE for the capability this instance
  // boots with, before any host object or IPC handler exists. `none` means
  // this machine runs no local host: every local-host lane below is skipped
  // for the life of the process, and turning the lanes back on is
  // restart-to-apply. Every later decision re-reads the file (the CLI
  // co-writes it); only this boot fact is pinned.
  const lifecycleStore = new HostLifecyclePolicyStore({
    hostHomeDir: hostLayout.rootDir,
    pidMetadataFile: hostLayout.pidMetadataFile,
    ownPid: process.pid,
    readOwnStartIdentity: ownProcessStartIdentityAsync,
    now: () => new Date(),
  });
  const bootPolicy = await lifecycleStore.readPolicy();
  const localHostCapability = localHostCapabilityForMode(bootPolicy.mode);
  setAppliedLocalHostCapability(localHostCapability);
  log.info("[host-lifecycle] boot policy read", {
    mode: bootPolicy.mode,
    rev: bootPolicy.rev,
    reason: localHostCapability === "none" ? "no-local-host" : "managed",
  });
  void recordInstalledDesktopApp(hostLayout.rootDir);
  // Desktop never bundles or supervises the host binary - the CLI is the
  // lifecycle authority. This lifecycle is metadata-first: it watches the
  // environment-scoped pid.json and connects.
  const host = new HostLifecycle({
    layout: hostLayout,
    bundledBinaryPath: null,
    label: hostLabel,
    readyTimeoutMs: undefined,
    reachabilityProbe: undefined,
  });
  if (localHostCapability === "none") {
    // Constructed (the IPC surface and the lifecycle-record watch need it)
    // but never bootstrapped: its snapshot stays null, which is what makes
    // every local-host consumer - browser-view locality, the renderer's
    // local-host subscription - read "no local host".
    host.disableLocalHostTracking();
  }
  // Single main-process owner of every host-lifecycle mutation (Host Update
  // Layer Redesign Tech Plan, "Desktop main: HostController"). `host`
  // (`HostLifecycle`) stays the read side - metadata-first discovery,
  // reachability, the renderer-facing snapshot - `hostController` owns every
  // write.
  const hostController = new HostController({
    mayUpdateAutomatically: automaticUpdatePermission(
      authSession,
      config.authnBaseUrl,
      hostLayout,
    ),
    environment: config.environment,
    hostLifecycle: host,
    supervisorRun: lifecycleStore,
    // Report successful controller probes to repair a degraded endpoint
    // verdict even when the host is busy.
    reachabilityProbe: async (websocketUrl: string): Promise<boolean> => {
      const answered = await canReachHostWebsocketUrl(websocketUrl);
      if (answered) host.noteEndpointAnswered();
      return answered;
    },
    desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
    desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
  });
  if (localHostCapability === "none") {
    // Belt and braces behind the skipped lanes: any automatic start that
    // still reached the controller (an ensure from the renderer, a stray
    // converge) is a no-op for the life of the process.
    hostController.quiesce();
  }
  const hostLifecycle = new HostLifecycleService({
    store: lifecycleStore,
    controller: hostController,
    records: host,
    localHostCapability,
    pollIntervalMs: HOST_LIFECYCLE_OBSERVATION_POLL_MS,
  });
  // The presence record goes on disk BEFORE any converge intent can spawn the
  // CLI: a supervisor the desktop's own grant admits, and a crash relaunch
  // shortly after, must both see a live presence. Nothing above submits a
  // mutation or spawns the CLI, and nothing may: the hold covers only what is
  // submitted after it.
  const launchPresence = hostLifecycle.holdLaneOnLaunchPresence();
  // The mutation lane's NDJSON progress is the only evidence main has that a
  // first install is still downloading/extracting rather than stuck. Feeding it
  // to the lifecycle is what keeps `bootstrap()` from declaring "Traycer Host
  // did not start" over an install that is minutes from finishing
  // (traycer#862). Wired here, at the one place that owns both objects, rather
  // than handing the lifecycle a controller it must not otherwise touch - the
  // controller already holds the lifecycle, and the reverse edge would be a
  // cycle.
  hostController.onMutationProgress(() => {
    host.notifyProvisioningActivity();
  });
  const support = new DesktopSupportService({
    appName: appDisplayName,
    host,
    readHostEnsureFailure: async () =>
      (await hostController.getStatus()).lastEnsureFailure,
    authSession,
    hostLayout,
  });

  const tray = await createTraySafe(createMruWindowProxy(windowRegistry));
  const registryForClose = windowRegistry;
  // The windows close-to-tray hid - the only hidden ones. Shared with the
  // quit's stopping reveal.
  const hiddenToTray = new HiddenToTrayWindows();
  closeToTray = new CloseToTray({
    platform: process.platform,
    // A constructed tray is enough on Windows (the notification area always
    // exists); on Linux the icon is seen only when a StatusNotifier host is
    // registered right now.
    hasTray: () =>
      trayVisibleAtClose({
        platform: process.platform,
        trayConstructed: tray !== null,
        probe: () => probeLinuxTrayHost(null),
      }),
    isQuitting: () => shellQuitState.isQuitting(),
    readQuitMode: async () => (await hostLifecycle.readQuitPolicy()).mode,
    windows: registryCloseToTrayWindows(registryForClose, hiddenToTray),
    requestQuit: () => {
      app.quit();
    },
    voiceLive: (windowId) => voiceLiveWindows.isLive(windowId),
    showNoticeOnce: createCloseToTrayNoticeOnce({
      store: createJsonFileStore<CloseToTrayNoticeState>(
        join(app.getPath("userData"), CLOSE_TO_TRAY_NOTICE_FILE_NAME),
        { shown: false },
        parseCloseToTrayNoticeState,
      ),
      show: () =>
        tray === null
          ? Promise.resolve(false)
          : tray.showNotice({
              title: "Traycer is still running",
              content:
                "Traycer is still running in the tray. Quit from the tray to stop the host.",
            }),
    }),
  });

  log.debug("[desktop] authn base URL", { authnBaseUrl: config.authnBaseUrl });
  const bridge = new RunnerIpcBridge({
    sandboxArtifacts: state.sandboxArtifacts,
    host,
    hostController,
    authnBaseUrl: config.authnBaseUrl,
    authTokenStore,
    hostTokens,
    // Device flow is the only login - there is no loopback redirect_uri to
    // snapshot - so the renderer always falls back to the custom-scheme
    // sign-in URL composition.
    authRedirectUri: null,
    tray,
    windowRegistry,
    ownership,
    perWindowState,
    authSession,
    support,
    zoomController: createdZoomController,
    quitState: shellQuitState,
    reopenForHostUpdate: () => {
      if (app.isPackaged && !isRelaunchIntendedQuit()) {
        shellQuitState.requestHostUpdateReopen(() => app.quit());
      }
    },
  });
  bridge.disposeFns.push(
    publishRegistrations((delivery) =>
      bridge.fanOut(RunnerHostEvent.hostPqKeySignal, delivery),
    ),
    observeHostPqKeySignals((signal) => {
      bridge.fanOut(RunnerHostEvent.hostPqKeySignal, signal);
    }),
  );
  bridge.install();
  bridge.warmBearerKeys();
  registerConnectorAttemptIpc(
    bridge,
    windowRegistry,
    new DesktopConnectorAttemptStore({
      credentialsPath: cliCredentialsPath(config.environment),
      installation: app.getPath("userData"),
      authnBaseUrl: config.authnBaseUrl,
      credentials: authTokenStore,
      keyring: () => safeStorage,
      platform: process.platform,
    }),
  );
  bridge.disposeFns.push(() => {
    authSession.off("change", syncWindowSession);
    deskPresence.dispose();
    stopLandingAccounts();
    desktopStateAdmissions.dispose();
  });
  bridge.installDesktopState(
    desktopStateService,
    desktopStateAdmissions,
    landingSends,
  );
  bridge.installDraftImages(draftImageStore);
  bridge.installUndeliveredSends(undeliveredSends);
  bridge.installPendingLandingReturn(
    desktopStateAdmissions,
    perWindowState,
    desktopStateService,
    undeliveredSends,
    draftImageStore,
  );
  bridge.installLandingSends(landingSends, perWindowState);
  bridge.disposeFns.push(() => {
    stopSharedAccountRetirement();
    landingSends.dispose();
    undeliveredSends.dispose();
    draftImageStore.dispose();
  });
  // Before any window loads: the preload reads `localHostCapability`
  // synchronously at load.
  bridge.installHostLifecycle(hostLifecycle, localHostCapability);
  state.bridge = bridge;
  hostLifecycle.startObserving();
  bridge.disposeFns.push(() => hostLifecycle.dispose());

  // The voice item: shown while a window's voice session is live and the
  // window is away, gone when the session ends; disposed with the bridge at
  // quit.
  const voiceTrayItems = new VoiceTrayItems({
    source: voiceLiveWindows,
    trayVisible: () =>
      process.platform === "linux"
        ? probeLinuxTrayHost(null)
        : Promise.resolve(true),
    createView: async (indicator, actions) =>
      createElectronVoiceTrayView({
        image: await loadTrayIconImage(
          resolveTrayIconPath(buildTrayAssetContext()),
        ),
        platform: process.platform,
        indicator,
        actions,
      }),
    sendAction: (windowId, action) => {
      bridge.safeSendToWindow(
        windowId,
        RunnerHostEvent.voiceTrayAction,
        action,
      );
    },
    returnTo: (windowId) => {
      windowRegistry.focusById(windowId);
    },
  });
  bridge.disposeFns.push(() => voiceTrayItems.dispose());

  installAccessibilityThemeForwarder((snapshot) => {
    bridge.fanOut(RunnerHostEvent.accessibilityThemeChange, snapshot);
  });
  setPendingCertificateEmitter((entry) => {
    bridge.fanOut(RunnerHostEvent.certificateErrorPending, entry);
  });
  installScreenMonitor((reason, topology) => {
    bridge.refreshBrowserDisplayScale();
    bridge.fanOut(RunnerHostEvent.displayTopologyChange, { reason, topology });
  });
  bridge.disposeFns.push(
    createdZoomController.onChange(() => {
      bridge.refreshBrowserDisplayScale();
    }),
  );
  // A window dragged to a display of another scale changes no display.
  const refreshMovedWindowScale = (): void => {
    bridge.refreshBrowserDisplayScale();
  };
  windowRegistry.on("moved", refreshMovedWindowScale);
  bridge.disposeFns.push(() => {
    windowRegistry.off("moved", refreshMovedWindowScale);
  });
  // Every window gets the stream; AppKit already routed the wheel ticks to
  // the window under the pointer, and the renderer only claims a sequence
  // once its own DOM wheel ticks confirm it is that window.
  bridge.disposeFns.push(
    installTrackpadScrollPhaseMonitor((event) => {
      bridge.fanOut(RunnerHostEvent.trackpadScrollPhase, event);
    }),
  );

  const menu = new MenuController({
    appName: appDisplayName,
    platform: process.platform,
    windowRegistry,
    host,
    authSession,
    perWindowState,
    tray,
    zoomController: createdZoomController,
    dispatchRendererCommand: (command) =>
      bridge.dispatchMenuCommand(command) ?? false,
    reloadBrowserTab: (webContentsId, ignoreCache) =>
      bridge.reloadBrowserTab(webContentsId, ignoreCache),
    checkForUpdates: () =>
      checkForUpdatesNow(config.isDev, "manual").then(() => undefined),
    localHostLanes: {
      localHostLanesActive: () => hostLifecycle.localHostLanesActive(),
      localHostRunIsForeground: () =>
        hostLifecycle.currentRunAdmission() === "foreground",
      onChange: (listener) => hostLifecycle.onChange(listener),
    },
  });
  menu.install();

  registerJumplistCommandHandling({
    dispatch: (command) => menu.dispatchShellCommand(command),
    focusMainWindow: () => {
      const record = windowRegistry.getMruRecord();
      if (record !== null) {
        windowRegistry.focusById(record.windowId);
      }
    },
  });
  // Cold-start jump-list launch: `--new-epic` is satisfied by the window
  // startup opens anyway; `--open-settings` must wait for the first renderer
  // to load before it can host the settings surface.
  if (findJumplistCommandInArgv(process.argv) === "app.openSettings") {
    const settingsTarget = windowRegistry.records()[0];
    settingsTarget?.window.webContents.once("did-finish-load", () => {
      menu.dispatchShellCommand("app.openSettings");
    });
  }

  // Drain a browser-return signal captured before the bridge was ready, once
  // the first startup renderer has installed its listeners.
  if (state.pendingAuthReturnSignal) {
    state.pendingAuthReturnSignal = false;
    const deepLinkTarget = windowRegistry.records()[0];
    deepLinkTarget?.window.webContents.once("did-finish-load", () => {
      bridge.deliverAuthReturnSignal();
    });
  }

  wireAppLifecycle(
    state,
    {
      host,
      hostController,
      hostLifecycle,
      menu,
      windowRegistry,
      hiddenToTray,
      bridge,
      tray,
      desktopStateStore,
      desktopStateService,
      landingSends,
      windowGeometryPersistence,
      quitState: shellQuitState,
      deskPresence: deskPresence.reporter,
    },
    () => {
      appExitAuthorized = true;
    },
  );

  for (const record of windowRegistry.records()) {
    void windowRegistry.loadById(record.windowId).catch((err) => {
      log.warn("[desktop] restored window load failed", {
        windowId: record.windowId,
        err,
      });
    });
  }

  return {
    host,
    hostController,
    menu,
    windowRegistry,
    zoomController: createdZoomController,
    deskPresence: deskPresence.reporter,
    signedIn: signedInGateFromAuthSession(authSession),
    localHostCapability,
    hostLifecycle,
    launchPresence,
  };
}

// Force launch and debounced wake probes so a recent cache entry cannot
// hide a new release. Long sessions use the poll interval as the cache
// threshold. These checks may stage an update, but must never install it
// mid-session. Leave application to the coordinated lifecycle.
const HOST_REGISTRY_PERIODIC_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const HOST_REGISTRY_PERIODIC_MAX_AGE_MS =
  HOST_REGISTRY_PERIODIC_CHECK_INTERVAL_MS;
// Mirrors `AUTOMATIC_RESUME_CHECK_DEBOUNCE_MS` in app/updater.ts - collapses
// macOS firing both `onResume` and `onUnlockScreen` for one wake into a
// single probe, without gating on how stale the cache is.
const HOST_REGISTRY_RESUME_DEBOUNCE_MS = 30_000;
let lastHostRegistryResumeCheckMs = 0;

function runDeferredBackground(state: BootState, services: AppServices): void {
  startRendererMemorySampler();
  // Everything that exists only for a LOCAL host, behind one gate: a desktop
  // booted in `none` mode starts none of it (see `local-host-lanes.ts`).
  startLocalHostLanes(
    services.localHostCapability,
    localHostLaneStarters(state, services),
  );

  void timed("deferred", "auto-updater", () =>
    installAutoUpdater(state.config.isDev, {
      isAnyWindowFocused: () =>
        services.windowRegistry
          .records()
          .some(
            (record) =>
              !record.window.isDestroyed() && record.window.isFocused(),
          ),
      focusPrimaryWindow: () => {
        services.windowRegistry.focusMru();
      },
      // Updates can't apply from a read-only location: tell the renderer so it
      // disables the download affordance with an explanation. Derived lazily so
      // it reflects the live location (e.g. after the relocation prompt) rather
      // than a value frozen at install time.
      installBlockedReason: () =>
        isUpdateBlockedByLocation() ? UPDATE_BLOCKED_LOCATION_REASON : null,
    }),
  );

  void timed("deferred", "relocate-prompt", () =>
    maybePromptRelocateToApplications(),
  );

  void timed("deferred", "global-shortcuts", async () => {
    const shortcutTargetWindow = createMruWindowProxy(services.windowRegistry);
    initGlobalShortcutsRegistry(() => shortcutTargetWindow);
    const applyTrayAccelerator = (): void => {
      state.bridge?.options.tray?.setSummonAccelerator(
        getRegisteredAccelerator("summon"),
      );
    };
    // The tray's accelerator display and the IPC fan-out (`global-shortcuts-ipc.ts`)
    // are independent subscribers to the same reconcile() output - decoupled the
    // same way host-registry updates reach both the menu/tray and the renderer.
    state.bridge?.disposeFns.push(
      onGlobalShortcutsChange(applyTrayAccelerator),
    );
    const snapshot = await reconcileGlobalShortcuts({});
    applyTrayAccelerator();
    if (snapshot.statuses.summon.status === "rejected") {
      log.warn("[global-shortcuts] summon shortcut refused at launch", {
        effectiveChord: snapshot.statuses.summon.effectiveChord,
      });
    }
  });

  void timed("deferred", "power-monitor", () =>
    // Bridge the OS wake pulse to every renderer so it force-reconnects its
    // host streams (re-registering the live request context the host needs
    // to mint cloud tokens) within seconds of wake, instead of waiting out the
    // ~60s stream heartbeat. The fan-out fires on resume AND screen-unlock
    // (either may be the user-visible moment depending on lock state); the
    // renderer coalesces them, and a frozen/hidden renderer queues the IPC
    // until it unfreezes - i.e. it fires the moment the user views the window.
    installHostWakeRecovery(
      services.host,
      (handlers) =>
        installPowerMonitorListeners({
          onSuspend: () => {
            services.deskPresence.setSuspended(true);
            handlers.onSuspend();
          },
          onResume: () => {
            services.deskPresence.setSuspended(false);
            handlers.onResume();
          },
          onLockScreen: () => {
            services.deskPresence.setLocked(true);
            handlers.onLockScreen();
          },
          onUnlockScreen: () => {
            services.deskPresence.setLocked(false);
            handlers.onUnlockScreen();
          },
        }),
      (wake) => {
        state.bridge?.notifySystemResumed();
        state.bridge?.fanOut(RunnerHostEvent.systemResumed, wake);
        checkForUpdatesAfterResume(state.config.isDev);
        const nowMs = Date.now();
        if (
          services.localHostCapability === "managed" &&
          nowMs - lastHostRegistryResumeCheckMs >=
            HOST_REGISTRY_RESUME_DEBOUNCE_MS
        ) {
          lastHostRegistryResumeCheckMs = nowMs;
          void refreshHostRegistryIfNotRemoved(
            services.hostController,
            services.menu,
            { force: true, maxAgeMs: null },
          );
        }
      },
      // The leave edge (suspend, screen lock): a live voice session ends so
      // its microphone never outlives the person at the machine, and pending
      // remote partition cookie windows flush best-effort before sleep freezes
      // the process.
      () => {
        state.bridge?.fanOut(RunnerHostEvent.systemSuspended, undefined);
        void state.bridge?.flushBrowserStateForSleep();
      },
    ),
  );
}

/**
 * The local-host half of the deferred work, one starter per lane in
 * `LOCAL_HOST_LANE_NAMES`. `startLocalHostLanes` runs them in that order, so
 * a promise one lane produces (`hostReady`, `substrateBackfilled`) is assigned
 * before the lanes after it read it.
 */
function localHostLaneStarters(
  state: BootState,
  services: AppServices,
): LocalHostLaneStarters {
  let hostReady: Promise<void> = Promise.resolve();
  let substrateBackfilled: Promise<void> = Promise.resolve();
  return {
    "host-update-menu-state": () => {
      if (state.bridge !== null) {
        const bridge = state.bridge;
        bridge.disposeFns.push(
          onHostControllerStatusBroadcast(bridge, (status) => {
            applyHostUpdateMenuState(services.menu, status);
          }),
        );
      }
    },
    "host-watcher": () => {
      // Captured (not just fire-and-forget) so the host auto-update idle gate can
      // wait for discovery to settle before trusting the host snapshot - `timed`
      // resolves void and never rejects, so awaiting it just blocks until bootstrap
      // finishes.
      hostReady = timed("deferred", "host-watcher", () => {
        services.host.on("error", (err: HostStartupError) => {
          log.error("[desktop] host startup error", err);
        });
        return bootstrapHostWithInstallState(
          services.host,
          services.hostController,
        );
      });
    },
    "health-monitor": () => {
      // Wait for discovery so the initial readiness wait cannot look like
      // an outage. A crash may leave pid.json untouched, and a missed watcher
      // edge can hide a new port after a launchd or systemd restart. Reload
      // before requesting recovery. On Windows, Task Scheduler may not
      // count a nonzero exit as a failure, so monitor the host there too.
      // With no snapshot or pending recovery, just recheck pid.json.
      void hostReady.then(() => {
        // One authority for automatic restarts, holding both the liveness gate and
        // the attempt budget. It re-reads pid.json itself inside `requestRespawn`
        // so the "never kill a live host" rule can't be bypassed by adding another
        // caller later.
        const recoveryGovernor = createHostRecoveryGovernor({
          now: undefined,
          readLiveness: () =>
            readPublishedHostProcessLiveness(services.host.pidMetadataFile),
        });
        const healthMonitor = startHostHealthMonitor({
          host: services.host,
          intervalMs: undefined,
          probe: undefined,
          readMetadata: undefined,
          respawn: () => respawnIfDown(services.hostController),
          automaticRecoverySuspended: () =>
            services.hostController.automaticIntentsSuspended,
          governor: recoveryGovernor,
          readLiveness: undefined,
          readLiveSupervisorPid: () =>
            services.hostLifecycle.readIdentifiedSupervisorPid(),
          terminalRunHolds: (heldPid) =>
            services.hostLifecycle.terminalRunHolds(heldPid),
          onHostUnresponsive: publishLocalHostUnresponsive,
        });
        setLocalHostStillUnresponsiveCheck((offer) =>
          healthMonitor.stillUnresponsive(offer),
        );
        state.bridge?.disposeFns.push(() => {
          // No monitor, no verdict: an offer left standing would be one whose
          // action can only be declined.
          setLocalHostStillUnresponsiveCheck(null);
          publishLocalHostUnresponsive(null);
          healthMonitor.dispose();
        });
      });
    },
    "substrate-owner-backfill": () => {
      // Backfill launchd ownership in substrate.json before either macOS
      // registration repair can change the evidence it needs. If ownership
      // remains unknown, refuse service changes without guessing a fallback.
      substrateBackfilled =
        process.platform === "darwin"
          ? timed("deferred", "substrate-owner-backfill", async () => {
              if (!(await hostManagesHostLoginItem())) return;
              const launchLayout = getHostFsLayout(state.config.environment);
              const cliLabelId = labelForEnvironment(
                state.config.environment,
              ).id;
              const outcome = await backfillSubstrateOwnerAtLaunch({
                layout: launchLayout,
                lockPath: cliLockPath(state.config.environment),
                waitMs: DESKTOP_LOCK_WAIT_MS,
                pollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
                agentLabelId: smAppServiceAgentLabelId(cliLabelId),
                cliLabelId,
              });
              log.debug("[host-owner] launch substrate backfill outcome", {
                outcome,
              });
            }).then(
              () => undefined,
              () => undefined,
            )
          : Promise.resolve();
    },
    "pending-login-item-revision-monitor": () => {
      // A busy host can defer a LaunchAgent revision past the renderer's
      // one launch attempt. Monitor until idle on builds with a managed
      // login item so the update need not wait for relaunch.
      if (process.platform === "darwin") {
        void hostReady.then(async () => {
          if (state.bridge === null) return;
          if (!(await hostManagesHostLoginItem())) return;
          await substrateBackfilled;
          // Its SMAppService cycle restarts the host OUTSIDE the mutation lane,
          // so it waits for the launch presence itself (the lane already does).
          await services.launchPresence;
          if (state.bridge === null) return;
          const revisionMonitor = startPendingLoginItemRevisionMonitor({
            hostController: services.hostController,
            intervalMs: undefined,
          });
          state.bridge?.disposeFns.push(() => revisionMonitor.dispose());
        });
      }
    },
    "competing-registration-repair": () => {
      // A competing CLI plist can start two hosts on one data directory.
      // Healthy launches may skip re-registration, so check every launch.
      // This affects the next login and must run even if hostReady stalls.
      if (process.platform === "darwin") {
        void timed("deferred", "competing-registration-repair", async () => {
          await substrateBackfilled;
          const launchLayout = getHostFsLayout(state.config.environment);
          const outcome = await retireCompetingCliRegistrationWithContender({
            hostHomeDir: launchLayout.rootDir,
            lockPath: cliLockPath(state.config.environment),
            waitMs: DESKTOP_LOCK_WAIT_MS,
            pollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
          });
          log.debug("[host-login-item] launch repair outcome", { outcome });
        });
      }
    },
    "registry-probe": () => {
      void timed("deferred", "registry-probe", async () => {
        const result = await refreshRegistryUpdateState(
          services.hostController,
          {
            force: true,
            maxAgeMs: null,
          },
        );
        // The registry probe's own result only carries version-comparison state
        // (no activation domain) - the menu label is derived from a fresh
        // `getStatus()` read taken right after, since the probe's background
        // `stageLatest()` may have just changed `stagedVersion`. Guarded
        // per-menu so an intervening broadcast publication cannot be erased by
        // an older probe completing afterward.
        await refreshHostUpdateMenuState(
          services.hostController,
          services.menu,
        );
        log.debug("[host-registry] launch probe complete", {
          reachable: result.reachable,
          latestVersion: result.latestVersion,
          installedVersion: result.installedVersion,
          updateAvailable: result.updateAvailable,
        });
      });
    },
    "cli-reconcile": () => {
      void timed("deferred", "cli-reconcile", async () => {
        const outcome = await runLaunchTimeCliReconciliation({
          isDevDesktop: state.config.environment === "dev",
          deps: defaultReconcileCliDeps(),
        });
        log.debug("[cli-reconcile] launch outcome", { kind: outcome.kind });
      });
    },
    "registry-periodic-refresh": () => {
      // This backstop lives for the main process lifetime. A recent launch
      // or wake probe can satisfy the next interval.
      setInterval(() => {
        void refreshHostRegistryIfNotRemoved(
          services.hostController,
          services.menu,
          {
            force: false,
            maxAgeMs: HOST_REGISTRY_PERIODIC_MAX_AGE_MS,
          },
        );
      }, HOST_REGISTRY_PERIODIC_CHECK_INTERVAL_MS);
    },
  };
}

// runDesktopStartup schedules background work before launch convergence.
// Keep this path shared with startup tests using lightweight services.
export function runDeferred<
  TState extends {
    readonly bridge: { readonly disposeFns: Array<() => void> } | null;
  },
  TServices extends {
    readonly hostController: IpcHostController;
    readonly menu: HostUpdateMenuSurface;
    readonly signedIn: SignedInGate;
    readonly localHostCapability: LocalHostCapability;
  },
>(
  state: TState,
  services: TServices,
  runBackground: (state: TState, services: TServices) => void,
): void {
  runBackground(state, services);
  // `none` mode: this desktop runs no local host, so neither the boot actor
  // nor the launch reconcile is armed at all - nothing here may start,
  // install, apply or activate one.
  if (services.localHostCapability === "none") {
    log.info("[startup] local host launch converge skipped", {
      reason: "no-local-host",
    });
    return;
  }
  // Reconcile existing installs once. Boot also handles first install and
  // retries while signed in. Removal, session quiescence or a Windows task
  // ownership refusal can stop retries. Dispose the sign-in listener and
  // unref'd retry timer on teardown even if shutdown interrupts a retry.
  const disposeLocalHostBoot = armLocalHostBootOnSignIn(
    services.hostController,
    services.signedIn,
  );
  state.bridge?.disposeFns.push(disposeLocalHostBoot);
  void timed("deferred", "host-launch-converge", () =>
    runLaunchHostConvergeReconcile(services.hostController, services.menu),
  );
}

interface LifecycleServices {
  readonly host: HostLifecycle;
  readonly hostController: HostController;
  readonly hostLifecycle: HostLifecycleService;
  readonly menu: MenuController;
  readonly windowRegistry: WindowRegistry;
  readonly hiddenToTray: HiddenToTrayWindows;
  readonly bridge: RunnerIpcBridge;
  readonly tray: DesktopTrayController | null;
  readonly desktopStateStore: DesktopStateStore;
  readonly desktopStateService: DesktopStateService;
  readonly landingSends: LandingSendStore;
  readonly windowGeometryPersistence: WindowGeometryPersistence;
  readonly quitState: ShellQuitState;
  readonly deskPresence: DeskPresenceReporter;
}

function wireAppLifecycle(
  state: BootState,
  services: LifecycleServices,
  authorizeWindowTeardown: () => void,
): void {
  const reopenWindow = (): void => {
    if (services.quitState.isQuitting()) return;
    if (services.windowRegistry.records().length === 0) {
      openWindowWithoutLiveWindow(services);
    } else {
      // Dead renderers still occupy their saved window IDs.
      void services.windowRegistry.create({
        initialRoute: null,
        beforeLoad: null,
      });
    }
  };
  const { bridge, windowRegistry } = services;
  for (const inbox of [
    state.connectorReturns,
    state.connectorAppLinks,
    state.connectorLinks,
  ])
    inbox.install(bridge, windowRegistry, reopenWindow);
  state.webhookLinks.install(
    bridge,
    windowRegistry,
    reopenWindow,
    new WebhookLinkPresses(webhookLinkPressStorage()),
  );
  const openAppLink = (link: WindowLink): void => {
    bridge.deliverAppLink(link);
    if (windowRegistry.windowIdsByRecency().length === 0) {
      reopenWindow();
    }
  };
  state.openAppLink = openAppLink;
  if (state.pendingAppLink !== null) {
    openAppLink(state.pendingAppLink);
    state.pendingAppLink = null;
  }

  app.on("window-all-closed", () => {
    // macOS: keep the app alive so the dock / tray stays responsive.
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("activate", () => {
    if (services.windowRegistry.focusMru()) {
      return;
    }
    openWindowWithoutLiveWindow(services);
  });

  // Once the gate has let the quit through, later `before-quit` passes
  // short-circuit so `app.quit()` can complete.
  const quitGate = new QuitGate({
    ...quitStateFlushes({
      windows: services.desktopStateStore,
      service: {
        flush: async () => {
          try {
            await services.desktopStateService.flush();
          } finally {
            await services.landingSends.flushLandingRetirementsAtQuit();
            await services.landingSends.flushChatDraftsAtQuit((drafts) =>
              services.desktopStateService.removeSubmittedDraftVersions(drafts),
            );
          }
        },
        isDrained: () => services.desktopStateService.isDrained(),
        unsavedStores: () => services.desktopStateService.unsavedStores(),
      },
      geometry: services.windowGeometryPersistence,
      endPicksCopy: () => services.bridge.endLegacyLandingPicks(),
      flushBrowserForgets: async () => {
        await Promise.all([
          flushBrowserForgetLedger(),
          flushLegacyBrowserForgets(),
        ]);
      },
    }),
    flushTimeoutMs: QUIT_STATE_FLUSH_TIMEOUT_MS,
    schedule: (delayMs, callback) => {
      const handle = setTimeout(callback, delayMs);
      return {
        cancel: () => {
          clearTimeout(handle);
        },
      };
    },
    quit: () => {
      app.quit();
    },
  });
  services.bridge.disposeFns.push(
    registerRelocationExitGate(async () => {
      if (services.quitState.isQuitting()) return false;
      const approved = await services.bridge.unsyncedExitGate.run(
        {
          kind: "custom",
          windowId: null,
          confirm: async () => {
            if (services.quitState.isQuitting()) return false;
            const report = await readCrossWindowUnsyncableReport(
              services.bridge,
            );
            if (services.quitState.isQuitting()) return false;
            if (report.epics.length === 0) return true;
            const titles = report.epics.map((epic) => epic.title).join(", ");
            const subject =
              report.epics.length === 1
                ? "1 task has changes"
                : `${report.epics.length} tasks have changes`;
            const { response } = await dialog.showMessageBox({
              type: "warning",
              message: "Move to Applications and discard unsaved work?",
              detail: `${subject} that are not saved. Moving restarts Traycer and discards them: ${titles}.`,
              buttons: ["Cancel", "Move and discard"],
              defaultId: 0,
              cancelId: 0,
              noLink: true,
            });
            return response === 1 && !services.quitState.isQuitting();
          },
        },
        () => true,
      );
      return approved === true;
    }),
  );

  const teardownShellObservers = (): void => {
    if (services.bridge.isDisposed()) return;
    authorizeWindowTeardown();
    log.info("[desktop] before-quit - disposing bridge and tray");
    services.menu.dispose();
    const stopAnswering = services.bridge.disposeForQuit();
    app.on("will-quit", stopAnswering);
    services.tray?.dispose();
  };

  const authorizeQuitAfterFlush = async (
    commit: () => boolean,
    drainRenderer: boolean,
  ): Promise<boolean> => {
    const finalBrowserCapture =
      state.bridge?.captureFinalBrowserState() ?? Promise.resolve();
    const finishedRecordings =
      state.bridge?.finishSoundtrackRecordings(
        QUIT_SOUNDTRACK_RECORDING_TIMEOUT_MS,
      ) ?? Promise.resolve();
    try {
      await Promise.all([
        drainRenderer
          ? state.bridge?.requestFreshUnsyncedSnapshot(
              QUIT_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS,
            )
          : Promise.resolve(),
        finishedRecordings.catch((error: unknown) => {
          log.warn(
            "[desktop] finishing a soundtrack recording failed - quitting anyway",
            error,
          );
        }),
        finalBrowserCapture.catch((error) => {
          log.warn(
            "[desktop] final browser capture failed - quitting anyway",
            error,
          );
        }),
      ]);
      if (!commit()) return false;
      quitGate.release();
      return true;
    } catch (error) {
      log.error("[desktop] failed to authorize quit", error);
      return false;
    }
  };

  const quitTransactions = new QuitTransactions({
    isRelaunchIntended: isRelaunchIntendedQuit,
    lifecycle: services.hostLifecycle,
    controller: services.hostController,
    isLocalHostRunning: () => isLocalHostRunningForQuit(services.host),
    isForegroundHostRun: () => services.hostLifecycle.readRunIsTerminal(),
    probeHostActivity: () =>
      probeLocalHostActivity(getHostFsLayout(state.config.environment)),
    requestDecision: (prompt) =>
      services.bridge.requestHostQuitDecision(prompt),
    withdrawDecision: (error) => {
      services.bridge.withdrawHostQuitDecisions(error);
    },
    askNatively: (prompt, signal) =>
      askHostQuitNatively(prompt, signal, (options) =>
        dialog.showMessageBox(options),
      ),
    publishState: (event) => {
      services.bridge.publishHostQuitState(event);
    },
    revealStopping: () => {
      if (
        revealHiddenWindowForStopping(
          services.windowRegistry,
          services.hiddenToTray,
        )
      ) {
        log.info("[host-quit] window shown for stopping", {
          phase: "stopping",
          reason: "stop-running",
        });
      }
    },
    setStoppingIndicator: (stopping) => {
      services.tray?.setQuitStopping(stopping);
    },
    revealDelayMs: QUIT_STOPPING_REVEAL_DELAY_MS,
    createUnsyncedEditsGate: () =>
      services.bridge.unsyncedExitGate.createAttempt({
        kind: "quit",
        timeoutMs: QUIT_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS,
      }),
    // Wait for in-flight host mutations to reduce the risk of swapping bytes
    // under a running subprocess. Flush window state before re-quitting. A
    // failed or timed-out drain still permits quit if installation remains
    // pending. Launch reconciliation can apply the staged update later.
    // A relocation relaunch runs the same sequence: its pending check reads
    // the same relaunch intent, which a move that did not happen lowers.
    runUpdateInstallSequence: (hooks) => {
      const alreadyDrained =
        process.platform === "darwin" &&
        services.bridge.consumeUpdateInstallRendererDrained() &&
        isInstallingUpdate();
      return runUpdateInstallQuitSequence({
        drainHostMutation: () =>
          services.hostController.awaitMutationLaneIdle(
            QUIT_HOST_MUTATION_DRAIN_TIMEOUT_MS,
          ),
        isInstallPending: isRelaunchIntendedQuit,
        drainRendererProjection: () =>
          alreadyDrained
            ? Promise.resolve([])
            : services.bridge.requestFreshUnsyncedSnapshot(
                QUIT_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS,
              ),
        authorizeQuitAfterFlush: hooks.authorizeQuit,
        stayOpen: hooks.stayOpen,
      });
    },
    authorizeQuitAfterFlush,
    authorizeQuitNow: () => {
      quitGate.release();
    },
    stayOpen: () => {
      services.quitState.resetQuitting();
      services.deskPresence.setQuitting(false);
      const reopened = ensureReachableAfterStayOpen({
        platform: process.platform,
        windows: services.windowRegistry,
        openWindow: () => {
          openWindowWithoutLiveWindow(services);
        },
      });
      if (reopened) {
        log.info("[host-quit] window reopened after cancelled quit", {
          reason: "unreachable",
        });
      }
    },
    deadlineMs: QUIT_STOP_DEADLINE_MS,
  });
  if (services.tray !== null) {
    installTrayHostLifecycle(services.tray, services, quitTransactions);
  }

  app.on("before-quit", (event) => {
    services.deskPresence.setQuitting(true);
    // Mark the shell as quitting on the FIRST pass, before any preventDefault or
    // async work, so the windows registry-change listener preserves every
    // closing window's restore snapshot for the remainder of the quit - even the
    // non-last windows a Cmd+Q closes. Idempotent across the multi-pass quit.
    services.quitState.markQuitting();
    if (quitGate.isAuthorized()) {
      // Relaunch only after the ordinary quit guards approved this attempt.
      // Electron waits for exit. Explorer gives the next desktop a live parent.
      if (
        services.quitState.consumeHostUpdateReopen() &&
        !isRelaunchIntendedQuit()
      ) {
        // A downloaded Windows installer also listens for quit. Give the
        // Explorer relaunch sole ownership only once quit is authorized.
        disarmQuitInstall();
        app.relaunch({
          execPath: join(
            process.env.SystemRoot ?? "C:\\Windows",
            "explorer.exe",
          ),
          args: [process.execPath],
        });
      }
      teardownShellObservers();
      return;
    }
    if (state.bridge === null) {
      event.preventDefault();
      void authorizeQuitAfterFlush(() => true, false);
      return;
    }

    // Repeated quit requests join one transaction. Prompting again during
    // quitAndInstall could swallow the chosen install. The updater's second
    // quit can proceed once the handoff write settles.
    event.preventDefault();
    if (quitTransactions.onBeforeQuit() === "allow") {
      log.info(
        "[desktop] before-quit - update install in progress, allowing quit after the state flush",
      );
      quitGate.release();
    }
  });
}

/**
 * No live window to focus (e.g. macOS red-light close of the last window left
 * the app running, or a cancelled tray-less quit on Windows/Linux). Restore
 * the preserved window snapshot(s) rather than minting a blank window, so a
 * close-then-reopen keeps the user's tabs, canvas, and drafts. Falls back to
 * a blank window when nothing restorable survives.
 */
function openWindowWithoutLiveWindow(services: LifecycleServices): void {
  const plan = planActivateWithoutLiveWindow(
    services.desktopStateStore.getRestorableWindowEntries(),
  );
  if (plan.kind === "restore") {
    for (const entry of plan.entries) {
      restorePreservedWindowOnActivate(services, entry);
    }
    return;
  }
  void services.windowRegistry.create({
    initialRoute: null,
    beforeLoad: null,
  });
}

/**
 * The tray's host lifecycle line and "Quit and Stop Host" item, kept current
 * from the policy (a fresh read on every lifecycle change) and the local host
 * snapshot. Detached with the bridge.
 */
function installTrayHostLifecycle(
  tray: DesktopTrayController,
  services: LifecycleServices,
  quitTransactions: QuitTransactions,
): void {
  let generation = 0;
  const refresh = (): void => {
    generation += 1;
    const current = generation;
    void services.hostLifecycle
      .readQuitPolicy()
      .then((policy) => {
        if (current !== generation) return;
        tray.setHostLifecyclePresentation(
          trayHostLifecyclePresentation({
            lanesActive: services.hostLifecycle.localHostLanesActive(),
            mode: policy.mode,
            hostRunning: services.host.getSnapshot() !== null,
            // Current as of the view `onChange` last delivered, and that
            // notification is one this refresh runs on.
            foregroundRun:
              services.hostLifecycle.currentRunAdmission() === "foreground",
          }),
        );
      })
      .catch(() => undefined);
  };
  tray.setQuitAndStopHostHandler(() => {
    void confirmQuitAndStopHost((options) =>
      dialog.showMessageBox(options),
    ).then((confirmation) => {
      log.info("[host-quit] quit and stop host confirm", {
        reason: confirmation.confirmed ? "confirmed" : "declined",
        remembered: confirmation.remember,
      });
      if (!confirmation.confirmed) return;
      quitTransactions.quitAndStopHost(confirmation.remember, () => {
        app.quit();
      });
    });
  });
  services.host.on("change", refresh);
  const disposeLifecycleChange = services.hostLifecycle.onChange(refresh);
  services.bridge.disposeFns.push(() => {
    services.host.off("change", refresh);
    disposeLifecycleChange();
    tray.setQuitAndStopHostHandler(null);
  });
  refresh();
}

// Recreate a preserved window on macOS `activate`, reusing its original id so
// the in-memory + on-disk per-window snapshot rebinds to it (the renderer reads
// its snapshot by window id). Mirrors the startup restore path.
function restorePreservedWindowOnActivate(
  services: LifecycleServices,
  entry: RestorableWindowEntry,
): void {
  services.windowRegistry.createWithId({
    windowId: entry.windowId,
    initialRoute: initialRouteForRestoredWindow(
      services.bridge.perWindowState,
      entry.windowId,
    ),
    beforeLoad: null,
  });
  void services.windowRegistry.loadById(entry.windowId).catch((err) => {
    log.warn("[desktop] activate restore window load failed", {
      windowId: entry.windowId,
      err,
    });
  });
}

async function createTraySafe(
  window: TrayManagedWindow,
): Promise<DesktopTrayController | null> {
  try {
    const asset = resolveTrayIconPath(buildTrayAssetContext());
    const image = await loadTrayIconImage(asset);
    return new DesktopTrayController(window, image, {
      onEpicSelected: null,
      onCommand: null,
    });
  } catch (err) {
    log.warn("[desktop] failed to create tray - continuing without tray", err);
    return null;
  }
}

// Resolve the most recently used window on each tray or shortcut action.
// The first registered window may no longer be the one the user last used.
// A structural window type lets tests use a real registry without Electron.
export function createMruWindowProxy<TWindow extends RegistryManagedWindow>(
  registry: WindowRegistry<TWindow>,
): TrayManagedWindow & ShortcutTargetWindow {
  const current = (): TWindow | null => registry.getMruRecord()?.window ?? null;
  return {
    isDestroyed: () => {
      const window = current();
      return window === null || window.isDestroyed();
    },
    isVisible: () => current()?.isVisible() ?? false,
    isMinimized: () => current()?.isMinimized() ?? false,
    show: () => {
      const record = registry.getMruRecord();
      if (record === null || record.window.isDestroyed()) {
        return;
      }
      record.window.show();
      appIconBadgeWindows.shown(record.windowId);
    },
    restore: () => {
      const window = current();
      if (window === null || window.isDestroyed()) {
        return;
      }
      window.restore();
    },
    focus: () => {
      registry.focusMru();
    },
  };
}
