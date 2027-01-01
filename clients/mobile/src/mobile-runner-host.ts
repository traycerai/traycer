import {
  PHONE_BASE_COUNT,
  PHONE_BASE_TOTAL_BYTES,
} from "@traycer/protocol/common/list-check";
import { ListCheckReader } from "@traycer/protocol/common/list-check-reader";
import { listVolume } from "@traycer/protocol/common/list-volume";
import { type ListRead } from "@traycer/protocol/common/list-read";
import {
  createSandboxSetupBuildCalls,
  type SandboxSetupBuildCalls,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  readBrowserSandboxCostsForAccount,
  readSandboxCostsForAccount,
} from "@traycer-clients/shared/host-client/sandbox-cost-list";
import { nativeEnvironmentTransport } from "./native-environment-transport";
import { signRs256WithWebCrypto } from "@traycer-clients/shared/auth/google-token-exchange";
import {
  createIapIdTokenProvider,
  type IapProxyTokenProvider,
} from "@traycer-clients/shared/auth/iap-id-token";
import {
  saveAutoPolicyViaHttp,
  type AutoPolicySaveResult,
} from "@traycer-clients/shared/host-client/auto-policy-save";
import {
  attachTaskEnvironmentViaHttp,
  type TaskEnvironmentAttachmentRequest,
  type TaskEnvironmentAttachmentResult,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import {
  taskMoveViaHttp,
  type TaskMoveCall,
  type TaskMoveResult,
} from "@traycer-clients/shared/host-client/task-move";
import {
  botConnectorSettingsViaHttp,
  type BotConnectorSettingsRequest,
  type BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  skillsRequestViaHttp,
  type SkillsRequestResult,
  type SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import {
  a2aReviewRequestViaHttp,
  type A2aReviewRequestResult,
  type A2aReviewRoute,
} from "@traycer-clients/shared/host-client/a2a-review-request";
import {
  listEnvironmentsViaHttp,
  type EnvironmentDirectoryResult,
} from "@traycer-clients/shared/host-client/environment-directory";
import {
  readHostOwnershipViaHttp,
  type HostOwnershipResult,
} from "@traycer-clients/shared/host-client/host-ownership";
import {
  listTeamComputersViaHttp,
  type TeamComputersResult,
} from "@traycer-clients/shared/host-client/team-computers";
import {
  mintTeamComputerInstallTokenViaHttp,
  type TeamComputerInstallTokenResult,
} from "@traycer-clients/shared/host-client/team-computer-install";
import {
  releaseTeamComputerViaHttp,
  type TeamComputerReleaseResult,
} from "@traycer-clients/shared/host-client/team-computer-release";
import type { SandboxCatalogueReadinessRequest } from "@traycer/protocol/host/sandbox-control";
import {
  MobileSandboxArtifacts,
  SandboxArtifacts,
} from "./sandbox-artifacts-plugin";
import { App } from "@capacitor/app";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { AppLauncher } from "@capacitor/app-launcher";
import { Network, type ConnectionStatus } from "@capacitor/network";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";
import {
  applySlowDown,
  createPollSchedule,
  DEFAULT_DEVICE_REQUEST_TIMEOUT_MS,
  isDeviceExpired,
  pollDeviceToken,
  resetPollInterval,
  startDeviceAuthorization,
  withReturnScheme,
  type DeviceAuthorizationResult,
  type DeviceClientId,
  type DevicePollSchedule,
} from "@traycer-clients/shared/auth/device-auth";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import {
  createHostTokenSource,
  type HostTokenSource,
  type IdentifyingHostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import { createSecureStorageHostTokenPersistence } from "@traycer-clients/shared/auth/host-token-secure-storage";
import { mintHostTokenViaHttp } from "@traycer-clients/shared/host-transport/remote/grant-client";
import {
  type AuthTokenRefreshResult,
  credentialsIdentityFromAuthenticatedUser,
  refreshOnceAbortable,
  validateAuthTokenIdentityAccessOnceAbortable,
  validateAuthTokenIdentityAccessOnly,
} from "@traycer-clients/shared/auth/auth-validation";
import {
  listUserSessionsViaHttp,
  mintHostCredentialViaHttp,
  requestStepUpChallengeViaHttp,
  revokeAllSessionsViaHttp,
  claimWhatsNewViaHttp,
  revokeUserSessionViaHttp,
  toRetainedStepUpVerifyResult,
  verifyStepUpChallengeViaHttp,
  type ListUserSessionsFetchResult,
  type MintHostCredentialFetchResult,
  type RetainedStepUpVerifyFetchResult,
  type RevokeAllSessionsFetchResult,
  type WhatsNewClaimFetchResult,
  type WhatsNewRelease,
  type RevokeUserSessionFetchResult,
  type StepUpChallengeFetchResult,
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
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import {
  type DirectoryRead,
  isWithinRelayFuseGrace,
  orderedTransport,
  readHostDirectory,
  relayFleetRoute,
  type HostListFetchResult,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { appLogger } from "@/lib/logger";
import type { SavedHosts } from "@/lib/host/remembered-hosts";
import {
  PhoneListings,
  type ListedHostKey,
  type PhoneView,
} from "./phone-listings";
import {
  updateHostVersionPolicyViaHttp,
  type UpdateHostVersionPolicyFetchResult,
  type UpdateHostVersionPolicyInput,
} from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import {
  deregisterHostViaHttp,
  type DeregisterHostFetchResult,
} from "@traycer-clients/shared/host-client/host-deregister-fetcher";
import type {
  CredentialsMigrationOutcome,
  DeviceFlowAuthorization,
  DeviceFlowResult,
  DeviceFlowSession,
  FleetRefreshOutcome,
  HostRestartRequestResult,
  IDeviceFlowHost,
  IDeviceDescriber,
  IFileSaveHost,
  ILinkCodeScanner,
  ILinkLoginDeepLinkSource,
  IWebhookLinkSource,
  INotificationHost,
  IDeviceDictationHost,
  IPushPermissionHost,
  IRunnerHost,
  ISecureStorage,
  IHapticsHost,
  IStatusBarTapHost,
  ISystemBackHost,
  AccountCredentialDeletion,
  ITokenStore,
  ITrayState,
  IWorkspaceFoldersHost,
  LocalHostSnapshot,
  LocalHostUnresponsive,
  MicrophoneAccessStatus,
  NotificationShowOutcome,
  PushPermissionState,
  PushRegistrationState,
  PushSeverity,
  NativeHostListings,
  RegisteredHostsChange,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  SystemResumeEvent,
  SystemSuspendCause,
  TokenRotateResult,
  TokenStoreChange,
  SignInSaveResult,
  TrayEpic,
  TrayIndicatorState,
  VisibleScreen,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostPageViewBridge } from "@traycer-clients/shared/platform/host-page-view";
import {
  createInProcessSelectionAuthority,
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
  inertLocalHostOutageSignal,
  unavailableLocalHostEnsurePort,
} from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import {
  createIncrementingIncarnationIds,
  silentAuthorityLog,
  systemAuthorityClock,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import type {
  HostFleetEntry,
  HostFleetRoute,
  SelectionAuthorityClient,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import type {
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import {
  createSandboxViaHttp,
  destroySandboxViaHttp,
  fetchSandboxCatalogueViaHttp,
  fetchSandboxCostViaHttp,
  fetchSandboxViaHttp,
  fetchTraycerModelsViaHttp,
  getSandboxAutomationViaHttp,
  keepSandboxViaHttp,
  listSandboxesViaHttp,
  exchangeSandboxList,
  type SandboxListTransport,
  openSandboxAutomationViaHttp,
  patchSandboxViaHttp,
  cancelSandboxWakeViaHttp,
  runSandboxVerbViaHttp,
  updateSandboxVersionPolicyViaHttp,
  type SandboxAutomationFetchResult,
  type SandboxAutomationOpenFetchResult,
  type SandboxCatalogueFetchResult,
  type SandboxCostsFetchResult,
  type SandboxCostFetchResult,
  type SandboxFetchResult,
  type SandboxCreateFetchResult,
  type SandboxDestroyGuard,
  type SandboxListFetchResult,
  type SandboxCancelWakeFetchResult,
  type SandboxLifecycleVerbFetchResult,
  type SandboxVerbFetchResult,
  type SandboxVersionPolicyFetchResult,
  type TraycerModelsFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  fetchNotificationEntryStatesViaHttp,
  type NotificationEntryStatesFetchResult,
} from "@traycer-clients/shared/host-client/notification-entry-states";
import {
  voiceSessionsAnswerViaHttp,
  voiceSessionsAvailabilityViaHttp,
  voiceSessionsEndViaHttp,
  voiceSessionsMintViaHttp,
  type VoiceAnswerFetchResult,
  type VoiceAnswerRequest,
  type VoiceAvailabilityFetchResult,
  type VoiceSessionEndFetchResult,
  type VoiceSessionIndicator,
  type VoiceSessionMintFetchResult,
  type VoiceSessionMintRequest,
  type VoiceTrayAction,
} from "@traycer-clients/shared/host-client/voice-sessions";
import {
  replaceEnvironmentApiKeyViaHttp,
  type EnvironmentApiKeyReplaceRequest,
  type EnvironmentApiKeyReplaceResult,
  fetchEnvironmentProvidersViaHttp,
  fetchSandboxGrantsViaHttp,
  fetchTeamEnvironmentViaHttp,
  type EnvironmentProvidersFetchResult,
  type SandboxGrantsFetchResult,
  type TeamEnvironmentFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import type {
  SandboxAutomationOpenTarget,
  SandboxCreateRequest,
  SandboxLifecycleVerb,
  SandboxPatchRequest,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import type { MobileAuthSheet } from "./auth-sheet";
import type { MobileAppLinks } from "./app-links";
import type { MobileConnectorLinks } from "./connector-links";
import type { MobileConnectorReturns } from "./connector-returns";
import { MobileConnectorReturnStore } from "./connector-return-store";
import type { MobileVoiceAudio } from "./voice-audio";
import type { MobilePushRegistration } from "./push-registration";
import { approveVisibleScreen } from "./sentry";
import { RotationCodeStore } from "./rotation-code";
import { MobileAppIconBadge, type AppBadgePluginSlice } from "./app-badge";
import { SignedInUser } from "./signed-in-user";
import {
  MobileDeliveredNotifications,
  type DeliveredNotificationsPlatform,
  type DeliveredNotificationsPluginSlice,
} from "./delivered-notifications";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import type { CredentialCommit } from "./push-binding";

/**
 * One selection-fleet member: a host id, whether it is a sandbox and whether
 * a team owns it.
 */
export interface FleetHostRow {
  readonly hostId: string;
  readonly sandbox: boolean;
  readonly teamOwned: boolean;
  /** `HostFleetEntry.route`. */
  readonly route: HostFleetRoute;
  /** Registry identity for the final admission check; loopback has none. */
  readonly hostKey?: ListedHostKey;
}

type MobileFleetRead = {
  readonly response?: HostListResponse;
  readonly rows: readonly FleetHostRow[];
  readonly registry: ListedRegistry | null;
};

/** The computers a read named, and whether it can say there are no others. */
interface ListedRegistry {
  readonly hostIds: readonly string[];
  readonly complete: boolean;
}

/** One read of the registry, as both of its callers see it. */
type ListingAnswer =
  | Exclude<HostListFetchResult, { kind: "ok" }>
  | { readonly kind: "discarded" }
  | {
      readonly kind: "ok";
      readonly response: HostListResponse;
      readonly registry: ListedRegistry;
    };

interface ListingReader {
  readonly identityKey: string | null;
  readonly generation: number;
  readonly credentialVersion: number;
}

function listedRegistry(view: PhoneView): ListedRegistry {
  return {
    hostIds: [...view.ids],
    complete: view.kind === "complete" && view.enumerate() !== null,
  };
}

/** Why a read failed, in the words its caller already handles. */
function failedListing(cause: unknown): ListingAnswer {
  if (typeof cause !== "object" || cause === null || !("kind" in cause))
    return { kind: "network-error" };
  if ("discarded" in cause && cause.discarded === true)
    return { kind: "discarded" };
  if (cause.kind !== "unauthorized") return { kind: "network-error" };
  const status = "status" in cause ? cause.status : undefined;
  return status === 401 || status === 403
    ? { kind: "unauthorized", status }
    : { kind: "unauthorized" };
}

/** The fleet rows one registry listing describes. */
function fleetRowsOfListing(
  response: HostListResponse,
): readonly FleetHostRow[] {
  const nowMs = Date.now();
  return response.hosts.map((host) => ({
    hostId: host.hostId,
    hostKey: {
      publicKey: host.publicKey,
      pqPublicKey: host.pqPublicKey ?? null,
      registrationRevision: host.registrationRevision,
    },
    sandbox: host.kind === "sandbox",
    teamOwned: host.owner?.kind === "team",
    route: relayFleetRoute(
      host.status.connectivity,
      isWithinRelayFuseGrace(host.status, nowMs),
    ),
  }));
}

function sameFleetHosts(
  left: readonly HostFleetEntry[],
  right: readonly HostFleetEntry[],
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        entry.hostId === other.hostId &&
        entry.kind === other.kind &&
        entry.teamOwned === other.teamOwned &&
        entry.route === other.route
      );
    })
  );
}

export interface MobileRunnerHostOptions {
  readonly signInUrl: string;
  readonly authnBaseUrl: string;
  /** traycer-server, which serves the sandbox control plane. */
  readonly serverBaseUrl: string;
  /**
   * Reads the IAP service-account key a staging build packages
   * (`readPackagedIapKey`), or `null` where there is none to read (tests).
   * Every traycer-server call carries the `Proxy-Authorization` token minted
   * from it, since staging's traycer-server is fronted by IAP.
   */
  readonly iapKey: (() => Promise<string>) | null;
  /**
   * The token's audience, the baked `iapAudience`: `""` for a build not behind
   * IAP (production, the dev loop), whose calls then carry no proxy token.
   */
  readonly iapAudience: string;
  readonly hostLabel: string;
  /** The relay's fixed WS attach endpoint (`IRunnerHost.relayBaseUrl`). */
  readonly relayBaseUrl: string;
  /** The server pool's endpoint (`IRunnerHost.poolBaseUrl`); `""` for none. */
  readonly poolBaseUrl: string;
  /**
   * OS push lifecycle owner, or `null` where pushes cannot exist (the dev web
   * entry, tests). Its click relay and its permission reads are consumed here -
   * registration itself follows the token store on its own once `start()` runs
   * in bootstrap.
   */
  readonly pushRegistration: MobilePushRegistration | null;
  /**
   * Jumps to this app's notification page in the OS Settings app - the only
   * repair path once the OS has remembered a refusal. Injected (rather than
   * called from here) so the native-settings plugin stays in the bootstrap
   * entry and these host tests stay plugin-free; `null` on the dev web entry,
   * where there is no OS page to open - which also makes `pushPermission`
   * itself `null` there (see `buildPushPermission`).
   */
  readonly openPushSettings: (() => Promise<void>) | null;
  /**
   * The deep-link scheme this build's NATIVE shell registered (`traycer` from
   * Info.plist / AndroidManifest), threaded into the verification URL as
   * `return_scheme` so the cloud's /device approval page can bounce the OS
   * back to this app after approval. `null` where no scheme is registered
   * (the dev web entry, tests) - firing `traycer://` from a plain browser tab
   * would launch an installed production app instead.
   */
  readonly returnScheme: string | null;
  /**
   * The in-app sign-in sheet (see `auth-sheet.ts`), or `null` where no
   * scheme is registered for it to intercept - the same cases as
   * `returnScheme`. Constructed by the entry point so the plugin import stays
   * out of this module's web-safe dependency set.
   */
  readonly authSheet: MobileAuthSheet | null;
  /**
   * Overrides where the selection authority's fleet membership comes from, or
   * `null` for the production answer (the registry list under the stored
   * bearer). The dev entry passes the same dev-slot source the directory's
   * `remoteFetcher` uses, so the authority can derive an effective host for a
   * loopback dev host that is not registered in the cloud. Resolves to the
   * fleet's rows, each flagged sandbox or not, or `null` on a transient
   * failure (the current fleet is retained - a blip must not read as "you own
   * no hosts"). Given the stored sign-in, or `null` while signed out.
   */
  readonly fleetHostIds:
    | ((
        stored: StoredCredentials | null,
      ) => Promise<readonly FleetHostRow[] | null>)
    | null;
  /**
   * The installed app's saved computers, or `null` in a browser tab, which
   * keeps nothing between loads.
   */
  readonly savedHosts: SavedHosts | null;
  /**
   * Native QR scanner for link-login sign-in, or `null` where no camera
   * exists (the dev web entry, tests). Constructed by the entry point so the
   * barcode-scanner plugin import stays out of this module's web-safe
   * dependency set.
   */
  readonly linkCodeScanner: ILinkCodeScanner | null;
  /**
   * Native device self-description for the approver's prompt, or `null` on
   * the web entry. Constructed by the entry point for the same web-safety
   * reason as the scanner.
   */
  readonly deviceDescriber: IDeviceDescriber | null;
  /**
   * OS-delivered link-login codes (a QR scanned by the system camera), or
   * `null` on the web entry, which no OS opens URLs into. Constructed and
   * started by the entry point to buffer arrivals before the host exists.
   */
  readonly linkLoginDeepLinks: ILinkLoginDeepLinkSource | null;
  readonly webhookLinks: IWebhookLinkSource | null;
  readonly connectorReturns: MobileConnectorReturns | null;
  readonly connectorAppLinks: MobileAppLinks | null;
  readonly connectorLinks: MobileConnectorLinks | null;
  /**
   * Native save route for everything the GUI exports (artifact markdown, the
   * usage image, a Mermaid PNG, a chat image), or `null` where the plugins it
   * needs have no implementation - the dev web entry, tests. Constructed by
   * the entry point for the same web-safety reason as the scanner above, and
   * `null` is not a degradation there: a browser tab still has the File System
   * Access API and `<a download>`, which is exactly what gui-app falls back to.
   */
  readonly fileSave: IFileSaveHost | null;
  /**
   * Whether this install's WebView actually puts an image on the system
   * clipboard. The entry point picks this capability and the two OS hooks
   * below so callers can use them without platform checks. See
   * `IRunnerHost.canCopyImages`.
   */
  readonly canCopyImages: boolean;
  /**
   * The OS back request, or `null` where the OS raises none - see
   * `IRunnerHost.systemBack`.
   */
  readonly systemBack: ISystemBackHost | null;
  /**
   * The status-bar tap, or `null` where the OS has none - see
   * `IRunnerHost.statusBarTap`.
   */
  readonly statusBarTap: IStatusBarTapHost | null;
  /** The selection tick - see `IRunnerHost.haptics`. */
  readonly haptics: IHapticsHost | null;
  /**
   * The microphone permission, its settings page and a live voice session's
   * interruptions (see `voice-audio.ts`), or `null` where there is no OS to
   * ask (the dev web entry, tests): access then resolves `"granted"` and
   * `getUserMedia` drives the browser's own prompt.
   */
  readonly voiceAudio: MobileVoiceAudio | null;
  /**
   * On-device dictation, or `null` where the app has no native recognizer -
   * see `IRunnerHost.deviceDictation`. Decided by the entry point.
   */
  readonly deviceDictation: IDeviceDictationHost | null;
  /**
   * The app icon count (see `app-badge.ts`), or `null` where the app has no
   * icon (the dev web entry, tests). `plugin` is the native writer, `null`
   * where the OS has no badge call (Android): the count is then kept and
   * never written.
   */
  readonly appBadge: { readonly plugin: AppBadgePluginSlice | null } | null;
  /**
   * Opens a host's loopback page in the phone's own web view
   * (`host-page-view.ts`), or `null` where there is no native shell (the dev
   * web entry, tests).
   */
  readonly hostPageView: HostPageViewBridge | null;
  /**
   * The OS list of delivered notifications (see `delivered-notifications.ts`),
   * or `null` where there is none (the dev web entry, tests).
   */
  readonly deliveredNotifications: {
    readonly plugin: DeliveredNotificationsPluginSlice;
    readonly platform: DeliveredNotificationsPlatform;
  } | null;
}

const STEP_UP_EXPIRY_SKEW_MS = 5_000;

/** The one scheme this app declares that it asks the OS about. */
const TELEGRAM_SCHEME = "tg";

interface RetainedStepUpCredential {
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

/**
 * The phone shell's `IRunnerHost`. Unlike the desktop, which routes these calls
 * through Electron main to escape renderer-origin CORS, this shell owns its
 * requests in-process and calls the shared `*ViaHttp` helpers directly - the
 * same posture `MockRunnerHost` takes, and the one the interface's doc comments
 * name for browser/dev shells. Nothing here reimplements a request: every
 * member below delegates to the helper the desktop's main process also uses, so
 * the two boundaries cannot drift.
 */
export class MobileRunnerHost implements IRunnerHost {
  readonly signInUrl: string;
  readonly authnBaseUrl: string;
  readonly environmentTransport = nativeEnvironmentTransport;
  private readonly serverBaseUrl: string;
  private readonly iapProxyToken: IapProxyTokenProvider;
  readonly relayBaseUrl: string;
  readonly poolBaseUrl: string;
  readonly hasLocalHost = false;
  readonly secureStorage: ISecureStorage = buildSecureStorage();
  readonly tokenStore: ITokenStore;
  private readonly mobileTokenStore: MobileTokenStore;
  readonly hostTokens: HostTokenSource;
  readonly notifications: INotificationHost;
  readonly tray: ITrayState = new MobileNoopTrayState();
  readonly workspaceFolders: IWorkspaceFoldersHost = {
    // No native folder dialog on the phone - remote-host folder adds go
    // through the RPC-backed remote folder picker in gui-app.
    canPickNatively: false,
    pickFolders: async (): Promise<readonly string[]> => [],
  };
  readonly fileDrops = {
    resolveDroppedFilePaths: async (
      files: readonly File[],
    ): Promise<readonly string[]> => {
      void files;
      return [];
    },
    copyDroppedFilePaths: async (
      paths: readonly string[],
    ): Promise<readonly string[]> => paths,
    readNativeClipboardFilePaths: async (): Promise<readonly string[]> => [],
  };
  readonly fileSave: IFileSaveHost | null;
  readonly canCopyImages: boolean;
  readonly readsClipboardQuietly = false;
  readonly zoom = null;
  readonly service = null;
  readonly traycerCli = null;
  readonly migration = null;
  readonly hostManagement = null;
  readonly hostTray = null;
  // No local host, so no lifecycle policy to configure.
  readonly hostLifecycle = null;
  readonly browserView = null;
  readonly hostPageView: HostPageViewBridge | null;
  readonly sandboxArtifacts = Capacitor.isNativePlatform()
    ? new MobileSandboxArtifacts(
        SandboxArtifacts,
        Capacitor.getPlatform() === "android" ? "android" : "ios",
      )
    : null;
  readonly linkCodeScanner: ILinkCodeScanner | null;
  readonly deviceDescriber: IDeviceDescriber | null;
  readonly linkLoginDeepLinks: ILinkLoginDeepLinkSource | null;
  readonly webhookLinks: IWebhookLinkSource | null;
  private readonly connectorReturns: MobileConnectorReturns | null;
  private readonly connectorAppLinks: MobileAppLinks | null;
  private readonly connectorLinks: MobileConnectorLinks | null;
  readonly connectorReturnStore: ConnectorReturnStore;
  readonly deviceFlow: MobileDeviceFlowHost;
  private readonly authSheet: MobileAuthSheet | null;
  private readonly voiceAudio: MobileVoiceAudio | null;
  readonly deviceDictation: IDeviceDictationHost | null;
  /**
   * The phone's own notification switch. `null` wherever this shell cannot
   * both read the permission AND open the OS page to repair it (the dev web
   * entry, tests) - so the GUI's one branch on `null` hides the Settings row
   * wherever it would have nothing to report or no working button.
   */
  readonly pushPermission: IPushPermissionHost | null;
  readonly appIconBadge: MobileAppIconBadge | null;
  readonly deliveredNotifications: MobileDeliveredNotifications | null;
  readonly systemBack: ISystemBackHost | null;
  readonly statusBarTap: IStatusBarTapHost | null;
  readonly haptics: IHapticsHost | null;
  private retainedStepUpCredential: RetainedStepUpCredential | null = null;
  // One evidence pair per platform - see `resumeEvidenceModeFor` and the
  // MobileSystemResume class doc for why the same Capacitor event names mean
  // different things on iOS, Android, and Web.
  private readonly systemResume = new MobileSystemResume(
    resumeEvidenceModeFor(Capacitor.getPlatform()),
  );
  private readonly networkPath = new MobileNetworkPathWatcher(
    this.systemResume,
  );
  /**
   * How many fleet reads (`refreshHostFleet`, `listRegisteredHosts`) have
   * started; each read's ordinal.
   */
  private fleetReadsStarted = 0;
  /** The ordinal of the newest read that published, or 0. */
  private newestPublishedFleetRead = 0;
  private readonly listChecks = new ListCheckReader({
    bytes: PHONE_BASE_TOTAL_BYTES,
    count: PHONE_BASE_COUNT,
  });
  private fleetReadFailedGeneration: number | null = null;
  readonly nativeHostListings: NativeHostListings;
  private readonly listings: PhoneListings;
  /** The registry's two callers here. Each one's newest read replaces its last. */
  private readonly fleetCaller = {};
  private readonly directoryCaller = {};
  /** The newest read each caller issued, until it settles. */
  private newestDirectoryRead: {
    readonly read: number;
    readonly answer: Promise<HostListFetchResult>;
  } | null = null;
  /** This sign-in's first listing while it is on its way. */
  private firstListing: {
    readonly reader: ListingReader;
    readonly settled: Promise<unknown>;
  } | null = null;
  private readonly listingListeners = new Set<() => (() => void) | null>();
  private latestListing: {
    readonly read: number;
    readonly generation: number;
    readonly response: HostListResponse;
  } | null = null;
  // Mobile runs the same selection engine as desktop in this window.
  // With no local host it can use a remote computer or the configured pool.
  readonly selectionFleet = new InMemoryHostFleetSource({
    revision: 0,
    identityGeneration: 0,
    localHostId: null,
    hosts: [],
  });
  readonly selectionIdentity = new InMemoryAuthorityIdentitySource(null);
  readonly selectionAuthority: SelectionAuthorityClient;
  private readonly fleetHostIds:
    | ((
        stored: StoredCredentials | null,
      ) => Promise<readonly FleetHostRow[] | null>)
    | null;

  constructor(options: MobileRunnerHostOptions) {
    this.signInUrl = options.signInUrl;
    this.authnBaseUrl = options.authnBaseUrl;
    this.serverBaseUrl = options.serverBaseUrl;
    this.iapProxyToken = createIapIdTokenProvider({
      readKey: options.iapKey,
      audience: options.iapAudience,
      sign: signRs256WithWebCrypto,
      // Google's token endpoint through the native request, which follows no
      // redirect and is given up at the exchange's own deadline: the
      // installed `fetch` sends a manual-redirect request that way
      // (`manual-redirect-fetch.ts`).
      fetch: (input, init) => fetch(input, { ...init, redirect: "manual" }),
      now: Date.now,
      warn: (message) => {
        console.warn(`[mobile] ${message}`);
      },
    });
    this.relayBaseUrl = options.relayBaseUrl;
    this.poolBaseUrl = options.poolBaseUrl;
    this.fleetHostIds = options.fleetHostIds;
    const { savedHosts } = options;
    this.listings = new PhoneListings(options.authnBaseUrl, savedHosts);
    this.nativeHostListings = {
      started: () => this.fleetReadsStarted,
      current: (identity, bearer) => {
        const latest = this.latestListing;
        const live = this.selectionIdentity.current();
        if (
          !latest ||
          latest.generation !== live.generation ||
          identity !== live.identityKey ||
          !this.mobileTokenStore.matches(identity, bearer)
        )
          return null;
        return {
          read: latest.read,
          response: this.listings.admitted(latest.response),
        };
      },
      subscribe: (stage) => {
        this.listingListeners.add(stage);
        const release = stage();
        this.recheckSeededRoutes();
        release?.();
        return () => this.listingListeners.delete(stage);
      },
      directoryFor: (response) => this.listings.viewOf(response),
      registrationOf: (view, hostId) =>
        this.listings.registrationOf(view, hostId),
      ...(savedHosts === null
        ? {}
        : {
            saved: (identity) => this.listings.saved(identity),
            save: (identity, view) => this.listings.save(identity, view),
          }),
    };
    this.linkCodeScanner = options.linkCodeScanner;
    this.deviceDescriber = options.deviceDescriber;
    this.linkLoginDeepLinks = options.linkLoginDeepLinks;
    this.webhookLinks = options.webhookLinks;
    this.connectorReturns = options.connectorReturns;
    this.connectorAppLinks = options.connectorAppLinks;
    this.connectorLinks = options.connectorLinks;
    this.fileSave = options.fileSave;
    this.canCopyImages = options.canCopyImages;
    this.systemBack = options.systemBack;
    this.statusBarTap = options.statusBarTap;
    this.haptics = options.haptics;
    this.authSheet = options.authSheet;
    this.voiceAudio = options.voiceAudio;
    this.deviceDictation = options.deviceDictation;
    this.notifications = buildNotifications(options.pushRegistration);
    const hostPageView = options.hostPageView;
    this.hostPageView = hostPageView;
    this.mobileTokenStore = new MobileTokenStore(
      this.secureStorage,
      options.authnBaseUrl,
      hostPageView === null
        ? null
        : () => {
            void hostPageView.close();
          },
    );
    this.tokenStore = this.mobileTokenStore;
    this.connectorReturnStore = this.mobileTokenStore.connectorReturnStore;
    let observedCredentialVersion = this.mobileTokenStore.credentialVersion();
    this.mobileTokenStore.subscribeCommits(() => {
      const version = this.mobileTokenStore.credentialVersion();
      if (version === observedCredentialVersion) return;
      observedCredentialVersion = version;
      this.listings.follow(this.mobileTokenStore.signedIn());
      this.latestListing = null;
      this.listChecks.clear();
      const snapshot = this.selectionFleet.snapshot();
      if (snapshot.registryComplete === true) {
        this.selectionFleet.publishRegistry(
          snapshot.identityGeneration,
          snapshot.localHostId,
          snapshot.hosts,
          null,
        );
      }
    });
    this.hostTokens = this.mobileTokenStore.hostTokens;
    this.pushPermission = buildPushPermission(
      options.pushRegistration,
      options.openPushSettings,
      this.systemResume,
      this.tokenStore,
    );
    this.appIconBadge =
      options.appBadge === null
        ? null
        : new MobileAppIconBadge(
            options.appBadge.plugin,
            this.tokenStore,
            this.systemResume,
          );
    this.deliveredNotifications =
      options.deliveredNotifications === null
        ? null
        : new MobileDeliveredNotifications({
            plugin: options.deliveredNotifications.plugin,
            platform: options.deliveredNotifications.platform,
            signIn: this.tokenStore,
            lookup: (bearerToken, entryIds) =>
              this.getNotificationEntryStates(bearerToken, entryIds),
            foreground: this.systemResume,
            networkRecovered: this.networkPath,
            sha256Hex: webCryptoSha256Hex,
          });
    this.deliveredNotifications?.start();
    this.deviceFlow = new MobileDeviceFlowHost(
      options.authnBaseUrl,
      options.hostLabel,
      options.returnScheme,
      options.authSheet,
    );
    this.selectionAuthority = createInProcessSelectionAuthority({
      fleet: this.selectionFleet,
      identity: this.selectionIdentity,
      // Refusing (rather than deferring) is what makes the engine's ∅
      // definition come out right on a shell that can never provision: no
      // usable lease AND no ensure available.
      localHostEnsure: unavailableLocalHostEnsurePort,
      localOutage: inertLocalHostOutageSignal,
      clock: systemAuthorityClock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured: this.poolBaseUrl.length > 0,
    }).client;
    // The identity port follows the token store: the stored credential IS the
    // phone's signed-in identity (there is no separate auth-session process).
    // The generation advances only when the USER changes - `syncSelectionId`
    // compares ids before setting - so a routine token rotation never wipes
    // the authority's evidence. The first answer seeds both ports from
    // whatever credential survived the last launch; the fleet publish rides
    // behind the identity so its generation stamp is the seeded one, not the
    // initial null's. A failed sign-in or fleet read is retried on the
    // next resume or network change.
    const selectionSignIn = new SignedInUser(
      this.tokenStore,
      (userId, previous) => {
        this.syncSelectionIdentity(userId);
        if (previous === undefined && userId === null) {
          void this.refreshHostFleet();
        }
      },
    );
    selectionSignIn.start();
    const retryFailedReads = (): void => {
      selectionSignIn.readIfUnknown();
      if (
        this.fleetReadFailedGeneration ===
        this.selectionIdentity.current().generation
      ) {
        void this.refreshHostFleet();
      }
    };
    this.systemResume.subscribe(retryFailedReads);
    this.networkPath.subscribe(retryFailedReads);
  }

  /**
   * Advances the identity port when the signed-in USER actually changed, and
   * re-reads the fleet under the new identity - the same "identity change
   * refreshes the fleet" edge the engine's own doc names.
   */
  private syncSelectionIdentity(userId: string | null): void {
    if (this.selectionIdentity.current().identityKey === userId) {
      return;
    }
    this.listChecks.clear();
    this.latestListing = null;
    this.listings.follow(this.mobileTokenStore.signedIn());
    this.selectionIdentity.set(userId);
    void this.refreshHostFleet();
  }

  /**
   * `IRunnerHost.refreshHostFleet`: re-reads fleet membership and publishes it
   * atomically. Callers are the membership mutations (a deregistration, a
   * fresh registration observed by the directory's poll) plus the identity
   * edge above; a duplicate call costs one refetch and can never publish
   * something false.
   *
   * The generation is captured before the (async) read and re-checked after,
   * so a fetch that raced an identity transition is dropped rather than
   * stamped onto the new account - `superseded`. A read that fails or throws
   * reports `unavailable` without replacing the authority's fleet.
   *
   * Reads overlap (this, the identity edge, and every directory listing -
   * see `listRegisteredHosts`), and they finish in any order. A successful
   * read superseded by a LATER-started publication is dropped as
   * `published`: the authority holds the newer fleet (see `publishFleetRead`).
   */
  async refreshHostFleet(): Promise<FleetRefreshOutcome> {
    const reader = this.listingReader();
    const identity = this.selectionIdentity.current();
    const read = this.startFleetRead();
    const pending = this.resolveFleetHostIds(reader, read);
    this.noteFirstListing(reader, pending);
    let fleetRead: MobileFleetRead | "discarded" | null;
    try {
      fleetRead = await pending;
    } catch {
      fleetRead = null;
    }
    if (!this.isCurrentReader(reader)) return { kind: "superseded" };
    if (fleetRead === "discarded") return { kind: "published" };
    if (fleetRead === null) {
      if (read > this.newestPublishedFleetRead) {
        this.fleetReadFailedGeneration = identity.generation;
        this.selectionFleet.publishReadFailed(identity.generation);
      }
      return { kind: "unavailable" };
    }
    if (this.fleetHostIds === null && this.isLateListing(read))
      return { kind: "published" };
    this.publishFleetRead(read, identity.generation, fleetRead);
    return { kind: "published" };
  }

  private startFleetRead(): number {
    this.fleetReadsStarted += 1;
    return this.fleetReadsStarted;
  }

  private listingReader(): ListingReader {
    const { identityKey, generation } = this.selectionIdentity.current();
    return {
      identityKey,
      generation,
      credentialVersion: this.mobileTokenStore.credentialVersion(),
    };
  }

  private isCurrentReader(reader: ListingReader): boolean {
    return (
      this.selectionIdentity.current().generation === reader.generation &&
      this.selectionIdentity.current().identityKey === reader.identityKey &&
      this.mobileTokenStore.credentialVersion() === reader.credentialVersion
    );
  }

  /**
   * A launch asks for its computers twice, for the fleet and for the
   * directory. Two reads at once cannot tell a missing computer from one the
   * other read is answering for, so the directory takes the first one's answer.
   */
  private noteFirstListing(
    reader: ListingReader,
    settled: Promise<unknown>,
  ): void {
    if (this.latestListing !== null || this.fleetHostIds !== null) return;
    const first = { reader, settled };
    this.firstListing = first;
    void settled
      .catch(() => undefined)
      .finally(() => {
        if (this.firstListing === first) this.firstListing = null;
      });
  }

  // Startup may have recovered a key after the fleet's first answer. Retire
  // any now-unusable route without claiming a new observation of membership.
  private recheckSeededRoutes(): void {
    const latest = this.latestListing;
    if (
      !latest ||
      latest.generation !== this.selectionIdentity.current().generation
    )
      return;
    const listing = this.listings.admitted(latest.response);
    if (listing === latest.response) return;
    const current = this.selectionFleet.snapshot();
    const admitted = new Set(listing.hosts.map((host) => host.hostId));
    const hosts = current.hosts.filter((host) => admitted.has(host.hostId));
    if (hosts.length !== current.hosts.length)
      this.selectionFleet.publishRegistry(
        current.identityGeneration,
        null,
        hosts,
        current.registryComplete ? (current.registryHostIds ?? []) : null,
      );
  }

  /** A later successful start supersedes this read, even if routes compare equal. */
  private publishFleetRead(
    read: number,
    generation: number,
    result: MobileFleetRead,
  ): void {
    if (read < this.newestPublishedFleetRead) return;
    const { response } = result;
    const releases: Array<() => void> = [];
    if (response) {
      this.latestListing = { read, generation, response };
      for (const stage of this.listingListeners) {
        const release = stage();
        if (release !== null) releases.push(release);
      }
    }
    this.publishRoutes(read, generation, result);
    // Equal routes can hide changed keys, labels, or the first confirmed empty list.
    if (response && this.latestListing?.response === response) {
      for (const release of releases) release();
    }
  }

  private publishRoutes(
    read: number,
    generation: number,
    { rows, registry }: MobileFleetRead,
  ): void {
    this.newestPublishedFleetRead = read;
    this.fleetReadFailedGeneration = null;
    const hosts = rows
      .filter(
        (row) =>
          row.hostKey === undefined ||
          this.listings.admits(row.hostId, row.hostKey),
      )
      .map((row) => ({
        hostId: row.hostId,
        kind: row.sandbox ? ("sandbox" as const) : ("remote" as const),
        teamOwned: row.teamOwned,
        route: row.route,
      }));
    const current = this.selectionFleet.snapshot();
    const observedIds =
      registry === null ? null : [...new Set(registry.hostIds)].sort();
    const sameRoutes =
      current.identityGeneration === generation &&
      current.localHostId === null &&
      sameFleetHosts(current.hosts, hosts);
    const confirms =
      read === this.fleetReadsStarted && registry?.complete === true;
    const agrees =
      observedIds !== null &&
      current.registryComplete === true &&
      current.registryHostIds?.length === observedIds.length &&
      observedIds.every(
        (hostId, index) => current.registryHostIds?.[index] === hostId,
      );
    // A read that cannot say it saw everything, or was overtaken, adds no
    // evidence by agreeing with the held complete answer, and ends nothing.
    if (sameRoutes && agrees) return;
    const registryIds = confirms ? observedIds : null;
    if (
      sameRoutes &&
      registryIds === null &&
      current.registryComplete === false
    )
      return;
    this.selectionFleet.publishRegistry(generation, null, hosts, registryIds);
  }

  /**
   * `null`: this shell owns no registry cadence - the directory keeps its own
   * poll timer, exactly as the browser/dev topology does. Membership changes
   * that poll observes reach the authority through `refreshHostFleet`.
   */
  onRegisteredHostsChange(
    handler: (push: RegisteredHostsChange) => void,
  ): Disposable | null {
    void handler;
    return null;
  }

  private async resolveFleetHostIds(
    reader: ListingReader,
    read: number,
  ): Promise<MobileFleetRead | "discarded" | null> {
    if (this.fleetHostIds !== null) {
      // The dev entry's discovery: its loopback host plus the registry's.
      const rows = await this.fleetHostIds(await this.tokenStore.get());
      return rows === null ? null : { rows, registry: null };
    }
    const stored = await this.tokenStore.get();
    if (stored === null) {
      // Signed out is an answer, not a failure: an empty fleet is what lets
      // the engine retire a previous account's derivation.
      return { rows: [], registry: null };
    }
    const answer = await this.readListing(
      stored.token,
      reader,
      read,
      "fleet",
      "phone-fleet:reconcile",
    );
    if (answer.kind === "discarded") return "discarded";
    // A read that failed says so, even where a newer one has answered since.
    if (answer.kind !== "ok") return null;
    if (this.isLateListing(read)) return "discarded";
    return {
      rows: fleetRowsOfListing(answer.response),
      registry: answer.registry,
      response: answer.response,
    };
  }

  beginAuthAttempt(): void {
    // Device-flow tokens arrive through `deviceFlow`; there is no callback
    // payload or attempt-specific URL state in the mobile shell.
  }

  validateAuthTokenIdentity(
    token: string,
    signal: AbortSignal | null,
  ): Promise<AuthIdentityValidationResult> {
    // Access-only (tech plan §3): a stale token comes back `rejected` and the
    // caller routes the refresh spend through the locked `tokenStore.rotate`,
    // so validation can never consume a refresh token.
    return validateAuthTokenIdentityAccessOnly(
      this.authnBaseUrl,
      token,
      signal,
    );
  }

  /**
   * Every registry listing the app reads also refreshes the authority's
   * fleet, so the fleet and the directory stand on the SAME observation: a
   * host the directory now lists online is ranked online for the authority's
   * pick by that very response, not by a second read that may have seen it
   * differently. Fenced like `refreshHostFleet`, and adopted only for the
   * account the authority is scoped to: the bearer must be the stored one,
   * for the identity and generation the read started under. The dev entry's
   * fleet adds a loopback host the registry does not list, so it keeps its
   * own discovery.
   */
  async listRegisteredHosts(
    bearerToken: string,
    trigger: DirectoryRead | void,
  ): Promise<HostListFetchResult> {
    const reader = this.listingReader();
    const first = this.firstListing;
    // An arrival asks what the registry says from now on, so it reads itself.
    if (
      first !== null &&
      typeof trigger !== "object" &&
      this.isCurrentReader(first.reader)
    ) {
      await first.settled.catch(() => undefined);
      const listed = this.latestListing;
      if (!this.isCurrentReader(reader)) return { kind: "network-error" };
      if (
        listed !== null &&
        listed.generation === reader.generation &&
        this.mobileTokenStore.matches(reader.identityKey, bearerToken)
      )
        return {
          kind: "ok",
          response: this.listings.admitted(listed.response),
        };
    }
    const read = this.startFleetRead();
    const answer = this.readForDirectory(
      bearerToken,
      reader,
      read,
      typeof trigger === "object"
        ? "registry-directory:ring"
        : (trigger ?? "phone-directory:user-action"),
    );
    const own = { read, answer };
    this.newestDirectoryRead = own;
    try {
      return await answer;
    } finally {
      if (this.newestDirectoryRead === own) this.newestDirectoryRead = null;
    }
  }

  private async readForDirectory(
    bearerToken: string,
    reader: ListingReader,
    read: number,
    label: ListRead,
  ): Promise<HostListFetchResult> {
    const answer = await this.readListing(
      bearerToken,
      reader,
      read,
      "directory",
      label,
    );
    if (!this.isCurrentReader(reader)) return { kind: "network-error" };
    if (answer.kind === "discarded") {
      // A newer directory read took this one's place, and answers both.
      const newer = this.newestDirectoryRead;
      return newer !== null && newer.read > read
        ? newer.answer
        : { kind: "network-error" };
    }
    if (answer.kind !== "ok") return answer;
    if (!this.isLateListing(read)) {
      if (this.fleetHostIds === null)
        this.publishFleetRead(read, reader.generation, {
          rows: fleetRowsOfListing(answer.response),
          registry: answer.registry,
          response: answer.response,
        });
      // The dev entry's fleet adds a loopback host the registry does not
      // list, so it keeps its own discovery.
      else
        this.latestListing = {
          read,
          generation: reader.generation,
          response: answer.response,
        };
    }
    if (!this.isCurrentReader(reader)) return { kind: "network-error" };
    const latest = this.latestListing;
    return {
      kind: "ok",
      response: this.listings.admitted(
        latest !== null && latest.read > read
          ? latest.response
          : answer.response,
      ),
    };
  }

  private isLateListing(read: number): boolean {
    return this.latestListing !== null && read < this.latestListing.read;
  }

  /** Whether the stored sign-in is the one this read was asked for. */
  private async isStoredBearer(
    bearerToken: string,
    reader: ListingReader,
  ): Promise<boolean> {
    try {
      const stored = await this.tokenStore.get();
      return (
        stored !== null &&
        stored.token === bearerToken &&
        stored.user.id === reader.identityKey &&
        this.isCurrentReader(reader)
      );
    } catch {
      return false;
    }
  }

  private async readListing(
    bearerToken: string,
    reader: ListingReader,
    order: number,
    consumer: "fleet" | "directory",
    label: ListRead,
  ): Promise<ListingAnswer> {
    const { identityKey, generation, credentialVersion } = reader;
    const matches = () =>
      this.mobileTokenStore.matches(identityKey, bearerToken);
    if (
      identityKey === null ||
      !this.isCurrentReader(reader) ||
      !(matches() || (await this.isStoredBearer(bearerToken, reader)))
    )
      return { kind: "network-error" };
    const current = () => this.isCurrentReader(reader);
    const send = orderedTransport(label);
    let correction: number | null = null;
    const result = await readHostDirectory(
      this.authnBaseUrl,
      bearerToken,
      {
        authority: this.listings.begin(identityKey, bearerToken),
        caller: consumer === "fleet" ? this.fleetCaller : this.directoryCaller,
        current,
        info: (line) => appLogger.info(line, {}),
        check: matches()
          ? {
              reader: this.listChecks,
              order,
              authority: ["user", identityKey, generation, credentialVersion],
              current: () => current() && matches(),
              fleetSuperseded: () =>
                consumer === "fleet" && order < this.newestPublishedFleetRead,
              deliverSuperseded: consumer === "directory",
              fallback: () => listVolume.note("hosts", "fallbacks"),
            }
          : undefined,
        // When two reads at once disagree, one further read settles it, and
        // its answer goes to everyone.
        live:
          this.fleetHostIds === null
            ? {
                current,
                bearer: () => bearerToken,
                changed: (view) => {
                  if (correction === null || this.isLateListing(correction))
                    return;
                  const response = this.listings.adopt(view);
                  this.publishFleetRead(correction, generation, {
                    rows: fleetRowsOfListing(response),
                    registry: listedRegistry(view),
                    response,
                  });
                },
              }
            : undefined,
      },
      (service, token, check, signal, corrective) => {
        if (corrective) correction = this.startFleetRead();
        return send(service, token, check, signal, corrective);
      },
    );
    if (result.kind === "discarded") return result;
    if (result.kind === "failed") return failedListing(result.cause);
    if (!(await this.isStoredBearer(bearerToken, reader)))
      return { kind: "network-error" };
    if (this.isLateListing(order) && consumer === "fleet")
      return { kind: "discarded" };
    return {
      kind: "ok",
      response: this.isLateListing(order)
        ? this.listings.bind(result)
        : this.listings.adopt(result),
      registry: listedRegistry(result),
    };
  }

  /** See `DevHostRegistrySource.admits`. */
  admitsListedHost(hostId: string, key: ListedHostKey): boolean {
    return this.listings.admits(hostId, key);
  }

  fleetHoldsListing(listing: HostListResponse): boolean {
    const latest = this.latestListing;
    return (
      this.fleetHostIds === null &&
      latest?.response === listing &&
      latest.generation === this.selectionIdentity.current().generation &&
      this.listings.admitted(listing) === listing
    );
  }

  listUserSessions(
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<ListUserSessionsFetchResult> {
    // Owning the request in-process, this hands the caller's signal straight to
    // `fetch` and aborts for real - the desktop can only settle its caller.
    return listUserSessionsViaHttp(this.authnBaseUrl, bearerToken, signal);
  }

  async revokeUserSession(
    bearerToken: string,
    familyId: string,
    useStepUpCredential: boolean,
  ): Promise<RevokeUserSessionFetchResult> {
    const stepUpToken = useStepUpCredential
      ? this.activeRetainedStepUpToken()
      : null;
    const result = await revokeUserSessionViaHttp(
      this.authnBaseUrl,
      stepUpToken ?? bearerToken,
      familyId,
    );
    // Parity with the desktop main-process handler (`auth-ipc.ts`): a
    // step-up-required verdict on a retained credential means the server just
    // rejected it, so holding it would re-send a credential known to be dead
    // and re-prompt in a loop.
    if (result.kind === "step-up-required" && useStepUpCredential) {
      this.retainedStepUpCredential = null;
    }
    return result;
  }

  async revokeAllSessions(
    bearerToken: string,
  ): Promise<RevokeAllSessionsFetchResult> {
    const result = await revokeAllSessionsViaHttp(
      this.authnBaseUrl,
      this.activeRetainedStepUpToken() ?? bearerToken,
    );
    this.retainedStepUpCredential = null;
    return result;
  }

  claimWhatsNew(
    bearerToken: string,
    release: WhatsNewRelease,
  ): Promise<WhatsNewClaimFetchResult> {
    return claimWhatsNewViaHttp(this.authnBaseUrl, bearerToken, release);
  }

  mintHostCredential(
    bearerToken: string,
    request: MintHostCredentialRequest,
  ): Promise<MintHostCredentialFetchResult> {
    // The caller's own bearer: the mint is not step-up gated, so a retained
    // step-up credential must not be substituted here.
    return mintHostCredentialViaHttp(
      this.authnBaseUrl,
      bearerToken,
      request,
      null,
    );
  }

  requestStepUpChallenge(
    bearerToken: string,
  ): Promise<StepUpChallengeFetchResult> {
    return requestStepUpChallengeViaHttp(this.authnBaseUrl, bearerToken);
  }

  mintLinkLoginCode(
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<MintLinkLoginCodeFetchResult> {
    // In-process shell: the shared HTTP helper runs directly, and the caller's
    // signal aborts the request for real.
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

  async verifyStepUpChallenge(
    bearerToken: string,
    code: string,
  ): Promise<RetainedStepUpVerifyFetchResult> {
    const result = await verifyStepUpChallengeViaHttp(
      this.authnBaseUrl,
      bearerToken,
      code,
    );
    if (result.kind === "ok") {
      this.retainedStepUpCredential = {
        accessToken: result.response.access_token,
        expiresAtMs:
          Date.now() +
          Math.max(
            0,
            result.response.expires_in * 1_000 - STEP_UP_EXPIRY_SKEW_MS,
          ),
      };
    }
    // Only expiry metadata crosses back out; the bearer stays in here.
    return toRetainedStepUpVerifyResult(result);
  }

  /**
   * Self-nulls on expiry so a dead credential is never re-sent, matching the
   * desktop closure and `MockRunnerHost` - the three must not drift.
   */
  private activeRetainedStepUpToken(): string | null {
    if (this.retainedStepUpCredential === null) {
      return null;
    }
    if (this.retainedStepUpCredential.expiresAtMs <= Date.now()) {
      this.retainedStepUpCredential = null;
      return null;
    }
    return this.retainedStepUpCredential.accessToken;
  }

  updateHostVersionPolicy(
    bearerToken: string,
    hostId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<UpdateHostVersionPolicyFetchResult> {
    // Addresses any registered host by id, not a local one, so the phone can
    // drive it the same as any other shell.
    return updateHostVersionPolicyViaHttp(
      this.authnBaseUrl,
      bearerToken,
      hostId,
      input,
    );
  }

  readHostOwnership(
    bearer: string,
    hostId: string,
  ): Promise<HostOwnershipResult> {
    return readHostOwnershipViaHttp(this.authnBaseUrl, bearer, hostId);
  }

  listTeamComputers(
    bearer: string,
    environmentId: string,
  ): Promise<TeamComputersResult> {
    return listTeamComputersViaHttp(this.authnBaseUrl, bearer, environmentId);
  }
  mintTeamComputerInstallToken(
    bearerToken: string,
    environmentId: string,
  ): Promise<TeamComputerInstallTokenResult> {
    return mintTeamComputerInstallTokenViaHttp(
      this.authnBaseUrl,
      bearerToken,
      environmentId,
    );
  }

  releaseTeamComputer(
    bearer: string,
    hostId: string,
    environmentId: string,
  ): Promise<TeamComputerReleaseResult> {
    return releaseTeamComputerViaHttp(
      this.authnBaseUrl,
      bearer,
      hostId,
      environmentId,
    );
  }

  deregisterHostFromAccount(
    bearerToken: string,
    hostId: string,
  ): Promise<DeregisterHostFetchResult> {
    // Registry-only write, same vantage as the version policy above: the
    // phone talks to authn directly (no Electron-main CORS detour) and can
    // remove any registered host by id.
    return deregisterHostViaHttp(this.authnBaseUrl, bearerToken, hostId);
  }

  // The sandbox control plane, from the phone directly: `fetch` is patched by
  // CapacitorHttp, so traycer-server's CORS allow-list does not apply.
  private sandboxSetupBuildCalls(): SandboxSetupBuildCalls {
    return createSandboxSetupBuildCalls(
      this.serverBaseUrl,
      this.iapProxyToken,
      nativeEnvironmentTransport,
    );
  }

  listSandboxSetupBuilds: SandboxSetupBuildCalls["listSandboxSetupBuilds"] = (
    bearer,
    environmentId,
  ) =>
    this.sandboxSetupBuildCalls().listSandboxSetupBuilds(bearer, environmentId);

  readSandboxSetupBuildLog: SandboxSetupBuildCalls["readSandboxSetupBuildLog"] =
    (bearer, environmentId, buildId, before) =>
      this.sandboxSetupBuildCalls().readSandboxSetupBuildLog(
        bearer,
        environmentId,
        buildId,
        before,
      );

  rebuildSandboxSetup: SandboxSetupBuildCalls["rebuildSandboxSetup"] = (
    bearer,
    environmentId,
    approval,
  ) =>
    this.sandboxSetupBuildCalls().rebuildSandboxSetup(
      bearer,
      environmentId,
      approval,
    );

  cancelSandboxSetupBuild: SandboxSetupBuildCalls["cancelSandboxSetupBuild"] = (
    bearer,
    environmentId,
    approval,
  ) =>
    this.sandboxSetupBuildCalls().cancelSandboxSetupBuild(
      bearer,
      environmentId,
      approval,
    );

  useSandboxSetupBuild: SandboxSetupBuildCalls["useSandboxSetupBuild"] = (
    bearer,
    environmentId,
    buildId,
    turnOnCount,
  ) =>
    this.sandboxSetupBuildCalls().useSandboxSetupBuild(
      bearer,
      environmentId,
      buildId,
      turnOnCount,
    );

  private sandboxSendId = 0;
  private readonly preparedProxies = new Map<number, string | null>();
  readonly sandboxListTransport: SandboxListTransport = {
    inProcess: {
      reader: this.listChecks,
      capture: (userId, bearer) => {
        const version = this.mobileTokenStore.credentialVersion();
        return () =>
          this.mobileTokenStore.credentialVersion() === version &&
          this.mobileTokenStore.matches(userId, bearer);
      },
    },
    prepare: async () => {
      const proxy = await this.iapProxyToken();
      const id = ++this.sandboxSendId;
      this.preparedProxies.set(id, proxy);
      return { id, serverBaseUrl: this.serverBaseUrl };
    },
    send: async (id, request) => {
      const proxy = this.preparedProxies.get(id);
      if (proxy === undefined) throw new Error("Sandbox list request expired");
      this.preparedProxies.delete(id);
      return exchangeSandboxList(this.serverBaseUrl, proxy, request);
    },
    finish: async (id, outcome) => {
      this.preparedProxies.delete(id);
      if (outcome === "accept-whole") listVolume.note("sandboxes", "fallbacks");
      if (outcome !== "discard") listVolume.note("sandboxes", "accepted");
    },
  };

  async listSandboxes(
    bearerToken: string,
    read: ListRead | void,
  ): Promise<SandboxListFetchResult> {
    return listSandboxesViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      read ?? "phone-directory:user-action",
    );
  }

  // Through the native request that follows no redirect, as the
  // environment calls go, rather than the patched `fetch`.
  async listEnvironments(
    bearerToken: string,
  ): Promise<EnvironmentDirectoryResult> {
    return listEnvironmentsViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      nativeEnvironmentTransport,
    );
  }

  async saveAutoPolicy(
    bearerToken: string,
    body: string,
  ): Promise<AutoPolicySaveResult> {
    return saveAutoPolicyViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      nativeEnvironmentTransport,
      body,
    );
  }

  async attachTaskEnvironment(
    bearerToken: string,
    request: TaskEnvironmentAttachmentRequest,
  ): Promise<TaskEnvironmentAttachmentResult> {
    return attachTaskEnvironmentViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      nativeEnvironmentTransport,
      request,
    );
  }

  async botConnectorSettings(
    bearerToken: string,
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    return botConnectorSettingsViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      nativeEnvironmentTransport,
      request,
    );
  }

  async taskMove(
    bearerToken: string,
    call: TaskMoveCall,
  ): Promise<TaskMoveResult> {
    return taskMoveViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      nativeEnvironmentTransport,
      call,
    );
  }

  async skillsRequest(
    bearerToken: string,
    route: SkillsRoute,
    body: object,
  ): Promise<SkillsRequestResult> {
    return skillsRequestViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      nativeEnvironmentTransport,
      route,
      body,
    );
  }
  async a2aReviewRequest(
    bearerToken: string,
    route: A2aReviewRoute,
    body: object,
  ): Promise<A2aReviewRequestResult> {
    return a2aReviewRequestViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      nativeEnvironmentTransport,
      route,
      body,
    );
  }

  async getSandboxCosts(
    bearerToken: string,
    timezone: string | null,
  ): Promise<SandboxCostsFetchResult> {
    const stored = await this.tokenStore.get();
    if (stored === null || stored.token !== bearerToken)
      return { kind: "unauthorized" };
    const userId = stored.user.id;
    const principal = {
      userId,
      bearerToken,
      isCurrent: async () => {
        const current = await this.tokenStore.get();
        return current?.token === bearerToken && current.user.id === userId;
      },
    };
    return Capacitor.isNativePlatform()
      ? readSandboxCostsForAccount(
          this.serverBaseUrl,
          await this.iapProxyToken(),
          principal,
          timezone,
        )
      : readBrowserSandboxCostsForAccount(
          this.serverBaseUrl,
          principal,
          timezone,
        );
  }

  async getSandboxCost(
    bearerToken: string,
    sandboxId: string,
    timezone: string | null,
  ): Promise<SandboxCostFetchResult> {
    return fetchSandboxCostViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      sandboxId,
      timezone,
    );
  }

  async getSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxFetchResult> {
    return fetchSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      sandboxId,
    );
  }

  async getSandboxCatalogue(
    bearerToken: string,
    context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult> {
    return fetchSandboxCatalogueViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      context,
    );
  }

  async getTraycerModels(
    bearerToken: string,
  ): Promise<TraycerModelsFetchResult> {
    return fetchTraycerModelsViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
    );
  }

  // The read and cleared state of the Traycer notifications the phone shows,
  // from the person's own feed, whatever computer the phone is connected to.
  async getNotificationEntryStates(
    bearerToken: string,
    entryIds: readonly string[],
  ): Promise<NotificationEntryStatesFetchResult> {
    return fetchNotificationEntryStatesViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      entryIds,
    );
  }

  async getVoiceAvailability(
    bearerToken: string,
  ): Promise<VoiceAvailabilityFetchResult> {
    return voiceSessionsAvailabilityViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
    );
  }

  async mintVoiceSession(
    bearerToken: string,
    request: VoiceSessionMintRequest,
  ): Promise<VoiceSessionMintFetchResult> {
    return voiceSessionsMintViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      request,
    );
  }

  async answerVoiceCard(
    bearerToken: string,
    voiceSessionId: string,
    request: VoiceAnswerRequest,
  ): Promise<VoiceAnswerFetchResult> {
    return voiceSessionsAnswerViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      voiceSessionId,
      request,
    );
  }

  async endVoiceSession(
    bearerToken: string,
    voiceSessionId: string,
  ): Promise<VoiceSessionEndFetchResult> {
    return voiceSessionsEndViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      voiceSessionId,
    );
  }

  setVoiceSessionLive(live: boolean): Promise<void> {
    // The phone has one window and no close, so nothing keeps a live session
    // alive here; its background edge ends one (`onSystemSuspended`). Live is
    // when the OS interruptions are watched.
    return this.voiceAudio?.setLive(live) ?? Promise.resolve();
  }

  setVoiceSessionIndicator(indicator: VoiceSessionIndicator): Promise<void> {
    // No menu-bar or notification-area item on the phone.
    void indicator;
    return Promise.resolve();
  }

  reportVisibleScreen(screen: VisibleScreen): void {
    approveVisibleScreen(screen);
  }

  async createSandbox(
    bearerToken: string,
    request: SandboxCreateRequest,
  ): Promise<SandboxCreateFetchResult> {
    return createSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      request,
    );
  }

  async destroySandbox(
    bearerToken: string,
    sandboxId: string,
    onlyIfIdle: SandboxDestroyGuard,
    answerOnceRecorded: boolean | void,
  ): Promise<SandboxVerbFetchResult> {
    return destroySandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      sandboxId,
      onlyIfIdle,
      answerOnceRecorded,
    );
  }

  async patchSandbox(
    bearerToken: string,
    sandboxId: string,
    request: SandboxPatchRequest,
  ): Promise<SandboxVerbFetchResult> {
    return patchSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      sandboxId,
      request,
    );
  }

  async updateSandboxVersionPolicy(
    bearerToken: string,
    sandboxId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<SandboxVersionPolicyFetchResult> {
    return updateSandboxVersionPolicyViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      sandboxId,
      input,
    );
  }

  async keepSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxVerbFetchResult> {
    return keepSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      sandboxId,
    );
  }

  async runSandboxVerb(
    bearerToken: string,
    sandboxId: string,
    verb: SandboxLifecycleVerb,
    gesture: SandboxVerbGesture | null,
    timeoutMs: number,
    waitForCapacity: boolean | void,
    answerOnceRecorded: boolean | void,
    force: boolean | void,
  ): Promise<SandboxLifecycleVerbFetchResult> {
    return runSandboxVerbViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      sandboxId,
      verb,
      gesture,
      timeoutMs,
      waitForCapacity,
      answerOnceRecorded,
      force,
    );
  }

  supportsCapacityWait(): boolean {
    return true;
  }

  async cancelSandboxWake(
    bearerToken: string,
    sandboxId: string,
    operationId: string,
  ): Promise<SandboxCancelWakeFetchResult> {
    return cancelSandboxWakeViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      sandboxId,
      operationId,
      null,
    );
  }

  async getSandboxAutomation(
    bearerToken: string,
    environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult> {
    return getSandboxAutomationViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      environmentId,
    );
  }

  async openSandboxAutomation(
    bearerToken: string,
    target: SandboxAutomationOpenTarget | null,
  ): Promise<SandboxAutomationOpenFetchResult> {
    return openSandboxAutomationViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.iapProxyToken(),
      target,
    );
  }

  getSandboxGrants(
    bearerToken: string,
    environmentId: string | null,
    hostId: string,
  ): Promise<SandboxGrantsFetchResult> {
    return fetchSandboxGrantsViaHttp(
      this.authnBaseUrl,
      bearerToken,
      environmentId,
      hostId,
    );
  }

  getTeamEnvironment(
    bearerToken: string,
    teamId: string,
  ): Promise<TeamEnvironmentFetchResult> {
    return fetchTeamEnvironmentViaHttp(this.authnBaseUrl, bearerToken, teamId);
  }

  replaceEnvironmentApiKey(
    bearerToken: string,
    request: EnvironmentApiKeyReplaceRequest,
  ): Promise<EnvironmentApiKeyReplaceResult> {
    return replaceEnvironmentApiKeyViaHttp(
      this.authnBaseUrl,
      bearerToken,
      request,
    );
  }

  getEnvironmentProviders(
    bearerToken: string,
    environmentId: string,
  ): Promise<EnvironmentProvidersFetchResult> {
    return fetchEnvironmentProvidersViaHttp(
      this.authnBaseUrl,
      bearerToken,
      environmentId,
    );
  }

  async getLastKnownLocalHostId(): Promise<string | null> {
    // A phone never runs a host, so there is no pid metadata to read and no
    // "my own host, currently down" case to disambiguate.
    return null;
  }

  async openExternalLink(url: string): Promise<void> {
    // The sign-in approval page goes to the in-app auth sheet (see
    // `auth-sheet.ts`): the OS web-auth surface that shares the browser's
    // cookies, password manager and passkeys and intercepts the return link
    // itself. It is recognised by URL because the shared AuthService opens it
    // through this same method, and the device-flow host owns the live
    // attempt's URL - nothing in gui-app has to know the phone does this.
    if (this.authSheet !== null && this.deviceFlow.isLiveVerificationUrl(url)) {
      if (await this.authSheet.open(url)) {
        return;
      }
      // The OS refused to present the sheet; the browser app still works.
    }
    // Every other link opens in the system default browser, NOT an in-app
    // SFSafariViewController sheet: since iOS 11 that sheet gets an
    // app-isolated cookie jar, so a GitHub or Google link there opens signed
    // out. The user's own browser brings their sessions.
    await AppLauncher.openUrl({ url });
  }

  async getRegisteredUrlSchemes(
    schemes: readonly string[],
  ): Promise<readonly string[]> {
    if (!schemes.includes(TELEGRAM_SCHEME)) return [];
    const { value } = await AppLauncher.canOpenUrl({
      url: `${TELEGRAM_SCHEME}://resolve`,
    });
    return value ? [TELEGRAM_SCHEME] : [];
  }

  async requestMicrophoneAccess(): Promise<MicrophoneAccessStatus> {
    return this.voiceAudio === null
      ? "granted"
      : this.voiceAudio.requestAccess();
  }

  async openMicrophoneSettings(): Promise<void> {
    await this.voiceAudio?.openSettings();
  }

  async openFullDiskAccessSettings(): Promise<void> {
    // No Full Disk Access pane, and no login import, on mobile.
  }

  get connectorReturnScheme(): string | null {
    return this.connectorReturns?.connectorReturnScheme ?? null;
  }

  onConnectorReturn(
    handler: (delivery: ConnectorReturnDelivery) => void,
  ): Disposable {
    return this.connectorReturns?.onConnectorReturn(handler) ?? disposable();
  }

  onConnectorLink(handler: (link: ConnectorLink) => void): Disposable {
    return this.connectorLinks?.onConnectorLink(handler) ?? disposable();
  }

  onConnectorAppLink(handler: (link: ConnectorAppLink) => void): Disposable {
    return this.connectorAppLinks?.onConnectorAppLink(handler) ?? disposable();
  }

  onAuthCallback(handler: () => void): Disposable {
    // The browser-return signal is payload-free (see
    // `IRunnerHost.onAuthCallback`): the `traycer://auth/callback` link the
    // approval page fires carries nothing, and the token always arrives
    // through the device-flow poll. Two sources feed it here. The
    // foreground-resume edge covers the browser-app round trip and the manual
    // return - the user switching back by hand after the manual-code page,
    // where no link fires at all. The auth sheet adds its own edges, because
    // under it the app never backgrounds: its completion on iOS, and the
    // return link's `appUrlOpen` on Android - see `MobileAuthSheet.onReturn`.
    // (The link-login deep link, which DOES carry a payload, is
    // `link-login-deep-links.ts`.) A signal with no in-flight attempt is a
    // no-op in the consumer (`AuthService.handleReturnSignal` only collapses
    // an active poll wait).
    const resume = this.systemResume.subscribe(handler);
    const sheet = this.authSheet?.onReturn(handler) ?? null;
    return {
      dispose: () => {
        resume.dispose();
        sheet?.dispose();
      },
    };
  }

  onLocalHostChange(
    handler: (snapshot: LocalHostSnapshot | null) => void,
  ): Disposable {
    handler(null);
    return disposable();
  }

  onLocalHostUnresponsive(
    handler: (state: LocalHostUnresponsive | null) => void,
  ): Disposable {
    handler(null);
    return disposable();
  }

  onSystemResumed(handler: (event: SystemResumeEvent) => void): Disposable {
    return this.systemResume.subscribe(handler);
  }

  onSystemSuspended(handler: (cause: SystemSuspendCause) => void): Disposable {
    // The same background edge the resume is paired with, so the screen lock
    // and an app switch end a voice session and a transient overlay (Control
    // Center, a permission prompt) does not. Interruptions come from the OS
    // audio session, and only while a session is live.
    const background = this.systemResume.subscribeBackground(() =>
      handler("background"),
    );
    const interrupted =
      this.voiceAudio?.onInterrupted(() => handler("interrupted")) ?? null;
    return {
      dispose: () => {
        background.dispose();
        interrupted?.dispose();
      },
    };
  }

  onVoiceTrayAction(handler: (action: VoiceTrayAction) => void): Disposable {
    // No voice item on the phone, so no action ever comes from one.
    void handler;
    return disposable();
  }

  onNetworkPathChanged(handler: () => void): Disposable {
    return this.networkPath.subscribe(handler);
  }

  async requestHostRespawn(): Promise<HostRestartRequestResult> {
    // Nothing on the phone can restart a host: the machine running it owns its
    // lifecycle. `declined` carries that back as a normal outcome the calling
    // surface renders - the lane never rejects.
    return {
      kind: "declined",
      message: "Restart this host from the machine running it.",
    };
  }

  async forceRestartUnresponsiveHost(): Promise<HostRestartRequestResult> {
    // The phone runs no local host, so it never offers this restart.
    return this.requestHostRespawn();
  }
}

// The client kind this app signs in as. It labels the minted session on the
// sessions page, keys the approval-page copy, and gates push-token
// registration. The cloud /device page fires the return-to-app deep link for
// either kind, so `return_scheme` behaves the same both ways. Every authn
// deployment accepts it, so every environment sends the honest kind.
const DEVICE_FLOW_CLIENT_ID: DeviceClientId = "mobile";

class MobileDeviceFlowHost implements IDeviceFlowHost {
  private liveSession: MobileDeviceFlowSession | null = null;

  constructor(
    private readonly authnBaseUrl: string,
    private readonly hostLabel: string,
    private readonly returnScheme: string | null,
    private readonly authSheet: MobileAuthSheet | null,
  ) {}

  async start(): Promise<DeviceFlowSession | null> {
    const authorization = await startDeviceAuthorization(
      this.authnBaseUrl,
      { clientId: DEVICE_FLOW_CLIENT_ID, hostLabel: this.hostLabel },
      { signal: undefined, timeoutMs: DEFAULT_DEVICE_REQUEST_TIMEOUT_MS },
    );
    if (authorization.kind !== "started") {
      return null;
    }
    const session = new MobileDeviceFlowSession(
      this.authnBaseUrl,
      authorization,
      this.returnScheme,
      this.authSheet,
    );
    this.liveSession = session;
    return session;
  }

  /**
   * Whether `url` is the pre-filled approval page of the attempt in flight -
   * the one URL that belongs in the in-app auth sheet. The GUI opens it once
   * at sign-in and again from its "Open approval page" button, both through
   * `openExternalLink`.
   */
  isLiveVerificationUrl(url: string): boolean {
    const session = this.liveSession;
    return (
      session !== null &&
      session.isLive &&
      url === session.authorization.verificationUriComplete
    );
  }
}

class MobileDeviceFlowSession implements DeviceFlowSession {
  readonly authorization: DeviceFlowAuthorization;
  private readonly abortController = new AbortController();
  private readonly handlers = new Set<(result: DeviceFlowResult) => void>();
  private settledResult: DeviceFlowResult | null = null;
  private wakePoll: (() => void) | null = null;

  constructor(
    private readonly authnBaseUrl: string,
    private readonly started: Extract<
      DeviceAuthorizationResult,
      { kind: "started" }
    >,
    returnScheme: string | null,
    private readonly authSheet: MobileAuthSheet | null,
  ) {
    this.authorization = {
      userCode: started.userCode,
      // Desktop parity: the short display URI stays clean for manual entry;
      // only the pre-filled URL the shell opens carries the return scheme.
      verificationUri: started.verificationUri,
      verificationUriComplete:
        returnScheme === null
          ? started.verificationUriComplete
          : withReturnScheme(started.verificationUriComplete, returnScheme),
      expiresInSeconds: started.expiresInSeconds,
      intervalSeconds: started.intervalSeconds,
    };
    void this.run();
  }

  onResult(handler: (result: DeviceFlowResult) => void): Disposable {
    if (this.settledResult !== null) {
      handler(this.settledResult);
      return disposable();
    }
    this.handlers.add(handler);
    return {
      dispose: () => {
        this.handlers.delete(handler);
      },
    };
  }

  pollNow(): void {
    this.wakePoll?.();
  }

  /** Whether this attempt can still be approved: neither settled nor cancelled. */
  get isLive(): boolean {
    return this.settledResult === null && !this.abortController.signal.aborted;
  }

  cancel(): void {
    this.abortController.abort();
    this.wakePoll?.();
    this.handlers.clear();
    // The attempt is over (superseded, timed out, or signed out); a sheet
    // left up would cover an app that has already moved on.
    this.authSheet?.close();
  }

  private async run(): Promise<void> {
    let schedule: DevicePollSchedule = createPollSchedule({
      intervalSeconds: this.started.intervalSeconds,
      expiresInSeconds: this.started.expiresInSeconds,
      startedAtMs: Date.now(),
    });
    while (!this.abortController.signal.aborted) {
      if (isDeviceExpired(schedule, Date.now())) {
        this.settle({ kind: "expired" });
        return;
      }
      const poll = await pollDeviceToken(
        this.authnBaseUrl,
        this.started.deviceCode,
        DEVICE_FLOW_CLIENT_ID,
        {
          signal: this.abortController.signal,
          timeoutMs: DEFAULT_DEVICE_REQUEST_TIMEOUT_MS,
        },
      );
      if (this.abortController.signal.aborted) {
        return;
      }
      switch (poll.kind) {
        case "authorized":
          this.settle({
            kind: "authorized",
            token: poll.token,
            refreshToken: poll.refreshToken,
          });
          return;
        case "access-denied":
          this.settle({ kind: "denied" });
          return;
        case "expired":
          this.settle({ kind: "expired" });
          return;
        case "invalid":
          this.settle({ kind: "error" });
          return;
        case "slow-down":
          schedule = applySlowDown(schedule, poll.retryAfterSeconds);
          break;
        case "authorization-pending":
          // Desktop parity: an accepted poll means the pacing is compliant
          // again, so any earlier slow_down widening must not outlive the
          // violation (see `resetPollInterval` - especially costly here, where
          // the foreground-resume nudge may poll one interval early).
          schedule = resetPollInterval(schedule);
          break;
        case "network-error":
          break;
      }
      await this.waitForNextPoll(schedule.intervalMs);
    }
  }

  private waitForNextPoll(intervalMs: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.abortController.signal.removeEventListener("abort", finish);
        if (this.wakePoll === finish) {
          this.wakePoll = null;
        }
        resolve();
      };
      const timer = setTimeout(finish, intervalMs);
      this.wakePoll = finish;
      this.abortController.signal.addEventListener("abort", finish, {
        once: true,
      });
    });
  }

  private settle(result: DeviceFlowResult): void {
    if (this.settledResult !== null || this.abortController.signal.aborted) {
      return;
    }
    this.settledResult = result;
    for (const handler of this.handlers) {
      handler(result);
    }
    this.handlers.clear();
    // A sheet still up over a settled attempt has nothing left to show: the
    // approval was observed by the poll, or the code it displays is dead. A
    // denial stays - that page is where the user reads what happened.
    if (result.kind === "authorized" || result.kind === "expired") {
      this.authSheet?.close();
    }
  }
}

// Must not be "traycer.token"/"traycer.refresh-token": AuthService owns those
// as the retired legacy per-window slots and wipes them at startup after its
// migration pre-step, which would destroy this store's credentials.
const MOBILE_TOKEN_STORE_KEY = "traycer.credentials";
const MOBILE_HOST_TOKENS_KEY = "traycer.host-tokens";
const MISSING_STORAGE_ITEM = "Item with given key does not exist";

function buildSecureStorage(): ISecureStorage {
  return {
    get: async (key) => {
      const keys = await SecureStoragePlugin.keys();
      if (!keys.value.includes(key)) return null;
      return SecureStoragePlugin.get({ key })
        .then((result) => result.value)
        .catch((error: unknown) => {
          // Android 0.15 evicts an entry it cannot decrypt and reports it
          // missing. iOS reports errSecDecode for unreadable data. Leave
          // transient failures (including a locked keychain) retryable.
          if (isMissingStorageItem(error) || isUnreadableStorageItem(error)) {
            return null;
          }
          throw error;
        });
    },
    set: async (key, value) => {
      await SecureStoragePlugin.set({ key, value });
    },
    delete: async (key) => {
      const keys = await SecureStoragePlugin.keys();
      if (!keys.value.includes(key)) return;
      await SecureStoragePlugin.remove({ key }).catch((error: unknown) => {
        if (!isMissingStorageItem(error)) throw error;
      });
    },
  };
}

function isUnreadableStorageItem(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // A malformed Android preference can fail Base64 decoding before
  // decryption. Neither case calls for deleting anything from JS.
  return (
    error.message === "bad base-64" ||
    ("code" in error && error.code === "-26275")
  );
}

function isMissingStorageItem(error: unknown): boolean {
  return error instanceof Error && error.message.includes(MISSING_STORAGE_ITEM);
}

/**
 * Secure-storage-backed `ITokenStore` holding the full `StoredCredentials`
 * JSON under a single key. Mirrors the shared mock's rotate/migration
 * semantics (same guards, real HTTP refresh) - the installed app has a single
 * JS runtime and no shared credentials file, so there is no cross-process
 * lock; the sequential guards inside `rotate` are the whole protocol, with the
 * saved rotation code (`rotation-code.ts`) covering a lost reply. For the
 * same reason this store's own writes are the only changes to its item, so the
 * item is read from storage once per process and served from memory after
 * that: on Android every read decrypts it block by block with the keystore
 * key. The dev entry served to a plain browser tab is the exception: there the
 * plugin keeps the item in `localStorage`, which every tab of the origin
 * shares, and each tab keeps its own copy, so a sign-in, refresh or sign-out
 * in one tab is not seen by another until that tab reloads.
 */
class MobileTokenStore implements ITokenStore {
  readonly hostTokens: IdentifyingHostTokenSource;
  readonly connectorReturnStore: MobileConnectorReturnStore;
  private readonly listeners = new Set<(change: TokenStoreChange) => void>();
  private readonly commitListeners = new Set<
    (commit: CredentialCommit) => void
  >();
  private readonly rotationCodes = new RotationCodeStore();
  private revision = 0;
  private commitSeq = 0;
  private committedCredentialVersion = 0;
  /**
   * The stored credential as this process last read or wrote it. Readers that
   * arrive while the first storage read is in flight share it. Every write and
   * delete reads through here first, so it waits for that read and then
   * replaces the value once its own storage call resolves. `null` means storage
   * must be read: before the first read, and after a read, write or delete
   * that threw, when what storage holds is unknown.
   */
  private cachedCredential: Promise<StoredCredentials | null> | null = null;
  // The resolved value of that same promise. A conditional send must
  // establish ownership synchronously, before attaching the list proof.
  private resolvedCredential: StoredCredentials | null = null;
  /**
   * Every write, delete and announced read runs on this chain in call order,
   * so each commit's sequence number and value are those of the write that
   * resolved, never of a read that started earlier and resolved later.
   */
  private chain: Promise<void> = Promise.resolve();
  private beforeDestructiveChange:
    | ((current: StoredCredentials) => Promise<void>)
    | null = null;

  constructor(
    private readonly secureStorage: ISecureStorage,
    private readonly authnBaseUrl: string,
    private readonly onSignInEnded: (() => void) | null,
  ) {
    this.hostTokens = createHostTokenSource({
      persistence: createSecureStorageHostTokenPersistence(
        secureStorage,
        MOBILE_HOST_TOKENS_KEY,
        (run) => this.serialize(async () => run(await this.get())),
      ),
      mint: (hostId, signInToken, signal) =>
        mintHostTokenViaHttp(authnBaseUrl, hostId, signInToken, signal),
      signIn: null,
      now: Date.now,
    });
    this.connectorReturnStore = new MobileConnectorReturnStore(
      authnBaseUrl,
      (run) => this.serialize(async () => run(await this.get())),
    );
  }

  subscribeSignInStorageLow(): Disposable {
    return { dispose: () => undefined };
  }

  getSignInStorageLow(): Promise<boolean> {
    return Promise.resolve(false);
  }

  credentialVersion(): number {
    return this.committedCredentialVersion;
  }

  /** The sign-in this store holds, once it has read it. */
  signedIn(): { readonly userId: string; readonly bearer: string } | null {
    const held = this.resolvedCredential;
    return held && { userId: held.user.id, bearer: held.token };
  }

  matches(userId: string | null, bearer: string): boolean {
    return (
      this.resolvedCredential?.user.id === userId &&
      this.resolvedCredential.token === bearer
    );
  }

  async get(): Promise<StoredCredentials | null> {
    if (this.cachedCredential === null) {
      const read = this.secureStorage
        .get(MOBILE_TOKEN_STORE_KEY)
        .then((value) => {
          const stored = parseStoredCredentials(value);
          this.resolvedCredential = stored;
          return stored;
        })
        .catch((error: unknown) => {
          if (this.cachedCredential === read) this.cachedCredential = null;
          throw error;
        });
      this.cachedCredential = read;
    }
    return this.cachedCredential;
  }

  async signIn(
    tokens: StoredAuthTokens,
    identity: StoredCredentialsIdentity,
  ): Promise<SignInSaveResult> {
    await this.write(
      {
        token: tokens.token,
        refreshToken: tokens.refreshToken,
        savedAt: new Date().toISOString(),
        user: identity,
      },
      null,
    );
    return "saved";
  }

  async rotate(expected: {
    readonly userId: string;
    readonly token: string;
  }): Promise<TokenRotateResult> {
    const stored = await this.get();
    if (stored === null) {
      return {
        outcome: "deleted",
        pair: null,
        diskPressure: null,
        rejection: null,
      };
    }
    if (stored.user.id !== expected.userId) {
      return {
        outcome: "user-mismatch",
        pair: stored,
        diskPressure: null,
        rejection: null,
      };
    }
    if (stored.token !== expected.token) {
      return {
        outcome: "superseded",
        pair: stored,
        diskPressure: null,
        rejection: null,
      };
    }
    const stillStored = (current: StoredCredentials | null): boolean =>
      current !== null &&
      current.user.id === stored.user.id &&
      current.token === stored.token;
    const refreshed = await this.refreshUnlessRefused(stored, stillStored);
    if (refreshed === null) return this.overtakenRotation(expected.userId);
    if (refreshed.kind === "network-error") {
      return {
        outcome: "refresh-network",
        pair: null,
        diskPressure: null,
        rejection: null,
      };
    }
    if (refreshed.kind === "rejected") {
      // Carried through rather than collapsed. `refreshOnceAbortable` already
      // knows WHAT the rejection was about - 403/404 is a statement about the
      // ACCOUNT, 400/401 about the TOKEN - and that distinction is only
      // knowable at the HTTP boundary. Collapsing it here would land the
      // renderer three layers up with no way to decide whether to keep serving
      // this device's own epics from disk, which is the defect the split
      // exists to fix.
      return {
        outcome:
          refreshed.rejection.kind === "account"
            ? "refresh-rejected-account"
            : "refresh-rejected-credential",
        pair: null,
        diskPressure: null,
        rejection: refreshed.rejection,
      };
    }
    const next: StoredCredentials = {
      ...stored,
      token: refreshed.token,
      refreshToken: refreshed.refreshToken,
      savedAt: new Date().toISOString(),
    };
    // The refresh was a network round trip: a sign-out or another sign-in may
    // have committed meanwhile. The rotated pair is written only over the
    // exact pair it rotated, re-checked on the chain immediately before the
    // write, so an old completion can never bring a signed-out login back.
    const written = await this.write(next, stillStored);
    if (!written) {
      return this.overtakenRotation(expected.userId);
    }
    return {
      outcome: "applied",
      pair: next,
      diskPressure: null,
      rejection: null,
    };
  }

  /** The answer to a rotation whose pair is no longer the stored one. */
  private async overtakenRotation(userId: string): Promise<TokenRotateResult> {
    const now = await this.get();
    if (now === null) {
      return {
        outcome: "deleted",
        pair: null,
        diskPressure: null,
        rejection: null,
      };
    }
    return {
      outcome: now.user.id === userId ? "superseded" : "user-mismatch",
      pair: now,
      diskPressure: null,
      rejection: null,
    };
  }

  // Keep network I/O outside the storage chain. An explicit refusal belongs
  // only to the attempted credential, even if sign-in won during the request.
  private async refreshUnlessRefused(
    pair: StoredAuthTokens,
    guard: (current: StoredCredentials | null) => boolean,
  ): Promise<AuthTokenRefreshResult | null> {
    const intent = await this.serialize(async () => {
      if (!guard(await this.get())) return null;
      return this.rotationCodes.loadOrCreate(pair.refreshToken);
    });
    if (intent === null) return null;
    if (intent.refused !== undefined) {
      return {
        kind: "rejected",
        rejection: { kind: "credential", revocation: intent.refused },
      };
    }
    const result = await refreshOnceAbortable({
      authnBaseUrl: this.authnBaseUrl,
      token: pair.token,
      refreshToken: pair.refreshToken,
      rotationCode: intent.rotationCode,
      clientKind: null,
      signal: null,
    });
    if (
      result.kind === "rejected" &&
      result.needsReauth &&
      result.rejection.kind === "credential"
    ) {
      const { revocation } = result.rejection;
      await this.serialize(async () => {
        if (guard(await this.get()))
          await this.rotationCodes.refuse(intent.rotationCode, revocation);
      });
    }
    return result;
  }

  delete(expectedToken: string | null | undefined): Promise<"kept" | void> {
    return this.serialize(async () => {
      const current = await this.get();
      if (
        expectedToken !== undefined &&
        (current?.token ?? null) !== expectedToken
      )
        return "kept";
      await this.removeStoredCredential(current);
    });
  }

  // Single-window store: no cross-process writers exist on mobile, so a
  // read-compare-delete on the chain is already the store's own authority.
  async deleteIfToken(expectedToken: string): Promise<"deleted" | "kept"> {
    return this.serialize(async () => {
      const stored = await this.get();
      if (stored === null || stored.token !== expectedToken) {
        return "kept";
      }
      await this.removeStoredCredential(stored);
      return "deleted";
    });
  }

  deleteIfAccount(
    accountId: string,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion> {
    return this.serialize(async () => {
      const stored = await this.get();
      if (
        expectedToken !== undefined &&
        (stored?.token ?? null) !== expectedToken
      )
        return { kind: "kept", credentials: stored };
      if (stored === null) return { kind: "absent" };
      if (stored.user.id !== accountId) {
        return { kind: "kept", credentials: stored };
      }
      await this.removeStoredCredential(stored);
      return {
        kind: "deleted",
        accountId: stored.user.id,
        token: stored.token,
        refreshToken: stored.refreshToken,
      };
    });
  }

  private async removeStoredCredential(
    current: StoredCredentials | null,
  ): Promise<void> {
    if (current !== null) await this.prepareDestructiveChange(current);
    try {
      await this.secureStorage.delete(MOBILE_TOKEN_STORE_KEY);
    } catch (error) {
      this.cachedCredential = null;
      this.resolvedCredential = null;
      throw error;
    }
    this.cachedCredential = Promise.resolve(null);
    this.resolvedCredential = null;
    this.onSignInEnded?.();
    this.commit(null, true);
    if (current !== null) await this.retireHostTokens(current);
    await this.rotationCodes.forget();
    await this.connectorReturnStore.endSession();
  }

  subscribe(listener: (change: TokenStoreChange) => void): Disposable {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  /**
   * Every committed credential state, in commit order, with the value the
   * commit wrote (push registration's native transitions,
   * `push-registration.ts`).
   */
  subscribeCommits(listener: (commit: CredentialCommit) => void): Disposable {
    this.commitListeners.add(listener);
    return {
      dispose: () => {
        this.commitListeners.delete(listener);
      },
    };
  }

  /**
   * Announces the stored state as a commit, on the chain: startup
   * reconciliation, ordered against every write that follows it.
   */
  announceCurrent(): Promise<void> {
    return this.serialize(async () => {
      // A read, not a change: commit listeners hear it, the change feed not.
      this.commit(await this.get(), false);
    });
  }

  /**
   * Runs before a delete, or a write that replaces one login with another,
   * with the login about to go: push registration stages that login's
   * sign-out cleanup ahead of the change. A failure never blocks the change.
   */
  setBeforeDestructiveChange(
    hook: ((current: StoredCredentials) => Promise<void>) | null,
  ): void {
    this.beforeDestructiveChange = hook;
  }

  async migrateLegacyCredentials(
    legacy: StoredAuthTokens,
  ): Promise<CredentialsMigrationOutcome> {
    // Same branches as the shared mock: an existing credential wins, an
    // absent one adopts the spent legacy pair after a real probe + refresh.
    // The empty state is read on the chain with its commit number, so any
    // commit meanwhile (a sign-in, and a sign-out after it) wins below.
    const start = await this.serialize(async () => ({
      existing: await this.get(),
      seq: this.commitSeq,
    }));
    if (start.existing !== null) {
      return "file-wins";
    }
    const probe = await validateAuthTokenIdentityAccessOnceAbortable({
      authnBaseUrl: this.authnBaseUrl,
      token: legacy.token,
      signal: null,
    });
    if (probe.kind === "network-error") return "retryable";
    if (probe.kind !== "valid") return "identity-unknown";
    // Network round trips follow the read above: any commit meanwhile wins
    // exactly as an existing credential does there, even one that left the
    // store empty.
    const stillEmpty = (current: StoredCredentials | null): boolean =>
      current === null && this.commitSeq === start.seq;
    const refreshed = await this.refreshUnlessRefused(legacy, stillEmpty);
    if (refreshed === null) return "file-wins";
    if (refreshed.kind === "network-error") return "retryable";
    if (refreshed.kind === "rejected") return "terminal-dead";
    const written = await this.write(
      {
        token: refreshed.token,
        refreshToken: refreshed.refreshToken,
        savedAt: new Date().toISOString(),
        user: credentialsIdentityFromAuthenticatedUser(probe.user),
      },
      stillEmpty,
    );
    return written ? "committed" : "file-wins";
  }

  /**
   * Writes `credentials` on the chain when `guard` (if any) accepts the
   * stored value at that moment; false when it did not.
   */
  private async write(
    credentials: StoredCredentials,
    guard: ((current: StoredCredentials | null) => boolean) | null,
  ): Promise<boolean> {
    return this.serialize(async () => {
      const current = await this.get();
      if (guard !== null && !guard(current)) {
        return false;
      }
      const replaced = current !== null && !sameLogin(current, credentials);
      if (replaced) {
        await this.prepareDestructiveChange(current);
      }
      try {
        await this.secureStorage.set(
          MOBILE_TOKEN_STORE_KEY,
          JSON.stringify(credentials),
        );
      } catch (error) {
        this.cachedCredential = null;
        this.resolvedCredential = null;
        throw error;
      }
      this.cachedCredential = Promise.resolve(credentials);
      this.resolvedCredential = credentials;
      if (current !== null && current.user.id !== credentials.user.id) {
        this.onSignInEnded?.();
      }
      this.commit(credentials, true);
      if (replaced) await this.retireHostTokens(current);
      // Only a sign-in writes unguarded. A rotated pair keeps its code: if the
      // write stored nothing (Android), the old token still needs it.
      if (guard === null) await this.rotationCodes.forget();
      if (replaced) await this.connectorReturnStore.endSession();
      return true;
    });
  }

  private async retireHostTokens(departing: StoredCredentials): Promise<void> {
    // A failed cache cleanup cannot undo a committed credential change.
    await this.hostTokens
      .forgetSession(
        departing.user.id,
        readAccessTokenFamilyId(departing.token),
      )
      .catch(() => undefined);
  }

  private async prepareDestructiveChange(
    current: StoredCredentials,
  ): Promise<void> {
    const hook = this.beforeDestructiveChange;
    if (hook === null) return;
    try {
      await hook(current);
    } catch (error) {
      // Push cleanup is best-effort: signing out must never fail because of it.
      console.warn("[push] staging the sign-out cleanup failed", error);
    }
  }

  /** Records a commit: its listeners hear it now, in order; the change feed after. */
  private commit(
    credentials: StoredCredentials | null,
    changed: boolean,
  ): void {
    this.commitSeq += 1;
    if (changed) this.committedCredentialVersion += 1;
    const commit: CredentialCommit = { seq: this.commitSeq, credentials };
    for (const listener of this.commitListeners) {
      listener(commit);
    }
    if (changed) {
      this.notifyAfterMutation();
    }
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const result = this.chain.then(run);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  // Self-writes notify on a microtask so the caller's apply path finishes
  // before the change event lands, matching the watcher-after-write ordering
  // the shared AuthService expects (see mock-runner-host.ts).
  private notifyAfterMutation(): void {
    queueMicrotask(() => {
      void this.get().then((stored) => {
        this.revision += 1;
        const change: TokenStoreChange = {
          present: stored !== null,
          userId: stored?.user.id ?? null,
          revision: this.revision,
        };
        for (const listener of this.listeners) {
          listener(change);
        }
      });
    });
  }
}

/** The same login: one account and one session family (a refresh keeps both). */
function sameLogin(a: StoredCredentials, b: StoredCredentials): boolean {
  return (
    a.user.id === b.user.id &&
    readAccessTokenFamilyId(a.token) === readAccessTokenFamilyId(b.token)
  );
}

function parseStoredCredentials(raw: string | null): StoredCredentials | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const user = record.user;
  if (user === null || user === undefined || typeof user !== "object") {
    return null;
  }
  const userRecord = user as Record<string, unknown>;
  if (
    typeof record.token !== "string" ||
    record.token.length === 0 ||
    typeof record.refreshToken !== "string" ||
    typeof record.savedAt !== "string" ||
    typeof userRecord.id !== "string" ||
    typeof userRecord.email !== "string" ||
    typeof userRecord.name !== "string"
  ) {
    // A pre-cutover `{token, refreshToken}` pair deliberately parses as
    // invalid: it reads as signed out and the user re-auths via device flow.
    return null;
  }
  return {
    token: record.token,
    refreshToken: record.refreshToken,
    savedAt: record.savedAt,
    user: {
      id: userRecord.id,
      email: userRecord.email,
      name: userRecord.name,
    },
  };
}

function buildNotifications(
  push: MobilePushRegistration | null,
): INotificationHost {
  return {
    // Phones expose permission state and the OS repair link together through
    // `pushPermission`; duplicating that link here would split one capability.
    systemSettings: null,
    // `show` stays a no-op ON PURPOSE: OS-level notifications on the phone
    // arrive as remote pushes from the cloud fan-out, not from the renderer's
    // display path - a foregrounded app shows its in-app surfaces instead.
    show: async (
      title,
      body,
      payload,
      replaceKey,
      deliveryKey,
      feedSource,
      foregroundAppLocal,
    ): Promise<NotificationShowOutcome> => {
      void title;
      void body;
      void payload;
      void replaceKey;
      void deliveryKey;
      void feedSource;
      void foregroundAppLocal;
      // Not `undeliverable`: on the phone an alert surface DOES exist - the
      // cloud push fan-out owns the OS banner and the foregrounded app owns
      // its in-app surfaces - so the caller's fallback cue would double the
      // push sound.
      return "presented";
    },
    // The click sink is REAL here: tapped pushes re-enter the GUI through the
    // same channel a desktop native-notification click uses, buffered across
    // cold start by the push-registration module.
    onClick: (handler) =>
      push === null ? disposable() : push.onClick(handler),
    onForegroundDisplay: (handler) => {
      // The cross-window relay exists because a desktop shell can have another
      // Traycer window focused. A phone shows one surface at a time, so nothing
      // ever emits here.
      void handler;
      return disposable();
    },
  };
}

function disposable(): Disposable {
  return { dispose: () => undefined };
}

/**
 * BOTH halves of the capability or none of it.
 *
 * A `pushPermission` that could read the OS answer but not open the OS page
 * would render the Settings row with a repair button that resolves
 * successfully and does nothing - the mutation's error toast, the one thing
 * that would report it, can never fire on a resolved promise. The two inputs
 * come from independent platform branches in `main.tsx` (the registration
 * target and the settings opener), so the agreement between them is asserted
 * HERE, once, instead of being assumed twice.
 */
function buildPushPermission(
  push: MobilePushRegistration | null,
  openPushSettings: (() => Promise<void>) | null,
  systemResume: MobileSystemResume,
  tokenStore: ITokenStore,
): IPushPermissionHost | null {
  if (push === null || openPushSettings === null) return null;
  return new MobilePushPermissionHost(
    push,
    openPushSettings,
    systemResume,
    tokenStore,
  );
}

/**
 * `IRunnerHost.pushPermission` on the phone: a thin adapter over the object
 * that already owns the plugin and the registration guard
 * (`MobilePushRegistration`) plus the shell's own resume edge.
 *
 * `onChange` deliberately carries no state - it says "this MAY have changed,
 * re-read it". Two things can change it without this app doing anything: the
 * person flipping the switch in the OS Settings app (observed as the
 * foreground-resume edge on the way back, the same edge registration follows)
 * and the OS prompt a `request()` just raised. Neither tells us the new value,
 * so the reader's `get()` is what settles it. A stored muted set fires it too,
 * so the rows re-read through the one signal they already follow, and so does
 * a change of login session: the muted set is kept per account, so a sign-in
 * on a phone whose rows are already showing has a different answer.
 */
class MobilePushPermissionHost implements IPushPermissionHost {
  private readonly handlers = new Set<() => void>();

  constructor(
    private readonly registration: MobilePushRegistration,
    private readonly openPushSettings: () => Promise<void>,
    private readonly systemResume: MobileSystemResume,
    private readonly tokenStore: ITokenStore,
  ) {}

  get(): Promise<PushPermissionState> {
    return this.registration.permissionState();
  }

  getRegistrationState(): PushRegistrationState {
    return this.registration.registrationState();
  }

  retryRegistration(): Promise<void> {
    return this.registration.retryRegistration();
  }

  async request(): Promise<PushPermissionState> {
    const state = await this.registration.requestPermission();
    // The prompt has settled (either way) - tell subscribers to re-read rather
    // than trusting them to correlate this with the value returned above.
    this.notifyChange();
    return state;
  }

  getMutedSeverities(userId: string): Promise<readonly PushSeverity[]> {
    return this.registration.getMutedSeverities(userId);
  }

  async setMutedSeverities(
    userId: string,
    set: readonly PushSeverity[],
  ): Promise<void> {
    await this.registration.setMutedSeverities(userId, set);
    this.notifyChange();
  }

  private notifyChange(): void {
    for (const handler of Array.from(this.handlers)) {
      handler();
    }
  }

  async openSettings(): Promise<void> {
    // Always a real jump: this object only exists where an opener was
    // injected, so a rejection here means the OS refused, which is exactly
    // what the caller's error toast is for.
    await this.openPushSettings();
  }

  onChange(handler: () => void): Disposable {
    const resumeSubscription = this.systemResume.subscribe(handler);
    const registrationSubscription =
      this.registration.onRegistrationChange(handler);
    const sessionSubscription = this.tokenStore.subscribe(() => {
      handler();
    });
    this.handlers.add(handler);
    return {
      dispose: () => {
        resumeSubscription.dispose();
        registrationSubscription.dispose();
        sessionSubscription.dispose();
        this.handlers.delete(handler);
      },
    };
  }
}

/**
 * The phone's `IRunnerHost.onSystemResumed` source.
 *
 * On this platform "the machine woke up" is not a power event - it is the app
 * coming back to the foreground. The OS suspends the WebView on every app
 * switch, which kills its sockets and freezes its timers, so the shared wake
 * consumers (host-stream re-dial, the auth refresh scheduler) need exactly the
 * signal a desktop gets from `powerMonitor`. Without it every wake consumer
 * falls back to the cross-platform `window 'online'` event, which does NOT
 * fire on an app switch: the network never went anywhere, only this runtime
 * did.
 *
 * EXACTLY ONE paired evidence source is selected per platform, because
 * Capacitor's identically-named events mean different things on each - and
 * because no callback-only algorithm can distinguish a source's late-replayed
 * event from the genuine first event of the next episode, fusing two sources
 * over one episode is unsound by construction (a delayed callback from the
 * source that missed the completed episode is indistinguishable from a new
 * episode's opener). One source, one level-triggered pair, no fusion:
 *
 *  - iOS (`ios-lifecycle`): App `pause`/`resume`, which map to UIKit
 *    did-enter-background / will-enter-foreground - the OS's own statement
 *    that the app really left and returned. `pause` stamps `Date.now()`, so
 *    the paired resume reports a NUMERIC dwell. DOM visibility is not a
 *    participant. (`appStateChange(false)` is not used here: on iOS it is
 *    will-resign-active, which also fires under Control Center, Face ID, and
 *    permission overlays where the app never backgrounds.)
 *  - Android (`android-app-state`): App `appStateChange` - `false` fires at
 *    `onStop` (no longer visible), `true` at resume. Android's `pause` is
 *    Activity `onPause`, which the lifecycle contract allows while the app
 *    is still fully visible (multi-window, a dialog), so counting paused
 *    dwell would force-drop a healthy mux under a permission dialog. The
 *    dwell reported is specifically invisibility time (onStop -> onResume),
 *    deliberately shorter than total inactivity.
 *  - Web/dev (`dom`): DOM `hidden` opens, DOM `visible` closes, dwell is
 *    `null` - a hidden document proves invisibility, not real backgrounding,
 *    so no number is fabricated. The Web App plugin's `pause`/`resume` are
 *    emitted FROM this same DOM event and are not registered - a duplicate
 *    source with a native label.
 *
 * If installing the selected native pair FAILS (no plugin bridge), the
 * tracker disposes whatever half registered and switches exclusively to the
 * DOM pair - degraded to unknown dwell, never to two owners of one episode.
 *
 * Level-triggered semantics on the selected pair: a duplicate background or
 * foreground report is ignored, a cold-start foreground is ignored, and one
 * background followed by its paired foreground emits exactly one resume.
 * `isBackgrounded()` (the network watcher's suppression gate) reflects only
 * the selected source.
 *
 * The resume event carries the measured dwell
 * (`SystemResumeEvent.backgroundedForMs`) - what lets the wake policy
 * distinguish a quick app switch (the socket may have survived - probe it
 * fast) from a long one (the OS has torn the socket down - redial without
 * asking). `null` keeps the conservative default downstream.
 *
 * Each mode names the pair that owns background and foreground events.
 */
type ResumeEvidenceMode = "ios-lifecycle" | "android-app-state" | "dom";

/** The selected evidence pair for `Capacitor.getPlatform()`'s answer. */
function resumeEvidenceModeFor(platform: string): ResumeEvidenceMode {
  if (platform === "ios") {
    return "ios-lifecycle";
  }
  if (platform === "android") {
    return "android-app-state";
  }
  return "dom";
}

class MobileSystemResume {
  private readonly handlers = new Set<(event: SystemResumeEvent) => void>();
  private readonly backgroundHandlers = new Set<() => void>();
  private listening = false;
  private background = false;
  /** Stamped only by the numeric modes; `null` dwell everywhere else. */
  private enteredAt: number | null = null;
  /**
   * Ownership token for the native pair. Every native callback checks it
   * before acting, and the FIRST registration failure bumps it SYNCHRONOUSLY -
   * so a successfully-registered half whose handle removal is still in
   * flight, or whose events were already queued, is retired the instant the
   * pair is known broken, before the DOM fallback can take over. Without
   * this there is a real interval with two owners: a late partial `pause`
   * could stamp numeric state under DOM ownership, sticking the network gate
   * or making the null-dwell fallback report a number.
   */
  private nativeOwnerToken = 0;

  constructor(private readonly mode: ResumeEvidenceMode) {}

  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") {
      this.noteBackground(false);
    } else {
      this.noteForeground();
    }
  };

  /** Whether the selected source currently reports the app backgrounded. */
  isBackgrounded(): boolean {
    return this.background;
  }

  subscribe(handler: (event: SystemResumeEvent) => void): Disposable {
    this.ensureTracking();
    this.handlers.add(handler);
    return {
      dispose: () => {
        this.handlers.delete(handler);
      },
    };
  }

  /**
   * The background edge itself, once per episode on the selected source: what
   * ends a live voice session. Synchronous with the edge, so the microphone
   * is released before the OS suspends the WebView.
   */
  subscribeBackground(handler: () => void): Disposable {
    this.ensureTracking();
    this.backgroundHandlers.add(handler);
    return {
      dispose: () => {
        this.backgroundHandlers.delete(handler);
      },
    };
  }

  private noteBackground(stampDwell: boolean): void {
    if (this.background) {
      // Level-triggered: a duplicate background report says nothing new.
      return;
    }
    this.background = true;
    this.enteredAt = stampDwell ? Date.now() : null;
    for (const handler of Array.from(this.backgroundHandlers)) {
      try {
        handler();
      } catch (error) {
        console.error("[mobile] system-background handler threw", error);
      }
    }
  }

  /**
   * Invoked synchronously on every background -> foreground transition,
   * BEFORE any resume handler runs. The network watcher registers here: its
   * quarantine generation must be open before the resume wake is issued, or
   * a queued network callback delivered between the wake and the watcher's
   * own (unordered) resume handler could fire a second forced drop against
   * the mux that wake just recovered.
   */
  private epochBoundaryListener: (() => void) | null = null;

  setEpochBoundaryListener(listener: () => void): void {
    this.epochBoundaryListener = listener;
  }

  private noteForeground(): void {
    if (!this.background) {
      // A duplicate foreground, or a cold start's first active report.
      return;
    }
    this.background = false;
    if (this.epochBoundaryListener !== null) {
      this.epochBoundaryListener();
    }
    const enteredAt = this.enteredAt;
    this.enteredAt = null;
    const event: SystemResumeEvent = {
      backgroundedForMs:
        enteredAt === null ? null : Math.max(0, Date.now() - enteredAt),
      screenLocked: false,
    };
    for (const handler of Array.from(this.handlers)) {
      try {
        handler(event);
      } catch (error) {
        // One bad subscriber must not cost the others their wake.
        console.error("[mobile] system-resume handler threw", error);
      }
    }
  }

  /**
   * Installs the selected pair on first subscription and keeps it: this
   * object lives as long as the shell, and the level state has to stay
   * tracked across a window with no subscribers or the next edge is read
   * against a stale baseline.
   *
   * Public (not folded into `subscribe`) because the network watcher reads
   * `isBackgrounded()` without ever subscribing to resumes, and that read is
   * only meaningful while the state is actually being tracked - it must be
   * able to start the tracking itself rather than depend on some unrelated
   * consumer having subscribed first.
   */
  ensureTracking(): void {
    if (this.listening || typeof document === "undefined") {
      return;
    }
    this.listening = true;
    if (this.mode === "dom") {
      this.installDomPair();
      return;
    }
    this.installNativePair(this.mode);
  }

  /**
   * The DOM pair - the `dom` mode's whole tracker, and the exclusive
   * fallback when native registration fails. Seeding from the CURRENT state
   * (rather than at construction) is what keeps a cold start from counting
   * as a resume - and a boot-hidden seed carries no entry stamp, so a resume
   * measured against it honestly reports `null` rather than counting time
   * before the listener existed.
   */
  private installDomPair(): void {
    if (document.visibilityState === "hidden") {
      this.noteBackground(false);
    }
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  /**
   * The selected native pair, with an exclusive-fallback contract: if either
   * registration rejects (no plugin bridge - the dev web entry, tests), the
   * half that DID register is disposed before the DOM pair takes over, so
   * two sources can never own one episode.
   */
  private installNativePair(mode: "ios-lifecycle" | "android-app-state"): void {
    const token = ++this.nativeOwnerToken;
    const owned = (callback: () => void) => (): void => {
      if (token !== this.nativeOwnerToken) {
        // A retired owner's callback - a queued event from a half-registered
        // pair, delivered after fallback. Inert by contract.
        return;
      }
      callback();
    };
    const registrations =
      mode === "ios-lifecycle"
        ? [
            App.addListener(
              "pause",
              owned(() => {
                this.noteBackground(true);
              }),
            ),
            App.addListener(
              "resume",
              owned(() => {
                this.noteForeground();
              }),
            ),
          ]
        : [
            App.addListener("appStateChange", (state) => {
              if (token !== this.nativeOwnerToken) {
                return;
              }
              if (state.isActive) {
                this.noteForeground();
              } else {
                this.noteBackground(true);
              }
            }),
          ];
    void (async () => {
      try {
        await Promise.all(registrations);
        return;
      } catch (error) {
        console.warn(
          "[mobile] native lifecycle listeners unavailable - falling back to DOM visibility",
          error,
        );
      }
      // Ownership changes FIRST, synchronously with learning of the failure:
      // every native callback above is inert from this line on, however long
      // the handle removals below take and whatever the bridge already
      // queued.
      this.nativeOwnerToken += 1;
      // Reset anything a partial native callback wrote before retirement -
      // the DOM pair must seed from a clean slate, and a native-stamped
      // number must never ride out through the null-dwell fallback.
      this.background = false;
      this.enteredAt = null;
      const settled = await Promise.allSettled(registrations);
      await Promise.allSettled(
        settled
          .filter(
            (
              outcome,
            ): outcome is PromiseFulfilledResult<PluginListenerHandle> =>
              outcome.status === "fulfilled",
          )
          .map((outcome) => outcome.value.remove()),
      );
      this.installDomPair();
    })();
  }
}

/**
 * The phone's `IRunnerHost.onNetworkPathChanged` source: Capacitor
 * `networkStatusChange`, filtered down to the two transitions under which an
 * existing socket is dead (or about to behave like it) with no DOM `online`
 * event and no resume edge to notice:
 *
 *  - connectivity REGAINED (`connected` false -> true);
 *  - the interface TYPE changing while staying connected (Wi-Fi -> cellular).
 *    The OS migrates the route out from under the socket and the enum never
 *    passes through "offline", so every other trigger stays silent while
 *    sends quietly die.
 *
 * Suppressed while the app is backgrounded: a backgrounded phone hopping
 * networks must not reopen a relay splice nobody is looking at, and the
 * resume edge owns recovery on the way back (its duration gate already
 * forces a redial after any background long enough for a network hop to be
 * likely). The tracked status still updates while backgrounded, so a change
 * that happened mid-background is not replayed as a stale edge on the next
 * foreground change.
 *
 * Bootstrap is READ-LISTEN-READ with a single reconciliation, because the
 * native side monitors and emits independently of this JS registration:
 * a transition can land after snapshot A but before the listener is live
 * (invisible to both A and the callback stream), and a callback can describe
 * the same post-transition state a later snapshot also reports. So: snapshot
 * A, register the listener (buffering callbacks), snapshot B, then walk the
 * observed chain A -> buffered... -> B ONCE - if any step is a
 * regained/type-change transition, at most ONE recovery signal is emitted
 * (a transient flap observed inside the buffer still counts: the socket it
 * killed stays dead however briefly the path flapped), the newest
 * observation becomes the live baseline, and only then do callbacks flow
 * straight through. A chain with no qualifying step - including callbacks
 * that merely re-announce B - emits nothing. Failed reads degrade to
 * whatever the chain did observe, without an unhandled rejection.
 */
class MobileNetworkPathWatcher {
  private readonly handlers = new Set<() => void>();
  private lastStatus: ConnectionStatus | null = null;
  /**
   * Observations buffered during bootstrap, each tagged with the lifecycle
   * tracker's state AT ARRIVAL - a transition observed while backgrounded
   * belongs to that background episode, and the resume edge (not this
   * watcher) owns that episode's recovery. `null` once bootstrap has
   * reconciled and callbacks flow straight through.
   */
  private preSeedObservations: Array<{
    readonly status: ConnectionStatus;
    readonly backgrounded: boolean;
  }> | null = [];
  /**
   * Bumped on EVERY callback arrival, buffered or live. A snapshot may be
   * adopted as a baseline only if it resolved with no intervening callback
   * (its captured value could otherwise be OLDER than an already-delivered
   * observation - the native read races the event stream).
   */
  private callbackRevision = 0;
  /** Whether a resume completed while bootstrap was still reconciling. */
  private bootstrapSawResume = false;
  /**
   * True from a resume event until the post-resume rebaseline read settles.
   * Callbacks arriving inside this window are retired into the baseline
   * silently: they describe (or race with) the background episode the resume
   * just recovered from, and the resume wake is that episode's single
   * recovery owner.
   */
  private rebaselineActive = false;
  /**
   * THE single commit owner for live confirmations. Bumped on every live
   * callback arrival and on every resume boundary; a confirmation may only
   * commit (write the baseline, fire the wake) if the sequence it captured
   * at arrival is still current when its read settles. This is what makes
   * overlapping confirmations converge on exactly one commit - without it,
   * two raced callbacks could each compare the same stale baseline against
   * the current truth and force twice, and an OLDER confirmation exhausting
   * its quiet reads could overwrite a newer observation.
   */
  private liveCommitSeq = 0;
  /**
   * Whether `lastStatus` was established by a CONFIRMED read (a quiet
   * snapshot or a confirmed commit) rather than a raw callback adopted when
   * confirmation was unavailable. An untrusted baseline may be superseded
   * but never serve as the predecessor of a forced wake: the next confirmed
   * status SEEDS from it silently. Without this, a failed confirmation would
   * promote its own unconfirmed observation into a trusted predecessor and
   * the following confirmed status could ride a false edge.
   */
  private baselineTrusted = true;
  /**
   * Which resume owns the current rebaseline read. A second resume during
   * the read supersedes the first: only the newest generation may adopt the
   * post-resume baseline and close the quarantine window.
   */
  private resumeGeneration = 0;
  private listening = false;

  constructor(private readonly systemResume: MobileSystemResume) {}

  subscribe(handler: () => void): Disposable {
    this.ensureListening();
    this.handlers.add(handler);
    return {
      dispose: () => {
        this.handlers.delete(handler);
      },
    };
  }

  /** The two transitions under which an existing socket is dead - see doc. */
  private static isRecoveryTransition(
    previous: ConnectionStatus,
    status: ConnectionStatus,
  ): boolean {
    const regained = !previous.connected && status.connected;
    const pathMoved =
      previous.connected &&
      status.connected &&
      previous.connectionType !== status.connectionType;
    return regained || pathMoved;
  }

  private emitPathChanged(): void {
    for (const handler of Array.from(this.handlers)) {
      try {
        handler();
      } catch (error) {
        // One bad subscriber must not cost the others the signal.
        console.error("[mobile] network-path handler threw", error);
      }
    }
  }

  /**
   * Applies one live observation with CONFIRMATION: the observed status is
   * validated against a revision-guarded current read before it may change
   * the baseline or force a redial. JS delivery order is not occurrence
   * order - a native event queued during a background episode can be
   * delivered long after resume, and a stale `offline` followed by a late
   * `online` must collapse against the confirmed current status instead of
   * manufacturing a recovery edge. Confirmation is UNIVERSAL rather than
   * scoped to a could-still-be-stale window because no callback-side
   * property bounds that window; the cost is one native round trip per
   * (rare) network event. The accepted trade: a genuine flap shorter than
   * that round trip also collapses - the resume/probe machinery, not this
   * edge, owns sub-roundtrip blips.
   *
   * A superseded confirmation writes nothing. If the current read fails or
   * never finds a quiet interval, keep the raw observation as untrusted without
   * disturbing a potentially healthy connection.
   */
  private async confirmAndApply(
    observed: ConnectionStatus,
    commitSeq: number,
  ): Promise<void> {
    const confirmed = await this.settleQuietRead();
    if (commitSeq !== this.liveCommitSeq) {
      // A newer callback - or a resume boundary - owns the commit now. This
      // confirmation writes NOTHING: committing here would either double the
      // wake (both raced confirmations comparing the same stale baseline) or
      // let an older observation overwrite a newer one after its quiet reads
      // ran out.
      return;
    }
    if (confirmed === null) {
      // No quiet read - but the ownership check above just proved this IS
      // the newest observation, so it may move the baseline. It moves it as
      // UNTRUSTED: an unconfirmed raw callback must never become the
      // predecessor a later confirmed status fires against.
      this.lastStatus = observed;
      this.baselineTrusted = false;
      return;
    }
    // `previous` is read AT COMMIT, not at arrival: an arrival-time capture
    // is exactly what let two overlapping confirmations both see the old
    // baseline.
    const previous = this.lastStatus;
    const previousTrusted = this.baselineTrusted;
    this.lastStatus = confirmed;
    this.baselineTrusted = true;
    if (previous === null || !previousTrusted) {
      // Seeding (or re-seeding after an untrusted interval): adopt silently.
      return;
    }
    if (!MobileNetworkPathWatcher.isRecoveryTransition(previous, confirmed)) {
      return;
    }
    if (this.systemResume.isBackgrounded()) {
      return;
    }
    this.emitPathChanged();
  }

  private ensureListening(): void {
    if (this.listening) {
      return;
    }
    this.listening = true;
    // The resume edge is this watcher's epoch boundary, wired through the
    // tracker's SYNCHRONOUS pre-handler seam rather than an ordinary resume
    // subscription: the quarantine below must already be open when the
    // resume wake is issued, and subscriber iteration order guarantees
    // nothing.
    this.systemResume.setEpochBoundaryListener(() => {
      this.onResumed();
    });
    this.systemResume.ensureTracking();
    // Failure-isolated read-listen-read bootstrap; see the class doc. The
    // rejection handler attaches to snapshot A IMMEDIATELY - a listener
    // registration failure must not leave A as an unhandled rejection.
    const snapshotARead: Promise<ConnectionStatus | null> =
      Network.getStatus().catch((error: unknown): null => {
        console.warn("[mobile] network snapshot A unavailable", error);
        return null;
      });
    const listenerReady = Network.addListener(
      "networkStatusChange",
      (status) => {
        this.callbackRevision += 1;
        if (this.preSeedObservations !== null) {
          this.preSeedObservations.push({
            status,
            backgrounded: this.systemResume.isBackgrounded(),
          });
          return;
        }
        if (this.rebaselineActive) {
          // Inside the post-resume quarantine: retire into the baseline. The
          // resume wake owns this episode's recovery.
          this.lastStatus = status;
          return;
        }
        this.liveCommitSeq += 1;
        void this.confirmAndApply(status, this.liveCommitSeq);
      },
    );
    void (async () => {
      let listenerInstalled = false;
      try {
        await listenerReady;
        listenerInstalled = true;
      } catch (error) {
        console.warn(
          "[mobile] networkStatusChange listener unavailable",
          error,
        );
      }
      const snapshotA = await snapshotARead;
      // Snapshot B exists to close the A-to-registration gap, so it is
      // attempted whenever the listener actually installed - INDEPENDENT of
      // whether A failed. A quiet read (no callback landing during its round
      // trip) is required before its value may serve as an ordering anchor.
      const snapshotB = listenerInstalled ? await this.settleQuietRead() : null;
      this.reconcileBootstrap(snapshotA, snapshotB);
    })();
  }

  /**
   * Bounds the quiet-read retry loop: after this many reads that each raced
   * a callback, the newest CALLBACK is simply the freshest observation there
   * is, and it becomes the baseline instead.
   */
  private static readonly QUIET_READ_ATTEMPTS = 3;

  /**
   * Reads the current status until one read completes with NO callback
   * arriving during its native round trip, or the attempt bound is hit
   * (`null` - the caller falls back to the newest buffered/live callback).
   * The revision check is what makes adoption LINEARIZABLE: a snapshot's
   * value is captured native-side at call time, so a callback delivered
   * before the promise resolves can be NEWER than the snapshot - adopting
   * such a read as the baseline would resurrect a state the event stream
   * already superseded.
   */
  private async settleQuietRead(): Promise<ConnectionStatus | null> {
    for (
      let attempt = 0;
      attempt < MobileNetworkPathWatcher.QUIET_READ_ATTEMPTS;
      attempt += 1
    ) {
      const revisionAtCall = this.callbackRevision;
      let value: ConnectionStatus;
      try {
        value = await Network.getStatus();
      } catch (error) {
        console.warn("[mobile] network snapshot unavailable", error);
        return null;
      }
      if (this.callbackRevision === revisionAtCall) {
        return value;
      }
    }
    return null;
  }

  /**
   * Walk snapshot A, buffered callbacks and quiet snapshot B in order.
   * Even a flap back to the initial state can kill the socket. Emit at most
   * one recovery signal and retain the newest observation as the baseline.
   *
   * A step is signal-worthy only if BOTH its endpoints were observed in the
   * foreground and no resume completed during bootstrap: an observation made
   * (or raced) under a background episode belongs to that episode, and the
   * resume edge is that episode's single recovery owner - reconciliation
   * re-baselines from it, never re-announces it.
   */
  private reconcileBootstrap(
    snapshotA: ConnectionStatus | null,
    snapshotB: ConnectionStatus | null,
  ): void {
    const buffered = this.preSeedObservations ?? [];
    this.preSeedObservations = null;
    const chain: Array<{
      readonly status: ConnectionStatus;
      readonly backgrounded: boolean;
    }> = [];
    if (snapshotA !== null) {
      chain.push({
        status: snapshotA,
        backgrounded: this.systemResume.isBackgrounded(),
      });
    }
    chain.push(...buffered);
    if (snapshotB !== null) {
      chain.push({
        status: snapshotB,
        backgrounded: this.systemResume.isBackgrounded(),
      });
    }
    if (chain.length === 0) {
      // Nothing observed at all (reads failed, no callbacks): the first live
      // callback will seed the baseline, exactly as an unbuffered listener
      // would have. A resume seen during bootstrap still needs its
      // rebaseline started - nothing else will.
      if (this.bootstrapSawResume) {
        this.baselineTrusted = false;
        this.beginRebaseline();
      }
      return;
    }
    let sawForegroundRecovery = false;
    for (let i = 1; i < chain.length; i += 1) {
      if (
        !chain[i - 1].backgrounded &&
        !chain[i].backgrounded &&
        MobileNetworkPathWatcher.isRecoveryTransition(
          chain[i - 1].status,
          chain[i].status,
        )
      ) {
        sawForegroundRecovery = true;
        break;
      }
    }
    this.lastStatus = chain[chain.length - 1].status;
    if (this.bootstrapSawResume) {
      // A resume completed while bootstrap was reconciling: every bootstrap
      // observation is CROSS-EPOCH - snapshot B may have been captured on
      // the far side of the suspend and resolved after it, so trusting it
      // would let a late background-era callback confirm the new path
      // against a stale trusted baseline and duplicate the resume-owned
      // recovery. The newest observation still places the baseline, but
      // only as untrusted, and the post-resume rebaseline (deferred until
      // this walk placed its baseline) establishes the trusted one.
      this.baselineTrusted = false;
      this.beginRebaseline();
      return;
    }
    // Trust follows provenance: a SNAPSHOT tail (quiet B, or A with nothing
    // after it) is a confirmed read; a buffered-callback tail is raw, so the
    // first live confirmation re-seeds from it silently.
    this.baselineTrusted = snapshotB !== null || buffered.length === 0;
    if (!sawForegroundRecovery || this.systemResume.isBackgrounded()) {
      return;
    }
    this.emitPathChanged();
  }

  /**
   * The resume edge's hand-off: the completed background episode's recovery
   * belongs to the resume wake, so the network baseline is re-read (quietly,
   * same linearizable rule as bootstrap) and every observation delivered in
   * the window - including the episode's own queued callbacks arriving after
   * the foreground flip - is retired into the baseline rather than
   * re-announced as a second forced wake against the freshly recovered mux.
   */
  private onResumed(): void {
    // Every resume is a commit boundary: confirmations already in flight
    // belong to the epoch the app just left and must not commit against the
    // post-resume world.
    this.liveCommitSeq += 1;
    this.resumeGeneration += 1;
    if (this.preSeedObservations !== null) {
      // Bootstrap is still reconciling: record the epoch handoff. The
      // reconcile walk consumes this by refusing to trust ANY bootstrap
      // snapshot (they may straddle the suspend) and by starting the
      // post-resume rebaseline itself once its baseline is placed.
      this.bootstrapSawResume = true;
      return;
    }
    this.beginRebaseline();
  }

  /**
   * Starts the generation-owned post-resume rebaseline read. The newest
   * resume generation owns both the adopted baseline and the closing of the
   * quarantine window; a superseded read does neither.
   */
  private beginRebaseline(): void {
    this.rebaselineActive = true;
    const generation = this.resumeGeneration;
    void this.settleQuietRead().then((status) => {
      if (generation !== this.resumeGeneration) {
        // A newer resume superseded this read; that resume's own rebaseline
        // owns the baseline and the window.
        return;
      }
      if (status !== null) {
        this.lastStatus = status;
        this.baselineTrusted = true;
      } else {
        // The read never went quiet (or failed). Whatever the baseline holds
        // - the newest quarantine fold, or, with no folds at all, the
        // PRE-background status - it does not describe a confirmed
        // post-resume network. Mark it untrusted: the next confirmed
        // observation seeds silently instead of firing a second forced wake
        // against a baseline from the wrong side of the suspend.
        this.baselineTrusted = false;
      }
      this.rebaselineActive = false;
    });
  }
}

class MobileNoopTrayState implements ITrayState {
  readonly showsEpics = false;

  async setEpics(epics: readonly TrayEpic[]): Promise<void> {
    void epics;
  }

  async setIndicator(state: TrayIndicatorState): Promise<void> {
    void state;
  }

  onEpicSelected(handler: (epicId: string) => void): Disposable {
    void handler;
    return disposable();
  }
}
