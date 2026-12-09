import type { AccountCacheAuthority } from "../../auth/account-caches";
import {
  createSandboxSetupBuildCalls,
  type SandboxSetupBuildCalls,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { readSandboxCostsForAccount } from "../sandbox-cost-list";
import { fetchEnvironmentTransport } from "../../environment/environment-cloud";
import {
  saveAutoPolicyViaHttp,
  type AutoPolicySaveResult,
} from "../auto-policy-save";
import {
  attachTaskEnvironmentViaHttp,
  type TaskEnvironmentAttachmentRequest,
  type TaskEnvironmentAttachmentResult,
} from "../task-environment-attachment";
import {
  listEnvironmentsViaHttp,
  type EnvironmentDirectoryResult,
} from "../environment-directory";
import {
  readHostOwnershipViaHttp,
  type HostOwnershipResult,
} from "../host-ownership";
import {
  listTeamComputersViaHttp,
  type TeamComputersResult,
} from "../team-computers";
import {
  mintTeamComputerInstallTokenViaHttp,
  type TeamComputerInstallTokenResult,
} from "../team-computer-install";
import {
  releaseTeamComputerViaHttp,
  type TeamComputerReleaseResult,
} from "../team-computer-release";
import type { SandboxCatalogueReadinessRequest } from "@traycer/protocol/host/sandbox-control";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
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
  openSandboxAutomationViaHttp,
  patchSandboxViaHttp,
  runSandboxVerbViaHttp,
  updateSandboxVersionPolicyViaHttp,
  type SandboxAutomationFetchResult,
  type SandboxAutomationOpenFetchResult,
  type SandboxCatalogueFetchResult,
  type SandboxCostsFetchResult,
  type SandboxCostFetchResult,
  type SandboxFetchResult,
  type SandboxCreateFetchResult,
  type SandboxListFetchResult,
  type SandboxLifecycleVerbFetchResult,
  type SandboxVerbFetchResult,
  type SandboxVersionPolicyFetchResult,
  type TraycerModelsFetchResult,
} from "../sandbox-control";
import {
  fetchTeamChatAutoArchiveViaHttp,
  putTeamChatAutoArchiveViaHttp,
  type TeamChatAutoArchiveReadResult,
  type TeamChatAutoArchiveSetRequest,
  type TeamChatAutoArchiveWriteResult,
} from "../team-chat-auto-archive";
import type {
  SlackAppInstallUrlResult,
  SlackAppManifestResult,
  SlackAppReadResult,
  SlackAppWriteResult,
} from "../slack-app";
import {
  SLACK_APP_REFUSAL_APP_NOT_FOUND,
  SLACK_APP_REFUSAL_APP_TAKEN,
  type SlackAppDmsRequest,
  type SlackAppRegisterRequest,
  type SlackAppView,
} from "@traycer/protocol/host/slack-app";
import {
  deleteBotViaHttp,
  updateBotReplyModeViaHttp,
  updateBotRunSettingsViaHttp,
  type BotDeleteResult,
  type BotSetupWriteResult,
} from "../bot-setup";
import type {
  BotDeleteRequest,
  BotUpdateReplyModeRequest,
  BotUpdateRunSettingsRequest,
} from "@traycer/protocol/host/bot/schemas";
import {
  voiceSessionsAvailabilityViaHttp,
  voiceSessionsEndViaHttp,
  voiceSessionsMintViaHttp,
  type VoiceAvailabilityFetchResult,
  type VoiceSessionEndFetchResult,
  type VoiceSessionIndicator,
  type VoiceSessionMintFetchResult,
  type VoiceSessionMintRequest,
  type VoiceTrayAction,
} from "../voice-sessions";
import {
  decideSecretRequestViaHttp,
  replaceEnvironmentApiKeyViaHttp,
  type EnvironmentApiKeyReplaceRequest,
  type EnvironmentApiKeyReplaceResult,
  fetchEnvironmentProvidersViaHttp,
  fetchSandboxGrantsViaHttp,
  fetchTeamEnvironmentViaHttp,
  type EnvironmentProvidersFetchResult,
  type SandboxGrantsFetchResult,
  type TeamEnvironmentFetchResult,
  type SecretRequestDecideFetchResult,
} from "../sandbox-secrets";
import type { SecretRequestDecision } from "@traycer/protocol/host/sandbox-secrets";
import type {
  SandboxAutomationOpenTarget,
  SandboxCreateRequest,
  SandboxLifecycleVerb,
  SandboxPatchRequest,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import type { Disposable } from "../../platform/uri-callback";
import type { NotificationFeedOccurrence } from "../../notifications/feed-delivery";
import type {
  CredentialsMigrationOutcome,
  DeviceFlowAuthorization,
  DeviceFlowResult,
  DeviceFlowSession,
  FleetRefreshOutcome,
  HostRestartRequestResult,
  IDeviceFlowHost,
  IHostManagement,
  INotificationHost,
  NotificationFeedSource,
  NotificationShowOutcome,
  NotificationForegroundDisplay,
  NotificationForegroundAppLocal,
  IRunnerHost,
  ISecureStorage,
  ITokenStore,
  ITrayState,
  ITraycerCli,
  IWorkspaceFoldersHost,
  LocalHostSnapshot,
  LocalHostUnresponsive,
  LocalHostUnresponsiveOffer,
  RegisteredHostsChange,
  StoredAuthTokens,
  SystemResumeEvent,
  SystemSuspendCause,
  StoredCredentials,
  StoredCredentialsIdentity,
  TokenRotateResult,
  TokenStoreChange,
  SignInSaveResult,
  TraycerHostStatusSnapshot,
  TraycerDetectedShell,
  TraycerEnvOverride,
  TraycerShellConfig,
  TraycerShellConfigSetInput,
  TraycerShellProbeResult,
  TrayEpic,
  TrayIndicatorState,
  ShownCanvas,
  VisibleScreen,
} from "../../platform/runner-host";
import { defaultShellArgs } from "@traycer/protocol/config/shell-family";
import {
  listUserSessionsViaHttp,
  requestStepUpChallengeViaHttp,
  mintHostCredentialViaHttp,
  revokeAllSessionsViaHttp,
  revokeUserSessionViaHttp,
  toRetainedStepUpVerifyResult,
  verifyStepUpChallengeViaHttp,
  type ListUserSessionsFetchResult,
  type MintHostCredentialFetchResult,
  type RetainedStepUpVerifyFetchResult,
  type RevokeAllSessionsFetchResult,
  type RevokeUserSessionFetchResult,
  type StepUpChallengeFetchResult,
} from "../../auth/devices-sessions-fetcher";
import {
  linkLoginStatusViaHttp,
  mintLinkLoginCodeViaHttp,
  respondLinkLoginViaHttp,
  type LinkLoginStatusFetchResult,
  type MintLinkLoginCodeFetchResult,
  type RespondLinkLoginFetchResult,
} from "../../auth/link-login";
import type { MintHostCredentialRequest } from "@traycer/protocol/auth/devices-sessions";
import {
  credentialsIdentityFromAuthenticatedUser,
  refreshOnceAbortable,
  validateAuthTokenIdentityAccessOnceAbortable,
  validateAuthTokenIdentityAccessOnly,
} from "../../auth/auth-validation";
import type { AuthIdentityValidationResult } from "../../auth/auth-validation-types";
import type { HostDirectoryEntry } from "../host-directory";
import type { SelectionAuthorityClient } from "../../host-selection/selection-authority-contract";
import {
  createInProcessSelectionAuthority,
  inertLocalHostOutageSignal,
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
  InMemoryPreferredHostStore,
  type InProcessSelectionAuthority,
} from "../../host-selection/in-process-selection-authority";
import {
  createIncrementingIncarnationIds,
  silentAuthorityLog,
  systemAuthorityClock,
} from "../../host-selection/selection-authority-engine";
import {
  fetchRegisteredHostsViaHttp,
  directoryFleetRoute,
  isRemoteHostDirectoryEntry,
  type HostListFetchResult,
} from "../remote-fetcher";
import {
  updateHostVersionPolicyViaHttp,
  type UpdateHostVersionPolicyFetchResult,
  type UpdateHostVersionPolicyInput,
} from "../host-version-policy-fetcher";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenSource,
} from "../../auth/host-token-source";
import { mintHostTokenViaHttp } from "../../host-transport/remote/grant-client";
import {
  deregisterHostViaHttp,
  type DeregisterHostFetchResult,
} from "../host-deregister-fetcher";

export interface MockRunnerHostOptions {
  readonly signInUrl: string;
  readonly authnBaseUrl: string;
  readonly localHost: LocalHostSnapshot | null;
  readonly hosts: readonly HostDirectoryEntry[];
  readonly workspaceFolderPickerPaths: readonly string[] | undefined;
  /**
   * Mirrors `IRunnerHost.hasLocalHost`. Pass `undefined` to fall back to
   * `true` (desktop-flavoured); mobile-flavoured tests pass `false` to opt
   * out of the signed-in local-host gate and exercise `<MobileHostGate />`.
   */
  readonly hasLocalHost: boolean | undefined;
  /**
   * In-memory `traycerCli` surface. Pass `null` to match mobile/web shells
   * that do not bundle the CLI; pass `undefined` for the same effect to keep
   * call sites terse. Tests that exercise the bootstrap-status failure card
   * or the Shell & environment settings page pass an instance preloaded with
   * deterministic state.
   */
  readonly traycerCli: ITraycerCli | null | undefined;
  readonly hostManagement?: IHostManagement | null;
  /**
   * Mirrors `IRunnerHost.getLastKnownLocalHostId()` - the durable host id read
   * from pid metadata, which still answers while the host is down. Omit it and
   * the mock derives the id from `localHost`, which is what a machine with a
   * running host reports. Set it explicitly (usually alongside
   * `localHost: null`) to model the case the real bridge exists for: a host
   * that has published metadata before but is not reachable right now.
   */
  readonly lastKnownLocalHostId?: string | null;
}

const MOCK_TOKEN_STORE_KEY = "traycer.token";
/**
 * The mock's own stand-in for Slack's consent page: opening a URL under it
 * through `openExternalLink` completes the install, as a person's consent
 * would. Nothing is opened.
 */
const MOCK_SLACK_INSTALL_URL = "https://slack.mock.invalid/oauth/v2/authorize";
/** The server's install-state life (`SLACK_INSTALL_STATE_TTL_MS`). */
const MOCK_SLACK_INSTALL_TTL_MS = 600_000;
const STEP_UP_EXPIRY_SKEW_MS = 5_000;

interface RetainedStepUpCredential {
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

/** Ordered flag-list equality, for the mock's family-default canonicalisation. */
function sameFlags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/**
 * In-memory `IRunnerHost` used by `gui-app` dev/preview and shared tests.
 *
 * Mirrors the composite surface real desktop and mobile runners hand to
 * `<TraycerApp />` so shared tests and dev shells can exercise the full
 * runtime without a native host attached. All capabilities are always
 * present; capabilities the concrete shell would not implement (tray on
 * mobile, notifications on web preview) install no-op handlers that never
 * fire, matching the production invariant.
 */
export class MockRunnerHost implements IRunnerHost {
  readonly browserView = null;
  readonly sandboxArtifacts = null;
  readonly hostPageView = null;
  readonly signInUrl: string;
  readonly authnBaseUrl: string;
  readonly environmentTransport = fetchEnvironmentTransport;
  // Fixed test-only value: no test constructs a real remote transport against
  // this mock (remote hosts flow through `hosts`/`HostDirectoryEntry` fixtures
  // instead), so this never needs to vary per test the way `authnBaseUrl` does.
  readonly relayBaseUrl: string = "wss://relay.test.invalid/attach";
  // No pool: nothing in the mock dials one.
  readonly poolBaseUrl: string = "";
  // Fixed for the same reason as `relayBaseUrl`: the sandbox control-plane
  // calls below go to the shared helpers, and no test points them at a server.
  private readonly serverBaseUrl: string = "https://server.test.invalid";
  readonly hasLocalHost: boolean;
  readonly sandboxControlUnavailableReason: string | null = null;
  // Browser-tab flavoured, like `fileSave` below: a tab's own clipboard takes
  // images, so image-copy affordances render by default in tests.
  readonly canCopyImages: boolean = true;
  readonly openedExternalLinks: string[] = [];
  private readonly slackApps = new Map<string, SlackAppView>();
  private readonly slackInstallStates = new Map<
    string,
    { readonly state: string; readonly expiresAt: number }
  >();
  readonly notificationsSent: Array<{
    readonly title: string;
    readonly body: string;
    readonly payload: unknown;
    readonly replaceKey: string | null;
    readonly deliveryKey: string | null;
    readonly feedSource: NotificationFeedSource | null;
    readonly foregroundAppLocal: NotificationForegroundAppLocal | null;
    readonly feedOccurrences: ReadonlyArray<NotificationFeedOccurrence> | null;
  }> = [];
  readonly secureStorageEntries: Map<string, string> = new Map();
  readonly tokenStoreEntries: Map<string, StoredCredentials> = new Map();
  workspaceFolderPickerPaths: readonly string[];
  hosts: readonly HostDirectoryEntry[];

  // In-memory token-store change fan-out (§4). Tests mutate entries then call
  // `notifyTokenStoreChanged()` to simulate an external write/delete.
  private readonly tokenStoreChangeListeners = new Set<
    (change: TokenStoreChange) => void
  >();
  private tokenStoreRevision = 0;
  // Mirrors the real store authority's quarantine: a token whose conditional
  // delete was requested but has not landed is never served by `get` and
  // never advertised present by the change fan-out. Tests inject
  // `tokenStoreConditionalDeleteError` to make the delete fail.
  readonly tokenStoreQuarantinedTokens = new Set<string>();
  tokenStoreConditionalDeleteError: Error | null = null;

  private readonly authCallbackHandlers = new Set<() => void>();
  private readonly localHostHandlers = new Set<
    (snapshot: LocalHostSnapshot | null) => void
  >();
  private readonly notificationClickHandlers = new Set<
    (payload: unknown) => void
  >();
  private readonly notificationForegroundDisplayHandlers = new Set<
    (display: NotificationForegroundDisplay) => void
  >();
  private readonly systemResumedHandlers = new Set<
    (event: SystemResumeEvent) => void
  >();
  private readonly networkPathChangedHandlers = new Set<() => void>();
  private readonly systemSuspendedHandlers = new Set<
    (cause: SystemSuspendCause) => void
  >();
  private localHostUnresponsive: LocalHostUnresponsive | null = null;
  private readonly localHostUnresponsiveHandlers = new Set<
    (state: LocalHostUnresponsive | null) => void
  >();
  private localHost: LocalHostSnapshot | null;
  /** `undefined` means "derive from `localHost`"; `null` means "no id on disk". */
  private readonly explicitLastKnownLocalHostId: string | null | undefined;
  /**
   * The in-window selection authority (D16 browser/dev binding) and the two
   * ports that drive it. They are fields rather than constructor locals so a
   * dev shell or test can move the fleet (`setHosts`) and the identity
   * (`setSelectionIdentity`) and watch the authority react exactly as it
   * would on desktop.
   */
  readonly selectionFleet = new InMemoryHostFleetSource({
    revision: 0,
    identityGeneration: 0,
    localHostId: null,
    hosts: [],
  });
  readonly selectionIdentity = new InMemoryAuthorityIdentitySource(null);
  /** Identity-scoped preferred-host persistence for the in-window authority. */
  readonly selectionPreferredStore = new InMemoryPreferredHostStore();
  private readonly selectionAuthorityMount: InProcessSelectionAuthority;
  readonly selectionAuthority: SelectionAuthorityClient;
  private retainedStepUpCredential: RetainedStepUpCredential | null = null;

  /**
   * The authority runs IN-WINDOW here, so membership changes reach it through
   * the fleet source directly and there is no stale main-process copy to
   * invalidate (F6's gap is a consequence of the process split, not of the
   * design). Republishing the current snapshot keeps the call meaningful
   * rather than making it a lie: a caller that says "membership changed" still
   * gets one atomic fleet transaction out of it.
   */
  /**
   * `null`: this shell owns no registry cadence, so a consumer keeps its own
   * timer - the same answer the browser/dev topology gives, and the reason the
   * capability is nullable rather than assumed.
   *
   * The handler parameter is declared even though this implementation ignores
   * it, and that is not decoration: dropping it makes the MEMBER's type
   * `() => Disposable | null`, which no longer accepts a handler-taking
   * function, so a test that installs a pushing shell on the instance - the
   * only way to exercise the push path against this mock - fails to type-check
   * at the assignment. Matching the interface's arity keeps the substitution
   * legal.
   */
  onRegisteredHostsChange(
    handler: (push: RegisteredHostsChange) => void,
  ): Disposable | null {
    void handler;
    return null;
  }

  refreshHostFleet(): Promise<FleetRefreshOutcome> {
    const current = this.selectionFleet.snapshot();
    this.selectionFleet.publish(
      current.identityGeneration,
      current.localHostId,
      current.hosts,
    );
    return Promise.resolve({ kind: "published" });
  }

  /** Never: this mock adopts no listing into its fleet. */
  fleetHoldsListing(listing: HostListResponse): boolean {
    void listing;
    return false;
  }

  readonly tray: MockTrayState = new MockTrayState();
  readonly workspaceFolders: IWorkspaceFoldersHost = {
    // The mock stands in for a desktop-style shell with a native dialog.
    canPickNatively: true,
    pickFolders: async (): Promise<readonly string[]> => [
      ...this.workspaceFolderPickerPaths,
    ],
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
    ): Promise<readonly string[]> => {
      return paths;
    },
    readNativeClipboardFilePaths: async (): Promise<readonly string[]> => [],
  };
  // No native save surface to stand in for: this shell runs in a browser tab,
  // where gui-app's own File System Access / `<a download>` legs are already
  // the real answer.
  readonly fileSave: null = null;
  readonly service: null = null;
  readonly traycerCli: ITraycerCli | null;
  readonly migration: null = null;
  readonly hostManagement: IHostManagement | null;
  readonly hostTray: null = null;
  readonly hostLifecycle: null = null;
  readonly zoom: null = null;
  readonly deviceDictation: null = null;
  readonly deliveredNotifications: null = null;
  readonly pushPermission: null = null;
  readonly appIconBadge: null = null;
  readonly systemBack: null = null;
  readonly statusBarTap: null = null;
  readonly deviceFlow: MockDeviceFlowHost = new MockDeviceFlowHost();

  /**
   * Test/dev counter - how many times `beginAuthAttempt()` has been invoked.
   * Exposed so tests can assert ordering relative to `openExternalLink(...)`
   * without leaking implementation details of the boundary signal.
   */
  beginAuthAttemptCalls = 0;

  /**
   * Test/dev counter - how many times `requestHostRespawn()` has been
   * invoked. Mirrors `beginAuthAttemptCalls` so tests can assert the host
   * Retry UX drove a respawn request without touching a real lifecycle.
   */
  requestHostRespawnCalls = 0;

  constructor(options: MockRunnerHostOptions) {
    this.signInUrl = options.signInUrl;
    this.authnBaseUrl = options.authnBaseUrl;
    this.localHost = options.localHost;
    this.explicitLastKnownLocalHostId = options.lastKnownLocalHostId;
    this.hosts = options.hosts;
    // Browser/dev topology (D16): the SAME authority engine mounted in the
    // single window behind the in-process adapter. Nothing about the rules
    // changes here - one reporter, the engine's own allocator, the same
    // claim and atomic-inventory semantics - which is what keeps the two
    // bindings from drifting.
    this.selectionAuthorityMount = createInProcessSelectionAuthority({
      fleet: this.selectionFleet,
      identity: this.selectionIdentity,
      // MIRRORS `createDesktopLocalHostEnsurePort`. When this shell has host
      // management, D14's ensure goes where the real one goes - through
      // `convergeReady` - because that call IS the observable event. A mock
      // that answered `ok` directly satisfied the engine while leaving the
      // provisioning invisible to anything watching the controller, so a test
      // asserting "the authority started the host" could not see it happen
      // even when it did.
      //
      // With no management there is no controller to ask, and the answer is
      // read off the FIXTURE rather than being a constant: a mock built WITH a
      // `localHost` snapshot is modelling a shell whose host is already
      // running, so the ensure has nothing to do. Refusing there used to be
      // invisible, because the engine only asked when the local lease was
      // already `dead`; once P1.3's F3(b) ruling let derivation ask for a
      // NEVER-DIALED local host too, the constant refusal fired on every such
      // mock at boot, drove the local lease to `dead` for the retry cooldown
      // (registry §5's ∅ made real), and left `effectiveHostId` null - so the
      // window unbound its host client and every gate/compat surface in the
      // gui-app suite hung on a probe that could no longer run. `localHost ===
      // null` is the only shape that genuinely cannot provision.
      localHostEnsure: {
        // THE DEFERRAL IS LOAD-BEARING, not style. This authority is being
        // constructed right here, and its constructor derives immediately -
        // which calls `ensureReady()` SYNCHRONOUSLY, before the assignment of
        // `this.hostManagement` further down this same constructor has run.
        // An inline read would see `undefined` on the very first ensure, which
        // is the cold-start one that matters most. One microtask puts the read
        // after the constructor completes.
        ensureReady: () =>
          Promise.resolve().then(() => this.ensureLocalHostReady()),
      },
      localOutage: inertLocalHostOutageSignal,
      preferredStore: this.selectionPreferredStore,
      clock: systemAuthorityClock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured: this.poolBaseUrl.length > 0,
    });
    this.selectionAuthority = this.selectionAuthorityMount.client;
    this.publishSelectionFleet();
    this.workspaceFolderPickerPaths =
      options.workspaceFolderPickerPaths === undefined
        ? []
        : options.workspaceFolderPickerPaths;
    this.hasLocalHost =
      options.hasLocalHost === undefined ? true : options.hasLocalHost;
    this.traycerCli =
      options.traycerCli === undefined ? null : options.traycerCli;
    this.hostManagement =
      options.hostManagement === undefined ? null : options.hostManagement;
  }

  beginAuthAttempt(): void {
    this.beginAuthAttemptCalls += 1;
  }

  validateAuthTokenIdentity(
    token: string,
  ): Promise<AuthIdentityValidationResult> {
    // Access-only (§3): the mock mirrors the desktop IPC, which no longer
    // refreshes on a failed lookup — the spend routes through `tokenStore.rotate`.
    return validateAuthTokenIdentityAccessOnly(this.authnBaseUrl, token);
  }

  /**
   * D14's local ensure for this shell - see the port's own note at the
   * authority mount for why it is deferred and why the no-management answer
   * reads the fixture. Kept as a method rather than a closure so that
   * ordering constraint has one place to be explained.
   */
  private async ensureLocalHostReady(): Promise<
    { ok: true } | { ok: false; reason: string; deferred: boolean }
  > {
    const management = this.hostManagement;
    if (management === null) {
      return this.localHost === null
        ? {
            ok: false,
            reason: "local-provisioning-unavailable",
            deferred: false,
          }
        : { ok: true };
    }
    const outcome = await management.convergeReady(false);
    if (outcome.kind === "ok") return { ok: true };
    // Mirrors `createDesktopLocalHostEnsurePort`: a busy lane and a busy host
    // are deferrals (nothing dead-worthy was learned); everything else ran
    // and concluded.
    return {
      ok: false,
      reason: outcome.kind,
      deferred: outcome.kind === "deferred" || outcome.kind === "busy",
    };
  }

  listRegisteredHosts(bearerToken: string): Promise<HostListFetchResult> {
    // The in-memory shell has no CORS boundary, so it calls the shared HTTP
    // helper directly (browser/dev parity with the auth validators above).
    return fetchRegisteredHostsViaHttp(this.authnBaseUrl, bearerToken);
  }

  listUserSessions(
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<ListUserSessionsFetchResult> {
    // Same no-CORS-boundary parity as `listRegisteredHosts` above. Owning the
    // request in-process, it can hand the caller's signal straight to `fetch`
    // and abort the real request.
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
    // rejected it, so holding it would make the next revoke re-send a
    // credential known to be dead and re-prompt in a loop.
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

  mintHostCredential(
    bearerToken: string,
    request: MintHostCredentialRequest,
  ): Promise<MintHostCredentialFetchResult> {
    // The caller's own bearer: the mint is not step-up gated, so this double
    // must not substitute a retained step-up credential either.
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

  readonly linkCodeScanner = null;
  readonly deviceDescriber = null;
  readonly linkLoginDeepLinks = null;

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
    return toRetainedStepUpVerifyResult(result);
  }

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
    // Same no-CORS-boundary parity as `listRegisteredHosts` above.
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
    // Same no-CORS-boundary parity as `listRegisteredHosts` above.
    return deregisterHostViaHttp(this.authnBaseUrl, bearerToken, hostId);
  }

  // The sandbox control plane: same no-CORS-boundary parity as above.
  private sandboxSetupBuildCalls(): SandboxSetupBuildCalls {
    return createSandboxSetupBuildCalls(
      this.serverBaseUrl,
      async () => null,
      fetchEnvironmentTransport,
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

  listSandboxes(bearerToken: string): Promise<SandboxListFetchResult> {
    return listSandboxesViaHttp(this.serverBaseUrl, bearerToken, null);
  }

  listEnvironments(bearerToken: string): Promise<EnvironmentDirectoryResult> {
    return listEnvironmentsViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      fetchEnvironmentTransport,
    );
  }

  saveAutoPolicy(
    bearerToken: string,
    body: string,
  ): Promise<AutoPolicySaveResult> {
    return saveAutoPolicyViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      fetchEnvironmentTransport,
      body,
    );
  }

  attachTaskEnvironment(
    bearerToken: string,
    request: TaskEnvironmentAttachmentRequest,
  ): Promise<TaskEnvironmentAttachmentResult> {
    return attachTaskEnvironmentViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      fetchEnvironmentTransport,
      request,
    );
  }

  async getSandboxCosts(bearerToken: string): Promise<SandboxCostsFetchResult> {
    const stored = await this.tokenStore.get();
    if (stored === null || stored.token !== bearerToken)
      return { kind: "unauthorized" };
    const userId = stored.user.id;
    return readSandboxCostsForAccount(this.serverBaseUrl, null, {
      userId,
      bearerToken,
      isCurrent: async () => {
        const current = await this.tokenStore.get();
        return current?.token === bearerToken && current.user.id === userId;
      },
    });
  }

  getSandboxCost(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxCostFetchResult> {
    return fetchSandboxCostViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      sandboxId,
    );
  }

  getSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxFetchResult> {
    return fetchSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      sandboxId,
    );
  }

  getSandboxCatalogue(
    bearerToken: string,
    context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult> {
    return fetchSandboxCatalogueViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      context,
    );
  }

  getTraycerModels(bearerToken: string): Promise<TraycerModelsFetchResult> {
    return fetchTraycerModelsViaHttp(this.serverBaseUrl, bearerToken, null);
  }

  getVoiceAvailability(
    bearerToken: string,
  ): Promise<VoiceAvailabilityFetchResult> {
    return voiceSessionsAvailabilityViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
    );
  }

  mintVoiceSession(
    bearerToken: string,
    request: VoiceSessionMintRequest,
  ): Promise<VoiceSessionMintFetchResult> {
    return voiceSessionsMintViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      request,
    );
  }

  endVoiceSession(
    bearerToken: string,
    voiceSessionId: string,
  ): Promise<VoiceSessionEndFetchResult> {
    return voiceSessionsEndViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      voiceSessionId,
    );
  }

  /** The last value a window reported, for a test to read back. */
  voiceSessionLive = false;

  setVoiceSessionLive(live: boolean): Promise<void> {
    this.voiceSessionLive = live;
    return Promise.resolve();
  }

  setVoiceSessionIndicator(indicator: VoiceSessionIndicator): Promise<void> {
    // No shell item to show it.
    void indicator;
    return Promise.resolve();
  }

  reportVisibleScreen(screen: VisibleScreen): void {
    // No crash reports of its own to name it on.
    void screen;
  }

  rememberShownCanvas(canvas: ShownCanvas): void {
    // No page process of its own to outlive.
    void canvas;
  }

  forgetShownCanvas(artifactId: string): void {
    void artifactId;
  }

  canvasBoardsBeforePageEnded(artifactId: string): readonly string[] {
    void artifactId;
    return [];
  }

  clearCanvasBoardsBeforePageEnded(artifactId: string): void {
    void artifactId;
  }

  onVoiceTrayAction(handler: (action: VoiceTrayAction) => void): Disposable {
    // No shell item, so no action ever comes from one.
    void handler;
    return { dispose: () => undefined };
  }

  createSandbox(
    bearerToken: string,
    request: SandboxCreateRequest,
  ): Promise<SandboxCreateFetchResult> {
    return createSandboxViaHttp(this.serverBaseUrl, bearerToken, null, request);
  }

  destroySandbox(
    bearerToken: string,
    sandboxId: string,
    onlyIfIdle: boolean,
  ): Promise<SandboxVerbFetchResult> {
    return destroySandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      sandboxId,
      onlyIfIdle,
    );
  }

  patchSandbox(
    bearerToken: string,
    sandboxId: string,
    request: SandboxPatchRequest,
  ): Promise<SandboxVerbFetchResult> {
    return patchSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      sandboxId,
      request,
    );
  }

  updateSandboxVersionPolicy(
    bearerToken: string,
    sandboxId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<SandboxVersionPolicyFetchResult> {
    return updateSandboxVersionPolicyViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      sandboxId,
      input,
    );
  }

  keepSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxVerbFetchResult> {
    return keepSandboxViaHttp(this.serverBaseUrl, bearerToken, null, sandboxId);
  }

  runSandboxVerb(
    bearerToken: string,
    sandboxId: string,
    verb: SandboxLifecycleVerb,
    gesture: SandboxVerbGesture | null,
    timeoutMs: number,
  ): Promise<SandboxLifecycleVerbFetchResult> {
    return runSandboxVerbViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      sandboxId,
      verb,
      gesture,
      timeoutMs,
    );
  }

  getSandboxAutomation(
    bearerToken: string,
    environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult> {
    return getSandboxAutomationViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      environmentId,
    );
  }

  openSandboxAutomation(
    bearerToken: string,
    target: SandboxAutomationOpenTarget | null,
  ): Promise<SandboxAutomationOpenFetchResult> {
    return openSandboxAutomationViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      target,
    );
  }

  // A bot's Slack app, in memory: one app per bot, walked through the
  // server's three install states without a server or a Slack.
  async readSlackApp(
    _bearerToken: string,
    botId: string,
  ): Promise<SlackAppReadResult> {
    return { kind: "ok", app: this.slackApps.get(botId) ?? null };
  }

  async getSlackAppManifest(
    _bearerToken: string,
    botId: string,
  ): Promise<SlackAppManifestResult> {
    const manifest = {
      display_information: { name: "Mock bot" },
      oauth_config: {
        redirect_urls: ["https://server.test.invalid/api/slack/oauth/callback"],
      },
      settings: {
        event_subscriptions: {
          request_url: `https://server.test.invalid/api/slack/events/${botId}`,
        },
      },
    };
    return { kind: "ok", manifest: JSON.stringify(manifest, null, 2) };
  }

  async registerSlackApp(
    _bearerToken: string,
    request: SlackAppRegisterRequest,
  ): Promise<SlackAppWriteResult> {
    for (const app of this.slackApps.values()) {
      if (app.appId === request.appId && app.botId !== request.botId) {
        return {
          kind: "refused",
          status: 409,
          code: SLACK_APP_REFUSAL_APP_TAKEN,
        };
      }
    }
    // A new registration replaces the old one and its install.
    const app: SlackAppView = {
      botId: request.botId,
      appId: request.appId,
      clientId: request.clientId,
      installState: "registered",
      teamId: null,
      teamName: null,
      botUserId: null,
      installedAt: null,
      dmsEnabled: this.slackApps.get(request.botId)?.dmsEnabled ?? true,
    };
    this.slackApps.set(request.botId, app);
    this.slackInstallStates.delete(request.botId);
    return { kind: "ok", app };
  }

  async mintSlackAppInstallUrl(
    _bearerToken: string,
    botId: string,
  ): Promise<SlackAppInstallUrlResult> {
    if (!this.slackApps.has(botId)) {
      return {
        kind: "refused",
        status: 404,
        code: SLACK_APP_REFUSAL_APP_NOT_FOUND,
      };
    }
    const expiresAt = Date.now() + MOCK_SLACK_INSTALL_TTL_MS;
    // Minting another retires the previous one, as the server's does.
    const state = `${botId}.${expiresAt}`;
    this.slackInstallStates.set(botId, { state, expiresAt });
    const url = new URL(MOCK_SLACK_INSTALL_URL);
    url.searchParams.set("state", state);
    return { kind: "ok", url: url.toString(), expiresAt };
  }

  async disconnectSlackApp(
    _bearerToken: string,
    botId: string,
  ): Promise<SlackAppWriteResult> {
    const app = this.slackApps.get(botId);
    if (app === undefined) {
      return {
        kind: "refused",
        status: 404,
        code: SLACK_APP_REFUSAL_APP_NOT_FOUND,
      };
    }
    const next: SlackAppView =
      app.installState === "installed"
        ? { ...app, installState: "uninstalled" }
        : app;
    this.slackApps.set(botId, next);
    return { kind: "ok", app: next };
  }

  async setSlackAppDms(
    _bearerToken: string,
    request: SlackAppDmsRequest,
  ): Promise<SlackAppWriteResult> {
    const app = this.slackApps.get(request.botId);
    if (app === undefined) {
      return {
        kind: "refused",
        status: 404,
        code: SLACK_APP_REFUSAL_APP_NOT_FOUND,
      };
    }
    const next: SlackAppView = { ...app, dmsEnabled: request.dmsEnabled };
    this.slackApps.set(request.botId, next);
    return { kind: "ok", app: next };
  }

  updateBotRunSettings(
    bearerToken: string,
    request: BotUpdateRunSettingsRequest,
  ): Promise<BotSetupWriteResult> {
    return updateBotRunSettingsViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      fetchEnvironmentTransport,
      request,
    );
  }

  updateBotReplyMode(
    bearerToken: string,
    request: BotUpdateReplyModeRequest,
  ): Promise<BotSetupWriteResult> {
    return updateBotReplyModeViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      fetchEnvironmentTransport,
      request,
    );
  }

  deleteBot(
    bearerToken: string,
    request: BotDeleteRequest,
  ): Promise<BotDeleteResult> {
    return deleteBotViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      fetchEnvironmentTransport,
      request,
    );
  }

  /** Test/dev hook: Slack removed the bot's app (`app_uninstalled`). */
  uninstallSlackAppInSlack(botId: string): void {
    const app = this.slackApps.get(botId);
    if (app?.installState === "installed") {
      this.slackApps.set(botId, { ...app, installState: "uninstalled" });
    }
  }

  /** A person's consent on the mock's install page: the bot's app is installed. */
  private consentToMockSlackInstall(url: string): void {
    if (!url.startsWith(`${MOCK_SLACK_INSTALL_URL}?`)) return;
    const state = new URL(url).searchParams.get("state");
    for (const [botId, pending] of this.slackInstallStates) {
      if (pending.state !== state) continue;
      this.slackInstallStates.delete(botId);
      const app = this.slackApps.get(botId);
      if (app === undefined || pending.expiresAt <= Date.now()) return;
      this.slackApps.set(botId, {
        ...app,
        installState: "installed",
        teamId: "T0MOCK",
        teamName: "Mock workspace",
        botUserId: "U0MOCK",
        installedAt: Date.now(),
      });
      return;
    }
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

  decideSecretRequest(
    bearerToken: string,
    environmentId: string | null,
    requestId: string,
    decision: SecretRequestDecision,
  ): Promise<SecretRequestDecideFetchResult> {
    return decideSecretRequestViaHttp(
      this.authnBaseUrl,
      bearerToken,
      environmentId,
      requestId,
      decision,
    );
  }

  async openExternalLink(url: string): Promise<void> {
    this.openedExternalLinks.push(url);
    this.consentToMockSlackInstall(url);
  }

  async getRegisteredUrlSchemes(
    _schemes: readonly string[],
  ): Promise<readonly string[]> {
    // In-memory host has no OS scheme registry; report none registered.
    return [];
  }

  async requestMicrophoneAccess(): Promise<"granted" | "denied"> {
    return "granted";
  }

  async openMicrophoneSettings(): Promise<void> {
    // No-op: no OS settings pane in the in-memory host.
  }

  async openFullDiskAccessSettings(): Promise<void> {
    // No-op: no OS settings pane in the in-memory host.
  }

  onAuthCallback(handler: () => void): Disposable {
    this.authCallbackHandlers.add(handler);
    return {
      dispose: () => {
        this.authCallbackHandlers.delete(handler);
      },
    };
  }

  /** A test wires main's authority here to run desktop account caches. */
  accountCaches: AccountCacheAuthority | null = null;
  readonly secureStorage: ISecureStorage = {
    get: async (key: string): Promise<string | null> => {
      const value = this.secureStorageEntries.get(key);
      return value === undefined ? null : value;
    },
    set: async (key: string, value: string): Promise<void> => {
      this.secureStorageEntries.set(key, value);
    },
    delete: async (key: string): Promise<void> => {
      this.secureStorageEntries.delete(key);
    },
  };

  readonly hostTokens: HostTokenSource = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: (hostId, signInToken, signal) =>
      mintHostTokenViaHttp(this.authnBaseUrl, hostId, signInToken, signal),
    signIn: null,
    now: Date.now,
  });

  readonly tokenStore: ITokenStore = {
    getSignInStorageLow: async () => false,
    subscribeSignInStorageLow: () => ({ dispose: () => undefined }),
    get: async (): Promise<StoredCredentials | null> => {
      const value = this.tokenStoreEntries.get(MOCK_TOKEN_STORE_KEY);
      if (value === undefined) return null;
      // Quarantine suppression, exactly as the real store authority: a pair
      // whose conditional delete is pending is served to NO reader.
      return this.tokenStoreQuarantinedTokens.has(value.token) ? null : value;
    },
    signIn: async (
      tokens: StoredAuthTokens,
      identity: StoredCredentialsIdentity,
    ): Promise<SignInSaveResult> => {
      this.tokenStoreEntries.set(MOCK_TOKEN_STORE_KEY, {
        token: tokens.token,
        refreshToken: tokens.refreshToken,
        savedAt: new Date().toISOString(),
        user: identity,
      });
      this.notifyTokenStoreChangedAfterMutation();
      return "saved";
    },
    rotate: async (expected: {
      readonly userId: string;
      readonly token: string;
    }): Promise<TokenRotateResult> => {
      // In-memory analogue of the locked rotate: the same guards, then a real
      // (test-faked) refresh HTTP call — no file, no lock. Lets gui-app tests
      // drive every rotate outcome by stubbing `fetch` on the authn base URL.
      // Quarantine-filtered like the real authority's mutation view: a pair
      // whose conditional delete is pending can never be returned as
      // `superseded` nor refreshed into a successor.
      const raw = this.tokenStoreEntries.get(MOCK_TOKEN_STORE_KEY) ?? null;
      const stored =
        raw !== null && this.tokenStoreQuarantinedTokens.has(raw.token)
          ? null
          : raw;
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
      const refreshed = await refreshOnceAbortable({
        authnBaseUrl: this.authnBaseUrl,
        token: stored.token,
        refreshToken: stored.refreshToken,
        rotationCode: null,
        clientKind: "desktop",
        signal: null,
      });
      if (refreshed.kind === "network-error") {
        return {
          outcome: "refresh-network",
          pair: null,
          diskPressure: null,
          rejection: null,
        };
      }
      if (refreshed.kind === "rejected") {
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
      this.tokenStoreEntries.set(MOCK_TOKEN_STORE_KEY, next);
      this.notifyTokenStoreChangedAfterMutation();
      return {
        outcome: "applied",
        pair: next,
        diskPressure: null,
        rejection: null,
      };
    },
    delete: async (expectedToken): Promise<"kept" | void> => {
      const current = this.tokenStoreEntries.get(MOCK_TOKEN_STORE_KEY);
      if (
        expectedToken !== undefined &&
        (current?.token ?? null) !== expectedToken
      )
        return "kept";
      this.tokenStoreEntries.delete(MOCK_TOKEN_STORE_KEY);
      this.notifyTokenStoreChangedAfterMutation();
    },
    deleteIfToken: async (
      expectedToken: string,
    ): Promise<"deleted" | "kept"> => {
      // In-memory analogue of the store-authority conditional delete: the
      // compare and delete are synchronous over the map, hence atomic — and
      // the token is QUARANTINED before the attempt, so a failed delete
      // leaves it suppressed for every reader until a retry lands.
      this.tokenStoreQuarantinedTokens.add(expectedToken);
      if (this.tokenStoreConditionalDeleteError !== null) {
        throw this.tokenStoreConditionalDeleteError;
      }
      const stored = this.tokenStoreEntries.get(MOCK_TOKEN_STORE_KEY) ?? null;
      if (stored === null || stored.token !== expectedToken) {
        this.tokenStoreQuarantinedTokens.delete(expectedToken);
        return "kept";
      }
      this.tokenStoreEntries.delete(MOCK_TOKEN_STORE_KEY);
      this.tokenStoreQuarantinedTokens.delete(expectedToken);
      this.notifyTokenStoreChangedAfterMutation();
      return "deleted";
    },
    deleteIfAccount: async (accountId, expectedToken) => {
      const stored = this.tokenStoreEntries.get(MOCK_TOKEN_STORE_KEY) ?? null;
      if (
        expectedToken !== undefined &&
        (stored?.token ?? null) !== expectedToken
      )
        return { kind: "kept", credentials: stored };
      if (stored === null) return { kind: "absent" as const };
      if (stored.user.id !== accountId) {
        return { kind: "kept" as const, credentials: stored };
      }
      this.tokenStoreEntries.delete(MOCK_TOKEN_STORE_KEY);
      this.notifyTokenStoreChangedAfterMutation();
      return {
        kind: "deleted" as const,
        accountId: stored.user.id,
        token: stored.token,
        refreshToken: stored.refreshToken,
      };
    },
    subscribe: (listener: (change: TokenStoreChange) => void): Disposable => {
      this.tokenStoreChangeListeners.add(listener);
      return {
        dispose: () => {
          this.tokenStoreChangeListeners.delete(listener);
        },
      };
    },
    migrateLegacyCredentials: async (
      legacy: StoredAuthTokens,
    ): Promise<CredentialsMigrationOutcome> => {
      // In-memory analogue of the §6 migration (no lock/WAL; real, test-faked
      // probe + refresh HTTP). Faithful on the branches gui-app renderer tests
      // need — a present file wins, an absent file adopts the spent legacy pair;
      // the deep re-entry / rotate-fallback branching is covered against the
      // real store in the desktop suite.
      const existing = this.tokenStoreEntries.get(MOCK_TOKEN_STORE_KEY) ?? null;
      if (existing !== null) {
        return "file-wins";
      }
      const lProbe = await validateAuthTokenIdentityAccessOnceAbortable({
        authnBaseUrl: this.authnBaseUrl,
        token: legacy.token,
        signal: null,
      });
      if (lProbe.kind === "network-error") return "retryable";
      if (lProbe.kind !== "valid") return "identity-unknown";
      const refreshed = await refreshOnceAbortable({
        authnBaseUrl: this.authnBaseUrl,
        token: legacy.token,
        refreshToken: legacy.refreshToken,
        rotationCode: null,
        clientKind: "desktop",
        signal: null,
      });
      if (refreshed.kind === "network-error") return "retryable";
      if (refreshed.kind === "rejected") return "terminal-dead";
      this.tokenStoreEntries.set(MOCK_TOKEN_STORE_KEY, {
        token: refreshed.token,
        refreshToken: refreshed.refreshToken,
        savedAt: new Date().toISOString(),
        user: credentialsIdentityFromAuthenticatedUser(lProbe.user),
      });
      this.notifyTokenStoreChangedAfterMutation();
      return "committed";
    },
  };

  /**
   * Fan out a revisioned `TokenStoreChange` from the current in-memory map.
   * Tests call this after mutating `tokenStoreEntries` to simulate an external
   * write/delete that the owned watcher would have observed.
   *
   * Self-writes from signIn/rotate/delete schedule the notify on a microtask so
   * the AuthService apply path can finish first (mirrors production: the FS
   * watcher fires after the write returns, with a debounce). That keeps the
   * same-bearer reconcile no-op honest instead of racing applyLiveRotateOutcome.
   */
  notifyTokenStoreChanged(): void {
    this.tokenStoreRevision += 1;
    const raw = this.tokenStoreEntries.get(MOCK_TOKEN_STORE_KEY);
    // The fan-out is quarantine-aware like the real authority's: a pending
    // conditional delete is never advertised as a present credential.
    const stored =
      raw !== undefined && this.tokenStoreQuarantinedTokens.has(raw.token)
        ? undefined
        : raw;
    const change: TokenStoreChange = {
      present: stored !== undefined,
      userId: stored?.user.id ?? null,
      revision: this.tokenStoreRevision,
    };
    for (const listener of this.tokenStoreChangeListeners) {
      listener(change);
    }
  }

  private notifyTokenStoreChangedAfterMutation(): void {
    queueMicrotask(() => {
      this.notifyTokenStoreChanged();
    });
  }

  async forceRestartUnresponsiveHost(
    offer: LocalHostUnresponsiveOffer,
  ): Promise<HostRestartRequestResult> {
    if (
      this.localHostUnresponsive?.pid !== offer.pid ||
      this.localHostUnresponsive.offerId !== offer.offerId
    ) {
      return {
        kind: "declined",
        message: "The host is no longer unresponsive.",
      };
    }
    return this.requestHostRespawn();
  }

  async requestHostRespawn(): Promise<HostRestartRequestResult> {
    this.requestHostRespawnCalls += 1;
    return { kind: "restarted" };
  }

  readonly notifications: INotificationHost = {
    systemSettings: null,
    show: async (
      title: string,
      body: string,
      payload: unknown,
      replaceKey: string | null,
      deliveryKey: string | null,
      feedSource: NotificationFeedSource | null,
      foregroundAppLocal: NotificationForegroundAppLocal | null,
      feedOccurrences: ReadonlyArray<NotificationFeedOccurrence> | null,
    ): Promise<NotificationShowOutcome> => {
      this.notificationsSent.push({
        title,
        body,
        payload,
        replaceKey,
        deliveryKey,
        feedSource,
        foregroundAppLocal,
        feedOccurrences,
      });
      // Recording the request is not presenting it: this shell has no native
      // notification capability (see the class doc - notifications are a
      // no-op on web preview), so nothing is shown or relayed and the caller
      // owns the fallback cue. Claiming `presented` here would suppress that
      // cue and leave a blurred dev/preview window with an unseen toast and
      // nothing else.
      return "undeliverable";
    },
    onClick: (handler: (payload: unknown) => void): Disposable => {
      this.notificationClickHandlers.add(handler);
      return {
        dispose: () => {
          this.notificationClickHandlers.delete(handler);
        },
      };
    },
    onForegroundDisplay: (
      handler: (display: NotificationForegroundDisplay) => void,
    ): Disposable => {
      this.notificationForegroundDisplayHandlers.add(handler);
      return {
        dispose: () => {
          this.notificationForegroundDisplayHandlers.delete(handler);
        },
      };
    },
  };

  emitForegroundNotificationDisplay(
    display: NotificationForegroundDisplay,
  ): void {
    for (const handler of this.notificationForegroundDisplayHandlers) {
      handler(display);
    }
  }

  onLocalHostChange(
    handler: (snapshot: LocalHostSnapshot | null) => void,
  ): Disposable {
    handler(this.localHost);
    this.localHostHandlers.add(handler);
    return {
      dispose: () => {
        this.localHostHandlers.delete(handler);
      },
    };
  }

  onLocalHostUnresponsive(
    handler: (state: LocalHostUnresponsive | null) => void,
  ): Disposable {
    handler(this.localHostUnresponsive);
    this.localHostUnresponsiveHandlers.add(handler);
    return {
      dispose: () => {
        this.localHostUnresponsiveHandlers.delete(handler);
      },
    };
  }

  getLastKnownLocalHostId(): Promise<string | null> {
    if (this.explicitLastKnownLocalHostId !== undefined) {
      return Promise.resolve(this.explicitLastKnownLocalHostId);
    }
    // A running host is exactly the case where pid metadata carries its id.
    return Promise.resolve(this.localHost?.hostId ?? null);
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
    this.systemSuspendedHandlers.add(handler);
    return {
      dispose: () => {
        this.systemSuspendedHandlers.delete(handler);
      },
    };
  }

  onNetworkPathChanged(handler: () => void): Disposable {
    this.networkPathChangedHandlers.add(handler);
    return {
      dispose: () => {
        this.networkPathChangedHandlers.delete(handler);
      },
    };
  }

  // ---- Test/dev helpers (not part of IRunnerHost) ---------------------- //

  /**
   * Fires the payload-free browser-return signal to every `onAuthCallback`
   * subscriber, modelling the shell delivering the `traycer://` deep link when
   * the user comes back from the device-approval tab.
   */
  emitAuthCallback(): void {
    for (const handler of this.authCallbackHandlers) {
      handler();
    }
  }

  setLocalHost(snapshot: LocalHostSnapshot | null): void {
    this.localHost = snapshot;
    this.publishSelectionFleet();
    for (const handler of this.localHostHandlers) {
      handler(snapshot);
    }
  }

  /** Test helper: publish the "alive but not responding" verdict. */
  setLocalHostUnresponsive(state: LocalHostUnresponsive | null): void {
    this.localHostUnresponsive = state;
    for (const handler of this.localHostUnresponsiveHandlers) {
      handler(state);
    }
  }

  /** Test helper: fire the OS-wake signal to every `onSystemResumed` subscriber. */
  emitSystemResumed(event: SystemResumeEvent): void {
    for (const handler of this.systemResumedHandlers) {
      handler(event);
    }
  }

  /** Test helper: fire the suspend signal to every `onSystemSuspended` subscriber. */
  emitSystemSuspended(cause: SystemSuspendCause): void {
    for (const handler of this.systemSuspendedHandlers) {
      handler(cause);
    }
  }

  /** Test helper: fire the network-path signal to every subscriber. */
  emitNetworkPathChanged(): void {
    for (const handler of this.networkPathChangedHandlers) {
      handler();
    }
  }

  setHosts(hosts: readonly HostDirectoryEntry[]): void {
    this.hosts = hosts;
    this.publishSelectionFleet();
  }

  /**
   * Republishes the authority's fleet from the mock's directory state.
   *
   * Identity and membership cross, plus each host's `route`, which only
   * shapes the authority's own automatic pick. The dialability verdict does
   * not: it would hand the authority a cloud-shaped liveness signal that
   * invariant 5 forbids it to hold. The `mock` kind counts as remote - it is
   * not this machine's own host.
   *
   * The local host is always a member once known, even when it is absent
   * from `this.hosts` (the mock's separate multi-host directory list): on
   * desktop the local machine reports its own fleet membership directly, not
   * through the registered-hosts directory, so a caller that only sets
   * `localHost`/`hosts: []` to boot a single-host suite must still get a
   * real local candidate rather than an empty fleet the authority can never
   * derive an effective host from.
   */
  private publishSelectionFleet(): void {
    const localHostId = this.getLocalHostIdForSelection();
    const hosts = this.hosts.map((entry) => ({
      hostId: entry.hostId,
      kind:
        entry.hostId === localHostId ? ("local" as const) : ("remote" as const),
      teamOwned:
        isRemoteHostDirectoryEntry(entry) &&
        entry.sandbox !== null &&
        entry.sandbox.ownerTeamId !== null,
      route:
        entry.hostId === localHostId
          ? ("direct" as const)
          : directoryFleetRoute(entry),
    }));
    if (
      localHostId !== null &&
      !hosts.some((entry) => entry.hostId === localHostId)
    ) {
      hosts.push({
        hostId: localHostId,
        kind: "local" as const,
        teamOwned: false,
        route: "direct" as const,
      });
    }
    this.selectionFleet.publish(
      this.selectionIdentity.current().generation,
      localHostId,
      hosts,
    );
  }

  private getLocalHostIdForSelection(): string | null {
    if (this.explicitLastKnownLocalHostId !== undefined) {
      return this.explicitLastKnownLocalHostId;
    }
    return this.localHost?.hostId ?? null;
  }

  setWorkspaceFolderPickerPaths(paths: readonly string[]): void {
    this.workspaceFolderPickerPaths = paths;
  }

  emitNotificationClick(payload: unknown): void {
    for (const handler of this.notificationClickHandlers) {
      handler(payload);
    }
  }

  getTeamChatAutoArchive(
    bearerToken: string,
    teamId: string,
  ): Promise<TeamChatAutoArchiveReadResult> {
    return fetchTeamChatAutoArchiveViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      fetchEnvironmentTransport,
      teamId,
    );
  }

  setTeamChatAutoArchive(
    bearerToken: string,
    teamId: string,
    request: TeamChatAutoArchiveSetRequest,
  ): Promise<TeamChatAutoArchiveWriteResult> {
    return putTeamChatAutoArchiveViaHttp(
      this.serverBaseUrl,
      bearerToken,
      null,
      fetchEnvironmentTransport,
      teamId,
      request,
    );
  }
}

/**
 * In-memory `ITrayState`. Always present so `gui-app` never branches on
 * capability. `setEpics` / `setIndicator` record the last value for test
 * assertions, and `emitEpicSelected` is a test/dev helper so shared and
 * gui-app tests can drive a tray click through the mocked surface.
 */
export class MockTrayState implements ITrayState {
  // Tests flip it to model a shell whose tray is a no-op.
  showsEpics = true;
  epics: readonly TrayEpic[] = [];
  indicator: TrayIndicatorState = "idle";

  private readonly epicSelectedHandlers = new Set<(epicId: string) => void>();

  async setEpics(epics: readonly TrayEpic[]): Promise<void> {
    this.epics = epics;
  }

  async setIndicator(state: TrayIndicatorState): Promise<void> {
    this.indicator = state;
  }

  onEpicSelected(handler: (epicId: string) => void): Disposable {
    this.epicSelectedHandlers.add(handler);
    return {
      dispose: () => {
        this.epicSelectedHandlers.delete(handler);
      },
    };
  }

  // ---- Test/dev helper (not part of ITrayState) ----------------------- //
  emitEpicSelected(epicId: string): void {
    for (const handler of this.epicSelectedHandlers) {
      handler(epicId);
    }
  }
}

/**
 * In-memory `ITraycerCli` for tests and dev shells. Mirrors what the real
 * desktop CLI surfaces: a host-status snapshot, an effective shell config,
 * and a flat env-override map. Mutations replace the in-memory state in-place
 * - no subprocess, no SQLite - so tests can preload deterministic responses
 * and assert renderer behaviour without standing up a host.
 */
export class MockTraycerCli implements ITraycerCli {
  hostStatusSnapshot: TraycerHostStatusSnapshot = {
    running: false,
    pidMetadata: null,
    bootstrapMarkers: [],
    bootstrapLogPath: "/mock/bootstrap.log",
    bootstrapLogTail: "",
  };
  shellConfig: TraycerShellConfig = {
    path: "/bin/zsh",
    args: ["-i", "-l"],
    synthesised: true,
  };
  envOverrides: TraycerEnvOverride[] = [];
  /**
   * Remembered/customised launch specs, mirroring the store's `shell.entries`.
   * Mutated by `shellConfigAdd`/`Remove`/`Set`; drives the "added" rows and the
   * per-shell flags a pick materialises.
   */
  shellEntries: { path: string; args: readonly string[] | null }[] = [];
  detectedShells: readonly TraycerDetectedShell[] = [
    {
      name: "zsh",
      path: "/bin/zsh",
      isDefault: true,
      source: "detected",
      missing: false,
    },
    {
      name: "bash",
      path: "/bin/bash",
      isDefault: false,
      source: "detected",
      missing: false,
    },
  ];
  /**
   * Filesystem the mock probe answers against - absolute paths mapped to
   * whether they're executable. A missing entry probes as "not found".
   */
  probeFs: ReadonlyMap<string, boolean> = new Map([
    ["/bin/zsh", true],
    ["/bin/bash", true],
    ["/usr/local/bin/nu", true],
    ["/etc/hosts", false],
  ]);
  /** Path the next `pickShellProgramFile` resolves with, or null to cancel. */
  pickedProgramFile: string | null = null;

  async hostStatus(): Promise<TraycerHostStatusSnapshot> {
    return this.hostStatusSnapshot;
  }

  async shellConfigGet(): Promise<TraycerShellConfig> {
    return this.shellConfig;
  }

  /** The resolved (materialised) args for `path`: its deviation, else default. */
  private resolvedArgsFor(path: string): string[] {
    const deviation = this.shellEntries.find((e) => e.path === path)?.args;
    return deviation != null ? [...deviation] : [...defaultShellArgs(path)];
  }

  /** Upsert an entry, canonicalising family-default args to a null deviation. */
  private upsertEntry(path: string, args: readonly string[] | null): void {
    const canonical =
      args !== null && !sameFlags(args, defaultShellArgs(path))
        ? [...args]
        : null;
    this.shellEntries = [
      ...this.shellEntries.filter((entry) => entry.path !== path),
      { path, args: canonical },
    ];
  }

  async shellConfigSet(input: TraycerShellConfigSetInput): Promise<void> {
    if (input.args !== null) {
      // Flag customisation: upsert the entry for the effective shell. While on
      // the system default (no explicit selection), keep `synthesised` so the
      // System default row stays checked and the login shell inherits the entry.
      const inAutoState = input.path === null && this.shellConfig.synthesised;
      const effectivePath = input.path ?? this.shellConfig.path;
      this.upsertEntry(effectivePath, input.args);
      this.shellConfig = {
        path: effectivePath,
        args: input.args,
        synthesised: inAutoState,
      };
      return;
    }
    if (input.path !== null) {
      // Picking a shell: materialise its args (entry's, else family default),
      // remember nothing new.
      this.shellConfig = {
        path: input.path,
        args: this.resolvedArgsFor(input.path),
        synthesised: false,
      };
    }
  }

  async shellConfigReset(): Promise<void> {
    // Reset only clears the selection - it returns to the login shell and
    // inherits that shell's entry flags. Entries are untouched.
    const loginShell = "/bin/zsh";
    this.shellConfig = {
      path: loginShell,
      args: this.resolvedArgsFor(loginShell),
      synthesised: true,
    };
  }

  async shellConfigAdd(input: { readonly path: string }): Promise<void> {
    // A freshly-added program runs factory flags: canonicalises to a null
    // deviation, while the mirror materialises the resolved default args.
    this.upsertEntry(input.path, defaultShellArgs(input.path));
    this.shellConfig = {
      path: input.path,
      args: [...defaultShellArgs(input.path)],
      synthesised: false,
    };
  }

  async shellConfigRemove(input: { readonly path: string }): Promise<void> {
    const wasAdded = this.shellEntries.some(
      (entry) => entry.path === input.path,
    );
    if (!wasAdded) return;
    const wasSelected = this.shellConfig.path === input.path;
    this.shellEntries = this.shellEntries.filter(
      (entry) => entry.path !== input.path,
    );
    if (wasSelected) await this.shellConfigReset();
  }

  async shellRevertArgs(input: { readonly path: string }): Promise<void> {
    const entry = this.shellEntries.find((e) => e.path === input.path);
    if (entry === undefined) return; // no entry: no-op, remember nothing new
    this.shellEntries = this.shellEntries.map((e) =>
      e.path === input.path ? { path: e.path, args: null } : e,
    );
    // Re-materialise the mirror when the reverted shell is the selected one
    // (preserving `synthesised` so the System default row stays checked).
    if (this.shellConfig.path === input.path) {
      this.shellConfig = {
        ...this.shellConfig,
        args: [...defaultShellArgs(input.path)],
      };
    }
  }

  async shellProbe(input: {
    readonly path: string;
  }): Promise<TraycerShellProbeResult> {
    const executable = this.probeFs.get(input.path);
    return {
      exists: executable !== undefined,
      executable: executable === true,
    };
  }

  pickShellProgramFile: (() => Promise<string | null>) | null = () =>
    Promise.resolve(this.pickedProgramFile);

  async shellListDetected(): Promise<readonly TraycerDetectedShell[]> {
    const added: TraycerDetectedShell[] = this.shellEntries
      .filter(
        (entry) => !this.detectedShells.some((d) => d.path === entry.path),
      )
      .map((entry) => ({
        name: entry.path.split(/[\\/]/).pop() ?? entry.path,
        path: entry.path,
        isDefault: false,
        source: "added" as const,
        // A remembered path whose file is absent from `probeFs` lists as
        // missing, mirroring the protocol store's list-time `F_OK` probe.
        missing: !this.probeFs.has(entry.path),
      }));
    return [...this.detectedShells, ...added];
  }

  async envOverrideList(): Promise<readonly TraycerEnvOverride[]> {
    return this.envOverrides;
  }

  async envOverrideSet(input: {
    readonly key: string;
    readonly value: string | null;
  }): Promise<void> {
    const filtered = this.envOverrides.filter((row) => row.key !== input.key);
    filtered.push({
      key: input.key,
      value: input.value,
    });
    this.envOverrides = filtered;
  }

  async envOverrideDelete(input: { readonly key: string }): Promise<void> {
    this.envOverrides = this.envOverrides.filter(
      (row) => row.key !== input.key,
    );
  }
}

/**
 * Default `/device/authorize` response handed back by `MockDeviceFlowHost`.
 * `user_code` is the plan's grouped Crockford shape; the URIs/timings are
 * representative so progress/expiry UI and timeout scoping can be exercised.
 */
const MOCK_DEVICE_AUTHORIZATION: DeviceFlowAuthorization = {
  userCode: "ABCDE-FGHIJ",
  verificationUri: "https://app.traycer.ai/device",
  verificationUriComplete:
    "https://app.traycer.ai/device?user_code=ABCDE-FGHIJ",
  expiresInSeconds: 600,
  intervalSeconds: 5,
};

/**
 * In-memory `IDeviceFlowHost`. `start()` hands back a `MockDeviceFlowSession`
 * carrying `nextAuthorization`; set `nextAuthorization = null` to simulate an
 * authorize failure (the real shell returns `null` on network/5xx). Tests drive
 * the terminal outcome with `emitResult(...)` and assert supersede behaviour via
 * `lastSession.cancelled`.
 */
export class MockDeviceFlowHost implements IDeviceFlowHost {
  startCalls = 0;
  nextAuthorization: DeviceFlowAuthorization | null = MOCK_DEVICE_AUTHORIZATION;
  readonly sessions: MockDeviceFlowSession[] = [];

  async start(): Promise<DeviceFlowSession | null> {
    this.startCalls += 1;
    if (this.nextAuthorization === null) {
      return null;
    }
    const session = new MockDeviceFlowSession(this.nextAuthorization);
    this.sessions.push(session);
    return session;
  }

  get lastSession(): MockDeviceFlowSession | null {
    return this.sessions.length === 0
      ? null
      : this.sessions[this.sessions.length - 1];
  }

  /** Test helper: emit the terminal result to the most recent session. */
  emitResult(result: DeviceFlowResult): void {
    this.lastSession?.emit(result);
  }
}

export class MockDeviceFlowSession implements DeviceFlowSession {
  readonly authorization: DeviceFlowAuthorization;
  cancelled = false;
  /** Test counter: how many times the browser-return nudge poked this poll. */
  pollNowCalls = 0;
  // The terminal result is cached for the session's lifetime so every
  // subscriber - late or repeat - replays it, matching the
  // `DeviceFlowSession.onResult` contract (the desktop preload caches likewise).
  private settledResult: DeviceFlowResult | null = null;
  private readonly handlers = new Set<(result: DeviceFlowResult) => void>();

  constructor(authorization: DeviceFlowAuthorization) {
    this.authorization = authorization;
  }

  pollNow(): void {
    this.pollNowCalls += 1;
  }

  onResult(handler: (result: DeviceFlowResult) => void): Disposable {
    // Replay the settled result to a subscription that arrives after the
    // attempt has already concluded (cached, not consumed - a second
    // subscriber still sees it).
    if (this.settledResult !== null) {
      handler(this.settledResult);
      return { dispose: () => undefined };
    }
    this.handlers.add(handler);
    return {
      dispose: () => {
        this.handlers.delete(handler);
      },
    };
  }

  cancel(): void {
    this.cancelled = true;
    this.handlers.clear();
  }

  emit(result: DeviceFlowResult): void {
    if (this.cancelled || this.settledResult !== null) {
      return;
    }
    this.settledResult = result;
    for (const handler of this.handlers) {
      handler(result);
    }
    this.handlers.clear();
  }
}
