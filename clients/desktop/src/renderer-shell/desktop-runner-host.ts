import type { SandboxListTransport } from "@traycer-clients/shared/host-client/sandbox-control";
import type { ListRead } from "@traycer/protocol/common/list-read";
import type {
  RemoteMcpLoginRequest,
  RemoteMcpLoginResult,
} from "@traycer/protocol/host/mcp-remote-login";
import { type SandboxSetupBuildCalls } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { HostPqKeySignal } from "../ipc-contracts/platform-types";
import { applyMainSignal } from "./start-with-host-pq-signals";
import { DesktopListings } from "./desktop-listings";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import type { HostTokensBridgeSurface } from "../ipc-contracts/host-token-types";
import type { DesktopStateBridge } from "../electron-preload/desktop-state-bridge";
import type { UndeliveredSendsBridge } from "../electron-preload/undelivered-sends-bridge";
import type { LandingSendsBridge } from "../electron-preload/landing-sends-bridge";
import { createDesktopHostTokenSource } from "./desktop-host-tokens";
import type { TeamComputersResult } from "@traycer-clients/shared/host-client/team-computers";
import type { TeamComputerInstallTokenResult } from "@traycer-clients/shared/host-client/team-computer-install";
import type { TeamComputerReleaseResult } from "@traycer-clients/shared/host-client/team-computer-release";
import type { AutoPolicySaveResult } from "@traycer-clients/shared/host-client/auto-policy-save";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  TaskEnvironmentAttachmentRequest,
  TaskEnvironmentAttachmentResult,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import type {
  TaskMoveCall,
  TaskMoveResult,
} from "@traycer-clients/shared/host-client/task-move";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import type {
  A2aReviewRequestResult,
  A2aReviewRoute,
} from "@traycer-clients/shared/host-client/a2a-review-request";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { SandboxCatalogueReadinessRequest } from "@traycer/protocol/host/sandbox-control";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import type { WindowCaptureRect } from "../ipc-contracts/window-capture-types";
import type { SandboxArtifactBridge } from "@traycer-clients/shared/platform/sandbox-artifacts";
import type {
  NotificationFeedOccurrence,
  NotificationSenderMark,
} from "@traycer-clients/shared/notifications/feed-delivery";
import type { DesktopMenuSnapshot } from "../ipc-contracts/window-types";
import type {
  DesktopHostListFetchResult,
  DesktopSystemWake,
  RegisteredHostsPush,
} from "../ipc-contracts/host-types";
import type {
  ActivateInstalledOk,
  ApplyStagedOk,
  ApplyStagedTrigger,
  CliInstallManifestSnapshot,
  ConvergeReadyOk,
  DeviceFlowSession,
  IDeviceFlowHost,
  HostAvailableSnapshot,
  HostAvailableVersionsInput,
  HostControllerStatus,
  HostActivationDeferTarget,
  HostDoctorReport,
  HostInstalledRecord,
  HostLifecycleSetRequest,
  HostLifecycleSetResult,
  HostLifecycleView,
  HostLogsTailResult,
  HostQuitDecisionRequest,
  HostQuitDecisionResponse,
  HostQuitStateEvent,
  HostNameSettings,
  HostRegistryUpdateState,
  HostRemovalState,
  HostTrayCommand,
  HostUninstallResult,
  HostRestartRequestResult,
  HostServiceRestartResult,
  InstallVersionOk,
  DoctorRepairDispatch,
  QueuedDoctorRepair,
  QueuedDoctorRepairResult,
  DoctorRepairIntent,
  MutationOutcome,
  NotificationFeedSource,
  NotificationForegroundAppLocal,
  NotificationForegroundDisplay,
  NotificationShowOutcome,
  ServiceRegistrationOk,
  TraycerRemovalCheck,
  TraycerUninstallResult,
  FreePortAndRestartInput,
  FreePortAndRestartResult,
  IAppIconBadgeHost,
  IHostManagement,
  IHostTray,
  IFileDropHost,
  FleetRefreshOutcome,
  FileSaveRequest,
  IFileSaveHost,
  IHostLifecycleHost,
  IMigrationHost,
  INotificationHost,
  IRendererCrashTelemetryHost,
  IRunnerHost,
  IWebhookLinkSource,
  OpenedWebhookLink,
  ISecureStorage,
  IServiceHost,
  ITokenStore,
  ITrayState,
  ITraycerCli,
  IWorkspaceFoldersHost,
  IZoomHost,
  LocalHostCapability,
  LocalHostSnapshot,
  LocalHostUnresponsive,
  LocalHostUnresponsiveOffer,
  MigrationRunningSnapshot,
  RegisteredHostsChange,
  SystemResumeEvent,
  SystemSuspendCause,
  TrayEpic,
  TrayIndicatorState,
  TraycerHostStatusSnapshot,
  TraycerDetectedShell,
  TraycerEnvOverride,
  TraycerShellConfig,
  TraycerShellConfigSetInput,
  TraycerShellProbeResult,
  VisibleScreen,
} from "@traycer-clients/shared/platform/runner-host";
import type {
  AppMetricsSnapshot,
  AccessibilityThemeSnapshot,
  BackgroundMaterial,
  CertificateTrustScope,
  DisplaySnapshot,
  DisplayTopology,
  FileDownloadUrlInput,
  FileSaveResult,
  HostKeyPinMismatch,
  InstalledFont,
  PendingCertificateError,
  ProcessMetricsSnapshot,
  RendererJsHeapBreakdown,
  TrustedCertificateEntry,
  Vibrancy,
} from "../ipc-contracts/platform-types";
import {
  readEncryptedItem,
  removeEncryptedItem,
  writeEncryptedItem,
} from "./secure-local-storage";

export type {
  AccessibilityThemeSnapshot,
  BackgroundMaterial as DesktopBackgroundMaterial,
  CertificateTrustScope,
  DisplaySnapshot,
  DisplayTopology,
  HostKeyPinMismatch,
  PendingCertificateError,
  ProcessMetricsSnapshot,
  TrustedCertificateEntry,
  Vibrancy as DesktopVibrancy,
};

import type { SelectionAuthorityClient } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type {
  DirectoryRead,
  HostListFetchResult,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  ListUserSessionsFetchResult,
  MintHostCredentialFetchResult,
  RevokeAllSessionsFetchResult,
  WhatsNewClaimFetchResult,
  WhatsNewRelease,
  RevokeUserSessionFetchResult,
  StepUpChallengeFetchResult,
  RetainedStepUpVerifyFetchResult,
} from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import {
  linkLoginStatusViaHttp,
  mintLinkLoginCodeViaHttp,
  respondLinkLoginViaHttp,
  type LinkLoginStatusFetchResult,
  type MintLinkLoginCodeFetchResult,
  type RespondLinkLoginFetchResult,
} from "@traycer-clients/shared/auth/link-login";
import type { MintHostCredentialRequest } from "@traycer/protocol/auth/devices-sessions";
import type {
  UpdateHostVersionPolicyFetchResult,
  UpdateHostVersionPolicyInput,
} from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import type { DeregisterHostFetchResult } from "@traycer-clients/shared/host-client/host-deregister-fetcher";
import type {
  SandboxAutomationFetchResult,
  SandboxAutomationOpenFetchResult,
  SandboxCatalogueFetchResult,
  SandboxCreateFetchResult,
  SandboxDestroyGuard,
  SandboxListFetchResult,
  TraycerModelsFetchResult,
  SandboxCostsFetchResult,
  SandboxCostFetchResult,
  SandboxFetchResult,
  SandboxCancelWakeFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxVerbFetchResult,
  SandboxVersionPolicyFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  VoiceAnswerFetchResult,
  VoiceAnswerRequest,
  VoiceAvailabilityFetchResult,
  VoiceSessionEndFetchResult,
  VoiceSessionIndicator,
  VoiceSessionMintFetchResult,
  VoiceSessionMintRequest,
  VoiceTrayAction,
} from "@traycer-clients/shared/host-client/voice-sessions";
import type {
  EnvironmentApiKeyReplaceRequest,
  EnvironmentApiKeyReplaceResult,
  EnvironmentProvidersFetchResult,
  SandboxGrantsFetchResult,
  TeamEnvironmentFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import type {
  SandboxAutomationOpenTarget,
  SandboxCreateRequest,
  SandboxLifecycleVerb,
  SandboxPatchRequest,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import type {
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type {
  DesktopAppUpdateCheckIntent,
  DesktopAppUpdateChannelChange,
  DesktopAppUpdateSnapshot,
  DesktopCompatRecoveryPlan,
} from "../ipc-contracts/app-update-types";
import type {
  GlobalShortcutId,
  GlobalShortcutIntent,
  GlobalShortcutsSnapshot,
  GlobalShortcutStatus,
} from "../ipc-contracts/global-shortcuts-types";
import type {
  DesktopAuthSessionSetResult,
  DesktopAuthSessionSnapshot,
  DesktopRuntimePlatform,
  DesktopTopLevelMenuId,
  MenuCommandPayload,
  MarkedDraftMoveCompletion,
  MarkedDraftMoveRequest,
  OpenDraftInNewWindowResult,
  OpenEpicInNewWindowResult,
  OwnershipClaimResult,
  OwnershipEntry,
  PerWindowSnapshot,
  PerWindowStateCapabilities,
  PerWindowStatePatch,
  PerWindowStateUpdateAcknowledgement,
  SupportLogTarget,
  SupportLogTailResult,
  SupportRevealLogResult,
  SupportSnapshot,
  WindowSummary,
} from "../ipc-contracts/window-types";
import type { ZoomPercent } from "../ipc-contracts/zoom-types";
import type { TrackpadScrollEvent } from "../ipc-contracts/trackpad-scroll-phase-types";
import type { BrowserViewBridge } from "@traycer-clients/shared/platform/browser-view";

/**
 * Shape of the `window.runnerHost` object installed by the Electron preload
 * bridge. An older preload can omit fields added to this shape.
 */
export interface DesktopPreloadBridge {
  readonly authnBaseUrl: string;
  readonly relayBaseUrl: string;
  readonly poolBaseUrl?: string;
  readonly webAppBaseUrl?: string;
  // Runtime redirect_uri from main (dev loopback). Empty string when the build
  // uses the compile-time custom-scheme redirect (staging/prod).
  readonly authRedirectUri: string;
  readonly initialRoute: string | null;
  readonly sentryRendererDsn: string;
  validateAuthTokenIdentity(
    token: string,
    requestId: string,
  ): Promise<AuthIdentityValidationResult>;
  cancelAuthTokenValidation(requestId: string): Promise<void>;
  listRegisteredHosts(
    bearerToken: string,
    read: ListRead | "arrival" | void,
  ): Promise<DesktopHostListFetchResult>;
  updateHostVersionPolicy(
    bearerToken: string,
    hostId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<UpdateHostVersionPolicyFetchResult>;
  readHostOwnership(
    bearer: string,
    hostId: string,
  ): Promise<HostOwnershipResult>;
  listTeamComputers(
    bearer: string,
    environmentId: string,
  ): Promise<TeamComputersResult>;
  mintTeamComputerInstallToken(
    bearerToken: string,
    environmentId: string,
  ): Promise<TeamComputerInstallTokenResult>;

  releaseTeamComputer(
    bearer: string,
    hostId: string,
    environmentId: string,
  ): Promise<TeamComputerReleaseResult>;

  deregisterHostFromAccount(
    bearerToken: string,
    hostId: string,
  ): Promise<DeregisterHostFetchResult>;
  listSandboxSetupBuilds: SandboxSetupBuildCalls["listSandboxSetupBuilds"];
  readSandboxSetupBuildLog: SandboxSetupBuildCalls["readSandboxSetupBuildLog"];
  rebuildSandboxSetup: SandboxSetupBuildCalls["rebuildSandboxSetup"];
  cancelSandboxSetupBuild: SandboxSetupBuildCalls["cancelSandboxSetupBuild"];
  useSandboxSetupBuild: SandboxSetupBuildCalls["useSandboxSetupBuild"];
  readonly sandboxListTransport?: SandboxListTransport;
  listSandboxes(
    bearerToken: string,
    read: ListRead | void,
  ): Promise<SandboxListFetchResult>;
  listEnvironments(bearerToken: string): Promise<EnvironmentDirectoryResult>;
  saveAutoPolicy(
    bearerToken: string,
    body: string,
  ): Promise<AutoPolicySaveResult>;
  attachTaskEnvironment(
    bearerToken: string,
    request: TaskEnvironmentAttachmentRequest,
  ): Promise<TaskEnvironmentAttachmentResult>;
  botConnectorSettings(
    bearerToken: string,
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult>;
  taskMove(bearerToken: string, call: TaskMoveCall): Promise<TaskMoveResult>;
  skillsRequest(
    bearerToken: string,
    route: SkillsRoute,
    body: object,
  ): Promise<SkillsRequestResult>;
  a2aReviewRequest(
    bearerToken: string,
    route: A2aReviewRoute,
    body: object,
  ): Promise<A2aReviewRequestResult>;
  getSandboxCosts(
    bearerToken: string,
    timezone: string | null,
  ): Promise<SandboxCostsFetchResult>;
  getSandboxCost(
    bearerToken: string,
    sandboxId: string,
    timezone: string | null,
  ): Promise<SandboxCostFetchResult>;
  getSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxFetchResult>;
  getSandboxCatalogue(
    bearerToken: string,
    context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult>;
  getTraycerModels(bearerToken: string): Promise<TraycerModelsFetchResult>;
  getVoiceAvailability(
    bearerToken: string,
  ): Promise<VoiceAvailabilityFetchResult>;
  mintVoiceSession(
    bearerToken: string,
    request: VoiceSessionMintRequest,
  ): Promise<VoiceSessionMintFetchResult>;
  answerVoiceCard(
    bearerToken: string,
    voiceSessionId: string,
    request: VoiceAnswerRequest,
  ): Promise<VoiceAnswerFetchResult>;
  endVoiceSession(
    bearerToken: string,
    voiceSessionId: string,
  ): Promise<VoiceSessionEndFetchResult>;
  setVoiceSessionLive(live: boolean): Promise<void>;
  setVoiceSessionIndicator(indicator: VoiceSessionIndicator): Promise<void>;
  createSandbox(
    bearerToken: string,
    request: SandboxCreateRequest,
  ): Promise<SandboxCreateFetchResult>;
  destroySandbox(
    bearerToken: string,
    sandboxId: string,
    onlyIfIdle: SandboxDestroyGuard,
    answerOnceRecorded: boolean | void,
  ): Promise<SandboxVerbFetchResult>;
  patchSandbox(
    bearerToken: string,
    sandboxId: string,
    request: SandboxPatchRequest,
  ): Promise<SandboxVerbFetchResult>;
  updateSandboxVersionPolicy(
    bearerToken: string,
    sandboxId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<SandboxVersionPolicyFetchResult>;
  keepSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxVerbFetchResult>;
  runSandboxVerb(
    bearerToken: string,
    sandboxId: string,
    verb: SandboxLifecycleVerb,
    gesture: SandboxVerbGesture | null,
    timeoutMs: number,
    waitForCapacity: boolean | void,
    answerOnceRecorded: boolean | void,
    force: boolean | void,
  ): Promise<SandboxLifecycleVerbFetchResult>;
  cancelSandboxWake?(
    bearerToken: string,
    sandboxId: string,
    operationId: string,
  ): Promise<SandboxCancelWakeFetchResult>;
  getSandboxAutomation(
    bearerToken: string,
    environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult>;
  openSandboxAutomation(
    bearerToken: string,
    target: SandboxAutomationOpenTarget | null,
  ): Promise<SandboxAutomationOpenFetchResult>;
  getSandboxGrants(
    bearerToken: string,
    environmentId: string | null,
    hostId: string,
  ): Promise<SandboxGrantsFetchResult>;
  /**
   * A team's environment id and an environment's provider counts, both from
   * authn with the user's bearer. See `host-client/sandbox-secrets.ts`.
   */
  getTeamEnvironment(
    bearerToken: string,
    teamId: string,
  ): Promise<TeamEnvironmentFetchResult>;
  replaceEnvironmentApiKey(
    bearerToken: string,
    request: EnvironmentApiKeyReplaceRequest,
  ): Promise<EnvironmentApiKeyReplaceResult>;
  getEnvironmentProviders(
    bearerToken: string,
    environmentId: string,
  ): Promise<EnvironmentProvidersFetchResult>;
  tokenStore: ITokenStore;
  hostTokens: HostTokensBridgeSurface;
  listUserSessions(bearerToken: string): Promise<ListUserSessionsFetchResult>;
  revokeUserSession(
    bearerToken: string,
    familyId: string,
    useStepUpCredential: boolean,
  ): Promise<RevokeUserSessionFetchResult>;
  revokeAllSessions(bearerToken: string): Promise<RevokeAllSessionsFetchResult>;
  claimWhatsNew(
    bearerToken: string,
    release: WhatsNewRelease,
  ): Promise<WhatsNewClaimFetchResult>;
  mintHostCredential(
    bearerToken: string,
    request: MintHostCredentialRequest,
  ): Promise<MintHostCredentialFetchResult>;
  requestStepUpChallenge(
    bearerToken: string,
  ): Promise<StepUpChallengeFetchResult>;
  verifyStepUpChallenge(
    bearerToken: string,
    code: string,
  ): Promise<RetainedStepUpVerifyFetchResult>;
  readonly remoteMcpLogin?: (
    request: RemoteMcpLoginRequest,
  ) => Promise<RemoteMcpLoginResult>;
  openExternalLink(url: string): Promise<void>;
  getRegisteredUrlSchemes(
    schemes: readonly string[],
  ): Promise<readonly string[]>;
  requestMicrophoneAccess(): Promise<"granted" | "denied">;
  openMicrophoneSettings(): Promise<void>;
  openFullDiskAccessSettings(): Promise<void>;
  beginAuthAttempt(): void;
  readonly connectorReturnScheme?: string | null;
  readonly connectorReturnStore?: ConnectorReturnStore;
  onConnectorReturn?(
    handler: (delivery: ConnectorReturnDelivery) => void,
  ): Disposable;
  setConnectorReturnOwners?(attemptIds: readonly string[]): void;
  onConnectorLink?(handler: (link: ConnectorLink) => void): Disposable;
  onConnectorAppLink(handler: (link: ConnectorAppLink) => void): Disposable;
  onWebhookLink?(handler: (link: OpenedWebhookLink) => void): Disposable;
  onAuthCallback(handler: () => void): {
    dispose: () => void;
  };
  deviceFlow: {
    start(): Promise<DeviceFlowSession | null>;
  };
  notifications: {
    readonly systemSettings: { open(): Promise<void> } | null;
    show(
      title: string,
      body: string,
      payload: unknown,
      replaceKey: string | null,
      deliveryKey: string | null,
      feedSource: NotificationFeedSource | null,
      foregroundAppLocal: NotificationForegroundAppLocal | null,
      feedOccurrences: ReadonlyArray<NotificationFeedOccurrence> | null,
      senderMark: NotificationSenderMark | null,
    ): Promise<NotificationShowOutcome>;
    onClick(handler: (payload: unknown) => void): { dispose: () => void };
    onForegroundDisplay(
      handler: (display: NotificationForegroundDisplay) => void,
    ): { dispose: () => void };
  };
  onLocalHostChange(handler: (snapshot: LocalHostSnapshot | null) => void): {
    dispose: () => void;
  };
  onRegisteredHostsChange(handler: (push: RegisteredHostsPush) => void): {
    dispose: () => void;
  };
  onLocalHostUnresponsive(
    handler: (state: LocalHostUnresponsive | null) => void,
  ): { dispose: () => void };
  onSystemResumed(handler: (wake: DesktopSystemWake) => void): {
    dispose: () => void;
  };
  onSystemSuspended(handler: () => void): { dispose: () => void };
  onVoiceTrayAction(handler: (action: VoiceTrayAction) => void): {
    dispose: () => void;
  };
  requestHostRespawn(): Promise<HostRestartRequestResult>;
  forceRestartUnresponsiveHost(
    offer: LocalHostUnresponsiveOffer,
  ): Promise<HostRestartRequestResult>;
  getLastKnownLocalHostId(): Promise<string | null>;
  trayState: {
    setEpics(epics: readonly TrayEpic[]): Promise<void>;
    setIndicator(state: TrayIndicatorState): Promise<void>;
    onEpicSelected(handler: (epicId: string) => void): {
      dispose: () => void;
    };
  };
  workspaceFolders: {
    pickFolders(): Promise<readonly string[]>;
  };
  fileDrops: DesktopFileDropsBridge;
  menu: DesktopMenuBridge;
  appUpdates: DesktopAppUpdatesBridge;
  globalShortcuts: DesktopGlobalShortcutsBridge;
  // main.tsx reads the next three bridges before load. The host uses none.
  desktopState: DesktopStateBridge;
  undeliveredSends: UndeliveredSendsBridge;
  landingSends: LandingSendsBridge;
  support: DesktopSupportBridge;
  windows: DesktopWindowsBridge;
  service: DesktopServiceBridge;
  traycerCli: DesktopTraycerCliBridge;
  migration: DesktopMigrationBridge;
  platform: DesktopPlatformBridge;
  power: DesktopPowerBridge;
  zoom: DesktopZoomBridge;
  /** macOS only; `null` elsewhere (see `trackpad-scroll-phase-bridge.ts`). */
  trackpadScrollPhase: DesktopTrackpadScrollPhaseBridge | null;
  browserView: BrowserViewBridge;
  sandboxArtifacts: SandboxArtifactBridge;
  hostManagement: DesktopHostManagementBridge;
  hostTray: DesktopHostTrayBridge;
  hostControllerStatus: DesktopHostControllerStatusBridge;
  hostLifecycle: DesktopHostLifecycleBridge;
  /**
   * Whether main runs the local-host lanes in this launch, pinned at boot
   * from the lifecycle policy. `"none"` means the machine runs no host of its
   * own and every local-host surface is off until the next launch.
   */
  readonly localHostCapability: LocalHostCapability;
  /**
   * The preload-built client of the main-process selection authority. It
   * already carries this load's engine-issued `attachSeq` and its own
   * buffering, so the renderer only has to attach and subscribe.
   */
  selectionAuthority: SelectionAuthorityClient;
  refreshSelectionFleet: () => Promise<FleetRefreshOutcome>;
}

export interface DesktopFileDropsBridge {
  getPathForFile(file: File): string;
  writeTemporaryFile(input: {
    readonly name: string;
    readonly type: string;
    readonly bytes: ArrayBuffer;
  }): Promise<string>;
  copyTemporaryFiles(paths: readonly string[]): Promise<readonly string[]>;
  readNativeClipboardFilePaths(): Promise<readonly string[]>;
  saveFile(input: FileSaveRequest): Promise<FileSaveResult | null>;
  openSavedFile(path: string): Promise<void>;
  downloadUrl(input: FileDownloadUrlInput): Promise<FileSaveResult | null>;
}

/**
 * Preload-exposed host-management surface. Mirrors `IHostManagement`
 * exactly so `DesktopRunnerHost` can hand it through without re-wrapping
 * every method. The desktop preload composes this via
 * `buildHostManagementBridge()`.
 */
export interface DesktopHostManagementBridge extends Pick<
  IHostManagement,
  "getHostStartStatus" | "startStoppedHost" | "openHostLoginItems"
> {
  getHostControllerStatus(): Promise<HostControllerStatus>;
  reopenForHostUpdate(): Promise<void>;
  convergeReady(force: boolean): Promise<MutationOutcome<ConvergeReadyOk>>;
  applyStaged(
    trigger: ApplyStagedTrigger,
    force: boolean,
  ): Promise<MutationOutcome<ApplyStagedOk>>;
  activateInstalled(
    force: boolean,
    retryWhenIdle: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  deferIdleActivation?(target: HostActivationDeferTarget): Promise<boolean>;
  activateIdleHandoff?(
    target: Extract<HostActivationDeferTarget, { readonly kind: "host" }>,
    force: boolean,
    retryWhenIdle: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  installVersion(
    pin: string,
    force: boolean,
  ): Promise<MutationOutcome<InstallVersionOk>>;
  uninstallHost(input: { readonly all: boolean }): Promise<HostUninstallResult>;
  checkTraycerRemoval(): Promise<TraycerRemovalCheck>;
  uninstallTraycer(): Promise<TraycerUninstallResult>;
  getRemovalState(): Promise<HostRemovalState>;
  clearRemoval(): Promise<void>;
  restartHost(): Promise<HostRestartRequestResult>;
  getHostLogs(input: {
    readonly tailLines: number;
    readonly expectedHostId: string;
  }): Promise<HostLogsTailResult>;
  runDoctor(input: {
    readonly expectedHostId: string;
  }): Promise<HostDoctorReport>;
  availableVersions(
    input: HostAvailableVersionsInput,
  ): Promise<HostAvailableSnapshot>;
  installedRecord(): Promise<HostInstalledRecord | null>;
  registerService(): Promise<MutationOutcome<ServiceRegistrationOk>>;
  deregisterService(): Promise<void>;
  registryCheck(input: {
    readonly force: boolean;
  }): Promise<HostRegistryUpdateState>;
  freePortAndRestart(
    input: FreePortAndRestartInput & { readonly expectedHostId: string },
  ): Promise<FreePortAndRestartResult>;
  freePortAndRestartIfIdle(
    input: FreePortAndRestartInput & { readonly expectedHostId: string },
  ): Promise<DoctorRepairDispatch>;
  cliManifest(): Promise<CliInstallManifestSnapshot | null>;
  restartHostIfIdle(input: {
    readonly expectedHostId: string;
  }): Promise<HostRestartRequestResult>;
  restartHostServiceIfHostIdle(input: {
    readonly expectedHostId: string;
  }): Promise<HostServiceRestartResult>;
  runDoctorRepairQueued(input: {
    readonly repair: QueuedDoctorRepair;
    readonly expectedHostId: string;
  }): Promise<QueuedDoctorRepairResult>;
  runDoctorRepairIfIdle(input: {
    readonly repair: DoctorRepairIntent;
    readonly expectedHostId: string;
  }): Promise<DoctorRepairDispatch>;
  getHostName(): Promise<HostNameSettings>;
  setHostName(input: {
    readonly customName: string | null;
  }): Promise<HostNameSettings>;
}

export interface DesktopHostTrayBridge {
  onCommand(handler: (command: HostTrayCommand) => void): {
    dispose: () => void;
  };
}

/**
 * Preload-exposed lifecycle policy plus the quit round-trip with the host
 * quit modal (see `electron-preload/host-lifecycle-bridge.ts`).
 */
export interface DesktopHostLifecycleBridge {
  get(): Promise<HostLifecycleView>;
  set(request: HostLifecycleSetRequest): Promise<HostLifecycleSetResult>;
  onChange(handler: (view: HostLifecycleView) => void): {
    dispose: () => void;
  };
  onQuitRequest(handler: (request: HostQuitDecisionRequest) => void): {
    dispose: () => void;
  };
  respondToQuitRequest(response: HostQuitDecisionResponse): Promise<void>;
  onQuitState(handler: (event: HostQuitStateEvent) => void): {
    dispose: () => void;
  };
}

export interface DesktopHostControllerStatusBridge {
  onChange(handler: (status: HostControllerStatus) => void): {
    dispose: () => void;
  };
}

export interface DesktopMigrationBridge {
  announceRunning(snapshot: MigrationRunningSnapshot): Promise<void>;
  getSnapshot(): Promise<MigrationRunningSnapshot>;
  onChange(handler: (snapshot: MigrationRunningSnapshot) => void): {
    dispose: () => void;
  };
}

export interface DesktopPlatformBridge {
  crashTelemetry: IRendererCrashTelemetryHost;
  clipboard?: {
    writeImage(input: {
      readonly type: string;
      readonly bytes: ArrayBuffer;
    }): Promise<void>;
  };
  recentDocuments: {
    add(path: string): Promise<void>;
  };
  window: {
    captureRegion(rect: WindowCaptureRect): Promise<ArrayBuffer | null>;
    flashFrame(shouldFlash: boolean): Promise<void>;
    setProgressBar(value: number): Promise<void>;
    setRepresentedFilename(path: string): Promise<void>;
    setDocumentEdited(edited: boolean): Promise<void>;
    setContentProtection(enabled: boolean): Promise<void>;
    setVibrancy(vibrancy: Vibrancy | null): Promise<void>;
    setBackgroundMaterial(material: BackgroundMaterial): Promise<void>;
    setVisibleOnAllWorkspaces(visible: boolean): Promise<void>;
  };
  app: {
    setAppBadgeCount(count: number): Promise<void>;
  };
  diagnostics: {
    getMetrics(): Promise<ProcessMetricsSnapshot>;
    getAppMetrics(): Promise<AppMetricsSnapshot>;
    takeHeapSnapshot(): Promise<string | null>;
    measureJsHeaps(): Promise<RendererJsHeapBreakdown | null>;
    traceStart(): Promise<boolean>;
    traceStop(): Promise<string | null>;
  };
  systemPreferences: {
    getAccentColor(): Promise<string | null>;
    getAppearance(): Promise<"dark" | "light" | null>;
    getAccessibilityTheme(): Promise<AccessibilityThemeSnapshot>;
    onAccessibilityThemeChange(
      handler: (snapshot: AccessibilityThemeSnapshot) => void,
    ): { dispose: () => void };
  };
  touchId: {
    isAvailable(): Promise<boolean>;
    prompt(reason: string): Promise<boolean>;
  };
  proxyAuth: {
    list(): Promise<
      ReadonlyArray<{ readonly key: string; readonly username: string }>
    >;
    save(
      host: string,
      realm: string,
      username: string,
      password: string,
    ): Promise<boolean>;
    clear(host: string, realm: string): Promise<void>;
  };
  proxy: {
    setConfig(config: unknown): Promise<void>;
    resolve(url: string): Promise<string>;
  };
  certTrust: {
    list(): Promise<ReadonlyArray<TrustedCertificateEntry>>;
    trust(hostname: string, certificate: unknown): Promise<unknown>;
    untrust(
      scope: CertificateTrustScope,
      fingerprint: string,
      hostname: string,
    ): Promise<void>;
    listPending(): Promise<ReadonlyArray<PendingCertificateError>>;
    dismissPending(id: string): Promise<void>;
    showSystemDialog(certificate: unknown, message: string): Promise<boolean>;
    onPending(handler: (entry: PendingCertificateError) => void): {
      dispose: () => void;
    };
  };
  hostKeyPin: {
    onMismatch(handler: (entry: HostKeyPinMismatch) => void): {
      dispose: () => void;
    };
    onPqSignal(handler: (entry: HostPqKeySignal) => void): {
      dispose: () => void;
    };
    verify(hostId: string, code: string): Promise<boolean>;
    snapshotPqSignals(): Promise<readonly HostPqKeySignal[]>;
  };
  display: {
    list(): Promise<DisplayTopology>;
    onTopologyChange(
      handler: (event: {
        readonly reason:
          | "display-added"
          | "display-removed"
          | "display-metrics-changed";
        readonly topology: DisplayTopology;
      }) => void,
    ): { dispose: () => void };
  };
  gpu: {
    getAccelerationEnabled(): Promise<boolean>;
    setAccelerationEnabled(enabled: boolean): Promise<boolean>;
  };
  fonts: {
    list(): Promise<readonly InstalledFont[]>;
  };
  windowEx: {
    setOverlayIcon(image: string | null, description: string): Promise<void>;
    setTitleBarOverlay(
      color: string,
      symbolColor: string,
      themeSource: "system" | "light" | "dark",
    ): Promise<void>;
  };
}

export interface DesktopPowerBridge {
  setSleepBlocked(blocked: boolean): Promise<void>;
}

export interface DesktopTrackpadScrollPhaseBridge {
  onEvent(handler: (event: TrackpadScrollEvent) => void): {
    dispose: () => void;
  };
}

export interface DesktopZoomBridge {
  readonly ladder: readonly ZoomPercent[];
  get(): Promise<ZoomPercent>;
  set(percent: number): Promise<ZoomPercent>;
  stepIn(): Promise<ZoomPercent>;
  stepOut(): Promise<ZoomPercent>;
  reset(): Promise<ZoomPercent>;
  onChange(handler: (percent: ZoomPercent) => void): {
    dispose: () => void;
  };
}

export interface DesktopTraycerCliBridge {
  hostStatus(): Promise<TraycerHostStatusSnapshot>;
  shellConfigGet(): Promise<TraycerShellConfig>;
  shellConfigSet(input: TraycerShellConfigSetInput): Promise<void>;
  shellConfigReset(): Promise<void>;
  shellConfigAdd(input: { readonly path: string }): Promise<void>;
  shellConfigRemove(input: { readonly path: string }): Promise<void>;
  shellRevertArgs(input: { readonly path: string }): Promise<void>;
  shellProbe(input: {
    readonly path: string;
  }): Promise<TraycerShellProbeResult>;
  pickShellProgramFile(): Promise<string | null>;
  shellListDetected(): Promise<readonly TraycerDetectedShell[]>;
  envOverrideList(): Promise<readonly TraycerEnvOverride[]>;
  envOverrideSet(input: {
    readonly key: string;
    readonly value: string | null;
  }): Promise<void>;
  envOverrideDelete(input: { readonly key: string }): Promise<void>;
}

export interface DesktopServiceBridge {
  install(): Promise<void>;
  uninstall(purge: boolean): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  upgrade(): Promise<void>;
  enableLinger(): Promise<void>;
  getLogTail(maxLines: number): Promise<string | null>;
}

export interface DesktopMenuBridge {
  setWindowReloadDirty?(dirty: boolean): void;
  setWindowReloadDialogAvailable?(available: boolean): void;
  getSnapshot(): Promise<DesktopMenuSnapshot>;
  onChange(handler: () => void): {
    dispose: () => void;
  };
  executeItem(
    revision: number,
    itemId: string,
    modality: "mouse" | "keyboard",
  ): Promise<void>;
  reportMenuSession(
    phase: "open" | "close",
    modality: "mouse" | "keyboard",
  ): void;

  readonly platform: DesktopRuntimePlatform;
  onCommand(handler: (payload: MenuCommandPayload) => void): {
    dispose: () => void;
  };
  openTopLevel(
    menuId: DesktopTopLevelMenuId,
    anchorX: number,
    anchorY: number,
  ): Promise<void>;
}

export interface DesktopAppUpdatesBridge {
  getSnapshot(): Promise<DesktopAppUpdateSnapshot>;
  checkForUpdates(
    intent: DesktopAppUpdateCheckIntent,
  ): Promise<DesktopAppUpdateSnapshot>;
  setAllowPrerelease(
    allowPrerelease: boolean,
  ): Promise<DesktopAppUpdateChannelChange>;
  downloadUpdate(): Promise<DesktopAppUpdateSnapshot>;
  installUpdate(): Promise<DesktopAppUpdateSnapshot>;
  resolveCompatRecovery(request: {
    readonly minimumEpoch: number;
    readonly hostAllowsRcRecovery: boolean;
  }): Promise<DesktopCompatRecoveryPlan>;
  onChange(handler: (snapshot: DesktopAppUpdateSnapshot) => void): {
    dispose: () => void;
  };
}

export interface DesktopGlobalShortcutsBridge {
  getSnapshot(): Promise<GlobalShortcutsSnapshot>;
  set(
    id: GlobalShortcutId,
    intent: GlobalShortcutIntent,
  ): Promise<GlobalShortcutStatus>;
  onChange(handler: (snapshot: GlobalShortcutsSnapshot) => void): {
    dispose: () => void;
  };
}

export interface DesktopSupportBridge {
  getSnapshot(): Promise<SupportSnapshot>;
  revealLog(target: SupportLogTarget): Promise<SupportRevealLogResult>;
  tailLog(input: {
    readonly target: SupportLogTarget;
    readonly tailLines: number;
  }): Promise<SupportLogTailResult>;
}

export interface DesktopWindowsBridge {
  readonly windowId: string;
  list(): Promise<readonly WindowSummary[]>;
  onChange(handler: (windows: readonly WindowSummary[]) => void): {
    dispose: () => void;
  };
  requestNew(initialRoute: string | null): Promise<void>;
  requestFocus(windowId: string): Promise<void>;
  requestClose(windowId: string): Promise<void>;
  requestOpenEpicInNewWindow(
    epicId: string,
    title: string,
    tabId: string,
  ): Promise<OpenEpicInNewWindowResult>;
  requestOpenDraftInNewWindow(
    draftId: string,
    admissionId: number | undefined,
    marked: MarkedDraftMoveRequest | undefined,
  ): Promise<OpenDraftInNewWindowResult>;
  finishMarkedDraftMove?(
    attemptId: string,
    completion: MarkedDraftMoveCompletion | null,
  ): Promise<boolean>;
  ownership: {
    snapshot(
      admission: number | undefined,
    ): Promise<readonly OwnershipEntry[] | null>;
    claim(tabId: string, epicId: string): Promise<OwnershipClaimResult>;
    release(tabId: string): Promise<void>;
    onChange(handler: (entries: readonly OwnershipEntry[]) => void): {
      dispose: () => void;
    };
  };
  perWindowState: {
    get(): Promise<PerWindowSnapshot>;
    capabilities?(): Promise<PerWindowStateCapabilities>;
    update(
      patch: PerWindowStatePatch,
    ): Promise<PerWindowStateUpdateAcknowledgement | void>;
    clear(): Promise<void>;
    onChange(handler: (snapshot: PerWindowSnapshot) => void): {
      dispose: () => void;
    };
  };
  authSession: {
    get(): Promise<DesktopAuthSessionSnapshot>;
    set(
      snapshot: DesktopAuthSessionSnapshot,
    ): Promise<DesktopAuthSessionSetResult>;
    /** See `AuthSessionBridgeSurface.revoke` in the preload. */
    revoke(rejectedToken: string): Promise<void>;
    onVerificationRevoked?(
      handler: (token: string, revocation: "user-epoch" | null) => void,
    ): { dispose(): void };
    onChange(handler: (snapshot: DesktopAuthSessionSnapshot) => void): {
      dispose: () => void;
    };
  };
}

export interface DesktopRunnerHostOptions {
  readonly bridge: DesktopPreloadBridge;
  readonly signInUrl: string;
}

/**
 * Concrete `IRunnerHost` for the Electron desktop shell.
 *
 * Constructed synchronously in the renderer entry as a closure over
 * `window.runnerHost` (installed by `src/preload/index.ts`). All async
 * methods forward straight through to the bridge; subscriptions are
 * normalised to shared `Disposable`s so `gui-app` consumes a platform-neutral
 * contract.
 *
 * `signInUrl` is pre-composed by the caller with
 * `redirect_uri=traycer://auth/callback` so `gui-app` treats it as an opaque,
 * browser-safe URL. `authnBaseUrl` is resolved in preload from the Electron
 * process environment, so it is already a plain string when we read it here.
 */
export class DesktopRunnerHost implements IRunnerHost {
  readonly sandboxListTransport?: SandboxListTransport;
  readonly remoteMcpLogin?: (
    request: RemoteMcpLoginRequest,
  ) => Promise<RemoteMcpLoginResult>;
  readonly signInUrl: string;
  readonly authnBaseUrl: string;
  readonly webAppBaseUrl: string | null;
  readonly environmentTransport = fetchEnvironmentTransport;
  readonly relayBaseUrl: string;
  readonly poolBaseUrl: string;
  // False for a launch booted in the `none` lifecycle mode: main runs no
  // local-host lanes, so nothing may wait on, provision or manage one.
  readonly hasLocalHost: boolean;
  // The renderer's own clipboard takes images, and where a MIME type defeats
  // it the main-process nativeImage bridge picks the write up.
  readonly canCopyImages: boolean = true;
  // The main process grants the app's own frame `clipboard-read`
  // (`ALLOWED_PERMISSIONS` in `electron-main/app/security.ts`).
  readonly readsClipboardQuietly: boolean = true;

  readonly secureStorage: ISecureStorage;
  readonly tokenStore: ITokenStore;
  readonly hostTokens: HostTokenSource;
  readonly notifications: INotificationHost;
  readonly deliveredNotifications: null = null;
  readonly tray: ITrayState;
  readonly workspaceFolders: IWorkspaceFoldersHost;
  readonly fileDrops: IFileDropHost;
  readonly fileSave: IFileSaveHost;
  readonly windows: DesktopWindowsBridge;
  readonly menu: DesktopMenuBridge;
  readonly appUpdates: DesktopAppUpdatesBridge;
  readonly globalShortcuts: DesktopGlobalShortcutsBridge;
  readonly support: DesktopSupportBridge;
  readonly service: IServiceHost | null;
  readonly traycerCli: ITraycerCli | null;
  readonly migration: IMigrationHost;
  readonly platform: DesktopPlatformBridge;
  readonly crashTelemetry: IRendererCrashTelemetryHost;
  readonly power: DesktopPowerBridge;
  readonly zoom: IZoomHost;
  readonly trackpadScrollPhase: DesktopTrackpadScrollPhaseBridge | null;
  readonly browserView: BrowserViewBridge;
  readonly sandboxArtifacts: SandboxArtifactBridge;
  readonly hostPageView = null;
  readonly hostManagement: IHostManagement | null;
  readonly hostTray: IHostTray | null;
  // Present in every launch mode: in `none` it is the only way back.
  readonly hostLifecycle: IHostLifecycleHost;
  // Dictation on the desktop is the local host's.
  readonly deviceDictation: null = null;
  // No OS push on the desktop: notifications here are native `show` calls, not
  // an APNs/FCM permission the user can revoke from a settings app.
  readonly pushPermission: null = null;
  // The Dock, taskbar and launcher show the header bell's number.
  readonly appIconBadge: IAppIconBadgeHost;
  // No OS back request on the desktop: back is the header arrows, the mouse
  // buttons and the keybinding, all of which the GUI owns itself.
  readonly systemBack: null = null;
  // No status bar to tap on the desktop.
  readonly statusBarTap: null = null;
  readonly haptics: null = null;
  readonly hostControllerStatus: DesktopHostControllerStatusBridge;
  readonly selectionAuthority: SelectionAuthorityClient;
  private readonly refreshSelectionFleet: () => Promise<FleetRefreshOutcome>;
  readonly deviceFlow: IDeviceFlowHost;

  private readonly bridge: DesktopPreloadBridge;
  private cachedLocalHost: LocalHostSnapshot | null = null;
  private readonly localHostHandlers = new Set<
    (snapshot: LocalHostSnapshot | null) => void
  >();
  private readonly systemResumedHandlers = new Set<
    (event: SystemResumeEvent) => void
  >();
  private readonly bridgeSubscriptions: Disposable[] = [];
  private readonly adoptedListings = new WeakMap<
    HostListResponse,
    { readonly fence: number; readonly revision: number }
  >();
  private adoptedListingFenceSeq = 0;
  private readonly registryHandlers = new Set<
    (push: RegisteredHostsChange) => void
  >();
  private latestFleetRevision = 0;
  readonly nativeHostListings: DesktopListings;

  constructor(options: DesktopRunnerHostOptions) {
    this.bridge = options.bridge;
    if (this.bridge.sandboxListTransport)
      this.sandboxListTransport = this.bridge.sandboxListTransport;
    if (options.bridge.remoteMcpLogin)
      this.remoteMcpLogin = options.bridge.remoteMcpLogin;
    this.signInUrl = options.signInUrl;
    this.authnBaseUrl = options.bridge.authnBaseUrl;
    this.nativeHostListings = new DesktopListings(this.authnBaseUrl);
    this.relayBaseUrl = options.bridge.relayBaseUrl;
    this.poolBaseUrl = options.bridge.poolBaseUrl ?? "";
    const webAppBaseUrl = options.bridge.webAppBaseUrl ?? "";
    this.webAppBaseUrl = webAppBaseUrl === "" ? null : webAppBaseUrl;
    this.hasLocalHost = options.bridge.localHostCapability !== "none";
    this.windows = options.bridge.windows;
    this.menu = options.bridge.menu;
    this.appUpdates = options.bridge.appUpdates;
    this.globalShortcuts = options.bridge.globalShortcuts;
    this.support = options.bridge.support;
    this.platform = options.bridge.platform;
    this.bridgeSubscriptions.push(
      this.platform.hostKeyPin.onPqSignal((signal) => {
        this.adoptedListingFenceSeq += 1;
        applyMainSignal(signal);
      }),
      toDisposable(
        this.windows.authSession.onChange((session) => {
          this.nativeHostListings.change(session);
          this.adoptedListingFenceSeq += 1;
        }),
      ),
      toDisposable(
        this.bridge.onRegisteredHostsChange((push) => {
          const response = this.publishFleet(push);
          if ("coverageLost" in push || (push.directory && !response)) return;
          for (const handler of this.registryHandlers)
            handler({
              identityKey: push.identityKey,
              response: response ?? push.response,
            });
        }),
      ),
    );
    const revocation = this.windows.authSession.onVerificationRevoked?.(
      (token) => {
        if (this.nativeHostListings.revoke(token))
          this.adoptedListingFenceSeq++;
      },
    );
    if (revocation) this.bridgeSubscriptions.push(toDisposable(revocation));
    const badgeApp = options.bridge.platform.app;
    this.appIconBadge = {
      countSource: "bell",
      setCount: (count) => badgeApp.setAppBadgeCount(count),
    };
    this.crashTelemetry = options.bridge.platform.crashTelemetry;
    this.power = options.bridge.power;
    this.browserView = options.bridge.browserView;
    this.sandboxArtifacts = options.bridge.sandboxArtifacts;
    // Passed straight through: the client instance, its issued attach
    // generation and its buffering all belong to the preload load, so
    // re-wrapping it here could only add a second identity for the same
    // generation.
    this.selectionAuthority = options.bridge.selectionAuthority;
    this.refreshSelectionFleet = options.bridge.refreshSelectionFleet;
    this.zoom = {
      ladder: options.bridge.zoom.ladder,
      get: () => options.bridge.zoom.get(),
      set: (percent) => options.bridge.zoom.set(percent),
      stepIn: () => options.bridge.zoom.stepIn(),
      stepOut: () => options.bridge.zoom.stepOut(),
      reset: () => options.bridge.zoom.reset(),
      onChange: (handler) =>
        toDisposable(options.bridge.zoom.onChange(handler)),
    };
    const trackpadScrollPhase = options.bridge.trackpadScrollPhase;
    this.trackpadScrollPhase =
      trackpadScrollPhase === null
        ? null
        : {
            onEvent: (handler) =>
              toDisposable(trackpadScrollPhase.onEvent(handler)),
          };

    this.bridgeSubscriptions.push(
      this.bridge.onLocalHostChange((snapshot) => {
        this.cachedLocalHost = snapshot;
        for (const handler of this.localHostHandlers) {
          handler(snapshot);
        }
      }),
      this.bridge.onSystemResumed((wake) => {
        for (const handler of this.systemResumedHandlers) {
          // `powerMonitor` reports no sleep duration, so this shell cannot
          // measure how long the runtime was actually suspended.
          handler({ backgroundedForMs: null, screenLocked: wake.screenLocked });
        }
      }),
    );

    // `secureStorage` stays renderer-local encrypted localStorage (no
    // OS-keychain prompt on first launch, and it has non-token consumers). See
    // `secure-local-storage.ts` for the full rationale.
    this.secureStorage = {
      get: (key) => Promise.resolve(readEncryptedItem(key)),
      set: (key, value) => {
        writeEncryptedItem(key, value);
        return Promise.resolve();
      },
      delete: (key) => {
        removeEncryptedItem(key);
        return Promise.resolve();
      },
    };

    // IPC reaches main's FileTokenStore, which owns the lock and WAL for
    // the credentials file shared with the CLI and read by the host.
    this.tokenStore = options.bridge.tokenStore;
    this.hostTokens = createDesktopHostTokenSource(options.bridge.hostTokens);

    this.notifications = {
      systemSettings: this.bridge.notifications.systemSettings,
      browserPermission: null,
      show: (
        title,
        body,
        payload,
        replaceKey,
        deliveryKey,
        feedSource,
        foregroundAppLocal,
        feedOccurrences,
        senderMark,
      ) =>
        this.bridge.notifications.show(
          title,
          body,
          payload,
          replaceKey,
          deliveryKey,
          feedSource,
          foregroundAppLocal,
          feedOccurrences,
          senderMark,
        ),
      onClick: (handler) =>
        toDisposable(this.bridge.notifications.onClick(handler)),
      onForegroundDisplay: (handler) =>
        toDisposable(this.bridge.notifications.onForegroundDisplay(handler)),
    };

    this.tray = {
      showsEpics: true,
      setEpics: (epics) => this.bridge.trayState.setEpics(epics),
      setIndicator: (state) => this.bridge.trayState.setIndicator(state),
      onEpicSelected: (handler) =>
        toDisposable(this.bridge.trayState.onEpicSelected(handler)),
    };

    this.workspaceFolders = {
      // A native dialog names paths on THIS machine, which only a local host
      // can open; a `none` launch has none.
      canPickNatively: this.hasLocalHost,
      pickFolders: () => this.bridge.workspaceFolders.pickFolders(),
    };
    this.fileDrops = buildDesktopFileDrops(this.bridge.fileDrops);
    this.fileSave = buildDesktopFileSave(this.bridge.fileDrops);
    // The four local-host surfaces below are `null` in a `none` launch: there
    // is no host here to run as a service, provision, manage or drive from the
    // tray, and a surface that branches once on `null` hides itself.
    this.service = !this.hasLocalHost
      ? null
      : {
          install: () => this.bridge.service.install(),
          uninstall: (purge) => this.bridge.service.uninstall(purge),
          start: () => this.bridge.service.start(),
          stop: () => this.bridge.service.stop(),
          restart: () => this.bridge.service.restart(),
          upgrade: () => this.bridge.service.upgrade(),
          enableLinger: () => this.bridge.service.enableLinger(),
          getLogTail: (maxLines) => this.bridge.service.getLogTail(maxLines),
        };
    this.traycerCli = !this.hasLocalHost
      ? null
      : buildDesktopTraycerCli(this.bridge.traycerCli);
    this.migration = {
      announceRunning: (snapshot) =>
        this.bridge.migration.announceRunning(snapshot),
      getSnapshot: () => this.bridge.migration.getSnapshot(),
      onChange: (handler) =>
        toDisposable(this.bridge.migration.onChange(handler)),
    };
    this.hostManagement = !this.hasLocalHost
      ? null
      : buildDesktopHostManagement(this.bridge.hostManagement);
    this.hostControllerStatus = {
      onChange: (handler) => this.bridge.hostControllerStatus.onChange(handler),
    };
    const hostTrayBridge = this.bridge.hostTray;
    this.hostTray = !this.hasLocalHost
      ? null
      : {
          onCommand: (handler) =>
            toDisposable(hostTrayBridge.onCommand(handler)),
        };
    this.hostLifecycle = buildDesktopHostLifecycle(this.bridge.hostLifecycle);
    // The preload bridge already returns a `DeviceFlowSession`-shaped handle
    // (authorize result + per-attempt `onResult` + `cancel`), so this forwards
    // straight through - the CORS-safe authorize + poll loop lives in main.
    this.deviceFlow = {
      start: () => this.bridge.deviceFlow.start(),
    };
  }

  requestMicrophoneAccess(): Promise<"granted" | "denied"> {
    return this.bridge.requestMicrophoneAccess();
  }

  refreshHostFleet(): Promise<FleetRefreshOutcome> {
    return this.refreshSelectionFleet();
  }

  /**
   * True only for a response object returned by `listRegisteredHosts` that
   * main's selection fleet already adopted (e.g. a verification-triggered read
   * joined across IPC), and only while neither the auth session, host-key pin
   * state, nor the fleet's published registry revision has moved past it.
   * Every other listing and every clone returns `false`.
   */
  fleetHoldsListing(listing: HostListResponse): boolean {
    const adopted = this.adoptedListings.get(listing);
    return (
      adopted !== undefined &&
      adopted.fence === this.adoptedListingFenceSeq &&
      adopted.revision >= this.latestFleetRevision
    );
  }

  /**
   * Desktop OWNS the registry cadence, so this is never null here: main runs
   * one `GET /api/v3/hosts` for the whole app and fans the rows out (P4.1/F22).
   */
  onRegisteredHostsChange(
    handler: (push: RegisteredHostsChange) => void,
  ): Disposable | null {
    this.registryHandlers.add(handler);
    return {
      dispose: () => {
        this.registryHandlers.delete(handler);
      },
    };
  }

  openMicrophoneSettings(): Promise<void> {
    return this.bridge.openMicrophoneSettings();
  }

  openFullDiskAccessSettings(): Promise<void> {
    return this.bridge.openFullDiskAccessSettings();
  }

  openExternalLink(url: string): Promise<void> {
    return this.bridge.openExternalLink(url);
  }

  getRegisteredUrlSchemes(
    schemes: readonly string[],
  ): Promise<readonly string[]> {
    return this.bridge.getRegisteredUrlSchemes(schemes);
  }

  async validateAuthTokenIdentity(
    token: string,
    signal: AbortSignal | null,
  ): Promise<AuthIdentityValidationResult> {
    const requestId = crypto.randomUUID();
    const result = this.bridge.validateAuthTokenIdentity(token, requestId);
    const cancel = (): void => {
      void this.bridge.cancelAuthTokenValidation(requestId);
    };
    if (signal?.aborted === true) cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await result;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  verifyHostKey(hostId: string, code: string): Promise<boolean> {
    return this.platform.hostKeyPin.verify(hostId, code);
  }

  private publishFleet(push: RegisteredHostsPush) {
    if (push.fleetRevision !== undefined) {
      if (push.fleetRevision <= this.latestFleetRevision) return;
      this.latestFleetRevision = push.fleetRevision;
    }
    return this.nativeHostListings.publish(push);
  }

  async listRegisteredHosts(
    bearerToken: string,
    read: DirectoryRead | void,
  ): Promise<HostListFetchResult> {
    const signal = this.nativeHostListings.begin(bearerToken);
    const fence = this.adoptedListingFenceSeq;
    const result = await this.bridge.listRegisteredHosts(
      bearerToken,
      typeof read === "object" ? "arrival" : read,
    );
    if (typeof read === "object" && "joined" in result && result.joined)
      read.joined();
    if (result.kind !== "ok") return result;
    if (result.directory) {
      if (signal.aborted) return { kind: "network-error" };
      this.nativeHostListings.attach(result.response, result.directory, signal);
      // A new document may have missed the push it is now acknowledging.
      if (result.identityKey && result.adoptedInFleetRevision !== undefined) {
        this.publishFleet({
          identityKey: result.identityKey,
          response: result.response,
          directory: result.directory,
          fleetRevision: result.adoptedInFleetRevision,
        });
        if (signal.aborted) return { kind: "network-error" };
      }
    }
    if (typeof result.adoptedInFleetRevision === "number") {
      this.adoptedListings.set(result.response, {
        fence,
        revision: result.adoptedInFleetRevision,
      });
    }
    return { kind: "ok", response: result.response };
  }

  listUserSessions(
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<ListUserSessionsFetchResult> {
    return settleOnAbort(
      () => this.bridge.listUserSessions(bearerToken),
      signal,
    );
  }

  revokeUserSession(
    bearerToken: string,
    familyId: string,
    useStepUpCredential: boolean,
  ): Promise<RevokeUserSessionFetchResult> {
    return this.bridge.revokeUserSession(
      bearerToken,
      familyId,
      useStepUpCredential,
    );
  }

  revokeAllSessions(
    bearerToken: string,
  ): Promise<RevokeAllSessionsFetchResult> {
    return this.bridge.revokeAllSessions(bearerToken);
  }

  claimWhatsNew(
    bearerToken: string,
    release: WhatsNewRelease,
  ): Promise<WhatsNewClaimFetchResult> {
    return this.bridge.claimWhatsNew(bearerToken, release);
  }

  // No camera on the desktop shell; sign-in by link code is a phone surface.
  readonly linkCodeScanner = null;
  readonly deviceDescriber = null;
  readonly linkLoginDeepLinks = null;
  readonly webhookLinks: IWebhookLinkSource = {
    onOpened: (handler) =>
      this.bridge.onWebhookLink?.(handler) ?? { dispose: () => undefined },
  };

  mintLinkLoginCode(
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<MintLinkLoginCodeFetchResult> {
    // Runs in the renderer rather than behind the preload bridge, and that is
    // fine in a PACKAGED build too: authn allows the renderer's own origin
    // unconditionally, not just in dev. `registerPlugins` unions the env
    // allowlist with `corsOrigins(...)`, which always contains
    // `DESKTOP_RENDERER_ORIGIN` = `app://renderer` — the privileged scheme
    // Electron serves the packaged GUI from. The dev Vite origin arrives
    // through the same union's `desktopDevOrigin`.
    //
    // The bridge is what `listUserSessions` needs for a different reason: it
    // handles retained step-up credentials, which must not cross into the
    // renderer. Nothing here touches those, so there is no second reason to
    // pay for a main-process hop.
    return mintLinkLoginCodeViaHttp(this.authnBaseUrl, bearerToken, signal);
  }
  linkLoginStatus(
    bearerToken: string,
    code: string,
    signal: AbortSignal,
  ): Promise<LinkLoginStatusFetchResult> {
    return linkLoginStatusViaHttp(this.authnBaseUrl, bearerToken, code, signal);
  }

  respondLinkLogin(
    bearerToken: string,
    code: string,
    approve: boolean,
  ): Promise<RespondLinkLoginFetchResult> {
    return respondLinkLoginViaHttp(
      this.authnBaseUrl,
      bearerToken,
      code,
      approve,
    );
  }

  mintHostCredential(
    bearerToken: string,
    request: MintHostCredentialRequest,
  ): Promise<MintHostCredentialFetchResult> {
    return this.bridge.mintHostCredential(bearerToken, request);
  }

  requestStepUpChallenge(
    bearerToken: string,
  ): Promise<StepUpChallengeFetchResult> {
    return this.bridge.requestStepUpChallenge(bearerToken);
  }

  verifyStepUpChallenge(
    bearerToken: string,
    code: string,
  ): Promise<RetainedStepUpVerifyFetchResult> {
    return this.bridge.verifyStepUpChallenge(bearerToken, code);
  }

  updateHostVersionPolicy(
    bearerToken: string,
    hostId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<UpdateHostVersionPolicyFetchResult> {
    return this.bridge.updateHostVersionPolicy(bearerToken, hostId, input);
  }

  readHostOwnership(
    bearer: string,
    hostId: string,
  ): Promise<HostOwnershipResult> {
    return this.bridge.readHostOwnership(bearer, hostId);
  }

  listTeamComputers(
    bearer: string,
    environmentId: string,
  ): Promise<TeamComputersResult> {
    return this.bridge.listTeamComputers(bearer, environmentId);
  }
  mintTeamComputerInstallToken(
    bearerToken: string,
    environmentId: string,
  ): Promise<TeamComputerInstallTokenResult> {
    return this.bridge.mintTeamComputerInstallToken(bearerToken, environmentId);
  }

  releaseTeamComputer(
    bearer: string,
    hostId: string,
    environmentId: string,
  ): Promise<TeamComputerReleaseResult> {
    return this.bridge.releaseTeamComputer(bearer, hostId, environmentId);
  }

  deregisterHostFromAccount(
    bearerToken: string,
    hostId: string,
  ): Promise<DeregisterHostFetchResult> {
    return this.bridge.deregisterHostFromAccount(bearerToken, hostId);
  }

  listSandboxSetupBuilds: SandboxSetupBuildCalls["listSandboxSetupBuilds"] = (
    bearer,
    environmentId,
  ) => this.bridge.listSandboxSetupBuilds(bearer, environmentId);

  readSandboxSetupBuildLog: SandboxSetupBuildCalls["readSandboxSetupBuildLog"] =
    (bearer, environmentId, buildId, before) =>
      this.bridge.readSandboxSetupBuildLog(
        bearer,
        environmentId,
        buildId,
        before,
      );

  rebuildSandboxSetup: SandboxSetupBuildCalls["rebuildSandboxSetup"] = (
    bearer,
    environmentId,
    approval,
  ) => this.bridge.rebuildSandboxSetup(bearer, environmentId, approval);

  cancelSandboxSetupBuild: SandboxSetupBuildCalls["cancelSandboxSetupBuild"] = (
    bearer,
    environmentId,
    approval,
  ) => this.bridge.cancelSandboxSetupBuild(bearer, environmentId, approval);

  useSandboxSetupBuild: SandboxSetupBuildCalls["useSandboxSetupBuild"] = (
    bearer,
    environmentId,
    buildId,
    turnOnCount,
  ) =>
    this.bridge.useSandboxSetupBuild(
      bearer,
      environmentId,
      buildId,
      turnOnCount,
    );

  listSandboxes(
    bearerToken: string,
    read: ListRead | void,
  ): Promise<SandboxListFetchResult> {
    return this.bridge.listSandboxes(bearerToken, read);
  }

  listEnvironments(bearerToken: string): Promise<EnvironmentDirectoryResult> {
    return this.bridge.listEnvironments(bearerToken);
  }

  saveAutoPolicy(
    bearerToken: string,
    body: string,
  ): Promise<AutoPolicySaveResult> {
    return this.bridge.saveAutoPolicy(bearerToken, body);
  }

  attachTaskEnvironment(
    bearerToken: string,
    request: TaskEnvironmentAttachmentRequest,
  ): Promise<TaskEnvironmentAttachmentResult> {
    return this.bridge.attachTaskEnvironment(bearerToken, request);
  }

  botConnectorSettings(
    bearerToken: string,
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    return this.bridge.botConnectorSettings(bearerToken, request);
  }

  taskMove(bearerToken: string, call: TaskMoveCall): Promise<TaskMoveResult> {
    return this.bridge.taskMove(bearerToken, call);
  }

  skillsRequest(
    bearerToken: string,
    route: SkillsRoute,
    body: object,
  ): Promise<SkillsRequestResult> {
    return this.bridge.skillsRequest(bearerToken, route, body);
  }
  a2aReviewRequest(
    bearerToken: string,
    route: A2aReviewRoute,
    body: object,
  ): Promise<A2aReviewRequestResult> {
    return this.bridge.a2aReviewRequest(bearerToken, route, body);
  }

  getSandboxCosts(
    bearerToken: string,
    timezone: string | null,
  ): Promise<SandboxCostsFetchResult> {
    return this.bridge.getSandboxCosts(bearerToken, timezone);
  }

  getSandboxCost(
    bearerToken: string,
    sandboxId: string,
    timezone: string | null,
  ): Promise<SandboxCostFetchResult> {
    return this.bridge.getSandboxCost(bearerToken, sandboxId, timezone);
  }

  getSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxFetchResult> {
    return this.bridge.getSandbox(bearerToken, sandboxId);
  }

  getSandboxCatalogue(
    bearerToken: string,
    context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult> {
    return this.bridge.getSandboxCatalogue(bearerToken, context);
  }

  getVoiceAvailability(
    bearerToken: string,
  ): Promise<VoiceAvailabilityFetchResult> {
    return this.bridge.getVoiceAvailability(bearerToken);
  }

  mintVoiceSession(
    bearerToken: string,
    request: VoiceSessionMintRequest,
  ): Promise<VoiceSessionMintFetchResult> {
    return this.bridge.mintVoiceSession(bearerToken, request);
  }

  answerVoiceCard(
    bearerToken: string,
    voiceSessionId: string,
    request: VoiceAnswerRequest,
  ): Promise<VoiceAnswerFetchResult> {
    return this.bridge.answerVoiceCard(bearerToken, voiceSessionId, request);
  }

  endVoiceSession(
    bearerToken: string,
    voiceSessionId: string,
  ): Promise<VoiceSessionEndFetchResult> {
    return this.bridge.endVoiceSession(bearerToken, voiceSessionId);
  }

  setVoiceSessionLive(live: boolean): Promise<void> {
    return this.bridge.setVoiceSessionLive(live);
  }

  setVoiceSessionIndicator(indicator: VoiceSessionIndicator): Promise<void> {
    return this.bridge.setVoiceSessionIndicator(indicator);
  }

  reportVisibleScreen(screen: VisibleScreen): void {
    // The desktop's reports are unchanged: it names no screen.
    void screen;
  }

  getTraycerModels(bearerToken: string): Promise<TraycerModelsFetchResult> {
    return this.bridge.getTraycerModels(bearerToken);
  }

  createSandbox(
    bearerToken: string,
    request: SandboxCreateRequest,
  ): Promise<SandboxCreateFetchResult> {
    return this.bridge.createSandbox(bearerToken, request);
  }

  destroySandbox(
    bearerToken: string,
    sandboxId: string,
    onlyIfIdle: SandboxDestroyGuard,
    answerOnceRecorded: boolean | void,
  ): Promise<SandboxVerbFetchResult> {
    return answerOnceRecorded === true
      ? this.bridge.destroySandbox(bearerToken, sandboxId, onlyIfIdle, true)
      : this.bridge.destroySandbox(bearerToken, sandboxId, onlyIfIdle);
  }

  patchSandbox(
    bearerToken: string,
    sandboxId: string,
    request: SandboxPatchRequest,
  ): Promise<SandboxVerbFetchResult> {
    return this.bridge.patchSandbox(bearerToken, sandboxId, request);
  }

  updateSandboxVersionPolicy(
    bearerToken: string,
    sandboxId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<SandboxVersionPolicyFetchResult> {
    return this.bridge.updateSandboxVersionPolicy(
      bearerToken,
      sandboxId,
      input,
    );
  }

  keepSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxVerbFetchResult> {
    return this.bridge.keepSandbox(bearerToken, sandboxId);
  }

  runSandboxVerb(
    bearerToken: string,
    sandboxId: string,
    verb: SandboxLifecycleVerb,
    gesture: SandboxVerbGesture | null,
    timeoutMs: number,
    waitForCapacity: boolean | void,
    answerOnceRecorded: boolean | void,
    force: boolean | void,
  ): Promise<SandboxLifecycleVerbFetchResult> {
    const args = [bearerToken, sandboxId, verb, gesture, timeoutMs] as const;
    const wait = waitForCapacity === true && this.supportsCapacityWait();
    if ((verb === "suspend" || verb === "stop") && force === true)
      return this.bridge.runSandboxVerb(
        ...args,
        false,
        answerOnceRecorded,
        true,
      );
    return answerOnceRecorded === true
      ? this.bridge.runSandboxVerb(...args, wait, true)
      : wait
        ? this.bridge.runSandboxVerb(...args, true)
        : this.bridge.runSandboxVerb(...args);
  }

  supportsCapacityWait(): boolean {
    return typeof this.bridge.cancelSandboxWake === "function";
  }

  async cancelSandboxWake(
    bearerToken: string,
    sandboxId: string,
    operationId: string,
  ): Promise<SandboxCancelWakeFetchResult> {
    if (typeof this.bridge.cancelSandboxWake !== "function") {
      return { kind: "network-error", detail: "wake cancellation unavailable" };
    }
    return this.bridge.cancelSandboxWake(bearerToken, sandboxId, operationId);
  }

  getSandboxAutomation(
    bearerToken: string,
    environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult> {
    return this.bridge.getSandboxAutomation(bearerToken, environmentId);
  }

  openSandboxAutomation(
    bearerToken: string,
    target: SandboxAutomationOpenTarget | null,
  ): Promise<SandboxAutomationOpenFetchResult> {
    return this.bridge.openSandboxAutomation(bearerToken, target);
  }

  getSandboxGrants(
    bearerToken: string,
    environmentId: string | null,
    hostId: string,
  ): Promise<SandboxGrantsFetchResult> {
    return this.bridge.getSandboxGrants(bearerToken, environmentId, hostId);
  }

  getTeamEnvironment(
    bearerToken: string,
    teamId: string,
  ): Promise<TeamEnvironmentFetchResult> {
    return this.bridge.getTeamEnvironment(bearerToken, teamId);
  }

  replaceEnvironmentApiKey(
    bearerToken: string,
    request: EnvironmentApiKeyReplaceRequest,
  ): Promise<EnvironmentApiKeyReplaceResult> {
    return this.bridge.replaceEnvironmentApiKey(bearerToken, request);
  }

  getEnvironmentProviders(
    bearerToken: string,
    environmentId: string,
  ): Promise<EnvironmentProvidersFetchResult> {
    return this.bridge.getEnvironmentProviders(bearerToken, environmentId);
  }

  beginAuthAttempt(): void {
    this.bridge.beginAuthAttempt();
  }

  get connectorReturnStore(): ConnectorReturnStore | null {
    return this.bridge.connectorReturnStore ?? null;
  }

  get connectorReturnScheme(): string | null {
    return this.bridge.connectorReturnScheme ?? null;
  }

  onConnectorReturn(
    handler: (delivery: ConnectorReturnDelivery) => void,
  ): Disposable {
    return (
      this.bridge.onConnectorReturn?.(handler) ?? { dispose: () => undefined }
    );
  }

  setConnectorReturnOwners(attemptIds: readonly string[]): void {
    this.bridge.setConnectorReturnOwners?.(attemptIds);
  }

  onConnectorLink(handler: (link: ConnectorLink) => void): Disposable {
    return (
      this.bridge.onConnectorLink?.(handler) ?? { dispose: () => undefined }
    );
  }

  onConnectorAppLink(handler: (link: ConnectorAppLink) => void): Disposable {
    return toDisposable(this.bridge.onConnectorAppLink(handler));
  }

  onAuthCallback(handler: () => void): Disposable {
    return toDisposable(this.bridge.onAuthCallback(handler));
  }

  onLocalHostChange(
    handler: (snapshot: LocalHostSnapshot | null) => void,
  ): Disposable {
    this.localHostHandlers.add(handler);
    handler(this.cachedLocalHost);
    return {
      dispose: () => {
        this.localHostHandlers.delete(handler);
      },
    };
  }

  getLastKnownLocalHostId(): Promise<string | null> {
    return this.bridge.getLastKnownLocalHostId();
  }

  onLocalHostUnresponsive(
    handler: (state: LocalHostUnresponsive | null) => void,
  ): Disposable {
    // The preload caches the state and replays it on subscribe.
    return toDisposable(this.bridge.onLocalHostUnresponsive(handler));
  }

  onSystemResumed(handler: (event: SystemResumeEvent) => void): Disposable {
    this.systemResumedHandlers.add(handler);
    return {
      dispose: () => {
        this.systemResumedHandlers.delete(handler);
      },
    };
  }

  onSystemSuspended(handler: (cause: SystemSuspendCause) => void): Disposable {
    // A direct per-handler bridge subscription: unlike the resume pulse this
    // carries no shell-side shaping, so there is nothing to fan out from one
    // place. Sleep and the screen lock are the desktop's only causes.
    return toDisposable(this.bridge.onSystemSuspended(() => handler("locked")));
  }

  onVoiceTrayAction(handler: (action: VoiceTrayAction) => void): Disposable {
    return toDisposable(this.bridge.onVoiceTrayAction(handler));
  }

  onNetworkPathChanged(handler: () => void): Disposable {
    // Desktop has no native reachability edge to bridge; its consumers cover
    // the equivalent transitions with `window 'online'` and the OS-wake
    // signal above. No-op subscription per the IRunnerHost contract.
    void handler;
    return {
      dispose: () => undefined,
    };
  }

  requestHostRespawn(): Promise<HostRestartRequestResult> {
    return this.bridge.requestHostRespawn();
  }

  forceRestartUnresponsiveHost(
    offer: LocalHostUnresponsiveOffer,
  ): Promise<HostRestartRequestResult> {
    return this.bridge.forceRestartUnresponsiveHost(offer);
  }

  dispose(): void {
    while (this.bridgeSubscriptions.length > 0) {
      const subscription = this.bridgeSubscriptions.pop();
      subscription?.dispose();
    }
    this.nativeHostListings.clear();
    this.registryHandlers.clear();
    this.localHostHandlers.clear();
    this.systemResumedHandlers.clear();
  }
}

/**
 * Runs `start()` and settles as soon as `signal` aborts, without waiting for
 * the request it began.
 *
 * An `AbortSignal` is not cloneable across the context bridge, so the request
 * itself lives in Electron main and cannot be cancelled from the renderer; it
 * stays bounded by the fetcher's own 10s timeout and its reply is dropped. That
 * is an acceptable amount of waste for an idempotent GET - what is NOT
 * acceptable is the caller continuing. `AuthService.fetchUserSessions()` can
 * follow a list with a repair that spends a single-use refresh rotation, so
 * cancellation has to reach it promptly rather than 10s later.
 */
function settleOnAbort<T>(
  start: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  // A thunk, not a promise: an already-cancelled read should not put a request
  // on the wire at all, and an argument would have been evaluated by now.
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }
  const pending = start();
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pending.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

function toDisposable(subscription: { dispose: () => void }): Disposable {
  return { dispose: subscription.dispose };
}

function buildDesktopTraycerCli(bridge: DesktopTraycerCliBridge): ITraycerCli {
  return {
    hostStatus: () => bridge.hostStatus(),
    shellConfigGet: () => bridge.shellConfigGet(),
    shellConfigSet: (input) => bridge.shellConfigSet(input),
    shellConfigReset: () => bridge.shellConfigReset(),
    shellConfigAdd: (input) => bridge.shellConfigAdd(input),
    shellConfigRemove: (input) => bridge.shellConfigRemove(input),
    shellRevertArgs: (input) => bridge.shellRevertArgs(input),
    shellProbe: (input) => bridge.shellProbe(input),
    // Desktop always ships the native file dialog, so this capability is
    // present here (non-desktop hosts leave `traycerCli` null entirely).
    pickShellProgramFile: () => bridge.pickShellProgramFile(),
    shellListDetected: () => bridge.shellListDetected(),
    envOverrideList: () => bridge.envOverrideList(),
    envOverrideSet: (input) => bridge.envOverrideSet(input),
    envOverrideDelete: (input) => bridge.envOverrideDelete(input),
  };
}

function buildDesktopHostManagement(
  managementBridge: DesktopHostManagementBridge,
): IHostManagement {
  return {
    ...(managementBridge.getHostStartStatus !== undefined &&
    managementBridge.startStoppedHost !== undefined &&
    managementBridge.openHostLoginItems !== undefined
      ? {
          getHostStartStatus:
            managementBridge.getHostStartStatus.bind(managementBridge),
          startStoppedHost:
            managementBridge.startStoppedHost.bind(managementBridge),
          openHostLoginItems:
            managementBridge.openHostLoginItems.bind(managementBridge),
        }
      : {}),
    getHostControllerStatus: () => managementBridge.getHostControllerStatus(),
    reopenForHostUpdate: () => managementBridge.reopenForHostUpdate(),
    convergeReady: (force) => managementBridge.convergeReady(force),
    applyStaged: (trigger, force) =>
      managementBridge.applyStaged(trigger, force),
    activateInstalled: (force, retryWhenIdle) =>
      managementBridge.activateInstalled(force, retryWhenIdle),
    ...(managementBridge.deferIdleActivation === undefined
      ? {}
      : {
          deferIdleActivation:
            managementBridge.deferIdleActivation.bind(managementBridge),
        }),
    ...(managementBridge.activateIdleHandoff === undefined
      ? {}
      : {
          activateIdleHandoff:
            managementBridge.activateIdleHandoff.bind(managementBridge),
        }),
    installVersion: (pin, force) => managementBridge.installVersion(pin, force),
    uninstallHost: (input) => managementBridge.uninstallHost(input),
    checkTraycerRemoval: () => managementBridge.checkTraycerRemoval(),
    uninstallTraycer: () => managementBridge.uninstallTraycer(),
    getRemovalState: () => managementBridge.getRemovalState(),
    clearRemoval: () => managementBridge.clearRemoval(),
    restartHost: () => managementBridge.restartHost(),
    getHostLogs: (input) => managementBridge.getHostLogs(input),
    runDoctor: (input) => managementBridge.runDoctor(input),
    availableVersions: (input) => managementBridge.availableVersions(input),
    installedRecord: () => managementBridge.installedRecord(),
    registerService: () => managementBridge.registerService(),
    deregisterService: () => managementBridge.deregisterService(),
    registryCheck: (input) => managementBridge.registryCheck(input),
    freePortAndRestart: (input) => managementBridge.freePortAndRestart(input),
    freePortAndRestartIfIdle: (input) =>
      managementBridge.freePortAndRestartIfIdle(input),
    cliManifest: () => managementBridge.cliManifest(),
    restartHostIfIdle: (input) => managementBridge.restartHostIfIdle(input),
    restartHostServiceIfHostIdle: (input) =>
      managementBridge.restartHostServiceIfHostIdle(input),
    runDoctorRepairQueued: (input) =>
      managementBridge.runDoctorRepairQueued(input),
    runDoctorRepairIfIdle: (input) =>
      managementBridge.runDoctorRepairIfIdle(input),
    getHostName: () => managementBridge.getHostName(),
    setHostName: (input) => managementBridge.setHostName(input),
  };
}

/**
 * The desktop's `IHostLifecycleHost`. `quit` is always present here: the
 * preload and this renderer ship in one bundle, so the round-trip members
 * exist whenever the policy members do.
 */
function buildDesktopHostLifecycle(
  bridge: DesktopHostLifecycleBridge,
): IHostLifecycleHost {
  return {
    get: () => bridge.get(),
    set: (request) => bridge.set(request),
    onChange: (handler) => toDisposable(bridge.onChange(handler)),
    quit: {
      onQuitRequest: (handler) => toDisposable(bridge.onQuitRequest(handler)),
      respondToQuitRequest: (response) => bridge.respondToQuitRequest(response),
      onQuitState: (handler) => toDisposable(bridge.onQuitState(handler)),
    },
  };
}

/**
 * Whether a dropped file's resolved path points at an OS-ephemeral staging
 * location rather than a durable file. macOS writes drag-promised files (the
 * screenshot thumbnail, and other promise-backed drags) under
 * `…/T/TemporaryItems/…`, frequently via a `screencaptureui_*` directory, and
 * reclaims them shortly after the drag completes. Such a path is invalid by the
 * time a host-side terminal program reads it, so the caller materializes the
 * File's bytes into a stable copy instead of pasting this path.
 */
function isEphemeralDropPath(filePath: string): boolean {
  return (
    /[\\/]TemporaryItems[\\/]/i.test(filePath) ||
    /screencaptureui/i.test(filePath)
  );
}

/**
 * The desktop's `IFileSaveHost`, over the same preload surface the drop
 * helpers use. The sandboxed renderer cannot write through the File System
 * Access API (`createWritable()` throws `NotAllowedError`), so the bytes go to
 * the main process, which shows a native save dialog and writes them there;
 * the dialog is also what makes this the one shell that learns an absolute
 * path, and therefore the one that can re-open the file afterwards.
 */
function buildDesktopFileSave(bridge: DesktopFileDropsBridge): IFileSaveHost {
  return {
    saveFile: (request) => bridge.saveFile(request),
    saveRoute: "download" as const,
    openSavedFile: (path) => bridge.openSavedFile(path),
    // The save dialog already writes the file the user named, so there is no
    // second, chooser-free route to offer - and nothing here for a surface to
    // split into separate "share" and "download" affordances.
    downloadFile: null,
    // The same dialog, then the session's download manager writes the bytes.
    downloadUrl: (request) => bridge.downloadUrl(request),
  };
}

function buildDesktopFileDrops(bridge: DesktopFileDropsBridge): IFileDropHost {
  return {
    resolveDroppedFilePaths: async (
      files: readonly File[],
    ): Promise<readonly string[]> => {
      const resolved = await Promise.all(
        files.map(async (file) => {
          const existingPath = bridge.getPathForFile(file);
          // Preserve the original path when the file will outlive the drag.
          if (existingPath.length > 0 && !isEphemeralDropPath(existingPath)) {
            return existingPath;
          }
          return bridge.writeTemporaryFile({
            name: file.name,
            type: file.type,
            bytes: await file.arrayBuffer(),
          });
        }),
      );
      return resolved.filter((path) => path.length > 0);
    },
    copyDroppedFilePaths: async (
      paths: readonly string[],
    ): Promise<readonly string[]> => {
      const resolved = await Promise.all(
        paths.map(async (sourcePath) => {
          if (!isEphemeralDropPath(sourcePath)) return sourcePath;
          const copied = await bridge.copyTemporaryFiles([sourcePath]);
          return copied.at(0) ?? sourcePath;
        }),
      );
      return resolved.filter((path) => path.length > 0);
    },
    readNativeClipboardFilePaths: () => bridge.readNativeClipboardFilePaths(),
  };
}
