import { scrubSupportMessage } from "@traycer/protocol/utils/text/support-scrub";
import type { RunnerHostInvokeFailure } from "../../ipc-contracts/runner-host-fault";
import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
  desktopStateFaultMessage,
  type LoggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import type { RemovedAccountCredentials } from "@traycer/protocol/config/credentials-mutation";
import { SandboxArtifactServer } from "../app/sandbox-artifact-server";
import type { WindowLink } from "@traycer-clients/shared/platform/app-link";
import type { ChatLink } from "@traycer-clients/shared/platform/chat-link";
import type { HostActivationDeferTarget } from "@traycer-clients/shared/platform/runner-host";
import type { RestartTargetHost } from "@traycer-clients/shared/host-lock/restart-target";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import { mintHostTokenViaHttp } from "@traycer-clients/shared/host-transport/remote/grant-client";
import { registerSandboxArtifactIpc } from "./sandbox-artifact-ipc";
import type { BrowserDesktopControl } from "../browser-sessions/browser-desktop-control";
import {
  app,
  ipcMain,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { config, soundtrackAllowed } from "../../config";
import { describeLogError, log } from "../app/logger";
import { resolveIapKeyFilePath } from "../auth/iap-proxy-token";
import type { DesktopTrayController } from "../tray/tray";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import type { ZoomPercent } from "../../ipc-contracts/zoom-types";
import type { DesktopPublishedHostSnapshot } from "../../ipc-contracts/host-types";
import type {
  QuitDecision,
  QuitRequest,
  UnsyncedEditsSnapshot,
  UnsyncedEditsSnapshotEntry,
} from "../../ipc-contracts/app-lifecycle-types";
import { UnsyncedExitGate } from "./unsynced-exit-gate";
import type {
  HostQuitDecisionMode,
  HostQuitDecisionRequest,
  HostQuitDecisionResponse,
  HostQuitStateEvent,
} from "../../ipc-contracts/host-quit-types";
import {
  RendererDecisionRequests,
  type RendererDecisionMessages,
} from "./renderer-decision-requests";
import { registerHostQuitIpc } from "./host-quit-ipc";
import type {
  DesktopAuthAttempt,
  DesktopAuthProjection,
  DesktopCredentialEnd,
  DesktopAuthSessionSnapshot,
  MenuCommandId,
  MenuCommandPayload,
  OwnershipClaimResult,
  OwnershipEntry,
  PerWindowSnapshot,
  PerWindowStateCapabilities,
  PerWindowStatePatch,
  PerWindowStateUpdateAcknowledgement,
  SupportBuildPublicDraftResult,
  SupportFingerprintOccurrence,
  SupportFreezeEvidenceResult,
  SupportFreezeOtherHostLogsResult,
  SupportLogTarget,
  SupportLogTailResult,
  SupportOtherHostLogInput,
  SupportRevealLogResult,
  SupportSaveDiagnosticBundleResult,
  SupportSnapshot,
  SupportSubmitReportRequest,
  SupportSubmitReportResult,
  WindowSummary,
} from "../../ipc-contracts/window-types";
import type { DesktopNotificationForegroundDisplay } from "../../ipc-contracts/notification-types";
import type {
  AccountCredentialDeletion,
  CredentialsMigrationOutcome,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  TokenRotateResult,
  TokenStoreChange,
  SignInSaveResult,
} from "@traycer-clients/shared/platform/runner-host";
import type { VerificationFleetReadResult } from "../selection/desktop-selection-ports";
import {
  DesktopAuthSession,
  type VerifiedDesktopAuthSessionSnapshot,
} from "../auth/desktop-auth-session";
import {
  PerWindowState,
  type PerWindowStateChange,
} from "../windows/per-window-state";
import type { LandingPreferenceWindows } from "../windows/legacy-landing-picks";
import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  isMruFallbackMenuCommand,
  readSenderWebContentsId,
} from "./ipc-parsers";
import {
  findWindowIdForOpenArtifact,
  findWindowIdForOpenChat,
  findWindowIdForOpenTab,
  parseNotificationClickTarget,
  type NotificationClickTarget,
} from "./notification-target";
import { registerAuthIpc } from "./auth-ipc";
import { registerDeviceFlowIpc } from "./device-flow-ipc";
import { registerTrayIpc } from "./tray-ipc";
import {
  type BeginMarkedDraftMove,
  registerMarkedDraftMoves,
} from "./marked-draft-moves";
import {
  registerWindowsIpc,
  shouldPreserveClosedWindowSnapshot,
} from "./windows-ipc";
import { registerOwnershipIpc } from "./ownership-ipc";
import { registerEpicVisibilityIpc } from "./epic-visibility-ipc";
import {
  registerWindowVisibilityIpc,
  windowOnScreen,
  WindowVisibilityTold,
} from "./window-visibility-ipc";
import { EpicWindowVisibility } from "../windows/epic-window-visibility";
import { registerBackgroundRenderingIpc } from "../windows/background-rendering";
import { registerPerWindowStateIpc } from "./per-window-state-ipc";
import { registerHostIpc } from "./host-ipc";
import { registerHostManagementIpc } from "./host-management-ipc";
import { registerHostControllerStatusBroadcast } from "./host-controller-status-broadcast";
import { registerSelectionAuthorityIpc } from "./selection-authority-ipc";
import { registerMigrationIpc } from "./migration-ipc";
import { registerSupportIpc } from "./support-ipc";
import {
  ConfigCliDisplayError,
  registerTraycerCliIpc,
} from "./traycer-cli-ipc";
import {
  registerHostLifecycleIpc,
  registerPlatformIpc,
  type HostLifecycleIpcService,
} from "./platform-ipc";
import type { LocalHostCapability } from "../../ipc-contracts/host-lifecycle-types";
import { registerPowerIpc } from "./power-ipc";
import { registerSoundtrackIpc } from "./soundtrack-ipc";
import {
  registerSoundtrackRecordingIpc,
  type FinishSoundtrackRecordings,
} from "./soundtrack-recording-ipc";
import { SessionRecordings } from "../soundtrack/session-recordings";
import { registerAppUpdateIpc } from "./app-update-ipc";
import { registerGlobalShortcutsIpc } from "./global-shortcuts-ipc";
import {
  captureUndeliveredSendsNotifier,
  registerUndeliveredSendsIpc,
} from "./undelivered-sends-ipc";
import { PendingLandingReturnMain } from "./pending-landing-return-main";
import { registerPendingLandingReturnIpc } from "./pending-landing-return-ipc";
import {
  registerLandingSendsIpc,
  type LandingSendWindows,
} from "./landing-sends-ipc";
import type { LandingSendStore } from "../desktop-state/landing-send-store";
import type { UndeliveredSendsStore } from "../desktop-state/undelivered-sends-store";
import { registerDesktopStateIpc } from "./desktop-state-ipc";
import { registerDraftImagesIpc } from "./draft-images-ipc";
import type { DraftImageStore } from "../draft-images/draft-image-store";
import type { DesktopStateAdmissions } from "../desktop-state/desktop-state-admissions";
import type {
  DesktopStateService,
  LandingStagingRetirements,
} from "../desktop-state/desktop-state-service";
import { registerZoomIpc } from "./zoom-ipc";
import { zoomPercentToFactor } from "../windows/window-zoom";
import { registerBrowserViewIpc } from "./browser-view-ipc";
import { relaysPagePrompts } from "../browser-view/capture/native-dialog-relay";
import { GUEST_PROMPT_RELAYED_CHANNEL } from "../../ipc-contracts/guest-prompt-channel";
import {
  FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS,
  type BrowserSessionsRegistry,
} from "../browser-sessions/browser-sessions-owner";
import { registerPipCaptureIpc } from "./pip-capture-ipc";
import type { BrowserViewManager } from "../browser-view/browser-view-manager";
import { registerMenuIpc } from "./menu-ipc";
import { getAppUpdateSnapshot } from "../app/updater";
import type { HostTrayCommand } from "../../ipc-contracts/host-management-types";
import {
  aggregateUnsyncedSnapshots,
  registerLifecycleIpc,
} from "./lifecycle-ipc";
import type { HostStartStatus } from "../../ipc-contracts/host-management-types";
import type {
  ActivateInstalledOk,
  ApplyStagedOutcome,
  ApplyStagedTrigger,
  ConvergeReadyOk,
  ConvergeReadyVersionPolicy,
  GuardedMutationOutcome,
  HostControllerStatus,
  LifecycleAdmissionBlock,
  InstallVersionOk,
  MutationOutcome,
  MutationProgress,
  RemoveTraycerOk,
  HostRespawnMode,
  LocalHostMutationIntent,
  ServiceDefinitionRefreshOk,
  ServiceRegistrationOk,
  TimedHostControllerStatus,
  UninstallOk,
} from "../host/host-controller-types";
import { readLocalHostUnresponsive } from "../host/local-host-unresponsive";

/**
 * Minimal window surface the bridge needs. Declaring it structurally lets
 * unit tests pass a plain double without constructing a `BrowserWindow`.
 */
export interface IpcManagedWindow {
  isDestroyed(): boolean;
  isFocused(): boolean;
  isVisible(): boolean;
  /**
   * Optional because a double may not model it; a real `BrowserWindow` always
   * has it. `window-visibility-ipc.ts` treats an absent method as "not
   * minimised", which fails toward NOT parking.
   */
  isMinimized?(): boolean;
  show(): void;
  hide?(): void;
  focus(): void;
  readonly webContents: {
    readonly mainFrame?: object;
    send(channel: string, payload: unknown): void;
    on?(event: "unresponsive", listener: () => void): void;
    removeListener?(event: "unresponsive", listener: () => void): void;
  };
}

export interface IpcWindowRecord {
  readonly windowId: string;
  readonly webContentsId: number;
  readonly window: IpcManagedWindow;
  readonly initialRoute: string | null;
}

type IpcWindowRegistryChangeListener = () => void;

export type IpcWindowRegistryEvent = "change" | "geometry";

export interface IpcWindowRegistry {
  create(options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void | Promise<void>) | null;
  }): Promise<string>;
  closeById(windowId: string): Promise<void>;
  forceCloseById(
    windowId: string,
    authorizeDestroy: (() => boolean) | undefined,
  ): Promise<void>;
  focusMru(): boolean;
  focusById(windowId: string): boolean;
  list(): readonly WindowSummary[];
  records(): readonly IpcWindowRecord[];
  getRecordById(windowId: string): IpcWindowRecord | null;
  getRecordByWebContentsId(webContentsId: number): IpcWindowRecord | null;
  getMruRecord(): IpcWindowRecord | null;
  mostRecentlyFocusedId(): string | null;
  windowIdsByRecency?(): readonly string[];
  /** `geometry` fires on minimize/restore/(un)maximize only - see WindowRegistry. */
  on(
    event: IpcWindowRegistryEvent,
    listener: IpcWindowRegistryChangeListener,
  ): void;
  off(
    event: IpcWindowRegistryEvent,
    listener: IpcWindowRegistryChangeListener,
  ): void;
}

type IpcOwnershipChangeListener = (snapshot: readonly OwnershipEntry[]) => void;

export interface IpcEpicWindowOwnership {
  getOwner(tabId: string): string | null;
  getOwnerForEpic(epicId: string): string | null;
  getOwnedTabs(windowId: string): readonly string[];
  claim(tabId: string, epicId: string, windowId: string): OwnershipClaimResult;
  release(tabId: string, windowId: string): void;
  releaseWindow(windowId: string): void;
  transfer(tabId: string, fromWindowId: string, toWindowId: string): void;
  snapshot(): readonly OwnershipEntry[];
  on(event: "change", listener: IpcOwnershipChangeListener): void;
  off(event: "change", listener: IpcOwnershipChangeListener): void;
}

export interface IpcPerWindowState
  extends
    LandingPreferenceWindows,
    Pick<
      PerWindowState,
      | "holdsNoTabs"
      | "landingProjection"
      | "requiresLandingAdmission"
      | "isLandingBound"
      | "landingMoveLifetime"
      | "landingDraftMoveAdmission"
      | "waitForLandingDraftMove"
      | "moveLandingDraftWhenReady"
      | "pendingLandingWrite"
      | "requestWrite"
      | "rollbackLandingDraftMove"
      | "beginLandingDraftRollback"
    > {
  readonly checkPendingLandingReturn?: PerWindowState["checkPendingLandingReturn"];
  get(windowId: string): PerWindowSnapshot;
  capabilities(): PerWindowStateCapabilities;
  update(
    windowId: string,
    patch: PerWindowStatePatch & { readonly seedFrom?: string },
  ):
    | PerWindowStateUpdateAcknowledgement
    | void
    | Promise<PerWindowStateUpdateAcknowledgement | void>;
  clear(windowId: string): void;
  closeWindow(windowId: string, survivors: readonly string[]): void;
  on(event: "change", listener: (change: PerWindowStateChange) => void): void;
  off(event: "change", listener: (change: PerWindowStateChange) => void): void;
}

/**
 * Read-only view of the shell's quit lifecycle. The concrete `ShellQuitState`
 * (main-process startup) structurally satisfies this. The windows registry-change
 * listener consults it so a `closed` event that is part of a quit does not prune
 * the per-window restore snapshot.
 */
export interface IpcShellQuitState {
  isQuitting(): boolean;
}

type IpcAuthSessionChangeListener = (
  snapshot: VerifiedDesktopAuthSessionSnapshot,
) => void;

export interface IpcDesktopAuthSession {
  startAttempt(attempt: DesktopAuthAttempt): void;
  endAttempt(attempt: DesktopAuthAttempt): boolean;
  get(): VerifiedDesktopAuthSessionSnapshot;
  getProjection(): DesktopAuthProjection;
  recordCredentialEnd(end: DesktopCredentialEnd): boolean;
  set(snapshot: DesktopAuthSessionSnapshot): void;
  setLocal(snapshot: DesktopAuthSessionSnapshot, generation: number): boolean;
  /**
   * Begins a deferred (verified) set; the generation it returns fences that
   * set's commit against any set begun after it. See
   * `DesktopAuthSession.beginSet`.
   */
  beginSet(): number;
  /** A local restore of the stored pair the window holds. */
  beginLocalSet(token: string): number;
  /** A set ended, on every path, whether or not it landed. */
  settleSet(generation: number): void;
  /**
   * Like `beginSet`, and records the credential version of this set so a
   * retirement can fence it before it commits. See
   * `DesktopAuthSession.beginCredentialSet`.
   */
  beginCredentialSet(snapshot: DesktopAuthSessionSnapshot): number;
  fenceRemovedToken(token: string): void;
  /** Drops a set verification refused. See `DesktopAuthSession.discardCredentialSet`. */
  discardCredentialSet(generation: number): void;
  /**
   * Adopts a session whose bearer main verified itself. Only the auth IPC,
   * which runs the verification, calls it, with the generation it took from
   * `beginSet` before verifying. `false` when a newer set had already
   * committed and this one was dropped.
   */
  setVerified(
    snapshot: DesktopAuthSessionSnapshot,
    generation: number,
  ): boolean;
  /**
   * Drops the verification alone, and only while `rejectedToken` is still the
   * bearer held; see `DesktopAuthSession.revokeVerification`.
   */
  revokeVerification(rejectedToken: string): void;
  on(event: "change", listener: IpcAuthSessionChangeListener): void;
  off(event: "change", listener: IpcAuthSessionChangeListener): void;
}

/**
 * Minimal main-process token-store surface the auth IPC drives (tech plan §3).
 * The concrete `FileTokenStore` structurally satisfies it. `subscribe` returns
 * an unsubscribe thunk (registered on `disposeFns`); `dispose` tears down the
 * underlying credentials mutation store.
 */
export interface IpcAuthTokenStore {
  get(): Promise<StoredCredentials | null>;
  getSettledSignIn?(): Promise<StoredCredentials | null | undefined>;
  getSignInStorageLow(): boolean;
  subscribeSignInStorageLow(listener: (low: boolean) => void): () => void;
  signIn(
    tokens: StoredAuthTokens,
    identity: StoredCredentialsIdentity,
  ): Promise<SignInSaveResult>;
  rotate(expected: {
    readonly userId: string;
    readonly token: string;
  }): Promise<TokenRotateResult>;
  delete(expectedToken: string | null | undefined): Promise<"kept" | void>;
  deleteIfToken(expectedToken: string): Promise<"deleted" | "kept">;
  deleteIfAccount(
    accountId: string,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion>;
  acceptVerifiedSignIn?(
    token: string,
    accept: () => number | null,
  ): Promise<number | null>;
  cancelPendingSignIn?(
    accountId: string,
    pendingToken: string,
  ): Promise<AccountCredentialDeletion>;
  onCredentialDiscarded?(
    listener: (removed: RemovedAccountCredentials) => void,
  ): () => void;
  onCredentialRemoved?(
    listener: (removed: RemovedAccountCredentials) => void,
  ): () => void;
  subscribe(listener: (change: TokenStoreChange) => void): () => void;
  migrateLegacyCredentials(
    legacy: StoredAuthTokens,
  ): Promise<CredentialsMigrationOutcome>;
  dispose(): void;
}

export interface IpcZoomController {
  getZoomPercent(): ZoomPercent;
  getZoomFactor(): number;
  zoomIn(): Promise<ZoomPercent>;
  zoomOut(): Promise<ZoomPercent>;
  reset(): Promise<ZoomPercent>;
  setZoomPercent(percent: number): Promise<ZoomPercent>;
  onChange(listener: (percent: ZoomPercent) => void): () => void;
}

export interface IpcSupportService {
  getSnapshot(): Promise<SupportSnapshot>;
  revealLog(target: SupportLogTarget): Promise<SupportRevealLogResult>;
  // `frozenEvidenceKey` is composed in the IPC layer (support-ipc.ts) from
  // the sender's webContents id + the renderer-local draftId - a draftId
  // alone is only unique within one renderer realm, and this service is one
  // process-wide map shared by every window.
  submitReport(
    form: SupportSubmitReportRequest,
    frozenEvidenceKey: string,
  ): Promise<SupportSubmitReportResult>;
  tailLog(input: {
    readonly target: SupportLogTarget;
    readonly tailLines: number;
  }): Promise<SupportLogTailResult>;
  freezeEvidence(
    frozenEvidenceKey: string,
    fingerprint: string | null,
  ): Promise<SupportFreezeEvidenceResult>;
  discardFrozenEvidence(frozenEvidenceKey: string): void;
  readFrozenLogTail(
    frozenEvidenceKey: string,
    target: SupportLogTarget,
  ): Promise<SupportLogTailResult>;
  freezeOtherHostLogs(
    frozenEvidenceKey: string,
    reportId: string,
    logs: readonly SupportOtherHostLogInput[],
  ): Promise<SupportFreezeOtherHostLogsResult>;
  saveDiagnosticBundle(
    form: SupportSubmitReportRequest,
    frozenEvidenceKey: string,
  ): Promise<SupportSaveDiagnosticBundleResult>;
  getFingerprintOccurrence(
    fingerprint: string,
  ): Promise<SupportFingerprintOccurrence | null>;
  buildPublicDraft(
    form: SupportSubmitReportRequest,
    frozenEvidenceKey: string,
  ): Promise<SupportBuildPublicDraftResult>;
}

type HostChangeListener = (
  snapshot: DesktopPublishedHostSnapshot | null,
) => void;

export const QUIT_REQUEST_SERVICE_ACK_TIMEOUT_MS = 1_000;

const QUIT_INTERCEPTION_MESSAGES: RendererDecisionMessages = {
  noWindow: "No renderer window is available for quit interception",
  notReady: "MRU renderer has not advertised app-lifecycle readiness",
  superseded: "Quit interception superseded by a newer quit attempt",
  notAcknowledged:
    "MRU renderer received quit interception but did not acknowledge servicing it",
  cannotReceive: "MRU renderer cannot receive quit interception",
  rendererReset: "Renderer reset before resolving quit interception",
  windowClosed: "Quit interception window closed before resolving",
  disposed: "Runner IPC bridge disposed before quit decision resolved",
};

const HOST_QUIT_DECISION_MESSAGES: RendererDecisionMessages = {
  noWindow: "No renderer window is available for the host quit decision",
  notReady: "MRU renderer is not listening for host quit requests",
  superseded: "Host quit decision superseded by a newer quit attempt",
  notAcknowledged:
    "MRU renderer received the host quit request but did not acknowledge servicing it",
  cannotReceive: "MRU renderer cannot receive the host quit request",
  rendererReset: "Renderer reset before resolving the host quit decision",
  windowClosed: "Host quit decision window closed before resolving",
  disposed: "Runner IPC bridge disposed before the host quit decision resolved",
};

/**
 * A host quit request before main mints its `requestId`: one arm per arm of
 * `HostQuitDecisionRequest`, so the `terminals-in-use` round cannot be asked
 * without its count.
 */
export type HostQuitPrompt =
  | {
      readonly mode: HostQuitDecisionMode;
      readonly round: "initial" | "busy" | "busy-retry";
    }
  | {
      readonly mode: "stop-if-idle";
      readonly round: "terminals-in-use";
      readonly terminalsInUse: number;
    };

/** The request the renderer receives for `prompt`, field by field. */
function hostQuitDecisionRequestFor(
  requestId: string,
  prompt: HostQuitPrompt,
): HostQuitDecisionRequest {
  if (prompt.round === "terminals-in-use") {
    return {
      requestId,
      mode: prompt.mode,
      round: prompt.round,
      terminalsInUse: prompt.terminalsInUse,
    };
  }
  return { requestId, mode: prompt.mode, round: prompt.round };
}

/**
 * Minimal host-lifecycle surface the bridge needs. The real
 * `HostLifecycle` structurally satisfies this interface.
 *
 * The legacy service-control passthroughs (install / uninstall / start / stop
 * / restart / upgrade / enableLinger) have been removed in favor of the
 * `traycer-cli`-driven host-management IPC handlers; only the metadata-first
 * status read and the log tail used by Doctor/support remain.
 */
export interface IpcHostLifecycle {
  getSnapshot(): DesktopPublishedHostSnapshot | null;
  on(event: "change", listener: HostChangeListener): void;
  off(event: "change", listener: HostChangeListener): void;
  /**
   * Used by `HostController`'s packaged-macOS activation cycle to mark the
   * host as "down" from the renderer's perspective before driving the
   * SMAppService re-register cycle, without going through a full mutation
   * round-trip first.
   */
  notifyRespawning(): void;
  /**
   * Absolute path of the pid-metadata file the lifecycle's watcher is
   * bound to. Exposed so the SMAppService respawn handler polls the same
   * source of truth.
   */
  readonly pidMetadataFile: string;
  /**
   * The host's durable enrollment record. `pid.json` is unlinked on graceful
   * shutdown, so this is the only path that still identifies this machine's
   * host while it is stopped.
   */
  readonly identityEnrollmentFile: string;
  /**
   * Whether the lifecycle has been torn down. The respawn handler reads
   * this between awaits so it doesn't drive SMAppService mutations
   * against a disposed instance during shutdown.
   */
  readonly isDisposed: boolean;
  /**
   * Force a fresh pid.json read + emit. The SMAppService respawn
   * handler calls this after `waitForHostReady` resolves so the
   * renderer's host snapshot is guaranteed populated on return -
   * fs.watch coalescing on macOS occasionally drops the create event
   * after a pid.json replacement. Returns the snapshot THIS read derived, so
   * the host-busy surfacing can judge off the reload's own result rather than
   * a `getSnapshot()` a concurrent reload may not have assigned yet. `null`
   * means no compatible host metadata is on disk (or the host it names is
   * confirmed dead) - NOT that the host is unreachable: a live-but-silent
   * host still answers non-null, with a `busy` availability and its real
   * endpoint intact (see `HostLifecycle.toPublishedSnapshot`).
   */
  reloadSnapshotFromDisk(): Promise<DesktopPublishedHostSnapshot | null>;
  /**
   * Out-of-band evidence that the published endpoint just answered a probe
   * this lifecycle did not run. Repairs a degraded (`busy`) verdict without
   * waiting for the retry ladder; a no-op once the verdict is `available`.
   * See `HostLifecycle.noteEndpointAnswered`.
   */
  noteEndpointAnswered(): void;
  /**
   * Idempotent (re-)install of the pid-metadata watcher. The respawn
   * handler calls this to recover from a watcher that was silently
   * torn down by an FSEvents stream reset earlier in the session.
   */
  ensureWatcherInstalled(): void;
  /**
   * Notified on the lifecycle's directory-watcher edges for the lifecycle
   * records and `pid.json`. Rides the one existing watcher: a second
   * `fs.watch` in this process rebuilds libuv's shared FSEvents stream and
   * drops edges.
   */
  onLifecycleRecordsChanged(listener: () => void): () => void;
  getRecentLogTail(maxLines: number): Promise<string | null>;
}

/**
 * Structural surface of `HostController` (Host Update Layer Redesign Tech
 * Plan, "Desktop main: HostController") that IPC handlers and background
 * monitors depend on. Declared here - not imported from `host-controller.ts`
 * - so tests can pass a lightweight double instead of constructing the real
 * class, the same pattern `IpcHostLifecycle` already uses for `HostLifecycle`.
 * The real `HostController` satisfies this structurally; no explicit
 * `implements` needed.
 */
type LocalIdleHandoff = Extract<
  HostActivationDeferTarget,
  { readonly kind: "host" }
>;

export interface IpcHostController {
  /**
   * The lifecycle admission verdict sampled synchronously, for a handler that
   * must test it and submit in one stretch. `getStatus()` carries the lane
   * half but only after awaiting disk reads, which is already too late to
   * decide whether submitting would QUEUE behind a running intent — and it
   * cannot see the pending-login-item revision cycle at all, which this
   * includes. Deliberately the ONLY admission surface exposed here.
   */
  readonly lifecycleAdmissionBlock: LifecycleAdmissionBlock | null;
  getStatus(): Promise<HostControllerStatus>;
  getHostStartStatus?(): Promise<HostStartStatus | null>;
  /** `getStatus`, plus the instant the clock alone would change it. */
  readTimedStatus(): Promise<TimedHostControllerStatus>;
  /** Every file whose change can change `getStatus`'s answer. */
  statusInputFiles(): readonly string[];
  /**
   * Notified when an in-process status input changes where no mutation push
   * follows it. Returns an unsubscribe.
   */
  onStatusInputsChanged(listener: () => void): () => void;
  convergeReady(
    force: boolean,
    intent: LocalHostMutationIntent,
    versionPolicy: ConvergeReadyVersionPolicy,
  ): Promise<GuardedMutationOutcome<ConvergeReadyOk>>;
  stageLatest(): Promise<void>;
  /**
   * Keeps trying the update this app's start could not finish, while the host
   * it found is too old for this app and has work in progress.
   */
  followLaunchUpdate?(outcome: GuardedMutationOutcome<unknown>): void;
  applyStaged(
    trigger: ApplyStagedTrigger,
    force: boolean,
  ): Promise<ApplyStagedOutcome>;
  activateInstalled(
    force: boolean,
    // When false, activate the installed bytes WITHOUT promoting a ready newer
    // stage. The implicit launch reconcile passes false for EVERY launch
    // activation (a known-ready update is handled by its own apply branch under
    // the CLI hold guard; a stage that only becomes ready mid-activation must
    // not be promoted here, or it could revert a held downgrade). Explicit
    // callers (a GUI "Update"/activate click) pass true and keep the
    // "ready update supersedes activation debt" behaviour.
    promoteReadyStage: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  armIdleActivation?(): Promise<
    | (MutationOutcome<ActivateInstalledOk> & {
        readonly activationTarget?: LocalIdleHandoff;
      })
    | null
  >;
  onIdleActivationHandoff?(
    listener: (target: LocalIdleHandoff) => void,
  ): () => void;
  readIdleActivationPark?(
    target: LocalIdleHandoff,
  ): Promise<import("../host/pending-activation-idle-monitor").BoundIdlePark>;
  activateIdleHandoffWhenIdle?(
    target: LocalIdleHandoff,
    origin: RestartTargetHost,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  deferIdleActivation?(
    target: Extract<HostActivationDeferTarget, { readonly kind: "host" }>,
  ): Promise<boolean>;
  activateIdleHandoff?(
    target: Extract<HostActivationDeferTarget, { readonly kind: "host" }>,
    force: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  installVersion(
    pin: string,
    force: boolean,
  ): Promise<MutationOutcome<InstallVersionOk>>;
  registerService(
    intent: LocalHostMutationIntent,
  ): Promise<GuardedMutationOutcome<ServiceRegistrationOk>>;
  deregisterService(): Promise<MutationOutcome<ServiceRegistrationOk>>;
  refreshServiceDefinition(): Promise<
    MutationOutcome<ServiceDefinitionRefreshOk>
  >;
  respawn(
    intent: LocalHostMutationIntent,
    mode: HostRespawnMode,
  ): Promise<GuardedMutationOutcome<ActivateInstalledOk>>;
  recoverIfDown(): Promise<
    MutationOutcome<ActivateInstalledOk> | { readonly kind: "suppressed" }
  >;
  freePortAndRestart(
    pid: number | null,
    port: number | null,
    intent: LocalHostMutationIntent,
  ): Promise<GuardedMutationOutcome<ActivateInstalledOk>>;
  uninstallHost(all: boolean): Promise<MutationOutcome<UninstallOk>>;
  removeTraycer(): Promise<MutationOutcome<RemoveTraycerOk>>;
  isPendingRevisionRefreshQuarantined(): boolean;
  onMutationProgress(
    listener: (progress: MutationProgress) => void,
  ): () => void;
}

export interface RunnerIpcOptions {
  readonly sandboxArtifacts?: SandboxArtifactServer;
  readonly host: IpcHostLifecycle;
  readonly hostController: IpcHostController;
  readonly authnBaseUrl: string;
  // Dev loopback redirect_uri; null when the build uses the custom-scheme
  // deep link (staging/prod). Snapshotted by the renderer to compose sign-in.
  readonly authRedirectUri: string | null;
  // Absent in tests / the single-window shell: defaults to a null store. The
  // real desktop startup always injects a `FileTokenStore`.
  readonly authTokenStore: IpcAuthTokenStore | undefined;
  /** The person's host-only tokens; tests that leave it out get an in-memory table. */
  readonly hostTokens?: HostTokenSource;
  readonly tray: DesktopTrayController | null;
  readonly window: IpcManagedWindow;
  readonly zoomController: IpcZoomController | undefined;
}

export interface RunnerIpcRegistryOptions {
  readonly sandboxArtifacts?: SandboxArtifactServer;
  readonly host: IpcHostLifecycle;
  readonly hostController: IpcHostController;
  readonly authnBaseUrl: string;
  readonly authRedirectUri: string | null;
  readonly authTokenStore: IpcAuthTokenStore | undefined;
  /** The person's host-only tokens; tests that leave it out get an in-memory table. */
  readonly hostTokens?: HostTokenSource;
  readonly tray: DesktopTrayController | null;
  readonly windowRegistry: IpcWindowRegistry;
  readonly ownership: IpcEpicWindowOwnership;
  readonly perWindowState: IpcPerWindowState;
  readonly authSession: IpcDesktopAuthSession;
  readonly support?: IpcSupportService;
  readonly zoomController: IpcZoomController | undefined;
  readonly quitState?: IpcShellQuitState;
  readonly reopenForHostUpdate?: () => void;
}

export type RunnerIpcBridgeOptions =
  | RunnerIpcOptions
  | RunnerIpcRegistryOptions;

interface FreshSnapshotWaiter {
  readonly windowId: string;
  readonly resolve: (snapshot: UnsyncedEditsSnapshot) => void;
  /**
   * Settles the same promise as "did not answer" - the cached ambient snapshot
   * fallback used by dispose(), markRendererUnavailable(), and
   * pruneClosedWindowState().
   */
  readonly resolveStale: () => void;
}

function displayInvokeError(error: unknown): string | undefined {
  if (error instanceof ConfigCliDisplayError) return error.message;
  const message = error instanceof Error ? error.message : error;
  if (typeof message !== "string" || message.length === 0) return undefined;
  const paths =
    error instanceof Error
      ? [
          "path" in error ? error.path : null,
          "dest" in error ? error.dest : null,
        ]
      : [];
  const text = paths
    .filter(
      (path): path is string => typeof path === "string" && path.length > 0,
    )
    .sort((left, right) => right.length - left.length)
    .reduce((text, path) => text.replaceAll(path, "the local path"), message);
  return scrubSupportMessage(text).replace(/<path-\d+>/g, "the local path");
}

const UNTRUSTED_IPC_SENDER: LoggableError = {
  code: null,
  name: "IpcSenderNotTrustedError",
};

function runnerIpcFaultLog(
  channel: string,
  operation: string,
): (error: LoggableError | null) => void {
  let failures = 0;
  return (error) => {
    if (error === null) {
      if (failures > 0) {
        failures = 0;
        log.info(`[runner-ipc] ${operation} available again`, { channel });
      }
      return;
    }
    if (failures === 0) {
      log.warn(`[runner-ipc] ${operation} handler failed`, { channel, error });
    } else if (failures % DESKTOP_STATE_FAULT_LOG_EVERY === 0) {
      log.warn(`[runner-ipc] ${operation} still failing`, {
        channel,
        error,
        retries: failures,
      });
    }
    failures += 1;
  };
}

export interface WindowUnsyncedSnapshot {
  readonly record: IpcWindowRecord;
  readonly snapshot: UnsyncedEditsSnapshot;
  readonly reviewedSyncable: ReadonlyMap<string, UnsyncedEditsSnapshotEntry>;
}

/**
 * Installs `ipcMain.handle` endpoints that back the preload `contextBridge`
 * surface. Each handler mirrors the shape of `IRunnerHost` from
 * `@traycer-clients/shared/platform/runner-host` - the bridge does not re-type
 * the interface, it only passes serializable payloads.
 */
export class RunnerIpcBridge {
  beginMarkedDraftMove: BeginMarkedDraftMove | null = null;
  private pendingLandingReturns: PendingLandingReturnMain | null = null;

  pinHostAbsentFromCompleteFleet: (hostId: string) => boolean = () => false;
  /** The selection authority's current snapshot; `null` before it exists. */
  selectionSnapshot: () => SelectionAuthoritySnapshot | null = () => null;
  readActivationPollGeneration:
    | ((status: HostControllerStatus) => number | null)
    | null = null;
  readonly options: RunnerIpcBridgeOptions;
  readonly windowRegistry: IpcWindowRegistry;
  readonly ownership: IpcEpicWindowOwnership;
  /**
   * Live per-window visible-Epic state (plan C, decision C6).
   *
   * CONSTRUCTED here rather than injected like `ownership`, because unlike
   * every other collaborator on this bridge it has no second owner and no
   * durable side: nothing persists it, nothing restores it, and no startup path
   * seeds it. Injecting it would be a parameter every construction site has to
   * carry to say the same thing this line says.
   */
  readonly epicVisibility = new EpicWindowVisibility();
  readonly windowVisibilityTold = new WindowVisibilityTold();
  readonly perWindowState: IpcPerWindowState;
  readonly authSession: IpcDesktopAuthSession;
  readonly authTokenStore: IpcAuthTokenStore;
  readonly hostTokens: HostTokenSource;
  readonly support: IpcSupportService;
  readonly zoomController: IpcZoomController;
  readonly quitState: IpcShellQuitState;
  readonly disposeFns: Array<() => void> = [];
  private readonly syncListeners: Array<{
    channel: string;
    listener: (event: IpcMainEvent, ...args: unknown[]) => void;
  }> = [];
  // Set when a browser-return deep link arrives before any renderer window
  // exists; drained to the MRU window once one registers. Coalesced to a single
  // flag - the signal is a payload-free nudge, so repeated arrivals collapse.
  pendingAuthReturnSignal = false;
  /** The newest link still waiting for a window that can hear it. */
  private pendingAppLink: WindowLink | null = null;
  /** Windows whose GUI has subscribed to notification presses. */
  private readonly notificationClickWindowIds = new Set<string>();
  readonly appLifecycleReadyWindowIds = new Set<string>();
  readonly windowCloseAttempts = new Map<string, Promise<void>>();
  readonly unsyncedEditsSnapshots = new Map<string, UnsyncedEditsSnapshot>();
  private readonly unsyncedSnapshotListeners = new Set<() => void>();
  private disposed = false;

  isDisposed(): boolean {
    return this.disposed;
  }

  onUnsyncedSnapshotsChanged(listener: () => void): () => void {
    this.unsyncedSnapshotListeners.add(listener);
    return () => {
      this.unsyncedSnapshotListeners.delete(listener);
    };
  }

  private emitUnsyncedSnapshotsChanged(): void {
    for (const listener of Array.from(this.unsyncedSnapshotListeners)) {
      listener();
    }
  }

  recordUnsyncedSnapshot(
    windowId: string,
    snapshot: UnsyncedEditsSnapshot,
  ): void {
    this.unsyncedEditsSnapshots.set(windowId, snapshot);
    this.emitUnsyncedSnapshotsChanged();
  }

  readonly unsyncedExitGate = new UnsyncedExitGate(this);
  /**
   * Pending unsynced-edits quit decisions. Each quit request carries a
   * requestId so late acknowledgements or decisions from a previous attempt
   * cannot service a newer retry.
   */
  readonly quitDecisions = new RendererDecisionRequests<QuitDecision>({
    readyWindowIds: this.appLifecycleReadyWindowIds,
    serviceAckTimeoutMs: QUIT_REQUEST_SERVICE_ACK_TIMEOUT_MS,
    messages: QUIT_INTERCEPTION_MESSAGES,
    revealTarget: (windowId) => {
      this.windowRegistry.focusById(windowId);
    },
    onAbandoned: (waiter) => {
      this.safeSendToWindow(
        waiter.windowId,
        RunnerHostEvent.quitRequestWithdrawn,
        { requestId: waiter.requestId },
      );
    },
  });
  /**
   * Windows whose preload reported a live `hostLifecycle.onQuitRequest`
   * subscriber - the host quit modal's readiness, as
   * `appLifecycleReadyWindowIds` is the unsynced-edits prompt's.
   */
  readonly hostQuitListeningWindowIds = new Set<string>();
  /**
   * Pending host quit decisions; the same machinery as `quitDecisions`. A
   * request main gives up on is told `cancelled`, so a modal that did open
   * (a late ack, a withdrawn question) closes rather than answering nobody.
   */
  readonly hostQuitDecisions =
    new RendererDecisionRequests<HostQuitDecisionResponse>({
      readyWindowIds: this.hostQuitListeningWindowIds,
      serviceAckTimeoutMs: QUIT_REQUEST_SERVICE_ACK_TIMEOUT_MS,
      messages: HOST_QUIT_DECISION_MESSAGES,
      revealTarget: (windowId) => {
        this.windowRegistry.focusById(windowId);
      },
      onAbandoned: (waiter) => {
        this.publishHostQuitState({
          requestId: waiter.requestId,
          phase: "cancelled",
        });
      },
    });
  /**
   * In-flight fresh-snapshot waiters keyed by `requestId`. Only the response
   * whose id matches resolves the corresponding promise - ambient
   * `setUnsyncedEditsSnapshot` pushes during the wait do NOT settle these.
   */
  readonly freshSnapshotWaiters = new Map<string, FreshSnapshotWaiter>();
  private browserViewManager: BrowserViewManager | null = null;
  private browserSessions: BrowserSessionsRegistry | null = null;
  private browserPreparation: BrowserDesktopControl | null = null;
  private flushRemotePartitions: (() => Promise<void>) | null = null;
  private finishRecordings: FinishSoundtrackRecordings | null = null;
  private endLandingPickCopy: (() => Promise<void>) | null = null;
  private warmBearerKeysFn: (() => Promise<void>) | null = null;
  joinPendingVerificationFleetRead:
    | ((
        session: VerifiedDesktopAuthSessionSnapshot,
      ) => Promise<VerificationFleetReadResult> | null)
    | null = null;
  private readonly systemResumedListeners = new Set<() => void>();

  readonly sandboxArtifacts: SandboxArtifactServer;

  constructor(options: RunnerIpcBridgeOptions) {
    this.sandboxArtifacts =
      options.sandboxArtifacts ??
      new SandboxArtifactServer((windowId, channel, request) =>
        this.safeSendToWindow(windowId, channel, request),
      );
    this.options = options;
    this.authTokenStore = options.authTokenStore ?? new NullAuthTokenStore();
    this.hostTokens =
      options.hostTokens ??
      createHostTokenSource({
        persistence: createMemoryHostTokenPersistence(),
        mint: (hostId, signInToken, signal) =>
          mintHostTokenViaHttp(
            options.authnBaseUrl,
            hostId,
            signInToken,
            signal,
          ),
        signIn: null,
        now: Date.now,
      });
    if ("windowRegistry" in options) {
      this.windowRegistry = options.windowRegistry;
      this.ownership = options.ownership;
      this.perWindowState = options.perWindowState;
      this.authSession = options.authSession;
      this.support = options.support ?? new NullSupportService();
      this.zoomController = options.zoomController ?? new NullZoomController();
      this.quitState = options.quitState ?? new NeverQuittingShellState();
    } else {
      this.windowRegistry = new SingleWindowRegistry(options.window);
      this.ownership = new NullEpicWindowOwnership();
      this.perWindowState = new PerWindowState(null);
      this.authSession = new DesktopAuthSession();
      this.support = new NullSupportService();
      this.zoomController = options.zoomController ?? new NullZoomController();
      this.quitState = new NeverQuittingShellState();
    }
  }

  /**
   * The host-lifecycle surface (`registerHostLifecycleIpc`). Separate from
   * `install` because its service is built from the lifecycle policy desktop
   * startup reads before the bridge exists; startup calls this immediately
   * after `install`, before any window loads. `dispose` sweeps its channels
   * with every other one.
   */
  installHostLifecycle(
    service: HostLifecycleIpcService,
    localHostCapability: LocalHostCapability,
  ): void {
    registerHostLifecycleIpc(this, service, localHostCapability);
  }

  /**
   * The desktop state surface (`registerDesktopStateIpc`). Separate from
   * `install` because its service loads its files before the bridge exists;
   * startup calls this before any window loads.
   */
  installDesktopState(
    service: DesktopStateService,
    accounts: DesktopStateAdmissions,
    retirements: LandingStagingRetirements | null,
  ): void {
    this.beginMarkedDraftMove = registerMarkedDraftMoves(
      this,
      accounts,
      service,
    );
    this.endLandingPickCopy = registerDesktopStateIpc(
      this,
      service,
      accounts,
      retirements,
    );
  }

  /**
   * The draft image store (`registerDraftImagesIpc`). Separate from `install`
   * for the reason `installDesktopState` is; startup calls it before any
   * window loads.
   */
  installDraftImages(store: DraftImageStore): void {
    registerDraftImagesIpc(this, store);
  }

  installUndeliveredSends(store: UndeliveredSendsStore): void {
    registerUndeliveredSendsIpc(this, store, (keys, wholeStore) => {
      this.pendingLandingReturns?.invalidate(keys, wholeStore);
    });
  }

  installPendingLandingReturn(
    accounts: DesktopStateAdmissions,
    windows: PerWindowState,
    preferences: DesktopStateService,
    sends: UndeliveredSendsStore,
    images: DraftImageStore,
  ): void {
    const returns = new PendingLandingReturnMain(
      accounts,
      windows,
      preferences,
      sends,
      images,
      (document) =>
        document.isDestroyed()
          ? null
          : (this.windowRegistry.getRecordByWebContentsId(document.id)
              ?.windowId ?? null),
      (writer) =>
        captureUndeliveredSendsNotifier(this, writer, (keys, wholeStore) => {
          this.pendingLandingReturns?.invalidate(keys, wholeStore);
        }),
    );
    this.pendingLandingReturns = returns;
    registerPendingLandingReturnIpc(this, returns);
  }

  installLandingSends(
    store: LandingSendStore,
    windows: LandingSendWindows,
  ): void {
    registerLandingSendsIpc(this, store, windows);
  }

  install(): void {
    registerSandboxArtifactIpc(this);
    const authIpc = registerAuthIpc(this);
    this.warmBearerKeysFn = authIpc.warmBearerKeys;
    registerDeviceFlowIpc(this);
    registerTrayIpc(this);
    registerLifecycleIpc(this);
    registerHostQuitIpc(this);
    registerWindowsIpc(this);
    registerOwnershipIpc(this);
    registerEpicVisibilityIpc(this);
    registerWindowVisibilityIpc(this);
    registerBackgroundRenderingIpc(this);
    registerPerWindowStateIpc(this);
    registerSupportIpc(this);
    registerHostIpc(this);
    registerHostManagementIpc(this);
    registerHostControllerStatusBroadcast(this);
    // After the status broadcast: the selection authority's local
    // expected-outage signal subscribes to the tick source that module owns
    // rather than standing up a second poll loop.
    registerSelectionAuthorityIpc(this);
    registerMigrationIpc(this);
    registerTraycerCliIpc(this);
    // Platform IPC (recent docs, window effects, diagnostics, etc.) is wired
    // in here so `dispose()` also tears it down via the shared
    // `disposeFns` / `ipcMain.removeHandler` sweep.
    registerPlatformIpc(this);
    registerAppUpdateIpc(this);
    registerGlobalShortcutsIpc(this);
    registerZoomIpc(this);
    const browserView = registerBrowserViewIpc(this);
    this.answerGuestPromptChecks();
    this.browserViewManager = browserView.manager;
    this.browserSessions = browserView.sessions;
    this.browserPreparation = browserView.preparation;
    this.flushRemotePartitions = browserView.flushRemotePartitions;
    registerPipCaptureIpc(this, browserView.manager);
    registerMenuIpc(this);
    // Power IPC (renderer-driven sleep prevention) registers a `disposeFn`
    // that releases the OS power-save blocker on teardown.
    registerPowerIpc(this);
    const allowSoundtrack = soundtrackAllowed(config.environment);
    registerSoundtrackIpc(this, {
      keyFilePath: allowSoundtrack
        ? resolveIapKeyFilePath(process.resourcesPath)
        : null,
      audience: config.iapAudience,
      set: "team",
      manifestVersion: 2,
      fetch: globalThis.fetch,
      now: Date.now,
      warn: (message) => log.warn(message),
    });
    this.finishRecordings = registerSoundtrackRecordingIpc(
      this,
      allowSoundtrack
        ? new SessionRecordings({
            folder: () => join(app.getPath("userData"), "soundtrack-sessions"),
            now: () => new Date(),
            newId: randomUUID,
            reveal: (path) => {
              shell.showItemInFolder(path);
            },
            warn: (message) => log.warn(message),
          })
        : null,
    );
  }

  warmBearerKeys(): void {
    void this.warmBearerKeysFn?.();
  }

  /**
   * Broadcasts a host-scoped tray command to every renderer window. Wired
   * to the tray controller's host submenu so a tray click deep-links into
   * Settings / Doctor without main reaching across the renderer surface.
   */
  dispatchHostTrayCommand(command: HostTrayCommand): void {
    this.fanOut(RunnerHostEvent.hostTrayCommand, command);
  }

  /**
   * Handles a browser-return deep link: focuses the MRU renderer (so the user
   * lands back in the app) and forwards the payload-free return signal so the
   * renderer nudges its in-flight device poll. Targets the MRU window because
   * the signal is process-global, not Epic-scoped. If no window exists yet, the
   * signal is coalesced into a pending flag and drained on the next registry
   * change. It carries no token - that always arrives over the device poll.
   */
  deliverAuthReturnSignal(): void {
    const target = this.windowRegistry.getMruRecord();
    if (target === null) {
      this.pendingAuthReturnSignal = true;
      return;
    }
    if (!target.window.isFocused()) {
      this.windowRegistry.focusById(target.windowId);
    }
    this.safeSendToWindow(
      target.windowId,
      RunnerHostEvent.authCallback,
      undefined,
    );
  }

  /**
   * Resolves the live window already holding a notification click's exact
   * target - chat/terminal tile (`chatId`), terminal tab
   * (`tabId`), or artifact tile (`artifactId`) - or null when there is no
   * epicId or no such target is open anywhere.
   */
  private resolveNotificationOpenWindowId(
    target: NotificationClickTarget,
  ): string | null {
    if (target.epicId === null) return null;
    if (target.chatId !== null) {
      return findWindowIdForOpenChat(
        this.windowRegistry,
        this.perWindowState,
        target.epicId,
        target.chatId,
        target.originHostId,
      );
    }
    if (target.tabId !== null) {
      return findWindowIdForOpenTab(
        this.windowRegistry,
        this.perWindowState,
        target.epicId,
        target.tabId,
      );
    }
    if (target.artifactId !== null) {
      return findWindowIdForOpenArtifact(
        this.windowRegistry,
        this.perWindowState,
        target.epicId,
        target.artifactId,
        target.originHostId,
      );
    }
    return null;
  }

  /**
   * Routes a native-notification click. When the click carries a chat
   * target, a terminal-route tab target, or an artifact
   * target, that is already open in some live window, focuses that exact
   * window - `NotificationFocusBridge` there brings the tile to the
   * foreground itself. Otherwise falls back to owned-or-MRU delivery, as for
   * any other epic-scoped event.
   */
  deliverNotificationClick(payload: unknown): void {
    const target = parseNotificationClickTarget(payload);
    const openWindowId = this.resolveNotificationOpenWindowId(target);
    if (openWindowId !== null) {
      this.focusAndDeliver(
        openWindowId,
        RunnerHostEvent.notificationClick,
        payload,
      );
      return;
    }
    this.deliverToOwnedOrMru(
      target.epicId,
      RunnerHostEvent.notificationClick,
      payload,
    );
  }

  /**
   * Opens a link once the GUI of its window can hear it. An "Open in Traycer"
   * link goes to the window a press on that chat's notification would go to,
   * any other to the window used last.
   */
  deliverAppLink(link: WindowLink): void {
    this.pendingAppLink = link;
    this.flushPendingAppLink();
  }

  /** Whether the window's GUI hears a press: one sent before is lost. */
  setNotificationClickListening(windowId: string, listening: boolean): void {
    if (!listening) {
      this.notificationClickWindowIds.delete(windowId);
      return;
    }
    this.notificationClickWindowIds.add(windowId);
    this.flushPendingAppLink();
  }

  private flushPendingAppLink(): void {
    const link = this.pendingAppLink;
    if (link === null) return;
    // A crashed window stays registered, with its tabs and its report.
    const live = this.windowRegistry.windowIdsByRecency?.() ?? [];
    const windowId =
      (link.kind === "chatLink" ? this.windowForChat(link, live) : undefined) ??
      live.at(0);
    if (
      windowId === undefined ||
      !this.notificationClickWindowIds.has(windowId)
    ) {
      return;
    }
    this.pendingAppLink = null;
    this.focusAndDeliver(windowId, RunnerHostEvent.notificationClick, link);
  }

  private windowForChat(
    link: ChatLink,
    live: readonly string[],
  ): string | undefined {
    const withChat = this.resolveNotificationOpenWindowId(
      parseNotificationClickTarget(link),
    );
    const owner = this.ownership.getOwnerForEpic(link.epicId);
    return (
      live.find((id) => id === withChat) ?? live.find((id) => id === owner)
    );
  }

  /**
   * Structured feeds wait for main's delivery decision, including when the
   * sender is focused. Legacy callers already drew their own toast.
   */
  deliverForegroundNotificationDisplay(
    senderWebContentsId: number | null,
    display: DesktopNotificationForegroundDisplay,
  ): boolean {
    const focused = this.findFocusedLiveRecord();
    if (focused === null) return false;
    if (
      focused.webContentsId === senderWebContentsId &&
      display.feedOccurrences === undefined
    ) {
      return true;
    }
    const delivered = this.safeSendToWindow(
      focused.windowId,
      RunnerHostEvent.notificationForegroundDisplay,
      display,
    );
    if (!delivered) {
      log.warn("[runner-ipc] foreground notification relay failed", {
        windowId: focused.windowId,
      });
    }
    return delivered;
  }

  /**
   * Forwards a tray epic-click epicId to the renderer so the mounted
   * `gui-app` can open the selected epic. Routes to the window that already
   * owns the epic when there is one, else the MRU window. Called by the tray
   * controller through the handler installed in `install()`.
   */
  deliverTrayEpicSelected(epicId: string): void {
    this.deliverToOwnedOrMru(epicId, RunnerHostEvent.trayEpicSelected, epicId);
  }

  refreshBrowserDisplayScale(): void {
    this.browserViewManager?.refreshDisplayScale();
  }

  /** The menu's reload of a page shown as a browser tab; false for any other. */
  reloadBrowserTab(webContentsId: number, ignoreCache: boolean): boolean {
    return (
      this.browserViewManager?.reloadBrowserTab(webContentsId, ignoreCache) ??
      false
    );
  }

  dispatchMenuCommand(command: MenuCommandId): boolean {
    const target = this.resolveRendererHostedCommandTarget(command);
    if (target === null) {
      return false;
    }
    if (isMruFallbackMenuCommand(command) && !target.window.isFocused()) {
      this.windowRegistry.focusById(target.windowId);
    }
    return this.safeSendToWindow(target.windowId, RunnerHostEvent.menuCommand, {
      command,
      windowId: target.windowId,
    } satisfies MenuCommandPayload);
  }

  /**
   * Synchronous check used by the main `before-quit` handler to decide
   * whether to intercept the quit. Returns true iff at least one entry in
   * the most-recent snapshot is flagged `isDirty`. The `isDirty` flag is
   * authoritative - an Epic may have `queueSize === 0` yet still be dirty
   * (awaiting a flush) or `queueSize > 0` yet not dirty (already synced).
   */
  hasUnsyncedEdits(): boolean {
    for (const entry of this.getUnsyncedEditsSnapshot()) {
      if (entry.isDirty === true) {
        return true;
      }
    }
    return false;
  }

  /**
   * Current snapshot of unsynced edits as most recently pushed by the
   * renderer. The `before-quit` path forwards this to the renderer verbatim
   * so the "Saving - please wait" dialog can display the exact Epics that
   * were dirty at the moment the intercept fired.
   */
  getUnsyncedEditsSnapshot(): UnsyncedEditsSnapshot {
    return aggregateUnsyncedSnapshots(
      Array.from(this.unsyncedEditsSnapshots.values()),
    );
  }

  /**
   * Teardown drain: asks every ready window for a fresh snapshot with
   * `reviewOnly: false` so reading positions, held-body journal, projections,
   * tabs, and file recovery flush before exit. Falls back to the cached
   * ambient snapshot per window on timeout.
   */
  requestFreshUnsyncedSnapshot(
    timeoutMs: number,
  ): Promise<UnsyncedEditsSnapshot> {
    return this.requestWindowUnsyncedSnapshots(null, timeoutMs, {
      reviewOnly: false,
    }).then((results) =>
      aggregateUnsyncedSnapshots(results.map((result) => result.snapshot)),
    );
  }

  /**
   * Fast pre-check poll: asks every ready window with `reviewOnly: true`
   * (bounded journal flush only, no projection/tab/file flushes) and falls
   * back to cached ambient snapshots on timeout.
   */
  requestFreshUnsyncedSnapshotForReview(
    timeoutMs: number,
  ): Promise<UnsyncedEditsSnapshot> {
    return this.requestWindowUnsyncedSnapshots(null, timeoutMs, {
      reviewOnly: true,
    }).then((results) =>
      aggregateUnsyncedSnapshots(
        results.map(({ snapshot, reviewedSyncable }) =>
          snapshot.map((entry) => {
            if (entry.unsyncable || !entry.isDirty) return entry;
            const prior = reviewedSyncable.get(entry.epicId);
            if (
              prior !== undefined &&
              entry.queueSize <= prior.queueSize &&
              !(prior.queueSize > 0 && entry.queueSize === 0)
            ) {
              return entry;
            }
            return { ...entry, unsyncable: true };
          }),
        ),
      ),
    );
  }

  private updateInstallRendererDrained = false;

  markUpdateInstallRendererDrained(): void {
    this.updateInstallRendererDrained = true;
  }

  consumeUpdateInstallRendererDrained(): boolean {
    const drained = this.updateInstallRendererDrained;
    this.updateInstallRendererDrained = false;
    return drained;
  }

  async requestWindowUnsyncedSnapshots(
    windowId: string | null,
    timeoutMs: number,
    options: {
      readonly reviewOnly: boolean;
    },
  ): Promise<readonly WindowUnsyncedSnapshot[]> {
    const windows = this.windowRegistry.records();
    // A mid-session close retires the window ID that owns the file journal.
    const saveFileEdits =
      windowId !== null &&
      !options.reviewOnly &&
      !shouldPreserveClosedWindowSnapshot({
        quitting: this.quitState.isQuitting(),
        remainingWindowCount: windows.length - 1,
      });
    const targets = windows.filter(
      (record) =>
        (windowId === null || record.windowId === windowId) &&
        this.appLifecycleReadyWindowIds.has(record.windowId),
    );
    const reviewedSyncableByWindow = new Map<
      string,
      Map<string, UnsyncedEditsSnapshotEntry>
    >();
    const unsubscribe = this.onUnsyncedSnapshotsChanged(() => {
      for (const [winId, reviewed] of reviewedSyncableByWindow) {
        const current = this.unsyncedEditsSnapshots.get(winId) ?? [];
        const currentById = new Map(
          current.map((entry) => [entry.epicId, entry] as const),
        );
        for (const [epicId, prior] of reviewed) {
          const next = currentById.get(epicId);
          if (
            next === undefined ||
            next.unsyncable ||
            next.queueSize > prior.queueSize ||
            (prior.queueSize > 0 && next.queueSize === 0)
          ) {
            reviewed.delete(epicId);
          } else if (next.queueSize < prior.queueSize) {
            reviewed.set(epicId, next);
          }
        }
      }
    });
    try {
      await Promise.all(
        targets.map(async (record) => {
          const answered = await this.requestWindowSnapshot(record, timeoutMs, {
            reviewOnly: options.reviewOnly,
            saveFileEdits,
          });
          if (answered !== null) {
            const reviewed = new Map<string, UnsyncedEditsSnapshotEntry>();
            for (const entry of answered) {
              if (!entry.unsyncable) reviewed.set(entry.epicId, entry);
            }
            reviewedSyncableByWindow.set(record.windowId, reviewed);
          }
        }),
      );
    } finally {
      unsubscribe();
    }
    if (this.disposed) return [];
    return this.windowRegistry.records().flatMap((record) => {
      if (
        (windowId !== null && record.windowId !== windowId) ||
        record.window.isDestroyed() ||
        !this.appLifecycleReadyWindowIds.has(record.windowId)
      ) {
        return [];
      }
      const snapshot = this.unsyncedEditsSnapshots.get(record.windowId) ?? [];
      return [
        {
          record,
          snapshot,
          reviewedSyncable:
            reviewedSyncableByWindow.get(record.windowId) ?? new Map(),
        },
      ];
    });
  }

  /**
   * One last primary-profile capture per live `browser.sessions` stream this
   * process holds, before the desktop routes go away.
   *
   * Main holds both the jar and the sockets now (H10), so this completes with
   * no renderer involved - which is what makes a window closing mid-capture
   * safe: the old path asked a renderer to capture and awaited an ack across a
   * process that was being torn down.
   */
  async captureFinalBrowserState(): Promise<void> {
    await Promise.all([
      this.browserSessions?.captureFinalPrimaryProfiles(null),
      this.flushRemotePartitionsBeforeTeardown(),
    ]);
  }

  /**
   * The remote partitions' last flush before a window close or quit, under
   * the same bound as the primary capture beside it. It waits on cookie reads
   * and index writes, so a stalled one must not hold the close or quit. A
   * flush that finishes inside the bound is awaited in full, and its failure
   * still reaches the caller.
   */
  private async flushRemotePartitionsBeforeTeardown(): Promise<void> {
    const flush = this.flushRemotePartitions?.();
    if (flush === undefined) return;
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<"late">((resolve) => {
      timer = setTimeout(() => {
        resolve("late");
      }, FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS);
    });
    try {
      const outcome = await Promise.race([
        flush.then(() => "flushed" as const),
        deadline,
      ]);
      if (outcome === "late") {
        log.warn(
          "[desktop] final remote partition flush passed its deadline - continuing",
          { deadlineMs: FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS },
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Flushes pending remote-partition cookie observer windows when the host OS
   * announces suspend or screen lock (best effort before process freeze).
   */
  async flushBrowserStateForSleep(): Promise<void> {
    try {
      await this.flushRemotePartitions?.();
    } catch (error) {
      log.warn("[desktop] flushing remote partition cookies for sleep failed", {
        error: describeLogError(error),
      });
    }
  }

  /**
   * Finishes every recording of the music before the quit takes its channels
   * down, waiting no longer than `deadlineMs`.
   */
  finishSoundtrackRecordings(deadlineMs: number): Promise<void> {
    return this.finishRecordings?.(deadlineMs) ?? Promise.resolve();
  }

  /** Ends the copy of old landing picks; resolves once it writes nothing more. */
  endLegacyLandingPicks(): Promise<void> {
    return this.endLandingPickCopy?.() ?? Promise.resolve();
  }

  notifySystemResumed(): void {
    this.browserSessions?.notifySystemResumed();
    this.browserPreparation?.notifySystemResumed();
    for (const listener of Array.from(this.systemResumedListeners)) listener();
  }

  /** Main's own wake pulse, the one {@link notifySystemResumed} carries. */
  onSystemResumed(listener: () => void): () => void {
    this.systemResumedListeners.add(listener);
    return () => {
      this.systemResumedListeners.delete(listener);
    };
  }

  /** The native-teardown gate: this window owns guests that are about to die. */
  needsFinalBrowserCaptureForWindow(windowId: string): boolean {
    return (
      this.appLifecycleReadyWindowIds.has(windowId) &&
      this.browserViewManager?.hasNativeTabsForWindow(windowId) === true
    );
  }

  /** The window's own last capture. Its close can still be called off after. */
  async captureFinalBrowserStateForWindow(windowId: string): Promise<void> {
    await Promise.all([
      this.browserSessions?.captureFinalPrimaryProfiles(windowId),
      this.flushRemotePartitionsBeforeTeardown(),
    ]);
  }

  /**
   * Native teardown only, once the window's close is final. The host suspends
   * the session to dormant on route loss and re-materializes the same durable
   * tabs later, so a window close must never read as the user closing those
   * tabs.
   */
  async closeBrowserGuestsForWindow(windowId: string): Promise<void> {
    await this.browserViewManager?.closeNativeSessionsForWindow(windowId);
  }

  /**
   * Clears cached lifecycle state, visibility, pending exit decisions, and
   * in-flight snapshot queries for a window whose renderer crashed or navigated
   * away.
   */
  markRendererUnavailable(windowId: string): void {
    this.sandboxArtifacts.dropWindow(windowId);
    this.notificationClickWindowIds.delete(windowId);
    this.appLifecycleReadyWindowIds.delete(windowId);
    const removed = this.unsyncedEditsSnapshots.delete(windowId);
    // The reset renderer's preload realm is gone with its subscribers; a
    // reloaded one reports `listening` again when its modal re-subscribes.
    this.hostQuitListeningWindowIds.delete(windowId);
    // A renderer that died stops reporting, and `retainWindows` cannot help:
    // it prunes by window REGISTRATION, which this window still has. Left
    // alone, this window's last visible-Epic report would stand forever and
    // block every OTHER window from ever parking those Epics. An empty report
    // is how a row is removed, so this is the same path a window that stopped
    // showing anything takes.
    this.epicVisibility.report(windowId, []);
    this.quitDecisions.rejectRendererReset(windowId);
    this.hostQuitDecisions.rejectRendererReset(windowId);
    this.settleFreshSnapshotWaitersAsStale(
      (waiter) => waiter.windowId === windowId,
    );
    if (removed) {
      this.emitUnsyncedSnapshotsChanged();
    }
  }

  requestQuitDecision(
    target: IpcWindowRecord | null,
    kind: QuitRequest["kind"],
    snapshot: UnsyncedEditsSnapshot,
    aggregated: boolean,
  ): Promise<QuitDecision> {
    let requestId: string | undefined;
    const contents = target?.window.webContents;
    const onUnresponsive = () => {
      if (target !== null && requestId !== undefined) {
        this.quitDecisions.rejectRequest(
          target.windowId,
          requestId,
          new Error(
            kind === "close-window"
              ? "Window became unresponsive during close"
              : "Window became unresponsive during quit",
          ),
        );
      }
    };
    contents?.on?.("unresponsive", onUnresponsive);
    return this.quitDecisions
      .request(
        target,
        (windowId, id) => {
          requestId = id;
          return this.safeSendToWindow(
            windowId,
            RunnerHostEvent.quitRequested,
            {
              requestId: id,
              kind,
              aggregated,
              snapshot,
            } satisfies QuitRequest,
          );
        },
        { requireReady: true, retryable: kind === "close-window" },
      )
      .finally(() =>
        contents?.removeListener?.("unresponsive", onUnresponsive),
      );
  }

  /**
   * The quit transaction's question to the host quit modal, through the same
   * machinery as `requestQuitDecision`: the MRU window, only if its preload
   * reported a listening modal, with the same servicing-ack budget and the
   * same rejection when the renderer resets, the window closes or the bridge
   * is disposed. A rejection means "no renderer can answer"; the transaction
   * then asks natively. The target is shown and focused first, as for every
   * quit-time question (`RendererDecisionRequests`).
   */
  requestHostQuitDecision(
    prompt: HostQuitPrompt,
  ): Promise<HostQuitDecisionResponse> {
    return this.hostQuitDecisions.request(
      this.windowRegistry.getMruRecord(),
      (windowId, requestId) =>
        this.safeSendToWindow(
          windowId,
          RunnerHostEvent.hostQuitRequest,
          hostQuitDecisionRequestFor(requestId, prompt),
        ),
      { requireReady: true, retryable: false },
    );
  }

  /**
   * Withdraw a pending host quit question (the quit it belonged to was
   * superseded); its caller sees `error`.
   */
  withdrawHostQuitDecisions(error: Error): void {
    this.hostQuitDecisions.rejectAllWith(error);
  }

  /** The quit transaction's progress, to every window. */
  publishHostQuitState(event: HostQuitStateEvent): void {
    this.fanOut(RunnerHostEvent.hostQuitState, event);
  }

  /**
   * Electron closes the windows after before-quit. Their preloads can still
   * call sendSync (notably connectorReturnOwners on pagehide). Without a
   * reply the renderer stalls in unload until Chromium forces the close.
   * Retire the real handlers now, including writes to already-flushed state,
   * and answer only with the bridge's unavailable value until will-quit.
   */
  disposeForQuit(): () => void {
    const channels = new Set(this.syncListeners.map(({ channel }) => channel));
    this.dispose();
    const unavailable = (event: IpcMainEvent): void => {
      event.returnValue = null;
    };
    for (const channel of channels) ipcMain.on(channel, unavailable);
    return () => {
      for (const channel of channels)
        ipcMain.removeListener(channel, unavailable);
    };
  }

  dispose(): void {
    this.disposed = true;
    this.updateInstallRendererDrained = false;
    this.unsyncedEditsSnapshots.clear();
    this.appLifecycleReadyWindowIds.clear();
    this.unsyncedSnapshotListeners.clear();
    this.beginMarkedDraftMove = null;
    this.warmBearerKeysFn = null;
    this.joinPendingVerificationFleetRead = null;
    this.sandboxArtifacts.dispose();
    if (this.options.tray !== null) {
      this.options.tray.setEpicSelectedHandler(null);
    }
    for (const fn of this.disposeFns) {
      try {
        fn();
      } catch (err) {
        log.warn("[runner-ipc] dispose error", { error: loggableError(err) });
      }
    }
    this.disposeFns.length = 0;
    for (const channel of Object.values(RunnerHostInvoke)) {
      ipcMain.removeHandler(channel);
    }
    for (const { channel, listener } of this.syncListeners) {
      ipcMain.removeListener(channel, listener);
    }
    this.syncListeners.length = 0;
    this.quitDecisions.rejectAll();
    this.hostQuitDecisions.rejectAll();
    // Mirrors the quit-decision cleanup above: a fresh-snapshot request left
    // armed past dispose() would either fire its setTimeout against a bridge
    // that no longer owns any IPC handlers, or hang the awaiting caller
    // forever if the timer is cleared without settling the promise.
    this.settleFreshSnapshotWaitersAsStale(() => true);
  }

  handleInvoke(
    channel: string,
    handler: (
      event: IpcMainInvokeEvent,
      ...args: unknown[]
    ) => unknown | Promise<unknown>,
  ): void {
    // These routes disclosed only fault codes before they shared this handler.
    const isDesktopState =
      channel.startsWith("runnerHost:draftImages:") ||
      channel.startsWith("runnerHost:desktopState:") ||
      channel.startsWith("runnerHost:windows:perWindowState:") ||
      channel === RunnerHostInvoke.windowsRequestOpenDraftInNewWindow ||
      channel === RunnerHostInvoke.windowsFinishMarkedDraftMove;
    // The image store owns the clear retry log.
    const reportFault =
      channel === RunnerHostInvoke.draftImagesClearCompleted
        ? null
        : runnerIpcFaultLog(channel, "invoke");
    const reportUntrusted = runnerIpcFaultLog(channel, "untrusted invoke");
    ipcMain.handle(channel, async (event, ...args) => {
      if (!this.isTrustedIpcSender(event)) {
        reportUntrusted(UNTRUSTED_IPC_SENDER);
        return {
          runnerHostFault: UNTRUSTED_IPC_SENDER,
          displayMessage: `IPC sender not trusted for channel ${channel}`,
        } satisfies RunnerHostInvokeFailure;
      }
      try {
        const answer = await handler(event, ...args);
        reportFault?.(null);
        return answer;
      } catch (err) {
        const error = loggableError(err);
        reportFault?.(error);
        // Electron logs rejected invokes before sending the reply.
        const displayMessage = isDesktopState
          ? desktopStateFaultMessage(error)
          : displayInvokeError(err);
        return {
          runnerHostFault: error,
          ...(displayMessage === undefined ? {} : { displayMessage }),
        } satisfies RunnerHostInvokeFailure;
      }
    });
  }

  /**
   * Defense-in-depth: rejects IPC invokes from webContents not registered
   * in `WindowRegistry` - devtools extensions, hostile pages reached via
   * a compromised renderer navigation, etc. Top-frame-only check pairs
   * with the CSP `frame-src 'none'` policy. Enforced uniformly across
   * packaged and unpackaged builds - tests must supply a `senderFrame`
   * shape and a `sender.id` registered with the configured window
   * registry.
   */
  private isTrustedIpcSender(
    event: IpcMainInvokeEvent | IpcMainEvent,
  ): boolean {
    const senderFrame = event.senderFrame;
    if (senderFrame === null || senderFrame === undefined) return false;
    if (senderFrame.parent !== null) return false;
    return (
      this.windowRegistry.getRecordByWebContentsId(event.sender.id) !== null
    );
  }

  /**
   * Answers a browser guest's own preload, so it is not a trusted sender: the
   * answer says only whether that guest's prompts have a relay. The preload
   * runs in the main frame.
   */
  private answerGuestPromptChecks(): void {
    const listener = (event: IpcMainEvent): void => {
      event.returnValue = relaysPagePrompts(event.sender);
    };
    ipcMain.on(GUEST_PROMPT_RELAYED_CHANNEL, listener);
    this.syncListeners.push({
      channel: GUEST_PROMPT_RELAYED_CHANNEL,
      listener,
    });
  }

  handleSync(
    channel: string,
    compute: (event: IpcMainEvent, ...args: unknown[]) => unknown,
  ): void {
    const reportFault = runnerIpcFaultLog(channel, "sync");
    const reportUntrusted = runnerIpcFaultLog(channel, "untrusted sync");
    const listener = (event: IpcMainEvent, ...args: unknown[]): void => {
      if (!this.isTrustedIpcSender(event)) {
        reportUntrusted(UNTRUSTED_IPC_SENDER);
        event.returnValue = null;
        return;
      }
      try {
        event.returnValue = compute(event, ...args);
        reportFault(null);
      } catch (err) {
        reportFault(loggableError(err));
        event.returnValue = null;
      }
    };
    ipcMain.on(channel, listener);
    this.syncListeners.push({ channel, listener });
  }

  resolveSenderWindowId(event: {
    readonly sender?: { readonly id?: unknown };
  }): string | null {
    const senderId = readSenderWebContentsId(event);
    if (senderId !== null) {
      return (
        this.windowRegistry.getRecordByWebContentsId(senderId)?.windowId ?? null
      );
    }
    const records = this.windowRegistry.records();
    return records.length === 1 ? records[0].windowId : null;
  }

  /**
   * Queries one ready window for a fresh snapshot and falls back to its cached
   * ambient snapshot if the timeout expires or the renderer becomes unavailable.
   */
  private requestWindowSnapshot(
    record: IpcWindowRecord,
    timeoutMs: number,
    options: {
      readonly reviewOnly: boolean;
      readonly saveFileEdits: boolean;
    },
  ): Promise<UnsyncedEditsSnapshot | null> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.freshSnapshotWaiters.delete(requestId);
        log.warn("[runner-ipc] fresh unsynced snapshot timed out", {
          windowId: record.windowId,
          timeoutMs,
          fallbackCount:
            this.unsyncedEditsSnapshots.get(record.windowId)?.length ?? 0,
        });
        resolve(null);
      }, timeoutMs);
      this.freshSnapshotWaiters.set(requestId, {
        windowId: record.windowId,
        resolve: (snapshot) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(snapshot);
        },
        resolveStale: () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.freshSnapshotWaiters.delete(requestId);
          resolve(null);
        },
      });
      if (
        !this.safeSendToWindow(
          record.windowId,
          RunnerHostEvent.getFreshUnsyncedSnapshot,
          {
            requestId,
            ...(options.reviewOnly ? { reviewOnly: true } : {}),
            ...(options.saveFileEdits ? { saveFileEdits: true } : {}),
          },
        )
      ) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.freshSnapshotWaiters.delete(requestId);
        log.warn("[runner-ipc] fresh unsynced snapshot request not delivered", {
          windowId: record.windowId,
          fallbackCount:
            this.unsyncedEditsSnapshots.get(record.windowId)?.length ?? 0,
        });
        resolve(null);
      }
    });
  }

  safeSendToWindow(
    windowId: string,
    channel: string,
    payload: unknown,
  ): boolean {
    const record = this.windowRegistry.getRecordById(windowId);
    if (record === null || record.window.isDestroyed()) {
      return false;
    }
    try {
      // Clear stale ownership in unbound windows on replay and fan-out.
      const withholdOwnership =
        channel === RunnerHostEvent.ownershipChange &&
        !this.perWindowState.isLandingBound(windowId);
      record.window.webContents.send(channel, withholdOwnership ? [] : payload);
      return true;
    } catch (err) {
      log.warn("[runner-ipc] webContents.send failed", {
        channel,
        error: loggableError(err),
        windowId,
      });
      return false;
    }
  }

  private readonly registrationReaders = new WeakSet<object>();

  setDirectoryReader(frame: object, capable: boolean): void {
    if (!capable) {
      this.registrationReaders.delete(frame);
      return;
    }
    this.registrationReaders.add(frame);
  }

  /** Subscribe the document, never the window id that survives a reload. */
  fanOutDirectory(channel: string, current: unknown, legacy: unknown): void {
    for (const record of this.windowRegistry.records()) {
      if (record.window.isDestroyed()) continue;
      const frame = record.window.webContents.mainFrame;
      const payload =
        frame && this.registrationReaders.has(frame) ? current : legacy;
      if (payload !== undefined)
        this.safeSendToWindow(record.windowId, channel, payload);
    }
  }

  fanOut(channel: string, payload: unknown): void {
    for (const record of this.windowRegistry.records()) {
      this.safeSendToWindow(record.windowId, channel, payload);
    }
  }

  flushPendingAuthReturnSignal(): void {
    if (!this.pendingAuthReturnSignal) {
      return;
    }
    const target = this.windowRegistry.getMruRecord();
    if (target === null) {
      return;
    }
    this.pendingAuthReturnSignal = false;
    if (!target.window.isFocused()) {
      this.windowRegistry.focusById(target.windowId);
    }
    this.safeSendToWindow(
      target.windowId,
      RunnerHostEvent.authCallback,
      undefined,
    );
  }

  replayCurrentStateToWindow(windowId: string): void {
    this.safeSendToWindow(
      windowId,
      RunnerHostEvent.localHostChange,
      this.options.host.getSnapshot(),
    );
    this.safeSendToWindow(
      windowId,
      RunnerHostEvent.localHostUnresponsiveChange,
      readLocalHostUnresponsive(),
    );
    this.safeSendToWindow(
      windowId,
      RunnerHostEvent.windowsChange,
      this.windowRegistry.list(),
    );
    this.safeSendToWindow(
      windowId,
      RunnerHostEvent.ownershipChange,
      this.ownership.snapshot(),
    );
    // A window that joins mid-session has to learn what the OTHERS are showing;
    // the fan-out only carries changes, and a window whose visible set has been
    // stable since before this one existed emits nothing to catch it up.
    this.safeSendToWindow(
      windowId,
      RunnerHostEvent.epicVisibilityChange,
      this.epicVisibility.snapshot(),
    );
    // This window's OWN on-screen state (minimised / hidden, as main sees it).
    // Page Visibility stays "visible" while a WebRTC video plane has turned
    // background throttling off (`windows/background-rendering.ts`), so this
    // is the renderer's only way to learn it then.
    const ownRecord = this.windowRegistry.getRecordById(windowId);
    if (ownRecord !== null) {
      const onScreen = windowOnScreen(ownRecord.window);
      if (
        this.safeSendToWindow(
          windowId,
          RunnerHostEvent.windowVisibilityChange,
          onScreen,
        )
      ) {
        this.windowVisibilityTold.record(windowId, onScreen);
      }
    }
    this.safeSendToWindow(
      windowId,
      RunnerHostEvent.perWindowStateChange,
      this.perWindowState.landingProjection(windowId),
    );
    this.safeSendToWindow(
      windowId,
      RunnerHostEvent.authSessionChange,
      this.authSession.getProjection(),
    );
    this.safeSendToWindow(
      windowId,
      RunnerHostEvent.appUpdateChange,
      getAppUpdateSnapshot(),
    );
    this.safeSendToWindow(
      windowId,
      RunnerHostEvent.zoomChange,
      this.zoomController.getZoomPercent(),
    );
  }

  deliverToOwnedOrMru(
    epicId: string | null,
    channel: string,
    payload: unknown,
  ): void {
    const ownerWindowId =
      epicId === null ? null : this.ownership.getOwnerForEpic(epicId);
    const target =
      ownerWindowId === null
        ? this.windowRegistry.getMruRecord()
        : this.windowRegistry.getRecordById(ownerWindowId);
    if (target === null) {
      log.warn("[runner-ipc] no renderer target for event", {
        channel,
        hasEpicId: epicId !== null,
        ownerWindowId,
      });
      return;
    }
    this.focusAndDeliver(target.windowId, channel, payload);
  }

  private focusAndDeliver(
    windowId: string,
    channel: string,
    payload: unknown,
  ): void {
    this.windowRegistry.focusById(windowId);
    if (!this.safeSendToWindow(windowId, channel, payload)) {
      log.warn("[runner-ipc] renderer event delivery failed", {
        channel,
        windowId,
      });
    }
  }

  private resolveRendererHostedCommandTarget(
    command: MenuCommandId,
  ): IpcWindowRecord | null {
    const focused = this.findFocusedLiveRecord();
    if (focused !== null) {
      return focused;
    }
    if (isMruFallbackMenuCommand(command)) {
      return this.windowRegistry.getMruRecord();
    }
    return null;
  }

  private findFocusedLiveRecord(): IpcWindowRecord | null {
    return (
      this.windowRegistry
        .records()
        .find(
          (record) => !record.window.isDestroyed() && record.window.isFocused(),
        ) ?? null
    );
  }

  pruneClosedWindowState(): void {
    const liveWindowIds = new Set(
      this.windowRegistry.records().map((record) => record.windowId),
    );
    this.sandboxArtifacts.retainWindows(liveWindowIds);
    let removedSnapshot = false;
    for (const windowId of this.unsyncedEditsSnapshots.keys()) {
      if (!liveWindowIds.has(windowId)) {
        this.unsyncedEditsSnapshots.delete(windowId);
        removedSnapshot = true;
      }
    }
    for (const windowId of this.appLifecycleReadyWindowIds) {
      if (!liveWindowIds.has(windowId)) {
        this.appLifecycleReadyWindowIds.delete(windowId);
      }
    }
    for (const windowId of this.notificationClickWindowIds) {
      if (!liveWindowIds.has(windowId)) {
        this.notificationClickWindowIds.delete(windowId);
      }
    }
    for (const windowId of this.hostQuitListeningWindowIds) {
      if (!liveWindowIds.has(windowId)) {
        this.hostQuitListeningWindowIds.delete(windowId);
      }
    }
    this.quitDecisions.rejectClosedWindows(liveWindowIds);
    this.hostQuitDecisions.rejectClosedWindows(liveWindowIds);
    // A fresh-snapshot request targets one window; if that window closed
    // before answering, no reply is ever coming and the waiter would
    // otherwise sit armed until its own timeout - same gap the line above
    // closes for quit-decision waiters.
    this.settleFreshSnapshotWaitersAsStale(
      (waiter) => !liveWindowIds.has(waiter.windowId),
    );
    if (removedSnapshot) {
      this.emitUnsyncedSnapshotsChanged();
    }
    // The jar-plane streams go with their window too. Each is the Electron
    // lifecycle owner for the native tabs that window held, so one left open
    // would hold their placement against a window that is gone.
    this.browserSessions?.retainWindows(liveWindowIds);
    // A closed window's last visible-Epic report would otherwise stand for
    // ever - it is live state with no expiry, and the renderer that would have
    // corrected it is destroyed. Every surviving window would read that Epic as
    // shown somewhere and never park it.
    this.epicVisibility.retainWindows(liveWindowIds);
  }

  /**
   * The quit-decision rejections' counterpart for fresh-snapshot requests.
   * `resolveStale()` (not `reject`) because a fresh-snapshot request has a
   * well-defined "did not answer" value - the cached ambient snapshot - so
   * there is no error to propagate, only a freshness fact to report.
   * Snapshotted to an array first since `resolveStale()` deletes its own
   * entry from `freshSnapshotWaiters`, which would otherwise mutate the Map
   * mid-iteration.
   */
  private settleFreshSnapshotWaitersAsStale(
    predicate: (waiter: FreshSnapshotWaiter) => boolean,
  ): void {
    for (const waiter of Array.from(this.freshSnapshotWaiters.values())) {
      if (predicate(waiter)) {
        waiter.resolveStale();
      }
    }
  }
}

class SingleWindowRegistry implements IpcWindowRegistry {
  private readonly record: IpcWindowRecord;

  constructor(window: IpcManagedWindow) {
    this.record = {
      windowId: "primary",
      webContentsId: 0,
      window,
      initialRoute: null,
    };
  }

  create(_options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }): Promise<string> {
    return Promise.resolve(this.record.windowId);
  }

  closeById(_windowId: string): Promise<void> {
    return Promise.resolve();
  }

  forceCloseById(_windowId: string): Promise<void> {
    return Promise.resolve();
  }

  focusMru(): boolean {
    return this.focusById(this.record.windowId);
  }

  focusById(windowId: string): boolean {
    if (windowId !== this.record.windowId || this.record.window.isDestroyed()) {
      return false;
    }
    if (!this.record.window.isVisible()) {
      this.record.window.show();
    }
    this.record.window.focus();
    return true;
  }

  list(): readonly WindowSummary[] {
    return [
      {
        windowId: this.record.windowId,
        title: "Traycer",
        isFocused: this.record.window.isFocused(),
        isVisible: this.record.window.isVisible(),
      },
    ];
  }

  records(): readonly IpcWindowRecord[] {
    return [this.record];
  }

  getRecordById(windowId: string): IpcWindowRecord | null {
    return windowId === this.record.windowId ? this.record : null;
  }

  getRecordByWebContentsId(_webContentsId: number): IpcWindowRecord | null {
    return this.record;
  }

  getMruRecord(): IpcWindowRecord | null {
    return this.record;
  }

  mostRecentlyFocusedId(): string | null {
    return this.record.windowId;
  }

  windowIdsByRecency(): readonly string[] {
    return [this.record.windowId];
  }

  on(
    _event: IpcWindowRegistryEvent,
    _listener: IpcWindowRegistryChangeListener,
  ): void {}

  off(
    _event: IpcWindowRegistryEvent,
    _listener: IpcWindowRegistryChangeListener,
  ): void {}
}

// Default quit-state for the single-window `window:` bridge variant (and any
// registry-mode caller that omits `quitState`): the shell is never quitting, so
// the registry-change listener falls back to the "last remaining window"
// heuristic alone.
class NeverQuittingShellState implements IpcShellQuitState {
  isQuitting(): boolean {
    return false;
  }
}

// Default token store for the single-window `window:` bridge variant and any
// caller (tests) that omits `authTokenStore`: signed-out, writes no-op. The real
// desktop startup always injects a `FileTokenStore`.
class NullAuthTokenStore implements IpcAuthTokenStore {
  subscribeSignInStorageLow(): () => void {
    return () => undefined;
  }

  getSignInStorageLow(): boolean {
    return false;
  }

  get(): Promise<StoredCredentials | null> {
    return Promise.resolve(null);
  }

  signIn(): Promise<SignInSaveResult> {
    return Promise.resolve("saved");
  }

  rotate(): Promise<TokenRotateResult> {
    return Promise.resolve({
      outcome: "deleted",
      pair: null,
      rejection: null,
      diskPressure: null,
    });
  }

  delete(): Promise<void> {
    return Promise.resolve();
  }

  deleteIfToken(): Promise<"deleted" | "kept"> {
    return Promise.resolve("kept");
  }

  deleteIfAccount(): Promise<AccountCredentialDeletion> {
    return Promise.resolve({ kind: "absent" });
  }

  subscribe(): () => void {
    return () => undefined;
  }

  migrateLegacyCredentials(): Promise<CredentialsMigrationOutcome> {
    // No file backing (test caller omitted a store): there is nothing to
    // migrate onto, so decline — the caller wipes the legacy remnant.
    return Promise.resolve("identity-unknown");
  }

  dispose(): void {}
}

class NullEpicWindowOwnership implements IpcEpicWindowOwnership {
  getOwner(_tabId: string): string | null {
    return null;
  }

  getOwnerForEpic(_epicId: string): string | null {
    return null;
  }

  getOwnedTabs(_windowId: string): readonly string[] {
    return [];
  }

  claim(
    _tabId: string,
    _epicId: string,
    _windowId: string,
  ): OwnershipClaimResult {
    return { ok: true };
  }

  release(_tabId: string, _windowId: string): void {}

  releaseWindow(_windowId: string): void {}

  transfer(_tabId: string, _fromWindowId: string, _toWindowId: string): void {}

  snapshot(): readonly OwnershipEntry[] {
    return [];
  }

  on(_event: "change", _listener: IpcOwnershipChangeListener): void {}

  off(_event: "change", _listener: IpcOwnershipChangeListener): void {}
}

class NullSupportService implements IpcSupportService {
  getSnapshot(): Promise<SupportSnapshot> {
    return Promise.resolve({
      appName: "Traycer",
      appVersion: "0.0.0",
      platform: process.platform,
      arch: process.arch,
      user: {
        status: "signed-out",
        userName: null,
        email: null,
      },
      versions: {
        electron: process.versions.electron ?? "",
        chrome: process.versions.chrome ?? "",
        node: process.versions.node,
      },
      host: {
        status: "starting",
        version: null,
        pid: null,
        hostId: null,
        layer0: null,
        ensureFailure: null,
      },
      logs: [],
      links: [],
      supportEmail: "",
      privateDeliveryAvailable: false,
    });
  }

  revealLog(target: SupportLogTarget): Promise<SupportRevealLogResult> {
    return Promise.resolve({ target, path: "" });
  }

  submitReport(
    _form: SupportSubmitReportRequest,
    _frozenEvidenceKey: string,
  ): Promise<SupportSubmitReportResult> {
    return Promise.resolve({ status: "unavailable" });
  }

  tailLog(input: {
    readonly target: SupportLogTarget;
    readonly tailLines: number;
  }): Promise<SupportLogTailResult> {
    return Promise.resolve({
      target: input.target,
      path: "",
      lines: [],
      truncated: false,
    });
  }

  freezeEvidence(
    _frozenEvidenceKey: string,
    _fingerprint: string | null,
  ): Promise<SupportFreezeEvidenceResult> {
    return Promise.reject(new Error("Support evidence is unavailable"));
  }

  discardFrozenEvidence(_frozenEvidenceKey: string): void {}

  freezeOtherHostLogs(
    _frozenEvidenceKey: string,
    _reportId: string,
    _logs: readonly SupportOtherHostLogInput[],
  ): Promise<SupportFreezeOtherHostLogsResult> {
    return Promise.reject(new Error("Support evidence is unavailable"));
  }

  readFrozenLogTail(
    _frozenEvidenceKey: string,
    target: SupportLogTarget,
  ): Promise<SupportLogTailResult> {
    return Promise.resolve({
      target,
      path: "",
      lines: [],
      truncated: false,
    });
  }

  saveDiagnosticBundle(
    _form: SupportSubmitReportRequest,
    _frozenEvidenceKey: string,
  ): Promise<SupportSaveDiagnosticBundleResult> {
    return Promise.resolve({ path: "" });
  }

  getFingerprintOccurrence(
    _fingerprint: string,
  ): Promise<SupportFingerprintOccurrence | null> {
    return Promise.resolve(null);
  }

  buildPublicDraft(
    _form: SupportSubmitReportRequest,
    _frozenEvidenceKey: string,
  ): Promise<SupportBuildPublicDraftResult> {
    return Promise.resolve({
      template: "bug_report.yml",
      title: "",
      fields: {
        "what-happened": "",
        version: "",
        os: "",
        component: "",
        repro: "",
      },
      truncated: false,
    });
  }
}

class NullZoomController implements IpcZoomController {
  private zoomPercent: ZoomPercent = 100;

  getZoomPercent(): ZoomPercent {
    return this.zoomPercent;
  }

  getZoomFactor(): number {
    return zoomPercentToFactor(this.zoomPercent);
  }

  zoomIn(): Promise<ZoomPercent> {
    return this.setZoomPercent(this.zoomPercent);
  }

  zoomOut(): Promise<ZoomPercent> {
    return this.setZoomPercent(this.zoomPercent);
  }

  reset(): Promise<ZoomPercent> {
    return this.setZoomPercent(100);
  }

  setZoomPercent(percent: number): Promise<ZoomPercent> {
    this.zoomPercent = percent === 100 ? 100 : this.zoomPercent;
    return Promise.resolve(this.zoomPercent);
  }

  onChange(_listener: (percent: ZoomPercent) => void): () => void {
    return () => undefined;
  }
}
