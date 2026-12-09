import { loggableIpcError } from "./desktop-state-fault";
import type { AccountCacheAuthority } from "../auth/account-caches";
import { type SandboxSetupBuildCalls } from "./sandbox-setup-builds";
import type { HostOwnershipResult } from "../host-client/host-ownership";
import type { EnvironmentTransport } from "../environment/environment-cloud";
import type { AutoPolicySaveResult } from "../host-client/auto-policy-save";
import type {
  TaskEnvironmentAttachmentRequest,
  TaskEnvironmentAttachmentResult,
} from "../host-client/task-environment-attachment";
import type { EnvironmentDirectoryResult } from "../host-client/environment-directory";
import type { HostTokenSource } from "../auth/host-token-source";
import type {
  TeamChatAutoArchiveReadResult,
  TeamChatAutoArchiveSetRequest,
  TeamChatAutoArchiveWriteResult,
} from "../host-client/team-chat-auto-archive";
import type { DiskPressure } from "@traycer/protocol/config/credentials-mutation";
import type { TeamComputersResult } from "../host-client/team-computers";
import type { TeamComputerInstallTokenResult } from "../host-client/team-computer-install";
import type { SandboxCatalogueReadinessRequest } from "@traycer/protocol/host/sandbox-control";
import type { SandboxArtifactBridge } from "./sandbox-artifacts";
import type { HostPageViewBridge } from "./host-page-view";
import type {
  NotificationFeedDeliveryResult,
  NotificationFeedOccurrence,
} from "../notifications/feed-delivery";
import type { Disposable } from "./uri-callback";
import type { AuthIdentityValidationResult } from "../auth/auth-validation-types";
import type {
  ListUserSessionsFetchResult,
  MintHostCredentialFetchResult,
  RevokeAllSessionsFetchResult,
  RevokeUserSessionFetchResult,
  StepUpChallengeFetchResult,
  RetainedStepUpVerifyFetchResult,
} from "../auth/devices-sessions-fetcher";
import type {
  LinkLoginStatusFetchResult,
  MintLinkLoginCodeFetchResult,
  RespondLinkLoginFetchResult,
} from "../auth/link-login";
import type { MintHostCredentialRequest } from "@traycer/protocol/auth/devices-sessions";
import type { HostListFetchResult } from "../host-client/remote-fetcher";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/host-notifications";
import type { LiveHostAvailability } from "../host-client/host-directory";
import type {
  UpdateHostVersionPolicyFetchResult,
  UpdateHostVersionPolicyInput,
} from "../host-client/host-version-policy-fetcher";
import type { TeamComputerReleaseResult } from "../host-client/team-computer-release";
import type { DeregisterHostFetchResult } from "../host-client/host-deregister-fetcher";
import type {
  SandboxAutomationFetchResult,
  SandboxAutomationOpenFetchResult,
  SandboxCatalogueFetchResult,
  TraycerModelsFetchResult,
  SandboxCostsFetchResult,
  SandboxCostFetchResult,
  SandboxFetchResult,
  SandboxCreateFetchResult,
  SandboxListFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxVerbFetchResult,
  SandboxVersionPolicyFetchResult,
} from "../host-client/sandbox-control";
import type {
  VoiceAvailabilityFetchResult,
  VoiceSessionEndFetchResult,
  VoiceSessionMintFetchResult,
  VoiceSessionIndicator,
  VoiceSessionMintRequest,
  VoiceTrayAction,
} from "../host-client/voice-sessions";
import type {
  SlackAppInstallUrlResult,
  SlackAppManifestResult,
  SlackAppReadResult,
  SlackAppWriteResult,
} from "../host-client/slack-app";
import type {
  SlackAppDmsRequest,
  SlackAppRegisterRequest,
} from "@traycer/protocol/host/slack-app";
import type {
  BotDeleteResult,
  BotSetupWriteResult,
} from "../host-client/bot-setup";
import type {
  BotDeleteRequest,
  BotUpdateReplyModeRequest,
  BotUpdateRunSettingsRequest,
} from "@traycer/protocol/host/bot/schemas";
import type {
  EnvironmentApiKeyReplaceRequest,
  EnvironmentApiKeyReplaceResult,
  EnvironmentProvidersFetchResult,
  SandboxGrantsFetchResult,
  TeamEnvironmentFetchResult,
  SecretRequestDecideFetchResult,
} from "../host-client/sandbox-secrets";
import type { SecretRequestDecision } from "@traycer/protocol/host/sandbox-secrets";
import type {
  SandboxAutomationOpenTarget,
  SandboxCreateRequest,
  SandboxLifecycleVerb,
  SandboxPatchRequest,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import type { SelectionAuthorityClient } from "../host-selection/selection-authority-contract";
import type { StoredCredentials } from "@traycer/protocol/config/credentials";
import type {
  HostDoctorIssue as MaintenanceDoctorIssue,
  HostGetInstallationInfoResponse,
  HostUpdateCheckResponseV11,
} from "@traycer/protocol/host/maintenance/index";
import type {
  HostUpdateAttemptContinuation,
  HostUpdateAttemptError,
  HostUpdateAttemptPhase,
} from "@traycer/protocol/config/host-update-attempt";
import type { BrowserViewBridge } from "./browser-view";
import type {
  HostLifecycleMode,
  HostLifecyclePolicyWriter,
} from "@traycer/protocol/config/host-lifecycle-policy";

export type { StoredCredentials } from "@traycer/protocol/config/credentials";
export type {
  HostLifecycleMode,
  HostLifecyclePolicyWriter,
} from "@traycer/protocol/config/host-lifecycle-policy";

export interface RendererCrashTelemetryInput {
  readonly appVersion: string | null;
  readonly buildRevision: string | null;
  readonly componentStack: string | null;
  readonly correlationId: string;
  readonly fingerprint: string;
  readonly timestamp: number;
}

export interface IRendererCrashTelemetryHost {
  persist(input: RendererCrashTelemetryInput): Promise<void>;
}

/**
 * What a shell can say about the wake it is reporting through
 * `IRunnerHost.onSystemResumed`.
 */
export type SystemResumeEvent = {
  /**
   * How long the runtime was demonstrably suspended before this resume, in
   * milliseconds - or `null` when the shell cannot measure it (desktop
   * `powerMonitor` reports no sleep duration; a mobile shell that never saw
   * the background edge has no stamp to measure from).
   *
   * The number changes what a wake consumer should DO with the sockets the
   * freeze left behind: a brief measured suspend deserves a short probe of a
   * socket that may have survived, a long one means the OS has torn the
   * socket down and probing it only delays the redial. `null` keeps the
   * conservative desktop-calibrated behavior.
   */
  readonly backgroundedForMs: number | null;
  /**
   * The machine woke behind its lock screen: the shell is running again, but
   * the person is not back until the unlock, which the shell reports as a wake
   * of its own. Only the desktop sees a lock screen; a mobile app is not in
   * the foreground behind one.
   */
  readonly screenLocked: boolean;
};

/** What a device dictation session tells its caller. */
export interface DeviceDictationCallbacks {
  /** The recognizer accepts audio from now on. */
  readonly onReady: () => void;
  /**
   * A transcript of audio sent so far that no earlier call has covered. A
   * recognizer may raise one at each pause; the last comes after `flush`.
   */
  readonly onTranscript: (text: string) => void;
  /** Everything sent before `flush` has been transcribed; the session is over. */
  readonly onFlushed: () => void;
  /**
   * The session failed and is over. `permissionDenied` is true when the OS
   * refuses this app speech recognition, which the person repairs on the
   * page `openMicrophoneSettings` opens.
   */
  readonly onError: (error: {
    readonly message: string;
    readonly permissionDenied: boolean;
  }) => void;
}

export interface DeviceDictationSession {
  /** PCM16 mono, little endian, at the rate the session was opened with. */
  sendAudio(pcm: Uint8Array): void;
  /** No more audio: transcribe what was sent, then `onTranscript` and `onFlushed`. */
  flush(): void;
  /** Ends the session and discards what was not transcribed. */
  close(): void;
}

/**
 * Dictation transcribed by the device's own recognizer. The renderer captures
 * the microphone itself and hands the audio over, so the native side opens no
 * microphone. Audio is never sent anywhere: a language the device cannot
 * transcribe by itself is reported unavailable, not transcribed elsewhere.
 */
export interface IDeviceDictationHost {
  /**
   * Whether the device can transcribe `language` by itself right now.
   * `"auto"` is the device's own language.
   */
  isAvailable(language: string): Promise<boolean>;
  /** No callback is raised before `open` returns. */
  open(options: {
    readonly language: string;
    readonly sampleRate: number;
    readonly callbacks: DeviceDictationCallbacks;
  }): DeviceDictationSession;
}

/**
 * The kind of screen in front of the person, as a crash report names it: one
 * fixed word from the app's own navigation, so reports group by it. Never an
 * id or a title. Inside a task, the kind of the tile the phone shows; `task`
 * is a task with no tile open, and `other` a tile with no kind of its own.
 */
export type VisibleScreenKind =
  | "sign_in"
  | "onboarding"
  | "home"
  | "new_task"
  | "task_history"
  | "tracy"
  | "settings"
  | "sample_workspace"
  | "notifications"
  | "task"
  | "chat"
  | "canvas"
  | "page"
  | "document"
  | "file"
  | "terminal"
  | "browser"
  | "diff"
  | "pull_request"
  | "simulator"
  | "graph"
  | "other";

/**
 * A canvas's boards, and how many of them are live: rendered as a page
 * rather than a placeholder, which is what a canvas costs in memory.
 */
/** A canvas on screen, by its artifact id, and the paths of its live boards. */
export interface ShownCanvas {
  readonly artifactId: string;
  readonly liveBoards: readonly string[];
}

export interface CanvasBoardCounts {
  readonly boards: number;
  readonly liveBoards: number;
  /**
   * Whether the canvas is drawn in a page of its own (the iOS canvas page),
   * which paints boards at the size they are shown. False everywhere else,
   * and on iOS when that page could not be opened: the canvas is then drawn
   * in the app's page and every board costs its full size.
   */
  readonly inCanvasPage: boolean;
}

/**
 * The screen in front of the person (see {@link VisibleScreenKind}). A
 * canvas carries its counts, or `null` until its editor has published them.
 */
export type VisibleScreen =
  | { readonly kind: "canvas"; readonly counts: CanvasBoardCounts | null }
  | { readonly kind: Exclude<VisibleScreenKind, "canvas"> };

/**
 * Composite runner-host surface consumed by `gui-app` on standalone desktop
 * and mobile shells.
 *
 * `IRunnerHost` intentionally stays platform-agnostic: the shared module must
 * not import Electron or Capacitor types. Concrete implementations live under
 * `clients/desktop/` (Electron preload bridge - `contextBridge` +
 * `ipcRenderer.invoke`) and `clients/mobile/`
 * (`Capacitor.Plugins.RunnerHost.get()`).
 *
 * Methods that may cross a process boundary are promise-returning so the
 * Electron preload can implement them via `ipcRenderer.invoke` without
 * needing a synchronous shim. Subscriptions return a synchronous
 * `Disposable` because the underlying `ipcRenderer.on` registration is
 * synchronous in the renderer.
 *
 * Capability semantics:
 * - `tray`, `notifications`, and `workspaceFolders` are always present.
 *   Shells without a native capability install a no-op implementation whose
 *   event emitters never fire or whose picker returns an empty selection.
 *   Callers never branch on `null`.
 * - `onLocalHostChange(handler)` is the only way to observe the bundled
 *   local host. The handler is invoked synchronously on subscribe with
 *   the current snapshot (or `null` when no host is running), and again
 *   on every subsequent transition. There is no separate `getLocalHost()`.
 * - `workspaceFolders` lets `gui-app` ask the shell for native folder-picker
 *   UX. Shells without native folder access return an empty selection.
 *
 * The concrete `IRunnerHost` is constructed by each shell at bootstrap and
 * passed explicitly into `<TraycerApp />`. Shared code does not resolve or
 * register it through module-level globals.
 */
export interface IRunnerHost extends SandboxSetupBuildCalls {
  /**
   * Durable renderer-crash sink. Desktop forwards directly to its main-process
   * file logger so a dying renderer cannot lose the boundary's component stack.
   * Shells without a local durable sink omit the capability.
   */
  readonly crashTelemetry?: IRendererCrashTelemetryHost;

  /** Complete native browser capability, or null on shells without one. */
  readonly browserView: BrowserViewBridge | null;

  /** Serves mounted artifact files to sandbox frames, or null without a native scheme. */
  readonly sandboxArtifacts: SandboxArtifactBridge | null;

  /** Opens a host's loopback page in a web view of this device's own, or null on shells without one. */
  readonly hostPageView: HostPageViewBridge | null;

  /**
   * Browser-safe sign-in URL the shell wants `gui-app` to open when the
   * user initiates auth. Shells embed their own callback scheme (custom
   * protocol on desktop, universal link on mobile), so the URL is
   * shell-owned and read-only here.
   */
  readonly signInUrl: string;

  /**
   * Browser-safe base URL for the AuthnV3 service. Parity with `signInUrl`:
   * shell-owned, browser-safe, read-only. Used both for sign-in URL
   * composition and by host-side token validation against the identity routes
   * under `${authnBaseUrl}/api/v3/user` (see `shared/auth/auth-validation.ts`
   * for which one is reached and when).
   */
  readonly authnBaseUrl: string;

  /**
   * Each request sent once, never following a redirect. The shell owns it: a phone's
   * patched `fetch` ignores `redirect`.
   */
  readonly environmentTransport: EnvironmentTransport;

  /**
   * Browser-safe WebSocket attach endpoint for the Remote Host Support relay
   * (Architecture §3/§4b, S2/T14), e.g. `wss://relay.traycer.ai/attach`.
   * Shell-owned, read-only, parity with `authnBaseUrl`. Populated onto a
   * connectable `RemoteHostDirectoryEntry.websocketUrl` so the existing
   * `kind === "remote"` transport branch (`createRemoteHostTransport`) can
   * dial it — the relay itself routes by the opaque `rendezvousId` carried
   * inside the CS-minted attach grant, so this URL never varies per host.
   */
  readonly relayBaseUrl: string;

  /**
   * The server pool's session socket (`wss://…/v1/session`), from this
   * build's own configuration, or `""` when the build has no pool. The only
   * input `poolHostDirectoryEntry` takes, so the pool entry is never a claim a
   * peer made.
   */
  readonly poolBaseUrl: string;

  /**
   * Validates a Traycer bearer token and returns the full AuthnV3 identity
   * shape required to mint a client `RequestContext`. ACCESS-ONLY (tech plan
   * §3): a single identity lookup with NO refresh-on-401 fallback, so it
   * can never spend a refresh token - a stale token comes back `rejected` and
   * the caller routes the spend through the locked `tokenStore.rotate`. Desktop
   * shells perform this in Electron main so renderer CSP/CORS cannot turn a
   * valid OAuth callback into a false invalid-token result.
   */
  validateAuthTokenIdentity(
    token: string,
  ): Promise<AuthIdentityValidationResult>;

  /**
   * Fetches the signed-in user's host registry + live status from authn-v3's
   * `GET /api/v3/hosts` with the user bearer (Remote Host Support §7). Desktop
   * shells run this in Electron main so renderer-origin CORS does not block the
   * request — authn-v3's CORS allow-list is the web dashboard origin, not the
   * app renderer — exactly as the token-validation calls above do. Browser/dev
   * shells may call the shared `fetchRegisteredHostsViaHttp` helper directly.
   * Never throws: transport failures collapse into the discriminated result.
   */
  listRegisteredHosts(bearerToken: string): Promise<HostListFetchResult>;

  /**
   * Fetches the signed-in user's account sessions from authn-v3. Desktop shells
   * run this in Electron main for the same renderer-origin CORS reason as token
   * validation. Transport failures collapse into the result rather than
   * throwing; a cancellation via `signal` is the one case that may reject.
   *
   * `signal` is the reading TanStack query's cancellation. It matters beyond
   * saving a request: the caller's repair path spends a single-use refresh
   * rotation, so a list nobody is waiting on must stop before it gets there.
   * Shells that own the request in-process abort it for real; shells that run it
   * behind an IPC boundary settle the caller and let the bounded request finish.
   */
  listUserSessions(
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<ListUserSessionsFetchResult>;

  /**
   * Revokes one session family. Callers pass the user's normal session bearer
   * plus whether the runner-host boundary should attach its retained step-up
   * credential. Renderer callers never pass the raw step-up bearer.
   */
  revokeUserSession(
    bearerToken: string,
    familyId: string,
    useStepUpCredential: boolean,
  ): Promise<RevokeUserSessionFetchResult>;

  /**
   * Revokes all other sessions and broadcasts host/session invalidation. This
   * is the panic lever: callers verify a fresh step-up challenge for every
   * invocation, then the runner-host boundary attaches the retained step-up
   * credential internally.
   */
  revokeAllSessions(bearerToken: string): Promise<RevokeAllSessionsFetchResult>;

  /**
   * Mints a device credential for a connected host, so the host can keep
   * working on the user's behalf after this client disconnects. The renderer
   * passes its ordinary bearer; there is no step-up variant, because the mint is
   * not step-up gated (see the mint route's doc comment).
   *
   * Unlike the revoke calls, the RESULT here carries live credentials (a
   * host-audience access JWS and a refresh JWE). They necessarily cross back
   * into the renderer, because the stream socket that must carry them to the
   * host lives there.
   */
  mintHostCredential(
    bearerToken: string,
    request: MintHostCredentialRequest,
  ): Promise<MintHostCredentialFetchResult>;

  requestStepUpChallenge(
    bearerToken: string,
  ): Promise<StepUpChallengeFetchResult>;

  /**
   * Mints a one-time link-login code under the user bearer — the "Link mobile
   * app" QR surface. The RESULT carries the raw code back into the renderer
   * by necessity: the QR that must display it renders there. The code is
   * short-lived and single-use, and the surface re-mints while open, so the
   * renderer never holds a long-lived secret.
   */
  mintLinkLoginCode(
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<MintLinkLoginCodeFetchResult>;

  /**
   * The minting surface's view of its own code — whether a phone has claimed
   * it, and the server-observed claimant metadata for the confirmation
   * prompt. Owner-only on the server.
   */
  linkLoginStatus(
    bearerToken: string,
    code: string,
    signal: AbortSignal,
  ): Promise<LinkLoginStatusFetchResult>;

  /**
   * The minting surface's decision on a claimed code. Approval is the step
   * that authorizes the phone's session; a scan alone never does.
   */
  respondLinkLogin(
    bearerToken: string,
    code: string,
    approve: boolean,
  ): Promise<RespondLinkLoginFetchResult>;

  /**
   * Native QR scanner for the link-login sign-in path, or `null` where no
   * camera scanner exists (desktop, plain browser, tests). A capability, not
   * identity (see `lib/mobile-app.ts` in gui-app): the paste-the-code
   * fallback must render regardless, because a null scanner — and a denied
   * camera permission on a non-null one — are both ordinary states of the
   * same surface.
   */
  readonly linkCodeScanner: ILinkCodeScanner | null;

  /**
   * Self-description of the DEVICE for human-facing prompts — the link-login
   * approver card and the session row. Present only where the shell knows
   * something better than the browser UA (the mobile app reads the hardware
   * model natively); `null` elsewhere, and consumers fall back to
   * `navigator.userAgent`. Descriptive, never identity.
   */
  readonly deviceDescriber: IDeviceDescriber | null;

  /**
   * Link-login codes the OS handed this shell as a launch/open URL — a QR
   * scanned by the system camera rather than by the in-app scanner. `null`
   * wherever the OS never delivers one (desktop, plain browser, tests).
   *
   * A capability alongside `linkCodeScanner`, not a replacement for it: this
   * one is not initiated by the user inside the app, so it can arrive before
   * any surface is mounted and it can arrive while already signed in. Both are
   * the consumer's problem, and the port's contract is what makes them
   * solvable — see `ILinkLoginDeepLinkSource`.
   */
  readonly linkLoginDeepLinks: ILinkLoginDeepLinkSource | null;

  /**
   * Verifies a step-up OTP and retains the short-TTL bearer credential inside
   * the runner-host boundary. Returns only expiry metadata for renderer batch
   * window logic.
   */
  verifyStepUpChallenge(
    bearerToken: string,
    code: string,
  ): Promise<RetainedStepUpVerifyFetchResult>;

  /**
   * Applies a version-policy write for one host with the user bearer
   * (Remote Host Support §13, T16): `PATCH /api/v3/hosts/:hostId` — "Update
   * now" (`desiredVersion`), the auto-update toggle (`updatePolicy`), or the
   * drain-gate force ("Apply now — ends N sessions", `force: true`). Desktop
   * shells run this in Electron main for the same CORS reason as
   * `listRegisteredHosts`; browser/dev shells may call the shared
   * `updateHostVersionPolicyViaHttp` helper directly. Never throws: transport
   * failures collapse into the discriminated result.
   */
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

  /**
   * "Remove from account" — `POST /api/v3/hosts/:hostId/deregister` with the
   * user bearer. Desktop shells run this in Electron main for the same CORS
   * reason as `listRegisteredHosts` / `updateHostVersionPolicy`; browser/dev
   * shells may call the shared `deregisterHostViaHttp` helper directly. Never
   * throws: transport failures collapse into the discriminated result.
   *
   * This is a REGISTRY-only write, like the version policy above and unlike
   * anything on `IHostManagement`: it needs no route to the machine and nothing
   * on the machine changes. The computer stays out of the account until a
   * sign-in made on that computer after the removal; see
   * `host-deregister-fetcher.ts` for exactly what the route does.
   */
  deregisterHostFromAccount(
    bearerToken: string,
    hostId: string,
  ): Promise<DeregisterHostFetchResult>;

  /**
   * The sandbox control plane (traycer-server `/api/sandboxes`) with the user
   * bearer: the user's sandboxes, their cost and the user's awake burn, the
   * catalogue the create form prices from, create, destroy, the lifecycle
   * verbs (the card's suspend / resume / stop / start, and the wake a tab open
   * calls before dialing a suspended or stopped sandbox), and the user's
   * Automations host (its read, and the open that creates or wakes it). Each shell owns its traycer-server base URL
   * the way it owns `authnBaseUrl`. Desktop runs these in Electron main
   * (traycer-server's CORS allow-list is the web dashboard origin); mobile
   * goes through the native HTTP layer; browser/dev shells call the shared
   * helpers in `host-client/sandbox-control.ts` directly. Never throw:
   * failures collapse into the discriminated results.
   */
  listSandboxes(bearerToken: string): Promise<SandboxListFetchResult>;
  /** Read from traycer-server so the list needs no computer awake. Never throws. */
  listEnvironments(bearerToken: string): Promise<EnvironmentDirectoryResult>;
  /** Never throws. */
  saveAutoPolicy(
    bearerToken: string,
    body: string,
  ): Promise<AutoPolicySaveResult>;
  /** Never throws. */
  attachTaskEnvironment(
    bearerToken: string,
    request: TaskEnvironmentAttachmentRequest,
  ): Promise<TaskEnvironmentAttachmentResult>;
  getSandboxCosts(bearerToken: string): Promise<SandboxCostsFetchResult>;
  getSandboxCost(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxCostFetchResult>;
  /** One sandbox by id, a destroyed one included. Never throws. */
  getSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxFetchResult>;
  getSandboxCatalogue(
    bearerToken: string,
    context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult>;
  /** `GET /api/traycer/models`: the Traycer models every sandbox runs. */
  getTraycerModels(bearerToken: string): Promise<TraycerModelsFetchResult>;
  /**
   * The voice session routes (traycer-server `/api/voice/sessions`) with the
   * user bearer: the SDP exchange that opens a session on the person's own
   * account, and the end that closes it. Same placement as the sandbox
   * control plane above (Electron main on desktop, native HTTP on mobile, the
   * shared helpers in `host-client/voice-sessions.ts` elsewhere). Never
   * throw: failures collapse into the discriminated results.
   */
  getVoiceAvailability(
    bearerToken: string,
  ): Promise<VoiceAvailabilityFetchResult>;
  mintVoiceSession(
    bearerToken: string,
    request: VoiceSessionMintRequest,
  ): Promise<VoiceSessionMintFetchResult>;
  endVoiceSession(
    bearerToken: string,
    voiceSessionId: string,
  ): Promise<VoiceSessionEndFetchResult>;
  /**
   * Tells the shell whether this window holds a live voice session. A
   * desktop window whose voice is live is hidden rather than destroyed when
   * the person closes it (the microphone and the session live in its
   * renderer; Tanveer, 2026-10-29: window close keeps the session, lock,
   * sleep and quit end it). Shells with one window and no close (mobile,
   * web) take no action.
   */
  setVoiceSessionLive(live: boolean): Promise<void>;
  /**
   * Tells the shell what this window's live session is doing, for the item
   * the desktop shows while the window is away (macOS menu bar, the Windows
   * and Linux notification area): listening, muted, or paused for
   * dictation. Shells with no such item take no action.
   */
  setVoiceSessionIndicator(indicator: VoiceSessionIndicator): Promise<void>;
  /**
   * Tells the shell which screen is in front of the person, each time it
   * changes, so the shell's own crash reports can say what was open. The
   * phone shells put it on every report, theirs and their native SDKs'.
   * Shells with no crash reports of their own take no action.
   */
  reportVisibleScreen(screen: VisibleScreen): void;
  /**
   * Tells the shell which boards of a canvas on screen are live, each time
   * that changes. The iOS shell keeps it in memory only, by canvas, for the
   * page that reloads if this one's process ends
   * (`canvasBoardsBeforePageEnded`). Other shells take no action.
   */
  rememberShownCanvas(canvas: ShownCanvas): void;
  /** The canvas has left the screen: the shell drops what it kept for it. */
  forgetShownCanvas(artifactId: string): void;
  /**
   * The boards a canvas had live when this page's previous process ended,
   * read before the app first rendered: iOS ends that process when the page
   * outgrows the memory it may use, and loading the same boards again could
   * end it again. Empty when there are none, or once cleared.
   */
  canvasBoardsBeforePageEnded(artifactId: string): readonly string[];
  /** The canvas has shown those boards paused; they are not given again. */
  clearCanvasBoardsBeforePageEnded(artifactId: string): void;
  createSandbox(
    bearerToken: string,
    request: SandboxCreateRequest,
  ): Promise<SandboxCreateFetchResult>;
  destroySandbox(
    bearerToken: string,
    sandboxId: string,
    onlyIfIdle: boolean,
  ): Promise<SandboxVerbFetchResult>;
  patchSandbox(
    bearerToken: string,
    sandboxId: string,
    request: SandboxPatchRequest,
  ): Promise<SandboxVerbFetchResult>;
  /**
   * `PATCH /api/sandboxes/:id/update-policy`: a team sandbox's version
   * policy, decided by the rule its stop and destroy use. Run where
   * `patchSandbox` runs. Never throws.
   */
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
  ): Promise<SandboxLifecycleVerbFetchResult>;
  getSandboxAutomation(
    bearerToken: string,
    environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult>;
  openSandboxAutomation(
    bearerToken: string,
    target: SandboxAutomationOpenTarget | null,
  ): Promise<SandboxAutomationOpenFetchResult>;
  /**
   * A bot's Slack app (traycer-server `/api/slack/apps/*`) with the person's
   * bearer, for its members: the app as they see it, the manifest it is
   * created from, the credentials' registration, Slack's install URL, the
   * disconnect and the DM setting. Same placement as the sandbox control
   * plane above: desktop in Electron main, mobile through the native HTTP
   * layer. See `host-client/slack-app.ts`. Never throw.
   */
  readSlackApp(bearerToken: string, botId: string): Promise<SlackAppReadResult>;
  getSlackAppManifest(
    bearerToken: string,
    botId: string,
  ): Promise<SlackAppManifestResult>;
  registerSlackApp(
    bearerToken: string,
    request: SlackAppRegisterRequest,
  ): Promise<SlackAppWriteResult>;
  mintSlackAppInstallUrl(
    bearerToken: string,
    botId: string,
  ): Promise<SlackAppInstallUrlResult>;
  disconnectSlackApp(
    bearerToken: string,
    botId: string,
  ): Promise<SlackAppWriteResult>;
  setSlackAppDms(
    bearerToken: string,
    request: SlackAppDmsRequest,
  ): Promise<SlackAppWriteResult>;
  /**
   * No host in the path. Never throws. Never
   * throw.
   */
  updateBotRunSettings(
    bearerToken: string,
    request: BotUpdateRunSettingsRequest,
  ): Promise<BotSetupWriteResult>;
  updateBotReplyMode(
    bearerToken: string,
    request: BotUpdateReplyModeRequest,
  ): Promise<BotSetupWriteResult>;
  deleteBot(
    bearerToken: string,
    request: BotDeleteRequest,
  ): Promise<BotDeleteResult>;
  /**
   * The secrets broker (authn), with the user's bearer: the grants one
   * sandbox host holds, and the answer to an agent's grant request. See
   * `host-client/sandbox-secrets.ts`.
   */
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
  decideSecretRequest(
    bearerToken: string,
    environmentId: string | null,
    requestId: string,
    decision: SecretRequestDecision,
  ): Promise<SecretRequestDecideFetchResult>;
  openExternalLink(url: string): Promise<void>;

  /**
   * Given a set of bare URL-scheme names (e.g. `"vscode"`, `"cursor"`), returns
   * the subset that has a registered handler on THIS machine - the same OS
   * scheme-handler registry the shell consults when launching `scheme://…`
   * (LaunchServices on macOS, the registry on Windows, xdg on Linux). The query
   * is by scheme only: it never matches an application name or bundle path, so a
   * renamed or relocated install is still detected as long as it still registers
   * its scheme. Used to hide "Open in <editor>" options that would fail to
   * launch. Shells with no native scheme registry (mobile, web, tests) resolve
   * an empty list; callers treat that as "offer nothing native".
   */
  getRegisteredUrlSchemes(
    schemes: readonly string[],
  ): Promise<readonly string[]>;

  /**
   * Ensures OS microphone access before voice capture. On macOS, iOS and
   * Android this triggers the native permission prompt when the status is
   * undetermined, and returns the existing decision otherwise (none of them
   * re-prompts a denied app - the caller then routes to
   * `openMicrophoneSettings`). Shells without a native gate resolve
   * `"granted"` and let `getUserMedia` drive the prompt.
   */
  requestMicrophoneAccess(): Promise<MicrophoneAccessStatus>;

  /**
   * Opens the OS Privacy → Microphone settings pane so the user can re-grant
   * mic access (used by the voice-input and voice-session "denied"
   * affordances). Desktop opens the native pane and the phone the app's own
   * settings page; shells without a settings deep link (web, tests) implement
   * this as a resolved no-op.
   */
  openMicrophoneSettings(): Promise<void>;

  /**
   * Opens the macOS Privacy → Full Disk Access pane, where the login import
   * sends a user whose Safari jar the OS refused to let Traycer read. A
   * dedicated method rather than an `openExternalLink(...)` of the pane's
   * `x-apple.systempreferences:` URL, which the desktop's http(s)-only link
   * gate would refuse silently. Shells without the pane (other platforms,
   * mobile/web/tests) implement this as a resolved no-op.
   */
  openFullDiskAccessSettings(): Promise<void>;

  /**
   * Called by the GUI auth controller immediately before
   * `openExternalLink(...)`.
   * Implementations close the previous attempt window (so any callback URL
   * still pending from the previous attempt is treated as stale) and start a
   * fresh attempt window. After this signal, every subsequent `appUrlOpen`
   * (or equivalent shell-delivered callback event) is unambiguously part of
   * the new attempt. Shells whose callback delivery does not require URL
   * dedupe MAY implement this as a no-op.
   */
  beginAuthAttempt(): void;

  /**
   * Subscribes to the browser-return signal the shell delivers when the user
   * comes back from the device-approval browser tab (the `traycer://` deep
   * link on desktop). The signal is **payload-free**: device flow is the only
   * interactive login, so the shell carries no token or code here - it only
   * tells the renderer "the browser returned" so the in-flight device poll can
   * fire immediately instead of waiting out its interval. The token always
   * arrives through the device-flow poll (`IDeviceFlowHost`), never here, and
   * sign-in still completes poll-only if this never fires.
   */
  onAuthCallback(handler: () => void): Disposable;

  /**
   * OAuth 2.0 Device Authorization Grant (RFC 8628) controller, owned by the
   * shell's privileged process. On desktop the authorize call AND the
   * `/device/token` poll loop run in Electron main so they are CORS-safe (the
   * authn endpoints don't allow the renderer origin) and survive renderer
   * window close / sleep - the renderer only observes the terminal outcome.
   * Shells with no device-flow
   * backend (mobile, web, in-browser dev) install a no-op whose `start()`
   * resolves `null`. Always present; callers never branch on `null`.
   */
  readonly deviceFlow: IDeviceFlowHost;

  readonly secureStorage: ISecureStorage;
  /**
   * The desktop main process's authority over account caches, or `null` in a
   * shell whose caches have one lifetime for the device.
   */
  readonly accountCaches: AccountCacheAuthority | null;
  readonly notifications: INotificationHost;
  readonly tray: ITrayState;
  readonly workspaceFolders: IWorkspaceFoldersHost;
  readonly fileDrops: IFileDropHost;
  /**
   * How this shell commits a blob the user asked to keep, or `null` where it
   * owns no native route and the caller falls back to the browser save APIs.
   * A capability, not an identity: a plain desktop browser tab is `null` here
   * without being any less of a desktop.
   */
  readonly fileSave: IFileSaveHost | null;
  /**
   * Desktop display-zoom surface. Present on desktop shells and `null` on
   * shells that do not own a native app-scale control.
   */
  readonly zoom: IZoomHost | null;

  /**
   * Typed token-storage capability shared across shells. Always present -
   * same convention as `tray` and `notifications`. Callers never branch on
   * `null`. Desktop backs this with the OS keychain via the Electron
   * preload bridge; mobile backs it with the native secure store; in-memory
   * implementations (dev runner, tests) keep a single round-trippable entry.
   */
  readonly tokenStore: ITokenStore;

  /**
   * The only credential this app ever puts in a frame to a host. Desktop backs it
   * with main's file, mobile with the secure store.
   */
  readonly hostTokens: HostTokenSource;

  /**
   * Declares whether this shell actually exposes a local-host stream.
   *
   * `true` on shells that bundle and spawn a local host (desktop). `false`
   * on shells that have no local-host concept at all (mobile, web). The
   * local-host lifecycle keys off this so the signed-in host-wait UX only
   * drives on shells that actually have a local host to wait for; shells that
   * set this to `false` pass through to shell-specific UX
   * (e.g. `<MobileHostGate />`) without seeing the desktop "Retry" card.
   *
   * Shells that set this to `false` MUST still honour the
   * `onLocalHostChange(...)` contract - the handler is invoked synchronously
   * on subscribe with `null` - so downstream consumers that do observe the
   * stream are not exposed to a branch on capability.
   */
  readonly hasLocalHost: boolean;

  /**
   * Why this build cannot reach the sandbox control plane at all, or `null`
   * when it can. Set on a staging mobile build
   * (`SANDBOXES_UNAVAILABLE_IN_STAGING`): every sandbox call is refused there
   * before it is sent, and the sandbox surfaces show this line instead of
   * failing one request at a time.
   */
  readonly sandboxControlUnavailableReason: string | null;

  /**
   * Whether an image written through the web clipboard API on this shell
   * actually reaches the system clipboard.
   *
   * `true` everywhere the write is honoured - desktop, a browser tab, and
   * WKWebView, which is what the promise-valued `ClipboardItem` path exists
   * for. `false` on Android's WebView, where the write RESOLVES having written
   * nothing: Chromium reaches the Android clipboard for an image through an
   * embedder-supplied clipboard image file provider, and that embedder installs
   * none. Nothing rejects, so a surface cannot learn this by trying.
   *
   * A capability rather than a platform identity: what a surface needs to know
   * is whether offering "Copy image" would report a success the clipboard never
   * received, and shells answer that for themselves. Callers that copy TEXT are
   * unaffected and must not consult this.
   */
  readonly canCopyImages: boolean;

  /**
   * Subscribes to local-host snapshot changes. The handler fires
   * synchronously on subscribe with the current snapshot (or `null`), then
   * again whenever the snapshot transitions. Mobile shells emit a single
   * `null` snapshot on subscribe and never transition.
   */
  onLocalHostChange(
    handler: (snapshot: LocalHostSnapshot | null) => void,
  ): Disposable;

  /**
   * Subscribes to the shell's verdict that the local host has stopped
   * responding: its process is alive, but its endpoint has not answered for
   * longer than a busy host plausibly stays silent. The handler fires
   * synchronously on subscribe with the current state (or `null`), then again
   * whenever it changes; `null` means the host answered again, died, or was
   * never unresponsive. The shell kills nothing on this verdict - restarting
   * is the person's call (`forceRestartUnresponsiveHost`). Shells without a
   * local host
   * emit a single `null` on subscribe and never transition.
   */
  onLocalHostUnresponsive(
    handler: (state: LocalHostUnresponsive | null) => void,
  ): Disposable;

  /**
   * The `hostId` this machine's local host most recently published, read from
   * durable host metadata rather than from a live connection - so it still
   * answers while the host is stopped, restarting, or unreachable.
   *
   * `onLocalHostChange` deliberately emits a snapshot only for a host that is
   * actually dialable, which leaves a blind spot: the registry also lists this
   * machine, and during a local restart its remote-kind twin is the only entry
   * carrying that id. Without this, a shell cannot tell "another machine" from
   * "my own host, currently down" in exactly the window where it matters.
   *
   * `null` when this shell has no local host, or when no host has ever
   * published metadata on this machine.
   */
  getLastKnownLocalHostId(): Promise<string | null>;

  /**
   * Subscribes to OS wake events (device resume / screen unlock). The handler
   * fires shortly after the machine wakes from sleep - the signal `gui-app`
   * uses to force-reconnect its host streams so an open epic recovers from
   * offline within seconds instead of waiting out the stream heartbeat.
   *
   * Desktop bridges Electron `powerMonitor` `resume`/`unlock-screen` through
   * the preload IPC bridge. Mobile raises it when the app returns to the
   * foreground (the DOM visibility edge and the native app-state edge,
   * deduplicated) - "the machine woke" means the OS un-suspended its WebView.
   * Shells with no wake signal at all (web, tests)
   * install a no-op whose handler never fires; consumers still pair this with
   * the cross-platform `window` `online` event, so wake recovery degrades
   * gracefully where no native signal exists.
   */
  onSystemResumed(handler: (event: SystemResumeEvent) => void): Disposable;

  /**
   * Subscribes to the moments the person leaves the machine, or the OS takes
   * the sound away: the OS is about to sleep or the screen locked
   * (`locked`), the app went to the background (`background`), or a call or
   * another app interrupted a live voice session's audio (`interrupted`). An
   * open microphone must not outlive the person at the machine, so a live
   * voice session ends on this signal and says why. Desktop bridges Electron
   * `powerMonitor` `suspend`/`lock-screen` as `locked`. Mobile raises
   * `background` on the app's real background edge (which a screen lock is,
   * and a transient overlay such as a permission prompt is not) and
   * `interrupted` from the OS audio session while a session is live. Shells
   * with no such signal (web, tests) install a no-op whose handler never
   * fires.
   */
  onSystemSuspended(handler: (cause: SystemSuspendCause) => void): Disposable;

  /**
   * Subscribes to the shell item's actions on this window's live session:
   * Mute or Unmute, and End. The desktop sends them only to the window
   * whose session the item shows; shells with no such item never fire.
   */
  onVoiceTrayAction(handler: (action: VoiceTrayAction) => void): Disposable;

  /**
   * Subscribes to network-path changes the shell can observe natively:
   * connectivity coming back, or the interface type changing under live
   * connectivity (Wi-Fi -> cellular). Both are moments an existing socket is
   * dead or about to behave like it, without any DOM `online` event firing -
   * the network never went "offline", it moved. Mobile raises this from the
   * OS reachability API and suppresses it while the app is backgrounded (the
   * resume edge owns recovery there). Desktop and web install a no-op whose
   * handler never fires: their consumers already cover the equivalent cases
   * with `window 'online'` and the OS-wake signal.
   */
  onNetworkPathChanged(handler: () => void): Disposable;

  /**
   * Asks the shell to re-spawn its detached local host. Desktop delegates
   * to `HostLifecycle.respawn()` via the preload IPC bridge; mobile shells
   * (and any shell without a local host) implement this as a resolved
   * `restarted` no-op. `gui-app` drives this from the host-Retry UX so the
   * renderer never touches the lifecycle process directly. Resolves
   * `declined` when the host was deliberately not restarted (busy with
   * in-progress work, removed by the user, lock contention) - callers
   * present that as information, not as an error; the promise rejects only
   * on genuine failures.
   */
  requestHostRespawn(): Promise<HostRestartRequestResult>;

  /**
   * Force-restarts the local host the person was offered a restart for
   * (`onLocalHostUnresponsive`), and only that host: the shell first checks
   * that this offer is still the one out, and that the host it was made for -
   * the one the shell recorded when it made the offer, not whatever is
   * published now - is still published and still does not answer. A host
   * that answered again, or was replaced (even under the same pid), since
   * the offer was made is left running, and the call resolves `declined`.
   * Shells without a local host resolve `declined`.
   */
  forceRestartUnresponsiveHost(
    offer: LocalHostUnresponsiveOffer,
  ): Promise<HostRestartRequestResult>;

  /**
   * OS-service control surface used by the Service Health settings pane.
   * Present on shells that manage the host as a system service
   * (LaunchAgent / systemd-user / Scheduled Task on desktop) and `null`
   * everywhere else. Callers branch once on `null` to gate the UI.
   */
  readonly service: IServiceHost | null;

  /**
   * Surface to the local `traycer` CLI subprocess. Used by the renderer
   * for two host-independent concerns:
   *   1. Reading bootstrap status (pid metadata + recent bootstrap.log
   *      markers) when the host is unreachable, so the failure card
   *      can show what was attempted and why.
   *   2. Editing bootstrap config (shell path/args + env overrides) the
   *      host's launchd wrapper consumes on next start.
   *
   * Present on shells where the CLI ships (desktop) and `null` everywhere
   * else (mobile, web, in-browser dev). Each call corresponds to a single
   * `traycer` subcommand invocation; failures bubble as rejected promises
   * with the CLI's stderr in the message.
   */
  readonly traycerCli: ITraycerCli | null;

  /**
   * Cross-window migration-run channel. Used by the migration controller to
   * announce running state transitions so every other Electron window mounts
   * the blocking modal in lockstep. Present on shells that support multiple
   * windows (desktop) and `null` everywhere else (mobile, web).
   */
  readonly migration: IMigrationHost | null;

  /**
   * Host-management surface for the local Traycer host. Backed by NDJSON
   * subcommand invocations against the `traycer` CLI subprocess on desktop;
   * `null` on shells that don't ship the CLI (mobile, web). Settings → Host
   * and the Doctor failure card consume this surface; long-running operations
   * (install / update / register-service) call `onProgress` for every NDJSON
   * `progress` event while the terminal `result.data` resolves the promise.
   */
  readonly hostManagement: IHostManagement | null;

  /**
   * The window's client of the per-app selection authority (host-lifecycle
   * redesign, D16). Every shell has one - the desktop preload binds it over
   * IPC to the engine in main, and a shell with no main process mounts the
   * same engine in-window behind the in-process adapter - so this is
   * non-nullable by design: "which host is effective" must have exactly one
   * answer per app, and a shell without an authority would have to invent a
   * second one.
   *
   * Consumers do not talk to it directly; they go through the window's
   * `SelectionEvidenceKernel`, which owns the attach choreography and the
   * live-session inventory.
   */
  readonly selectionAuthority: SelectionAuthorityClient;

  /**
   * Tells the selection authority that registered-host MEMBERSHIP changed, so
   * it re-reads the registry (P1.2 cold review F6).
   *
   * The authority refreshes its fleet on identity change, local-host change
   * and startup; it deliberately does NOT poll, because duplicated 60s
   * registry pollers are one of the things this redesign deletes. That leaves
   * one gap, and it is a real one: remote membership is mutated from the
   * RENDERER (a deregistration, a fresh registration), which the authority has
   * no way to observe. Without this edge, deregistering the preferred remote
   * left it standing as a live candidate, and Activate refused a host
   * registered a moment earlier with `unknown-host`.
   *
   * Idempotent and unscoped by design: it asserts nothing about membership -
   * only that the authority's copy is stale - so a duplicate or late call
   * costs one refetch and can never publish something false. Callers are the
   * membership mutations themselves, and the host directory, which reads the
   * outcome to decide whether discovery may conclude over the fleet.
   *
   * Never rejects: a thrown or refused read is `unavailable`, mapped at the
   * shell boundary by every implementer, so no caller needs a catch to learn
   * what happened.
   */
  refreshHostFleet(): Promise<FleetRefreshOutcome>;

  /**
   * Whether the selection authority's fleet already stands on THIS listing:
   * the very response object this runner host's own `listRegisteredHosts`
   * resolved with, adopted for the identity generation that is still current.
   * The host directory reads it as the fleet refresh that listing would
   * otherwise ask for, so a listing the person can see is not reported as
   * "Couldn't load your hosts" because a second read of the same registry
   * failed.
   *
   * The proof is per listing and never outlives its identity: any other
   * response object, including a later listing or a structured clone of this
   * one, answers `false`, as does every listing once the identity generation
   * moves. A shell whose listing crosses a process boundary (desktop: Electron
   * main fetches, the renderer receives a clone) cannot adopt the object it
   * returns and answers `false`, which keeps the directory on
   * `refreshHostFleet` exactly as before.
   */
  fleetHoldsListing(listing: HostListResponse): boolean;

  /**
   * Subscribes to the shell's own registry reads, when the shell OWNS the
   * registry cadence (redesign P4.1/F22, connection registry §1b/§6).
   *
   * `null` means "this shell does not poll for you" and is the honest answer
   * for the browser/dev topology, which has no main process to own a cadence -
   * a consumer that gets `null` keeps its own timer. On desktop the main
   * process runs ONE `GET /api/v3/hosts` for the whole app and pushes the rows
   * here, so N windows stop meaning N timers and N requests against one
   * endpoint.
   *
   * A capability, NOT an authority surface. The payload is registry rows for
   * display; it says nothing about which host is selected and nothing about
   * whether a host is usable - leases come from transport evidence through the
   * selection authority and never from these bytes (invariant 5). Consumers
   * treat a push exactly as they treat their own completed fetch.
   *
   * `identityKey` on the payload is the account the rows were FETCHED under;
   * a consumer showing another account must drop the push rather than commit
   * it.
   */
  onRegisteredHostsChange(
    handler: (push: RegisteredHostsChange) => void,
  ): Disposable | null;

  /**
   * Tray-side host command channel forwarded from the shell tray to the
   * renderer. Present on shells that surface a native tray (desktop) and
   * `null` everywhere else. The renderer keeps a subscription mounted so
   * `openSettingsHost` / `restartHost` / `openLogs` / `installUpdate`
   * tray clicks route through the same host-management surface as Settings.
   */
  readonly hostTray: IHostTray | null;

  /**
   * This machine's host lifecycle mode (when you quit Traycer, does the host
   * keep running, stop, or ask), read and written through the desktop main
   * process, which owns the policy file beside the host's own records.
   *
   * Present on the desktop in EVERY launch mode, including one booted with no
   * local host - where `hostManagement`, `service`, `traycerCli` and
   * `hostTray` are `null` and this is the only way to switch the local host
   * back on. `null` on shells with no local-host concept (mobile, web, tests).
   * Never a host RPC: the setting has to work while the host is down.
   */
  readonly hostLifecycle: IHostLifecycleHost | null;

  /**
   * Speech recognition that runs on the device this renderer is on, or `null`
   * where the shell has none (desktop, web, tests): dictation then
   * goes to the person's own host or is not offered. See
   * {@link IDeviceDictationHost}.
   */
  readonly deviceDictation: IDeviceDictationHost | null;

  /**
   * OS push permission of the DEVICE running this renderer - the phone's own
   * notification switch, not anything host-scoped. Present on shells where OS
   * push exists (the native mobile shells) and `null` everywhere else
   * (desktop, dev web, tests), where the GUI hides the surface entirely.
   */
  readonly pushPermission: IPushPermissionHost | null;

  /**
   * The number on this app's icon - the Dock, the taskbar, the launcher, the
   * home screen - which is the count this app shows, as the shell says it
   * shows it. Present on shells that can draw one and `null` everywhere else
   * (dev web, tests), where the GUI publishes nothing. See
   * {@link IAppIconBadgeHost}.
   */
  readonly appIconBadge: IAppIconBadgeHost | null;

  /**
   * The Traycer notifications this device's OS lists, which the shell takes
   * out of the list once their item is read or cleared on any device. Present
   * on the phone shells and `null` everywhere else. See
   * {@link IDeliveredNotificationsHost}.
   */
  readonly deliveredNotifications: IDeliveredNotificationsHost | null;

  /**
   * The OS "back" request - Android's hardware key and its system back
   * gesture, which the OS delivers as one event and which never reach the
   * WebView as a touch. Present only on shells whose OS raises such a request
   * (the Android shell) and `null` everywhere else: iOS has no back button
   * and its edge swipe is the GUI's own recognizer; desktop and the browser
   * have their own back affordances.
   *
   * The signal is payload-free. What "back" MEANS - close a drawer, dismiss a
   * dialog, step the app's history - is the GUI's decision, made against the
   * same in-app history the edge swipe and the desktop arrows walk. The
   * shell's only other contribution is `minimize`, for a press with nothing
   * left to go back to: the platform's answer is to step out of the way, not
   * to sit on a press that visibly did nothing.
   */
  readonly systemBack: ISystemBackHost | null;
  /**
   * The iOS status-bar tap, the platform's "scroll to top" gesture. iOS
   * answers it on its own only for a page that scrolls as a whole, and this
   * app's page never does - every screen scrolls inside its own box - so the
   * shell forwards the tap and the GUI picks the box. Present only on the iOS
   * shell; `null` everywhere else, since no other platform has the gesture.
   */
  readonly statusBarTap: IStatusBarTapHost | null;

  /** Follows no redirect. Never throws. */
  getTeamChatAutoArchive(
    bearerToken: string,
    teamId: string,
  ): Promise<TeamChatAutoArchiveReadResult>;

  setTeamChatAutoArchive(
    bearerToken: string,
    teamId: string,
    request: TeamChatAutoArchiveSetRequest,
  ): Promise<TeamChatAutoArchiveWriteResult>;
}

/**
 * Whether this desktop instance runs the local-host lanes at all. Computed
 * ONCE at boot by the desktop main process from the lifecycle policy (`none`
 * gives `"none"`, every other mode `"managed"`) and fixed for the life of the
 * process, so entering or leaving `none` is restart-to-apply.
 */
export type LocalHostCapability = "managed" | "none";

/**
 * What the RUNNING supervisor does with the policy: `enforcing` advertises
 * the lifecycle capability, `not-enforcing` is an older supervisor that keeps
 * running through a CLI upgrade until the next host restart, `not-running`
 * means there is no host to apply anything to.
 */
export type HostLifecycleSupervisorState =
  | "enforcing"
  | "not-enforcing"
  | "not-running";

/**
 * How the running supervisor's run was started, as its `supervisor.json`
 * records it (`admittedAs`; the protocol's `SupervisorRunAdmittedAs`):
 * `service` - by the service manager (login, a relaunch, or this app or a
 * `traycer host` command starting the service), the run the mode governs;
 * `foreground` - by a person running `traycer host start` in a terminal. The
 * mode does not govern that run, and this app leaves it alone: it never
 * stops, restarts or updates over it (the CLI refuses those with
 * `E_HOST_NOT_SERVICE_RUN`).
 */
export type HostLifecycleRunAdmission = "service" | "foreground";

/**
 * What still stands between the desired mode and the running one:
 * `restart-app` - entering or leaving `none` ("takes effect at next launch");
 * `restart-host` - the running host does not apply the mode until it
 * restarts: an older supervisor ("restart the host to apply"), or, under a
 * mode the supervisor enforces, a host started in a terminal
 * (`applied.admittedAs === "foreground"`), which only the person who started
 * it can restart - this app never does; `none` - nothing is pending.
 */
export type HostLifecyclePending = "none" | "restart-app" | "restart-host";

/**
 * The lifecycle policy as the desktop reads it: DESIRED (the policy file,
 * which the CLI co-writes) and APPLIED (what this desktop instance runs
 * under). Every view is built from a fresh read of the files.
 */
export interface HostLifecycleView {
  readonly desired: {
    readonly mode: HostLifecycleMode;
    /** `0` when no valid policy file exists (Background by absence). */
    readonly rev: number;
    readonly updatedBy: HostLifecyclePolicyWriter | null;
    readonly updatedAt: string | null;
  };
  readonly applied: {
    readonly localHostCapability: LocalHostCapability;
    readonly supervisor: HostLifecycleSupervisorState;
    /**
     * How the running supervisor's run was started, read with `supervisor`
     * from the same record: `null` unless `supervisor` is `enforcing`, and
     * `null` too for a supervisor from a CLI that predates the field, which
     * says nothing either way.
     */
    readonly admittedAs: HostLifecycleRunAdmission | null;
  };
  readonly pending: HostLifecyclePending;
}

/** The stop a `→ none` transition runs, as the user confirmed it. */
export type HostLifecycleStopChoice = "if-idle" | "force";

export interface HostLifecycleSetRequest {
  readonly mode: HostLifecycleMode;
  /**
   * The confirmed stop for `→ none` while this instance runs the local-host
   * lanes: `"if-idle"` after an idle list, `"force"` after the user pressed
   * Stop on a busy (or unknown) one. `null` for every other transition; a
   * `→ none` that needs a stop and carries `null` is refused with
   * `confirmation-required` and changes nothing.
   */
  readonly stop: HostLifecycleStopChoice | null;
}

export type HostLifecycleStopRefusal =
  | "host-busy"
  | "lock-busy"
  | "update-active";

export type HostLifecycleSetFailure =
  | "confirmation-required"
  | "stop-failed"
  | "write-failed";

/**
 * The answer to `hostLifecycle.set`. Every arm carries a fresh view, so a
 * surface never has to guess what the file says after a refusal.
 *
 * - `applied` - the policy now says the requested mode (or already did).
 * - `stop-refused` - `→ none`'s stop was refused and the policy is unchanged.
 *   `host-busy` is the if-idle probe finding work (show it, then retry with
 *   `force`); `lock-busy` and `update-active` are another lifecycle actor.
 * - `failed` - nothing was committed; `message` says why.
 * - `superseded` - the policy changed underneath a `→ none` stop (the CLI
 *   wrote it), so this request committed nothing and the newer choice stands.
 */
export type HostLifecycleSetResult =
  | { readonly kind: "applied"; readonly view: HostLifecycleView }
  | {
      readonly kind: "stop-refused";
      readonly reason: HostLifecycleStopRefusal;
      readonly message: string;
      readonly view: HostLifecycleView;
    }
  | {
      readonly kind: "failed";
      readonly reason: HostLifecycleSetFailure;
      readonly message: string;
      readonly view: HostLifecycleView;
    }
  | { readonly kind: "superseded"; readonly view: HostLifecycleView };

/** The two modes whose quit asks the renderer anything. */
export type HostQuitDecisionMode = "ask" | "stop-if-idle";

/**
 * Main's question to the renderer while a quit is held open.
 *
 * `round: "initial"` is the first ask of this quit, over a list the renderer
 * has not been shown yet. `round: "busy"` is Stop-if-idle's first ask after
 * the host has just answered busy - either by refusing the quit's silent
 * idle-only stop, or to the quit's own activity probe, read before any stop
 * is tried: nothing was shown before it, so it is a first ask too, over a
 * list the host has just called busy. `round: "busy-retry"` follows an
 * idle-only stop the person had ALREADY chosen, that the host refused because
 * something started in the meantime. On both busy rounds the renderer shows
 * the fresh list and its Stop is a force. The host's refusal text never
 * crosses: it is the CLI's instruction to its own caller, and main logs its
 * code.
 *
 * `round: "terminals-in-use"` is Stop-if-idle's first ask over a host that
 * answered NOT busy while `terminalsInUse` plain terminals are in use: their
 * shell is alive and a person has entered a line in them, which the host's
 * busy rule cannot see once output stops. It is not a busy round: the
 * renderer shows the count and no list, and its Stop is the idle-only stop,
 * because nothing it displays discloses working agents.
 */
export type HostQuitDecisionRequest =
  | {
      readonly requestId: string;
      readonly mode: HostQuitDecisionMode;
      readonly round: "initial" | "busy" | "busy-retry";
    }
  | {
      readonly requestId: string;
      readonly mode: "stop-if-idle";
      readonly round: "terminals-in-use";
      /** How many terminals are in use, as the host reported. Above zero. */
      readonly terminalsInUse: number;
    };

/**
 * The person's answer. `remember` is the "Remember my choice" checkbox; main
 * maps it (Keep → `background`, Stop → `linked`). `force` on Stop is `true`
 * only after the renderer DISPLAYED a busy or unknown list (or on a `busy`
 * or `busy-retry` round) - force only after disclosure. Cancel carries nothing:
 * it abandons the quit and ignores the checkbox.
 */
export type HostQuitDecision =
  | { readonly kind: "keep"; readonly remember: boolean }
  | {
      readonly kind: "stop";
      readonly force: boolean;
      readonly remember: boolean;
    }
  | { readonly kind: "cancel" };

export interface HostQuitDecisionResponse {
  readonly requestId: string;
  readonly decision: HostQuitDecision;
}

/**
 * Where main's quit transaction is: `stopping` while a stop runs (the modal
 * shows progress with its buttons disabled), then `quitting`, or `cancelled`
 * when the quit was abandoned. `requestId` names the decision request the
 * phase belongs to, `null` for a stop no request preceded (Linked mode, and
 * Stop-if-idle's silent attempt).
 *
 * `stopping` carries `idleOnly`, whether the stop running can end work:
 * `true` for an idle-only stop, which the host refuses rather than end
 * anything (Stop-if-idle's silent attempt, a Stop chosen over an idle list
 * or on the `terminals-in-use` round);
 * `false` for Linked and for a forced stop. A surface names the work being
 * ended only when it is `false`.
 *
 * `prompting` ends the `stopping` phase with the same `requestId` when main
 * asks the person next - in the most recent window only, or natively. Every
 * other window that showed that stop's progress takes it down; the quit goes
 * on until `quitting` or `cancelled`.
 */
export type HostQuitPhase = "stopping" | "prompting" | "quitting" | "cancelled";

export type HostQuitStateEvent =
  | {
      readonly requestId: string | null;
      readonly phase: "stopping";
      readonly idleOnly: boolean;
    }
  | {
      readonly requestId: string | null;
      readonly phase: "prompting" | "quitting" | "cancelled";
    };

/**
 * The renderer half of the desktop's quit round-trip. A sub-capability of
 * `IHostLifecycleHost` so a surface branches on `null` once: a shell with a
 * lifecycle policy but no quit transaction to hold open leaves it `null`. The
 * desktop always provides it; a window that is not listening when a quit
 * starts gets main's own native prompt instead.
 */
export interface IHostQuitDecisionHost {
  onQuitRequest(
    handler: (request: HostQuitDecisionRequest) => void,
  ): Disposable;
  respondToQuitRequest(response: HostQuitDecisionResponse): Promise<void>;
  onQuitState(handler: (event: HostQuitStateEvent) => void): Disposable;
}

/**
 * The desktop's host lifecycle policy (see `IRunnerHost.hostLifecycle`).
 *
 * `onChange` fires for every change main observes, including a CLI
 * `traycer host lifecycle set`; a consumer reflects it and never replays it.
 */
export interface IHostLifecycleHost {
  get(): Promise<HostLifecycleView>;
  set(request: HostLifecycleSetRequest): Promise<HostLifecycleSetResult>;
  onChange(handler: (view: HostLifecycleView) => void): Disposable;
  readonly quit: IHostQuitDecisionHost | null;
}

/**
 * The OS back request, where one exists. See `IRunnerHost.systemBack`.
 */
export interface ISystemBackHost {
  /** Fires once per OS back request; carries nothing. */
  onBack(handler: () => void): Disposable;
  /** Sends the app to the background, leaving it warm for the next resume. */
  minimize(): Promise<void>;
}

/**
 * The status-bar tap, where the OS has one. See `IRunnerHost.statusBarTap`.
 */
export interface IStatusBarTapHost {
  /** Fires once per tap on the status bar; carries nothing. */
  onTap(handler: () => void): Disposable;
}

/**
 * The three states the GUI reasons about. Deliberately platform-neutral:
 * Capacitor's fourth state (`prompt-with-rationale`, Android's "we may ask
 * once more") collapses to `prompt` at the mobile boundary, so plugin
 * vocabulary never reaches shared code.
 */
export type PushPermissionState = "prompt" | "granted" | "denied";

/**
 * Which of this app's counts the shell's icon carries: `"bell"` is the desktop
 * header bell's number (the amber needs-you count, else the red attention
 * count), `"attention"` the red attention count the phone's Notifications row
 * shows. The GUI owns both numbers; the shell only names the one its app draws.
 */
export type AppIconBadgeCountSource = "bell" | "attention";

/**
 * The shell's app icon badge. The GUI computes the number from `countSource`
 * and hands it over on every change, `0` when there is nothing to show and at
 * sign-out; how a number is drawn (a cap such as "99+", an overlay, a dot) is
 * the shell's. Only reachable where `IRunnerHost.appIconBadge` is non-null.
 */
export interface IAppIconBadgeHost {
  readonly countSource: AppIconBadgeCountSource;
  /** `count` is a non-negative integer; `0` clears the badge. */
  setCount(count: number): Promise<void>;
}

/**
 * The shell's list of delivered Traycer notifications. The shell checks the
 * list on its own edges (resume, the network coming back, a foreground poll);
 * the GUI adds the one edge only it sees.
 */
export interface IDeliveredNotificationsHost {
  /**
   * The cloud feed accepted a frame for `userId`, a resent one of the same
   * version included: a read or clear made elsewhere may have reached it.
   */
  noteCloudFeedFrame(userId: string): void;
}

/** Last registration attempt; an accepted registration does not prove delivery. */
export type PushRegistrationState = "pending" | "registered" | "failed";

/**
 * A severity a phone can stop being pushed for: the host's own notification
 * severity, so the vocabulary has one owner.
 */
export type PushSeverity = HostNotificationSeverity;

/**
 * Read/repair surface for this app's OS permission and push registration,
 * backing Settings → Alerts, plus which severities this app is pushed
 * for. Only reachable where `IRunnerHost.pushPermission` is non-null.
 */
export interface IPushPermissionHost {
  /** Local OS read; never prompts. */
  get(): Promise<PushPermissionState>;
  /** Local registration status, independent of OS permission. */
  getRegistrationState(): PushRegistrationState;
  /** Retry registration without raising the OS prompt. */
  retryRegistration(): Promise<void>;
  /**
   * Raises the OS prompt if the OS still allows one (before the first ask, or
   * Android's single rationale retry) and resolves the resulting state. A
   * grant here also registers the device token immediately, through the same
   * narrow path a late grant from the OS Settings app takes.
   */
  request(): Promise<PushPermissionState>;
  /** Jumps to this app's notification page in the OS Settings app. */
  openSettings(): Promise<void>;
  /**
   * The severities this phone is not pushed for, as this phone stored them
   * for account `userId`; `[]` until one is turned off. A local read: the
   * phone is the authority, and the server only keeps a copy of what the
   * phone last sent. The caller names the account, so an answer is never
   * another account's while the phone's session and the app's disagree
   * during a switch.
   */
  getMutedSeverities(userId: string): Promise<readonly PushSeverity[]>;
  /**
   * Replaces account `userId`'s muted set with `set` (the whole set, not a
   * change to it) and resolves once this phone has stored it. Sending it to
   * the server is best-effort: it goes with the next token registration,
   * which follows shortly when permission is granted and is retried on a
   * later foreground resume if that send fails.
   */
  setMutedSeverities(
    userId: string,
    set: readonly PushSeverity[],
  ): Promise<void>;
  /**
   * Fires when the state MAY have changed - a foreground resume (the person
   * may have just changed it in OS Settings), a completed `request()`, a
   * completed `setMutedSeverities()`, a registration transition, or a change of
   * login session (the muted set is kept per account). Subscribers re-read
   * permission, registration and muted severities; the signal carries no state.
   */
  onChange(handler: () => void): Disposable;
}

/**
 * What one {@link IRunnerHost.refreshHostFleet} call did to the selection
 * authority's fleet.
 *
 * - `published`: a fleet snapshot read for the current identity reached the
 *   authority (a signed-out empty fleet included - that is an answer).
 * - `unavailable`: the read failed or was refused, and nothing was published.
 *   The authority keeps whatever fleet it had, possibly none.
 * - `superseded`: the read finished but nothing current came of it - the
 *   identity moved during it, or the source was disposed. A read that lost
 *   only to a newer read of the same identity is `published`: the authority
 *   already holds that newer fleet.
 */
export type FleetRefreshOutcome =
  | { readonly kind: "published" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "superseded" };

/**
 * One shell-owned registry read, delivered to a consumer that would otherwise
 * have fetched it itself. See `IRunnerHost.onRegisteredHostsChange`.
 */
export interface RegisteredHostsChange {
  /** The account these rows were FETCHED under; `null` when signed out. */
  readonly identityKey: string | null;
  readonly response: HostListResponse;
}

/** Outcome of `IRunnerHost.requestMicrophoneAccess()`. */
export type MicrophoneAccessStatus = "granted" | "denied";

/** Why `IRunnerHost.onSystemSuspended` fired. */
export type SystemSuspendCause = "locked" | "background" | "interrupted";

export interface IFileDropHost {
  resolveDroppedFilePaths(files: readonly File[]): Promise<readonly string[]>;
  /**
   * Copy dropped source paths into a stable, app-managed temp file and return
   * the copied paths. Used for drops that expose only a `file://` URL with no
   * `File` object (e.g. the macOS screenshot thumbnail), whose source file is
   * ephemeral - the OS may reclaim it before the terminal program reads the
   * pasted path. Copying at drop time, while the source still exists, yields a
   * durable path. Implementations that cannot copy (or whose source is gone)
   * return the original path so the caller is never worse off.
   */
  copyDroppedFilePaths(paths: readonly string[]): Promise<readonly string[]>;
  /**
   * Reads file paths from the native clipboard formats that Chromium does not
   * surface through `ClipboardEvent`. Callers only use this from a direct
   * paste event whose DOM clipboard has no usable content.
   */
  readNativeClipboardFilePaths(): Promise<readonly string[]>;
}

/** The bytes and their identity, as handed to `IFileSaveHost.saveFile`. */
export interface FileSaveRequest {
  readonly name: string;
  readonly type: string;
  readonly bytes: ArrayBuffer;
}

/** A URL to download, and the name and type to suggest for it. */
export interface UrlDownloadRequest {
  readonly url: string;
  readonly name: string;
  readonly type: string;
}

/**
 * Where a completed save landed. `name` is display copy for the confirmation;
 * `path` is the absolute location, which only a shell whose save mechanism
 * REPORTS one can fill in - a native save dialog names the file it wrote,
 * while a share sheet hands the bytes to another app and never says where they
 * went. `path` is `null` there, and no "open it" affordance is possible.
 */
export interface SavedFileLocation {
  readonly name: string;
  readonly path: string | null;
}

/**
 * The shell's native "put these bytes somewhere the user keeps files"
 * capability, or `null` on `IRunnerHost.fileSave` where the shell has none and
 * the caller must fall back to the web save APIs (a plain browser tab, tests).
 *
 * The two shells that have one reach it very differently - Electron opens a
 * native save dialog and learns a path, a phone writes a temporary file and
 * offers it to the OS share sheet - so this contract states only what both can
 * honour: the bytes go out, the user may dismiss the surface, and a path comes
 * back only when the mechanism produced one.
 */
export interface IFileSaveHost {
  /** `null` when the user dismissed the dialog or sheet without saving. */
  saveFile(request: FileSaveRequest): Promise<SavedFileLocation | null>;
  /**
   * Re-opens a file this shell saved, by the `path` it reported, with the OS
   * default application. `null` where the shell never learns a path, which is
   * also every case where `saveFile` reports `path: null`.
   */
  readonly openSavedFile: ((path: string) => Promise<void>) | null;
  /**
   * Writes the bytes straight into the device's own file storage, with no
   * chooser, sheet or dialog in between - what a phone user means by
   * "download". Resolves with where the file landed, or rejects; there is no
   * dismissal to report, because nothing was offered to dismiss.
   *
   * `null` on every shell whose {@link saveFile} ALREADY commits the file
   * itself - a desktop save dialog names the file it writes, so a second
   * direct route would be the same act under a second name. Non-null exactly
   * where `saveFile` hands the bytes to an OS chooser and another app decides
   * where they land, which is what makes "share" and "download" two different
   * things worth offering separately there.
   */
  readonly downloadFile:
    | ((request: FileSaveRequest) => Promise<SavedFileLocation>)
    | null;
  /**
   * What {@link saveFile} DOES, from the user's point of view: `"download"`
   * where it commits the file itself (a desktop save dialog), `"share"` where
   * it hands the bytes to an OS chooser and another app decides.
   *
   * Independent of {@link downloadFile}, and it has to be: a shell can own a
   * chooser and NO direct download (Android 10, where the shared-storage write
   * has no route). Reading "is this a chooser?" off the presence of a direct
   * download would answer `false` there and put a Download label on the share
   * sheet - the exact defect this contract exists to prevent.
   */
  readonly saveRoute: "download" | "share";
  /**
   * Downloads an https URL natively, the bytes going network to disk without
   * passing through the page - what a large published file needs, which a Blob
   * in memory would not survive. Resolves with where it landed, or `null` when
   * the user dismissed the chooser or cancelled the download.
   *
   * `null` on a shell with no native downloader for a URL; callers then read
   * the bytes themselves, within a cap.
   */
  readonly downloadUrl:
    | ((request: UrlDownloadRequest) => Promise<SavedFileLocation | null>)
    | null;
}

/**
 * Native app display-zoom capability. Desktop exposes this through Electron
 * IPC; unsupported shells set `IRunnerHost.zoom` to `null`.
 */
export interface IZoomHost {
  readonly ladder: readonly number[];
  get(): Promise<number>;
  set(percent: number): Promise<number>;
  stepIn(): Promise<number>;
  stepOut(): Promise<number>;
  reset(): Promise<number>;
  onChange(handler: (percent: number) => void): Disposable;
}

export interface MigrationRunningSnapshot {
  readonly running: boolean;
  readonly originWindowId: string | null;
}

export interface IMigrationHost {
  announceRunning(snapshot: MigrationRunningSnapshot): Promise<void>;
  getSnapshot(): Promise<MigrationRunningSnapshot>;
  onChange(handler: (snapshot: MigrationRunningSnapshot) => void): Disposable;
}

/**
 * Renderer-facing view of `traycer host status` output. Mirrors the JSON
 * the CLI prints on stdout. Field semantics:
 *   - `running`: `true` iff `~/.traycer/host.pid.json` exists and parsed.
 *     A stale PID file (process gone, file not yet cleaned up) still reads
 *     as `running: true` here - the renderer pairs this with its own
 *     `LocalHostSnapshot` stream to reconcile.
 *   - `pidMetadata`: same shape the host writes; mirrored locally so
 *     `gui-app` does not import from `traycer-host` directly.
 *   - `bootstrapMarkers`: most-recent N entries from `~/.traycer/bootstrap.log`,
 *     newest last. Lines that aren't structured markers (raw host stdout
 *     captured into the same file) are filtered out by the CLI.
 *   - `bootstrapLogPath`: absolute path the user can `tail` to debug.
 */
export interface TraycerHostStatusSnapshot {
  readonly running: boolean;
  readonly pidMetadata: TraycerPidMetadata | null;
  readonly bootstrapMarkers: readonly BootstrapMarkerEntry[];
  readonly bootstrapLogPath: string;
  /**
   * Last ~80 lines of `~/.traycer/bootstrap.log` verbatim - includes both
   * structured markers and raw shell stdout/stderr captured into the same
   * file. The loading card renders this live so users see what their shell
   * is doing during a slow init (sourcing zshrc, fzf prompts, asdf shim
   * resolution, …).
   */
  readonly bootstrapLogTail: string;
}

export interface TraycerPidMetadata {
  readonly pid: number;
  readonly hostId: string;
  readonly version: string;
  readonly websocketUrl: string;
  readonly startedAt: string;
}

export type BootstrapPhase =
  | "starting"
  | "exited"
  | "crashed"
  | "killed"
  | "failed-to-spawn";

export interface BootstrapMarkerEntry {
  readonly timestamp: string;
  readonly phase: BootstrapPhase;
  readonly fields: Readonly<Partial<Record<string, string>>>;
}

/**
 * Effective shell config consumed by both host bootstrap and terminal
 * sessions. `synthesised: true` means no row exists in SQLite and the
 * defaults were filled in by the CLI - the settings UI surfaces this as
 * "(default - not stored)".
 */
export interface TraycerShellConfig {
  readonly path: string;
  readonly args: readonly string[];
  readonly synthesised: boolean;
}

/**
 * An entry in the Settings → Shell picker list: a detected shell binary or a
 * user-added program. `path` is absolute (except an OS default that may be a
 * bare command name, e.g. Windows `powershell.exe`); `isDefault` marks the
 * OS-default shell; `source` tells the UI which rows the user may remove
 * (`"added"`) versus which are detected and permanent. `missing` is `true` only
 * for an `"added"` row whose file is gone (a list-time probe, never persisted),
 * so the UI can flag a customised-but-uninstalled shell while keeping its ✕;
 * detected rows are always `false`.
 */
export interface TraycerDetectedShell {
  readonly name: string;
  readonly path: string;
  readonly isDefault: boolean;
  readonly source: "detected" | "added";
  readonly missing: boolean;
  /**
   * Present only on a Windows `wsl.exe` row whose WSL cannot host a terminal:
   * `"not-installed"` = wsl.exe is just the OS installer stub (spawning it
   * prints usage and exits), `"no-distro"` = WSL works but no distribution is
   * registered. Mirrors `DetectedShell.wslHealth`; absent from CLIs predating
   * the probe.
   */
  readonly wslHealth?: "not-installed" | "no-distro";
}

/**
 * Result of probing a candidate shell path (Settings → Shell "Add a shell"
 * live validation). `exists` is `F_OK`; `executable` is `X_OK`. The desktop
 * shell answers this natively (fs access in Electron main), mirroring the
 * protocol's detection check rather than spawning the CLI per keystroke.
 */
export interface TraycerShellProbeResult {
  readonly exists: boolean;
  readonly executable: boolean;
}

// Host-process env overrides (Settings → Shell), applied to the local host
// at its next start. Per-harness env overrides live per-provider in the
// host's provider-overrides (Settings → Providers), set over the
// `providers.*` RPC - not through this CLI bridge.
export interface TraycerEnvOverride {
  readonly key: string;
  readonly value: string | null;
}

export interface TraycerShellConfigSetInput {
  /** New shell path; null preserves the stored value (or default). */
  readonly path: string | null;
  /**
   * Ordered shell flags. `null` preserves the stored value (or falls back to
   * the synthesised default); `[]` writes an explicit empty list - passed
   * straight through as a native `string[]` rather than JSON-encoded text.
   */
  readonly args: readonly string[] | null;
}

export interface ITraycerCli {
  hostStatus(): Promise<TraycerHostStatusSnapshot>;
  shellConfigGet(): Promise<TraycerShellConfig>;
  shellConfigSet(input: TraycerShellConfigSetInput): Promise<void>;
  shellConfigReset(): Promise<void>;
  /**
   * Remembers a program in `shell.entries` and selects it (`config shell add`).
   * The backend re-validates it is absolute + executable and rejects otherwise,
   * so callers should gate on {@link shellProbe} first for a clean UX.
   */
  shellConfigAdd(input: { readonly path: string }): Promise<void>;
  /**
   * Forgets a previously-added program (`config shell remove`). If it was the
   * selected shell, the selection falls back to the OS default. Removing a path
   * that was never added is a no-op success.
   */
  shellConfigRemove(input: { readonly path: string }): Promise<void>;
  /**
   * Restores a remembered shell's flags to its family default
   * (`config shell revert-args`) by clearing its stored deviation while keeping
   * the shell remembered. A no-op when the shell has no entry.
   */
  shellRevertArgs(input: { readonly path: string }): Promise<void>;
  /**
   * Native (non-subprocess) existence + executability probe backing the picker's
   * live "Add a shell" validation. Implemented with fs access in the shell's
   * privileged process so it can run debounced per keystroke.
   */
  shellProbe(input: {
    readonly path: string;
  }): Promise<TraycerShellProbeResult>;
  /**
   * Opens the shell's native "choose a program file" dialog, resolving the
   * chosen absolute path or `null` on cancel. `null` (not a method) on shells
   * with no native file dialog - the picker hides its Browse affordance then.
   */
  readonly pickShellProgramFile: (() => Promise<string | null>) | null;
  shellListDetected(): Promise<readonly TraycerDetectedShell[]>;
  envOverrideList(): Promise<readonly TraycerEnvOverride[]>;
  envOverrideSet(input: {
    readonly key: string;
    readonly value: string | null;
  }): Promise<void>;
  envOverrideDelete(input: { readonly key: string }): Promise<void>;
}

/**
 * Renderer display snapshot derived from the local host publication and the
 * committed install record. Field semantics:
 *   - `state`: `running` when the service is registered AND its PID
 *     metadata describes a live process; `stopped` when registered but the
 *     PID is missing or stale; `not-installed` when the manifest is absent.
 *   - `version`: value the running host wrote into PID metadata.
 *   - `listenUrl`: WS URL the renderer should connect to.
 *   - `pid`: OS process id, useful for log tail correlation.
 */
export interface ServiceStatusSnapshot {
  readonly state: "running" | "stopped" | "not-installed";
  readonly version: string | null;
  readonly listenUrl: string | null;
  readonly pid: number | null;
}

export interface IServiceHost {
  install(): Promise<void>;
  uninstall(purge: boolean): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  upgrade(): Promise<void>;
  /**
   * Linux-only. Calls `loginctl enable-linger $USER` so the systemd-user
   * instance starts before any interactive login. Throws on non-Linux.
   */
  enableLinger(): Promise<void>;
  /**
   * Reads the last `maxLines` lines of the host's log file. Returns
   * `null` when the log file is missing or unreadable.
   */
  getLogTail(maxLines: number): Promise<string | null>;
}

/**
 * One attempt of the native link-login QR scan. `scanned` carries the RAW
 * decoded text — parsing it into a code (`parseLinkLoginInput`) is the
 * caller's job, so a QR that is not a Traycer payload surfaces as a visible
 * "not a link code" state rather than being silently swallowed here.
 * `permission-denied` is a first-class outcome, not an error: the surface
 * falls back to manual code entry.
 */
export type LinkCodeScanResult =
  | { readonly kind: "scanned"; readonly text: string }
  | { readonly kind: "permission-denied" }
  | { readonly kind: "canceled" }
  | { readonly kind: "error" };

/**
 * Marketing-grade device self-description ("iPhone 16 Pro", "Pixel 9").
 * Best-effort: resolves `null` when nothing better than the browser UA is
 * known, and must never throw.
 */
export interface IDeviceDescriber {
  describe(): Promise<string | null>;
}

/**
 * A native camera QR scanner. Present only on shells that physically have one
 * (`IRunnerHost.linkCodeScanner`); `scan()` owns the whole native interaction
 * including the permission prompt and the fullscreen scan UI.
 */
export interface ILinkCodeScanner {
  scan(): Promise<LinkCodeScanResult>;
}

/**
 * Link codes delivered by the OS as an app launch or open URL
 * (`IRunnerHost.linkLoginDeepLinks`).
 *
 * Two properties the in-app scanner does not need, both forced by the fact
 * that the SYSTEM camera — not the app — starts this flow:
 *
 * 1. RETENTION. A cold start delivers the URL before the GUI exists at all;
 *    the shell captures it at bootstrap and this subscription REPLAYS it. So
 *    a late subscriber still receives the code, and "the app was launched by
 *    the scan" is not a race the consumer has to win.
 * 2. ONE SUBSCRIBER. A retained code is delivered once and then consumed, so
 *    a second subscriber would either steal it or double-claim it. The GUI
 *    subscribes in exactly one place and routes from there.
 *
 * The code is already NORMALIZED and shape-checked (`parseLinkLoginInput`) —
 * unlike `LinkCodeScanResult`, which carries raw scanned text. Nothing else
 * the OS opens reaches the handler: the shell drops every URL that is not a
 * link-login payload, including the payload-free `traycer://auth/callback`
 * return link, because there is no surface to show "that wasn't a code" to
 * when the user never asked for a scan.
 *
 * DEDUPE IS THE SHELL'S JOB, AND ONLY THE SHELL'S. It alone can tell one
 * arrival announced twice by the OS from a person scanning twice, because only
 * it sees how the URL was delivered and when. Every delivery that reaches a
 * consumer is therefore one the shell has already judged intentional, and the
 * consumer must act on all of them — including a repeat of a code it has seen
 * before, which is what a deliberate rescan of a still-live QR looks like.
 */
export interface ILinkLoginDeepLinkSource {
  onLinkLoginCode(
    handler: (delivery: LinkLoginDeepLinkDelivery) => void,
  ): Disposable;
}

/**
 * One accepted arrival of a link code.
 *
 * `deliveryId` exists so a consumer can say "have I acted on THIS arrival"
 * without using the code as its own identity. The distinction is the whole
 * point: two arrivals of one code are a rescan the second time, and a
 * value-keyed guard cannot see the difference. Unique and increasing within a
 * shell's lifetime; carries no meaning beyond identity.
 */
export interface LinkLoginDeepLinkDelivery {
  readonly code: string;
  readonly deliveryId: number;
}

/**
 * Authorization details returned by `/device/authorize`, surfaced to the GUI so
 * it can display the human-handled `userCode` + `verificationUri` (or rely on
 * the shell opening `verificationUriComplete`) and show poll progress / expiry.
 * `expiresInSeconds` is the device_code TTL; the GUI scopes its device-attempt
 * timeout to it.
 */
export interface DeviceFlowAuthorization {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}

/**
 * Terminal outcome of a device-flow attempt, emitted once by the shell's
 * controller after its poll loop settles:
 *   - `authorized` carries the minted `{ token, refreshToken }` pair.
 *   - `denied`     the user denied the request in the browser.
 *   - `expired`    the device_code TTL elapsed before approval.
 *   - `error`      a terminal/unrecoverable failure (invalid grant, or the
 *                  loop gave up after persistent network/5xx failures).
 * Non-terminal poll states (`authorization-pending` / `slow-down`) are handled
 * entirely inside the controller and never surface here.
 */
export type DeviceFlowResult =
  | {
      readonly kind: "authorized";
      readonly token: string;
      readonly refreshToken: string;
    }
  | { readonly kind: "denied" }
  | { readonly kind: "expired" }
  | { readonly kind: "error" };

/**
 * Handle to a single in-flight device-flow attempt. `authorization` is the
 * `/device/authorize` response (already resolved by the time the session
 * exists). `onResult` fires exactly once with the terminal `DeviceFlowResult`;
 * implementations replay a result that settled before the subscription so a
 * fast poll can't be missed. `pollNow()` nudges the shell-side loop to poll
 * `/device/token` immediately rather than waiting out the current interval -
 * the GUI calls it on the browser-return signal so approval is picked up at
 * once. `cancel()` stops the shell-side poll loop and frees its resources - the
 * GUI calls it when the attempt is superseded (retry), on sign-out, and on
 * dispose; it must never invoke `onResult` synchronously, so a caller can safely
 * cancel from inside a teardown path without re-entering its own finalizer.
 */
export interface DeviceFlowSession {
  readonly authorization: DeviceFlowAuthorization;
  onResult(handler: (result: DeviceFlowResult) => void): Disposable;
  /**
   * Nudges the shell-side poll loop to dispatch a `/device/token` poll
   * immediately (collapsing the remaining interval wait). Best-effort and
   * idempotent: it never delivers a token itself - the result still arrives
   * through `onResult` - and is a no-op once the attempt has settled.
   */
  pollNow(): void;
  cancel(): void;
}

export interface IDeviceFlowHost {
  /**
   * Starts a device-authorization attempt: the shell runs `/device/authorize`
   * and immediately begins the `/device/token` poll loop in its privileged
   * process. Resolves with a `DeviceFlowSession` once authorization succeeds,
   * or `null` when authorization itself fails (network/5xx) or the shell has no
   * device-flow backend - the caller surfaces a launch-style failure and may
   * retry. The shell supplies its own client kind as `client_id` - the kind it
   * signs sessions in as (`"desktop"` for the desktop app, `"mobile"` for the
   * phone shell) - and its host label.
   */
  start(): Promise<DeviceFlowSession | null>;
}

/**
 * WHAT a refresh rejection was ABOUT, carried from the wire because the answer
 * cannot be recovered downstream.
 *
 * The distinction decides whether this device keeps serving its own on-disk
 * data. A dead TOKEN says nothing about who is at the keyboard: the stored
 * identity still names them, the epics are already on their disk, and holding
 * that plane grants nothing new.
 *
 *   - `credential` — 400/401. A verdict about the token.
 *   - `account`    — 403/404 answered by authn itself (its error envelope on
 *                    the body). A verdict about the account. The same status
 *                    from anything else at the URL is an outage, not a verdict,
 *                    and reads as `network-error`.
 *
 * BOTH hold the local plane. The distinction is real and worth carrying, but it
 * decides the COPY and the recovery policy, not whether local data renders:
 * gating the renderer on a dead account is unenforceable, since the host serves
 * local-homed epics with zero `/api/v3/user` calls and the CLI reads the same
 * files. Refusing to render them deletes nothing and inconveniences only the
 * legitimate owner. Cloud surfaces stay gated by `authorizesCloudCapability`.
 *
 * `revocation` refines a credential rejection WITHOUT changing that verdict: a
 * user-initiated "sign out everywhere" (the per-user epoch gate) is still a
 * statement about tokens, so it holds exactly like an expiry. It exists so the
 * copy can say the true thing, and so an operator reading a log can tell a
 * routine global sign-out from a fork-suspicious reject. `null` covers absent,
 * malformed AND unrecognised scopes — see {@link readRefreshRejectionScope} for
 * why that direction is not a default but a decision.
 */
export type AuthRefreshRejection =
  | { readonly kind: "account" }
  | {
      readonly kind: "credential";
      readonly revocation: "user-epoch" | null;
    };

/**
 * Outcome of a forced access-token refresh (`POST /api/v3/auth/refresh`),
 * independent of any `/api/v3/user` validation. `refreshed` rotates BOTH the
 * bearer and the refresh token; `rejected` means the refresh credential is dead
 * (revoked / expired) and carries {@link AuthRefreshRejection} saying whether
 * the CLOUD session or the ACCOUNT ended, because the two have different
 * consequences for local data; `network-error` is transient and leaves the
 * current credential untouched so a retry can follow.
 */
export type AuthTokenRefreshResult =
  | {
      readonly kind: "refreshed";
      readonly token: string;
      readonly refreshToken: string;
    }
  | { readonly kind: "rejected"; readonly rejection: AuthRefreshRejection }
  | { readonly kind: "network-error" };

/**
 * Opaque string slots. `get` returns EXACTLY the string `set` was handed, or
 * `null` only when nothing is stored - a value must never read as absent.
 *
 * Worth stating because the one production implementation broke it silently:
 * the desktop adapter's encrypt-storage back-end JSON-parses on read by
 * default, so a value that happened to be valid JSON came back as an object
 * and was reported as `null`. JWTs are not valid JSON, so the token slots
 * masked it. An implementation that transforms values, or that cannot
 * distinguish "unreadable" from "unset", does not satisfy this interface.
 */
export interface ISecureStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * The auth credential persisted per shell: the JWS bearer (`token`) plus the
 * separately-delivered `refreshToken`. Post raw-JWS cutover these are two
 * distinct strings (no AES "combined token"); both must be stored so refresh
 * (`POST /api/v3/auth/refresh`, which requires `refreshToken` in the body) works.
 */
export interface StoredAuthTokens {
  readonly token: string;
  readonly refreshToken: string;
}

/**
 * The identity block a caller supplies on interactive sign-in. `savedAt` is NOT
 * supplied here — the main-process `FileTokenStore` stamps it at write time.
 * The file carries no authn URL at all: every refresh/probe targets the
 * consuming process's own configured authn origin.
 */
export type StoredCredentialsIdentity = StoredCredentials["user"];

/**
 * Typed outcomes of the locked `rotate` op, mirrored from the credentials
 * mutation store (tech plan §2). `rotate` never returns `tombstoned` (that is a
 * guarded-first-write outcome), but the union is kept whole so callers switch
 * exhaustively:
 *   - `applied`         → the newly-committed rotated pair (adopt it);
 *   - `superseded`      → a sibling already rotated; `pair` is the file's pair to adopt;
 *   - `deleted`         → the file was signed out mid-rotate (sign-out wins);
 *   - `user-mismatch`   → the file now holds a different account (`pair` is theirs);
 *   - `lock-busy`       → a live holder held the lock; bounded retry, no state lost;
 *   - `spend-pending`   → a sibling process spent this base and is still landing
 *                         the successor; transient exactly like `lock-busy`;
 *   - `refresh-rejected-credential`
 *                       → authn rejected the refresh with a verdict about the
 *                         TOKEN (400/401). UI-only; the file is KEPT and the
 *                         local plane is HELD - see {@link AuthRefreshRejection};
 *   - `refresh-rejected-account`
 *                       → authn rejected it with a verdict about the ACCOUNT
 *                         (403/404). The file is KEPT and the local plane is
 *                         HELD, same as the credential case - what differs is
 *                         that the error is TERMINAL, so the copy must not
 *                         invite a retry with the same account;
 *   - `refresh-network` → transient; the access token in hand stays valid, retry;
 *   - `commit-failed`   → spent + local-commit failed; `pair` is the minted pair
 *                         the caller keeps active while main retries the commit.
 */
export type TokenRotateOutcome =
  | "applied"
  | "superseded"
  | "deleted"
  | "user-mismatch"
  | "tombstoned"
  | "lock-busy"
  | "disk-full"
  | "spend-pending"
  | "refresh-rejected-credential"
  | "refresh-rejected-account"
  | "refresh-network"
  | "commit-failed";

export interface TokenRotateResult {
  readonly diskPressure: DiskPressure | null;
  readonly outcome: TokenRotateOutcome;
  // The credentials the caller should act on: the committed/adopted/minted pair
  // for `applied`/`superseded`/`user-mismatch`/`commit-failed`; `null` for the
  // outcomes that carry no pair (`deleted`/`tombstoned`/`lock-busy`/`disk-full`/
  // `spend-pending`/`refresh-rejected-credential`/`refresh-rejected-account`/
  // `refresh-network`).
  readonly pair: StoredCredentials | null;
  /**
   * WHAT a `refresh-rejected-*` outcome was about - {@link AuthRefreshRejection},
   * carried through from the mutation layer rather than collapsed into the
   * outcome string, so the renderer can tell the user's own "sign out
   * everywhere" (`revocation: "user-epoch"`) from an expiry or a
   * fork-suspicious reject. `null` for every other outcome.
   */
  readonly rejection: AuthRefreshRejection | null;
}

/**
 * A change broadcast the store emits when the underlying credentials file
 * changes (the §4 owned watcher — external writes AND self-writes). `present`
 * is whether a file now exists; `userId` is the signed-in user id (or `null`
 * when absent). `revision` is a monotonic emit counter (dedup / WindowsBridge
 * fence hint). Consumers re-read the store before acting (events are a hint,
 * disk is the truth). Reconcile never writes and never spends — a self-write
 * echo is a guarded no-op, so there is no self-write suppression.
 */
export interface TokenStoreChange {
  readonly present: boolean;
  readonly userId: string | null;
  readonly revision: number;
}

/**
 * Terminal outcome of the one-time legacy→file credentials migration (tech plan
 * §6). The renderer hands the decrypted legacy localStorage pair to the main
 * store, which reconciles it against the shared file:
 *   - `committed`              → the legacy refresh was spent under the lock and
 *                                its rotated pair now lives in the file;
 *   - `fallback-file-validated`→ the legacy refresh was dead but the file's own
 *                                access is still valid (or its refresh landed the
 *                                commit); the file session stands;
 *   - `file-wins`              → the file already holds a live, different-or-same
 *                                account; the legacy remnant is discarded;
 *   - `terminal-dead`          → the legacy refresh was explicitly rejected;
 *                                a present-but-invalid file is still left for
 *                                start() to revive on its own token;
 *   - `tombstoned`             → the file carries a sign-out tombstone; the
 *                                legacy remnant must never resurrect it;
 *   - `identity-unknown`       → the legacy access token expired AND no file to
 *                                migrate onto, so identity was unknowable without
 *                                spending; auto-migration declined (measured rare);
 *   - `retryable`              → a pre-spend failure (network/lock-busy/abort)
 *                                left the legacy pair unspent; re-migrate later;
 *   - `commit-failed`          → spent, but the local commit failed; the minted
 *                                pair is held in the store overlay and a
 *                                background continuation is still landing it.
 *
 * The file — not this value — is authoritative for the resulting session: after
 * migration the caller runs its normal file rehydrate, which itself revives a
 * stale-access file via the locked `rotate`. So `terminal-dead`/`identity-unknown`
 * only truly sign the user out when the file also cannot be revived.
 */
export type CredentialsMigrationOutcome =
  | "committed"
  | "fallback-file-validated"
  | "file-wins"
  | "terminal-dead"
  | "tombstoned"
  | "identity-unknown"
  | "retryable"
  | "commit-failed";

/**
 * Whether a completed migration should wipe the legacy localStorage token slots
 * (tech plan §6). Wiped once the legacy pair is consolidated into the file or
 * proven unusable; KEPT only while a retry could still land it — `retryable`
 * (nothing was spent; re-migrate next launch) and `commit-failed` (spent and
 * held in the store overlay; the legacy pair stays as the crash-recovery
 * fallback until the background continuation commits).
 */
export function shouldWipeLegacyCredentials(
  outcome: CredentialsMigrationOutcome,
): boolean {
  return outcome !== "retryable" && outcome !== "commit-failed";
}

export type SignInSaveResult = "saved" | "disk-full";

/**
 * What an explicit sign-out found under the file lock.
 * `deleted` carries the pair the lock removed. `kept` means the captured
 * account or credential no longer matches. `absent` is an empty file.
 */
export type AccountCredentialDeletion =
  | {
      readonly kind: "deleted";
      readonly accountId: string;
      readonly token: string;
      /** The removed pair's refresh token: its server session is this one. */
      readonly refreshToken: string;
    }
  | {
      readonly kind: "kept";
      readonly credentials: StoredCredentials | null;
      /** A pending replacement can still restore the requested sign-in. */
      readonly blockedByPendingSignIn?: true;
    }
  | { readonly kind: "absent" };

/**
 * Typed credential store owned by the shell, backed by the single machine-local
 * `~/.traycer/cli/<env>/credentials` file (tech plan §3). It carries the FULL
 * identity now (the host reads `user.id` from the same file to pin its owner
 * gate), and every token *spend* happens inside the file lock via `rotate` — the
 * renderer never refreshes a token itself.
 *
 *   - `get()`      — current credentials (with the process-local commit-failed
 *                    overlay), or `null` when signed out. Rejects when the store
 *                    is unavailable (I/O fault); the caller maps that to a
 *                    UI-only signed-out state and never a write.
 *   - `signIn()`   — interactive create/replace (device-flow sign-in). Supplies
 *                    only the token pair + identity; the store stamps the rest.
 *   - `rotate()`   — the locked adopt-or-refresh+commit (the spend lives here).
 *   - `delete()`   — sign-out only. Rejects if the delete cannot land, so a
 *                    failed sign-out stays signed in rather than lie.
 *   - `subscribe()`— change notifications from the owned watcher.
 *
 * Desktop backs this with an IPC client of the main-process `FileTokenStore`;
 * in-memory implementations (dev runner, tests) keep a single round-trippable
 * slot and a no-op `subscribe`.
 */
export interface ITokenStore {
  /** The shell publishes the retirement after it removes the credentials. */
  readonly retiresAccountsInMain?: true;
  get(): Promise<StoredCredentials | null>;
  getSignInStorageLow(): Promise<boolean>;
  subscribeSignInStorageLow(listener: (low: boolean) => void): Disposable;
  signIn(
    tokens: StoredAuthTokens,
    identity: StoredCredentialsIdentity,
  ): Promise<SignInSaveResult>;
  rotate(expected: {
    readonly userId: string;
    readonly token: string;
  }): Promise<TokenRotateResult>;
  /** Returns `kept` if the captured token or empty state no longer matches. */
  delete(expectedToken: string | null | undefined): Promise<"kept" | void>;
  /**
   * Conditional delete for undoing a superseded sign-in's write: removes the
   * stored pair ONLY if it still holds exactly `expectedToken`, with the
   * comparison and the delete atomic at the store's own authority (the
   * main-process file lock) — never composed from `get()` + `delete()` by a
   * caller. `kept` means the store held nothing or someone else's pair.
   * Rejects when the store cannot decide or the delete cannot land.
   */
  deleteIfToken(expectedToken: string): Promise<"deleted" | "kept">;
  /**
   * Explicit sign-out. Compares the account and any captured credential
   * under the same lock as the removal. The removed token is the one the
   * locked delete actually took.
   */
  deleteIfAccount(
    accountId: string,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion>;
  /** Cancels an uncommitted sign-in using the shell's locked save provenance. */
  cancelPendingSignIn?(
    accountId: string,
    pendingToken: string,
  ): Promise<AccountCredentialDeletion>;
  subscribe(listener: (change: TokenStoreChange) => void): Disposable;
  /**
   * One-time migration of the legacy per-window localStorage token pair onto the
   * shared file (tech plan §6). The renderer reads + decrypts the legacy slots
   * and hands the pair here; main single-flights the reconcile across windows and
   * never deletes the file. The caller wipes the legacy slots per
   * `shouldWipeLegacyCredentials(outcome)`, then runs its normal file rehydrate.
   */
  migrateLegacyCredentials(
    legacy: StoredAuthTokens,
  ): Promise<CredentialsMigrationOutcome>;
}

/**
 * What the shell's delivery decision actually did with a `show` request.
 *
 * - `presented`: an alert surface exists somewhere - an OS banner was shown,
 *   the display was relayed to the focused window, or the focused sender
 *   already owns its own in-app surfaces.
 * - `duplicate`: this delivery key was already handled app-wide; another
 *   window's request won.
 * - `undeliverable`: the platform cannot present notifications and no window
 *   is focused, so NOTHING was shown or relayed and the key is burnt. The
 *   caller is the sole owner of any fallback cue. This is a resolved outcome,
 *   not a rejection, deliberately: rejection semantics are load-bearing for
 *   retry loops (see `drainPendingNotifications`), and an unsupported
 *   platform must not retry forever.
 * - Structured feed results authorize only the returned occurrence subset.
 *   A null display means the focused renderer received that subset by relay.
 *   Feed callers must await this decision before showing a toast or chiming.
 */
export type NotificationShowOutcome =
  | "presented"
  | "duplicate"
  | "undeliverable"
  | NotificationFeedDeliveryResult;

/**
 * Which feed produced the notification being shown - delivery provenance,
 * carried SEPARATELY from the activation payload on purpose. The payload is
 * click routing and degrades to `null` for unrecognized/cross-kind rows, so
 * anything derived from it loses provenance exactly on the rows that need it
 * most; the foreground relay's receive-side gates key redundancy decisions
 * off this field instead.
 */
export type NotificationFeedSource = "host" | "cloud" | "app-local" | "global";

export interface INotificationHost {
  /**
   * Native OS notification preferences for this desktop app. Phones expose
   * their richer read/request/repair surface through `pushPermission` instead;
   * browser/dev shells leave this null.
   */
  readonly systemSettings: INotificationSystemSettingsHost | null;
  show(
    title: string,
    body: string,
    payload: unknown,
    replaceKey: string | null,
    deliveryKey: string | null,
    feedSource: NotificationFeedSource | null,
    foregroundAppLocal: NotificationForegroundAppLocal | null,
    feedOccurrences: ReadonlyArray<NotificationFeedOccurrence> | null,
  ): Promise<NotificationShowOutcome>;
  onClick(handler: (payload: unknown) => void): Disposable;
  onForegroundDisplay(
    handler: (display: NotificationForegroundDisplay) => void,
  ): Disposable;
}

export interface INotificationSystemSettingsHost {
  /** Opens the OS notification preferences owned by this application. */
  open(): Promise<void>;
}

/**
 * App-local data that must cross renderer realms when another Traycer window
 * owns the foreground. `entry` stays unknown at the shell boundary; gui-app
 * validates it before merging it into the focused renderer's store.
 */
export interface NotificationForegroundAppLocal {
  readonly userId: string;
  readonly entry: unknown;
  /**
   * The row's kind does not interrupt on this device (Settings → Alerts), so
   * the request exists only to reach a focused sibling window's inbox: the
   * shell relays it there and never raises an OS notification for it, and
   * the window that receives it lists the row without a toast or a chime.
   */
  readonly inboxOnly: boolean;
}

/** Plain-data main -> renderer relay used instead of an OS notification while
 * another Traycer window is focused. */
export interface NotificationForegroundDisplay {
  readonly feedOccurrences?: ReadonlyArray<NotificationFeedOccurrence>;
  readonly title: string;
  readonly body: string;
  readonly payload: unknown;
  readonly replaceKey: string | null;
  readonly deliveryKey: string | null;
  readonly feedSource: NotificationFeedSource | null;
  readonly foregroundAppLocal: NotificationForegroundAppLocal | null;
}

export interface ITrayState {
  /**
   * Whether `setEpics` reaches a surface the user can see. False on shells
   * whose tray is a no-op: the GUI then skips sourcing the list, which is a
   * full History query.
   */
  readonly showsEpics: boolean;
  setEpics(epics: readonly TrayEpic[]): Promise<void>;
  setIndicator(state: TrayIndicatorState): Promise<void>;
  /**
   * Subscribes to tray epic-click events. Shells without a tray install
   * a no-op implementation whose handler never fires.
   */
  onEpicSelected(handler: (epicId: string) => void): Disposable;
}

export type TrayIndicatorState = "idle" | "active" | "attention";

/**
 * A recent epic projected into the native tray menu. Sourced from the same
 * history store that backs the in-app epic list, so the tray mirrors the most
 * recent epics. `subtitle` carries the relative recency label ("2 hours ago")
 * rendered as the menu item's secondary line.
 */
export interface TrayEpic {
  readonly epicId: string;
  readonly title: string;
  readonly subtitle: string;
}

export interface IWorkspaceFoldersHost {
  /**
   * Whether THIS shell can open a native OS folder dialog (desktop shells).
   * Shells without one (mobile/browser) install a no-op pickFolders and set
   * this false - gui-app then routes remote-host folder adds through the
   * RPC-backed remote folder picker instead.
   */
  readonly canPickNatively: boolean;
  pickFolders(): Promise<readonly string[]>;
}

/**
 * Names one force-restart offer: the host's pid, and the shell's id for the
 * offer. The shell records which host it made the offer for, and a restart
 * names the offer rather than a host, so it can only ever reach that one.
 */
export interface LocalHostUnresponsiveOffer {
  readonly pid: number;
  readonly offerId: number;
}

/**
 * A local host whose process is alive but whose endpoint has gone unanswered
 * past the shell's busy window. See `IRunnerHost.onLocalHostUnresponsive`.
 */
export interface LocalHostUnresponsive {
  readonly pid: number;
  /**
   * The force-restart offer, or null when the shell makes none: the host
   * published no start identity, so a restart could not be held to this host
   * rather than one that reused its pid and endpoint.
   */
  readonly offerId: number | null;
  /** How long the endpoint had gone unanswered when the verdict was reached. */
  readonly unreachableForMs: number;
}

/**
 * Metadata the desktop runner publishes once the bundled host is running.
 *
 * `websocketUrl` is the browser-consumable localhost URL that binds to
 * `127.0.0.1` only. After the T4 WS-only cutover the host no longer
 * exposes an HTTP endpoint - `WsRpcClient` dials `websocketUrl` directly
 * for every request.
 */
export interface LocalHostSnapshot {
  readonly hostId: string;
  readonly websocketUrl: string;
  readonly version: string;
  readonly pid: number;
  readonly systemHostName: string;
  readonly displayName: string;
  /**
   * How well this host is answering right now - `available`, or `busy` when
   * the shell proved the process is alive but its endpoint did not answer a
   * probe in time.
   *
   * A snapshot means the host EXISTS; there is deliberately no third value for
   * "gone", because absence is carried by the snapshot being `null`. Before
   * this field that null was the shell's only vocabulary, so a live host that
   * lost one loopback probe was indistinguishable from a machine with no host
   * at all - and the renderer duly locked every chat on it read-only
   * (2026-08-11). Consumers that ask "can I dial it" must accept both values;
   * only the badge should narrow to `available`.
   */
  readonly availability: LiveHostAvailability;
}

/**
 * Host-management types crossing the shell↔renderer boundary.
 *
 * Mirrors the NDJSON `result.data` payloads emitted by the `traycer host …`
 * subcommands. Renderer-facing copy of `clients/desktop/src/
 * ipc-contracts/host-management-types.ts` so `gui-app` can import the
 * shapes from the platform contract instead of reaching across into the
 * desktop workspace.
 */
export interface HostInstallSourceTag {
  readonly kind: "registry" | "local-file";
  readonly value: string;
}

export interface HostInstallResult {
  readonly version: string;
  readonly installedAt: string;
  readonly executablePath: string;
  readonly source: HostInstallSourceTag;
  readonly archiveSha256: string;
  readonly signatureKeyId: string;
  readonly sizeBytes: number;
  readonly previousVersion: string | null;
  readonly serviceLifecycle: {
    readonly priorServiceState:
      | "running"
      | "stopped"
      | "not-installed"
      | "externally-managed";
    readonly stoppedBeforeSwap: boolean;
    readonly postSwapAction: "install" | "restart" | "start" | "none";
    readonly postSwapError: string | null;
  };
}

// Result of the post-auth `ensureHost` provisioning call. `already-ready`
// means the persistent host was already reachable (fast no-op);
// `provisioned` means the CLI installed/registered/started it and it became
// reachable; `host-busy` means the running host had work in progress, so
// the CLI did not restart it and the desktop surfaced it for the renderer's
// compat probe (continue if compatible, else prompt Retry/Force restart);
// `removed` means the user uninstalled Traycer's background components from
// this device (see `uninstallTraycer`), so provisioning is intentionally
// skipped until they reinstall - the renderer shows the removed surface
// instead of reinstalling the host.
export interface HostEnsureResult {
  readonly action: "already-ready" | "provisioned" | "host-busy" | "removed";
  readonly running: boolean;
  readonly version: string | null;
}

// Whether the user has uninstalled Traycer's background components from this
// device via Settings → General → Danger Zone. Persisted by the desktop main
// process; gates every auto-provision / respawn path so a removed host is not
// silently reinstalled when it goes unreachable. Cleared by an explicit
// reinstall.
export interface HostRemovalState {
  readonly removedByUser: boolean;
}

/**
 * A host write that did not run, for a reason another click cannot fix: a
 * host a person started in a terminal (which Traycer leaves alone), host
 * starts suspended on a machine that runs no local host, another Traycer
 * process holding the lock. Not a failure - a surface announces `message` as
 * information, and nothing the route would have changed has changed.
 */
export interface HostMutationDeclined {
  readonly kind: "declined";
  readonly message: string;
}

// Result of the in-app "Remove Traycer" action: `removed`, or `declined` with
// nothing removed and the removed-by-user mark left as it was.
export type TraycerUninstallResult = TraycerRemoved | HostMutationDeclined;

// A completed "Remove Traycer". The desktop stops + removes the host service,
// the host install, and (on macOS) the SMAppService login item, while
// preserving all `~/.traycer` user data.
export interface TraycerRemoved {
  readonly kind: "removed";
  readonly removedHost: boolean;
  /**
   * The deregistration was PERFORMED and nothing contradicted it - NOT that
   * the registration is provably gone. See `HostUninstallResult` for why no
   * platform can verify absence.
   */
  readonly deregisteredService: boolean;
  /**
   * What the post-teardown readback observed: `true` = definitely still
   * registered, `null` = nothing could confirm either way. Read this rather
   * than `deregisteredService` when you need certainty.
   */
  readonly serviceRegistrationRetained: boolean | null;
  readonly removedLoginItem: boolean;
  /**
   * A notice about the service registration the removal left in place, for
   * the window, or `null`. Today one: the host's Scheduled Task is not this
   * account's - another Windows user's, or one whose owner could not be
   * confirmed, each in its own words - so it was left alone and everything of
   * this account's was removed. Names no account.
   */
  readonly serviceWarning: string | null;
}

export interface HostInstalledRecord {
  readonly version: string;
  readonly installedAt: string;
  readonly executablePath: string;
  readonly source: HostInstallSourceTag;
  readonly archiveSha256: string;
  readonly signatureKeyId: string;
  readonly sizeBytes: number;
  readonly signatureVerifiedAt: string | null;
  readonly platform: "darwin" | "win32" | "linux";
  readonly arch: "arm64" | "x64";
}

export interface HostAvailableVersionAsset {
  readonly available: boolean;
  readonly unavailableReason: string | null;
  readonly url: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly signatureUrl: string;
  readonly publicKeyId: string;
}

export interface HostAvailableVersionEntry {
  readonly version: string;
  readonly releasedAt: string;
  readonly releaseNotesUrl: string;
  readonly yanked: boolean;
  readonly deprecationReason: string | null;
  readonly platformAsset: HostAvailableVersionAsset | null;
}

export interface HostAvailableSnapshot {
  readonly generatedAt: string;
  readonly latest: string;
  readonly platformKey: string;
  readonly manifestUrl: string;
  readonly versions: readonly HostAvailableVersionEntry[];
}

export interface HostAvailableVersionsInput {
  /**
   * The catalog override, tri-state: `true` explicitly includes release
   * candidates, `false` explicitly excludes them, and `undefined` asks the CLI
   * to derive inclusion from the installed host.
   *
   * `boolean | undefined` rather than an optional property, so a caller must
   * state which of the three it means. Read it with `=== undefined`; the
   * absent state is a real request, not a missing argument, and collapsing it
   * to `false` is what would make an RC host's default catalog silently
   * stable-only again.
   */
  readonly includePreReleases: boolean | undefined;
}

export type HostDoctorSeverity = "info" | "warning" | "error" | "fatal";

export interface HostDoctorIssue {
  readonly code: string;
  readonly severity: HostDoctorSeverity;
  readonly title: string;
  readonly message: string;
  readonly fixAction: string | null;
  readonly terminalCommand: string | null;
  readonly details: Record<string, unknown> | null;
}

export interface HostDoctorReport {
  readonly issues: readonly HostDoctorIssue[];
  readonly ranAt: string;
}

export interface HostRegistryUpdateState {
  readonly checkedAt: string | null;
  readonly latestVersion: string | null;
  readonly installedVersion: string | null;
  readonly updateAvailable: boolean;
  readonly reachable: boolean;
  readonly errorMessage: string | null;
}

/**
 * Renderer-facing mirror of `HostController`'s canonical two-lane status
 * (Host Update Layer Redesign Tech Plan, "Desktop main: HostController" >
 * "Canonical status"). Source of truth is
 * `clients/desktop/src/electron-main/host/host-controller-types.ts`; this is
 * the renderer-safe copy, following the same duplication pattern as every
 * other host-management type in this file (mirrors the NDJSON/controller
 * shape so `gui-app` never imports across the desktop-main boundary).
 */
export interface MutationProgress {
  readonly stage: string | null;
  readonly percent: number | null;
  readonly bytes: number | null;
  readonly totalBytes: number | null;
  readonly message: string | null;
  /**
   * Monotonic count of discrete units of work completed within this stage -
   * the CLI's `ProgressInfo.workUnits`, carried through unchanged.
   *
   * ⚠ Producers increment it only when a unit of work has COMPLETED, never on a
   * timer. The staged wait reads it to tell an advancing stage from a stalled
   * one, so a timer-driven producer would report a wedged install as healthy.
   *
   * `null` from any producer that has no discrete unit to count, and from any
   * CLI predating the field - the NDJSON parser normalises an absent numeric to
   * `null`, so an older bundled CLI degrades to the pre-field behaviour rather
   * than breaking.
   */
  readonly workUnits: number | null;
}

export type MutationKind =
  | "ensure"
  | "apply"
  | "activate"
  | "install"
  | "register"
  | "deregister"
  | "respawn"
  | "recoverIfDown"
  | "freePortAndRestart"
  | "uninstallHost"
  | "removeTraycer"
  | "stopHost"
  | "refreshService";

export interface MutationLaneStatus {
  readonly kind: MutationKind;
  readonly progress: MutationProgress | null;
  readonly startedAt: string;
}

export interface DownloadProgress {
  readonly percent: number | null;
  readonly bytes: number | null;
  readonly totalBytes: number | null;
}

export interface DownloadLaneStatus {
  readonly version: string;
  readonly progress: DownloadProgress | null;
  readonly lastError: string | null;
}

export type HostActivationState =
  | "activated"
  | "pendingActivation"
  | "activationUnknown"
  | "unavailable";

/**
 * What a READER can say about the durable attempt's holder while the host is
 * down.
 *
 * Three values, not a boolean, for the reason the whole liveness layer exists:
 * "we could not establish it" is not "nothing is running". `live` is positive
 * proof (an active record whose lock is held by a running process, joined to
 * that record across a re-read), `interrupted` is the shared derivation's
 * positive proof of ABSENCE, and `unknown` covers everything else - a record
 * that is not probed at all, a probe that could not answer, and the
 * derivation's grace period for a young record with no holder, which is a
 * window in which a crash has not yet had time to look like one rather than
 * evidence of life.
 */
export type LocalAttemptLiveness = "live" | "interrupted" | "unknown";

export type HostActivationDeferTarget =
  | {
      readonly kind: "host";
      readonly attemptId: string;
      readonly generation: number;
      readonly sequence: number;
      readonly installGeneration: string;
    }
  | { readonly kind: "desktop"; readonly generation: number };

/**
 * The durable attempt record's facts, read from disk by desktop main.
 *
 * ## Why FACTS and not a projected view (Ticket 07 §5.2.7 / T6 Q1(b))
 *
 * The gap this closes is the host-DOWN window: with no host to answer
 * `host.status`, the renderer had no observation at all, so an attempt sitting
 * on disk rendered as a blank "state unknown" and the user could not tell
 * "an update is mid-flight and the host is unreachable" from "nothing is
 * happening".
 *
 * Desktop main can read that record without a host. What it must NOT do is
 * decide what it MEANS: the qualified-stale vocabulary (`kind` / `qualified` /
 * `lastKnownKind`) lives with the renderer's projector, and a second copy of it
 * here would be the duplicated-policy class this epic has paid for repeatedly.
 * So this carries the record's facts and nothing else; the renderer feeds them
 * through the SAME projector it already uses for live reads.
 *
 * `updatedAt` is presentation only. Attempt ordering is
 * `attemptId + generation + sequence` — never a timestamp, so two clocks can
 * never disagree about which attempt is newer.
 */
export interface LocalAttemptFacts {
  readonly attemptId: string;
  readonly generation: number;
  readonly sequence: number;
  readonly activationInstallGeneration?: string;
  readonly targetVersion: string;
  readonly phase: HostUpdateAttemptPhase;
  // `HostUpdateAttemptContinuation` already includes `null`.
  readonly continuation: HostUpdateAttemptContinuation;
  readonly updatedAt: string;
  /**
   * The record's terminal cause - the executor's own `error` field, `null` on
   * every record that is not `failed`.
   *
   * Carried because the host-down window is exactly when it is needed: a
   * post-swap failure (`service-start-failed`, a verify timeout) leaves the
   * host DOWN, so no `host.status` RPC can ever report the reason, and the
   * durable record is the only place it exists. Projecting the phase without
   * it gave the banner and the Overview "Last seen: Update failed" with no
   * cause precisely when nothing else could say one (Codex, traycerai/traycer#1773
   * round 8). The renderer shows `error.message` beside the retained phase.
   */
  readonly error: HostUpdateAttemptError;
  /**
   * What Desktop's own PROBE established about the record's holder, flat
   * beside the record's facts (D13).
   *
   * This is the one thing a record read cannot derive from the record: a file
   * on disk saying `restarting` proves an executor once wrote that, never that
   * one is still carrying it. So `live` is minted from evidence and nothing
   * else - see `HostController.readLocalAttemptFacts` for the rule - and both
   * the other arms are conclusions the renderer must keep OUTSIDE its
   * lifecycle gate.
   */
  readonly liveness: LocalAttemptLiveness;
  /**
   * Desktop's clock at the holder probe that produced `liveness`, or `null`
   * when no probe ran (a parked or terminal record is never probed).
   *
   * Carried because a positive proof must be allowed to EXPIRE. The renderer's
   * controller query keeps its last value indefinitely (`staleTime: Infinity`)
   * and Desktop stops publishing when a read fails, so `live` with no deadline
   * would hold a lifecycle gate open forever on a payload nothing is
   * refreshing. The renderer ages this against its OWN ticking clock - never
   * against the last `host.status` success, which stops advancing exactly when
   * the host is down.
   */
  readonly livenessObservedAtMs: number | null;
}

export interface HostControllerStatus {
  readonly activationPollGeneration?: number;
  /**
   * The durable attempt on THIS machine, or `null` when there is none or the
   * record could not be read.
   *
   * `null` is deliberately not "no attempt": an unreadable record is also
   * `null`, and the renderer must treat absence as "we cannot say" rather than
   * as "nothing is running". Fabricating idleness from a failed read is how a
   * mid-flight update becomes invisible.
   */
  readonly localAttempt: LocalAttemptFacts | null;
  readonly download: DownloadLaneStatus | null;
  readonly mutation: MutationLaneStatus | null;
  readonly installedVersion: string | null;
  readonly latestVersion: string | null;
  readonly stagedVersion: string | null;
  readonly installedRuntimeVersion: string | null;
  readonly runningRuntimeVersion: string | null;
  readonly updateReady: boolean;
  readonly activation: HostActivationState;
  readonly reachable: boolean;
  readonly removedByUser: boolean;
  readonly checkedAt: string;
  /**
   * The last ensure (a converge: launch, background or one a person asked
   * for) that ended `failed`, with the CLI's message and error code, or
   * `null`. Desktop main owns its lifetime: set by every failed ensure and
   * cleared by the next one that ends `ok`, or once the host is reachable, so
   * a surface can show why the host is not up without keeping a copy of its
   * own that outlives the failure.
   */
  readonly lastEnsureFailure: HostEnsureFailure | null;
  /**
   * Why the ready update (`updateReady`) is waiting instead of installing, or
   * `null`: this account cannot start the service the launch apply would stop,
   * so the apply leaves the stage in place rather than stop a host nothing
   * could start again. Two reasons, told apart by `code` (Windows only): the
   * host's Scheduled Task disabled in Task Scheduler by its owner, or the task
   * not this account's - another Windows user's, or one whose owner could not
   * be confirmed, each in its own `message`. Desktop main owns it: set when the launch
   * apply is refused for that stage, gone once a different stage is ready,
   * the background service is registered again from this app, or a day has
   * passed and the next launch asks the CLI again. The update-ready row shows
   * `message`, with an action that registers the service for a disabled task
   * and none for another user's.
   */
  readonly updateDeferral: HostUpdateDeferral | null;
}

/** See `HostControllerStatus.updateDeferral`. */
export interface HostUpdateDeferral {
  /** Copy for the window; it names no account. */
  readonly message: string;
  /**
   * The CLI's error code: `E_SERVICE_REGISTRATION_DISABLED` or
   * `E_SERVICE_TASK_NOT_OWNED`.
   */
  readonly code: string;
}

/** See `HostControllerStatus.lastEnsureFailure`. */
export interface HostEnsureFailure {
  /** The CLI's message, for the window; main logs the code, never this. */
  readonly message: string;
  /**
   * The CLI's error code (`E_SERVICE_REGISTRATION_DISABLED`, ...), or `null`
   * for a failure that carried none.
   */
  readonly code: string | null;
}

// Pre-commit busy (CLI-owned apply/pin refused before the stop):
// `"retry-with-force"` - Force re-submits the same intent with `force`.
// Post-commit busy (packaged macOS, bytes already committed):
// `"activate"` - Force submits `activateInstalled{force}`, never a retry
// of the consumed apply/pin.
export type BusyContinuation = "retry-with-force" | "activate";

export const HOST_LOGIN_ITEM_APPROVAL_REQUIRED = {
  code: "E_HOST_LOGIN_ITEM_APPROVAL_REQUIRED",
  message:
    "Traycer's background host is registered but disabled by macOS. " +
    "Open System Settings → General → Login Items & Extensions and turn on " +
    'Traycer under "Allow in the Background", then click Retry.',
} as const;

export const HOST_MAINTENANCE_TARGET_CHANGED = {
  code: "E_HOST_MAINTENANCE_TARGET_CHANGED",
  message:
    "This computer's host changed while that was open. Reopen Settings and try again.",
} as const;

export const HOST_MAINTENANCE_TARGET_UNVERIFIED = {
  code: "E_HOST_MAINTENANCE_TARGET_UNVERIFIED",
  message:
    "This computer's host can't confirm its identity right now. Try again in a moment.",
} as const;

export function runnerHostRecoveryGuidance(error: unknown): string | null {
  const { code } = loggableIpcError(error);
  switch (code) {
    case HOST_LOGIN_ITEM_APPROVAL_REQUIRED.code:
      return HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message;
    case HOST_MAINTENANCE_TARGET_CHANGED.code:
      return HOST_MAINTENANCE_TARGET_CHANGED.message;
    case HOST_MAINTENANCE_TARGET_UNVERIFIED.code:
      return HOST_MAINTENANCE_TARGET_UNVERIFIED.message;
    default:
      return null;
  }
}

// Result of an explicit restart request (`requestHostRespawn` /
// `IHostManagement.restartHost`). `declined` is a resolved value, not an
// error: the host was deliberately NOT restarted - it denied the shutdown
// claim to protect in-progress work, was removed by the user, or another
// Traycer process holds the management lock - and the condition clears on
// its own or on a later retry. Surfaces render `declined` as plain
// information; only a rejected promise means something actually broke and
// deserves an error affordance (field RCA 2026-07-28: a busy denial inside
// the SMAppService-register fallback surfaced as a reportable error toast,
// inviting issue reports for a self-recovering condition).
export type HostRestartRequestResult =
  | { readonly kind: "restarted" }
  | { readonly kind: "declined"; readonly message: string };

// Result of the lifecycle card's idle-gated SERVICE restart
// (`IHostManagement.restartHostServiceIfHostIdle`). `restarted` and
// `declined` mean what they mean above. `host-busy` is the host's own
// refusal: it has work in progress and nothing was stopped, so the caller
// shows that work with Force as the explicit choice. It carries no text - the
// CLI's refusal is an instruction to its own caller, not to the person.
export type HostServiceRestartResult =
  | HostRestartRequestResult
  | { readonly kind: "host-busy" };

// Per-intent result. Every mutation intent resolves ONE of these - the
// lane itself never rejects ("wait-never-reject"); a busy/deferred/failed
// outcome is a normal resolved value the calling surface renders.
export type MutationOutcome<TOk> =
  | { readonly kind: "ok"; readonly value: TOk }
  | {
      readonly kind: "busy";
      readonly continuation: BusyContinuation;
      readonly message: string;
    }
  | { readonly kind: "deferred"; readonly message: string }
  | { readonly kind: "stage-fingerprint-mismatch"; readonly message: string }
  | { readonly kind: "installed-not-converged"; readonly message: string }
  | {
      readonly kind: "failed";
      readonly message: string;
      readonly errorCode: string | null;
    };

export interface ConvergeReadyOk {
  readonly running: boolean;
  readonly version: string | null;
}

export interface ApplyStagedOk {
  readonly appliedVersion: string;
  readonly runningActivated: boolean;
  /**
   * `false` when the CLI apply was a no-op (nothing staged, or the installed
   * host is a deliberately-held instance the implicit launch apply kept);
   * `appliedVersion` then names the version that stayed installed.
   */
  readonly applied: boolean;
}

export interface ActivateInstalledOk {
  readonly activated: boolean;
}

export interface InstallVersionOk {
  readonly installedVersion: string;
  readonly runningActivated: boolean;
}

export interface ServiceRegistrationOk {
  readonly registered: boolean;
}

export type ApplyStagedTrigger = "launch" | "manual";

export type HostUninstallResult = HostUninstalled | HostMutationDeclined;

export interface HostUninstalled {
  readonly kind: "uninstalled";
  readonly removedInstallDir: boolean;
  /**
   * The deregistration was PERFORMED and nothing contradicted it - NOT that
   * the registration is provably gone. No platform can verify absence:
   * Windows maps every `schtasks /Query` failure to `not-installed`, Linux
   * re-reads the manifest the uninstall just deleted, and macOS's
   * `launchctl print` probe tolerates non-zero while an unloaded SMAppService
   * record is invisible to it. It IS false when the readback positively found
   * the registration still present.
   */
  readonly deregisteredService: boolean;
  /**
   * What the post-teardown readback observed. `true` = definitely still
   * registered, `null` = nothing could confirm either way, `false` = verified
   * absent (no platform produces this today). Read this rather than
   * `deregisteredService` when you need certainty.
   */
  readonly serviceRegistrationRetained: boolean | null;
  /**
   * A notice about the service registration the removal left in place, for
   * the window, or `null`. Today one: the host's Scheduled Task is not this
   * account's - another Windows user's, or one whose owner could not be
   * confirmed, each in its own words - so it was left alone and everything of
   * this account's was removed. Names no account.
   */
  readonly serviceWarning: string | null;
}

export interface HostLogsTailResult {
  readonly path: string | null;
  readonly tail: string;
}

export interface HostNameSettings {
  readonly systemName: string;
  readonly customName: string | null;
  readonly effectiveName: string;
}

export interface FreePortAndRestartInput {
  readonly port: number;
  readonly pid: number | null;
  readonly processName: string | null;
}

/** The queued free-port repair ran; carries the input it was confirmed with. */
export interface FreePortAndRestartApplied extends FreePortAndRestartInput {
  readonly kind: "applied";
}

export type FreePortAndRestartResult =
  | FreePortAndRestartApplied
  | HostMutationDeclined;

export type HostTrayCommand =
  | { readonly kind: "openSettingsHost" }
  | { readonly kind: "restartHost" }
  | { readonly kind: "openLogs" }
  | { readonly kind: "installUpdate"; readonly version: string };

/**
 * Snapshot of the CLI install manifest exposed to the renderer. Used by the
 * Settings → Host and Doctor panels to surface the staged-but-not-applied
 * `pendingUpgrade` state recorded by `traycer cli upgrade` when the live
 * binary was locked at upgrade time, plus the Desktop-driven launch-time
 * reconciliation hint for package-manager-owned installs that are older than
 * the bundled CLI. `null` when no manifest or reconciliation hint exists yet.
 */
export interface CliInstallManifestSnapshot {
  readonly version: string;
  readonly installedAt: string;
  readonly binaryPath: string;
  readonly source:
    | "desktop"
    | "homebrew"
    | "npm"
    | "winget"
    | "scoop"
    | "apt"
    | "rpm"
    | "manual";
  readonly pendingUpgrade: {
    readonly version: string;
    readonly stagedBinaryPath: string;
    readonly stagedAt: string;
    readonly reason: "binary-locked" | "awaiting-service-restart";
  } | null;
  /**
   * Set by Desktop's launch-time CLI reconciliation when an installed
   * package-manager CLI is older than the bundled CLI: we never overwrite a
   * package-manager-owned binary; instead we surface the source-specific
   * upgrade command for Settings/Doctor to render. Cleared once the user
   * upgrades (the next reconcile observes the new version and drops the
   * hint). `null` when no hint applies.
   */
  readonly packageManagerUpgrade: {
    readonly source: "homebrew" | "npm" | "winget" | "scoop" | "apt" | "rpm";
    readonly installedVersion: string;
    readonly bundledVersion: string;
    readonly upgradeCommand: string;
    readonly recordedAt: string;
  } | null;
}

/**
 * Which Doctor repair to run; all three are controller lifecycle intents.
 *
 *   - `converge-ready` — liveness only: install/register/start the host,
 *     keeping WHATEVER non-yanked version is installed. It never moves the
 *     version, so it can never revert a deliberate downgrade.
 *   - `converge-latest` — the same converge, but version-seeking: it also
 *     reinstalls a host BELOW this build's pinned host. This is the explicit
 *     repair behind "Install host" (`host-install` / `host-install-latest`) —
 *     a host whose protocol is too old for this client, a missing binary, an
 *     unreadable record — where liveness alone would keep the unusable host
 *     and report the repair applied.
 *   - `register-service` — add the OS service registration.
 */
export type DoctorRepairIntent =
  | "converge-ready"
  | "converge-latest"
  | "register-service";

/**
 * The recovery console's repairs, which QUEUE rather than refusing.
 *
 * The same four Doctor fix actions the WATCHED sheet sends through its
 * refusing dispatches — install and service-install to
 * `runDoctorRepairIfIdle`, start and restart to `restartHostIfIdle` — minus
 * the admission test. This console repairs a host that is already down, so
 * waiting behind whatever is running is the point, and a surface reachable
 * when Settings cannot render must never learn to say no.
 *
 * `refresh-service` ("Update service") is the one repair BOTH surfaces
 * queue: it rewrites only the service definition, starting and stopping
 * nothing, so landing behind another intent can disturb nothing the person
 * chose.
 *
 * That exemption is about TIMING only. Identity is a separate question and is
 * enforced here exactly as it is everywhere else — the console outlives the
 * host it names, and a replacement must not inherit repairs aimed at its
 * predecessor.
 */
export type QueuedDoctorRepair =
  | "converge-ready"
  | "converge-latest"
  | "register-service"
  | "restart"
  // `host service refresh`: bring the registered service definition to the
  // current launcher without starting or stopping anything - the same lane
  // call a lifecycle mode change makes. Idempotent, so queueing it behind
  // another intent is harmless; the refresh reads the definition when it runs.
  | "refresh-service";

/**
 * `declined` covers both "nothing was enqueued because this is no longer that
 * host" and the HOST's own refusal of a restart — one informational,
 * self-clearing arm, mapped in main so the renderer has no second place to get
 * the taxonomy wrong. A repair that could not run for any other reason rejects.
 */
export type QueuedDoctorRepairResult =
  | { readonly kind: "applied" }
  | { readonly kind: "declined"; readonly message: string };

/**
 * A Doctor repair's answer. `lane-busy` and `host-changed` mean NOTHING was
 * enqueued — the caller renders the message as information, the same way a
 * host's own refusal is rendered.
 */
export type DoctorRepairDispatch =
  | { readonly kind: "lane-busy"; readonly message: string }
  | { readonly kind: "host-changed"; readonly message: string }
  | { readonly kind: "dispatched"; readonly outcome: MutationOutcome<null> };

/**
 * What an atomic maintenance install submission answers.
 *
 * `lane-busy` is main's verdict that the exclusive mutation lane was already
 * occupied at submission time, so NOTHING was enqueued — the compatibility
 * lane maps it to the protocol's `already-updating`. Every other arm is the
 * controller's own per-intent outcome, unchanged and mapped as before.
 */
export type MaintenanceInstallDispatch =
  | {
      readonly kind: "lane-busy";
      /**
       * Whether the lane is occupied by UPDATE work (an install or an apply)
       * as opposed to anything else that takes the same exclusive lane — a
       * service registration, a restart, a removal, a free-port repair, or
       * the pending login-item refresh.
       *
       * The distinction is not cosmetic. The compatibility lane maps a busy
       * lane to the protocol's `already-updating`, and that answer arms the
       * caller's accepted-update latch to wait on `host.status.updateProgress`
       * — a field these pre-1.2.0 hosts do not publish, and which an unrelated
       * service cycle would never populate even if they did. Reporting a
       * service registration as "already updating" therefore both lies and
       * hangs the surface on progress that cannot arrive.
       */
      readonly updateInFlight: boolean;
      /** Main's rendered reason, for the surfaces that show one. */
      readonly message: string;
    }
  | {
      readonly kind: "dispatched";
      readonly outcome: MutationOutcome<InstallVersionOk>;
    };

/**
 * `host.doctor` as the desktop lane can honestly answer it: the CLI's issue
 * list (validated against the protocol issue schema) or the shared CLI-shell
 * failure taxonomy — but WITHOUT `triviallyGreenIssueCodes`. That field is a
 * statement about the transport the report travelled over, which the desktop
 * main process cannot see; the consumer that knows its vantage supplies the
 * set (see `doctorTriviallyGreenIssueCodesForVantage` in the protocol).
 */
export type MaintenanceDoctorProjection =
  | {
      readonly status: "ok";
      readonly issues: readonly MaintenanceDoctorIssue[];
    }
  | { readonly status: "cli-unavailable" }
  | { readonly status: "cli-failed" }
  | { readonly status: "invalid-output" };

/**
 * Renderer-facing host management surface. Each method either resolves
 * with the CLI's final NDJSON `result.data` payload (query commands), or -
 * for long-running operations - accepts an `onProgress` callback that fires
 * for every NDJSON `progress` event the CLI emits along the way.
 */
export interface IHostManagement {
  // Two-lane canonical status (Host Update Layer Redesign Tech Plan). Read
  // once on mount to prime the shared query cache; live updates arrive via
  // the desktop-only `hostControllerStatus` push bridge (see
  // `HostControllerStatusListener`) - the mutation lane pushes on every
  // progress/status change, the download lane is polled internally by the
  // desktop main process (it has no live subscription in `HostController`
  // itself; see `host-controller-status-broadcast.ts`).
  readonly getHostControllerStatus: () => Promise<HostControllerStatus>;
  // Idempotently converges the host to reachable (post-auth provisioning,
  // manual retry, Force restart). `force` skips the busy check.
  readonly convergeReady: (
    force: boolean,
  ) => Promise<MutationOutcome<ConvergeReadyOk>>;
  // Applies the currently-staged version. `trigger` distinguishes a
  // boot-time/idle-gated apply from a manual (banner/menu) click - both
  // resolve the same `MutationOutcome`, but the caller's UI treats a busy
  // outcome differently (gate progress vs. Force/Defer dialog).
  readonly applyStaged: (
    trigger: ApplyStagedTrigger,
    force: boolean,
  ) => Promise<MutationOutcome<ApplyStagedOk>>;
  // Activates an already-installed-but-not-running-activated record
  // (packaged-macOS post-commit activation, or clearing
  // pendingActivation/activationUnknown debt). `force` is the Force
  // continuation after a busy `applyStaged`/pin outcome that carried
  // `continuation: "activate"`. `retryWhenIdle` is that dialog's other
  // answer, "Restart when idle": the idle-gated attempt is made now, and when
  // it settles `busy` the shell keeps making it until the host is idle, so a
  // `busy` outcome here means "scheduled", not "refused". Ignored with
  // `force`, which supersedes a scheduled restart.
  readonly activateInstalled: (
    force: boolean,
    retryWhenIdle: boolean,
  ) => Promise<MutationOutcome<ActivateInstalledOk>>;
  readonly deferIdleActivation?: (
    target: HostActivationDeferTarget,
  ) => Promise<boolean>;
  readonly activateIdleHandoff?: (
    target: Extract<HostActivationDeferTarget, { readonly kind: "host" }>,
    force: boolean,
    retryWhenIdle: boolean,
  ) => Promise<MutationOutcome<ActivateInstalledOk>>;
  // Pins an explicit version (incl. downgrades), bypassing the staged
  // update. `force` is the Force continuation after a busy outcome that
  // carried `continuation: "retry-with-force"`.
  readonly installVersion: (
    pin: string,
    force: boolean,
  ) => Promise<MutationOutcome<InstallVersionOk>>;
  readonly uninstallHost: (input: {
    readonly all: boolean;
  }) => Promise<HostUninstallResult>;
  // In-app "Remove Traycer" (Settings → General → Danger Zone). Marks the
  // device as removed-by-user (suppressing auto-reinstall), tears down the
  // host service + install + macOS login item, and preserves all user data.
  // `declined` - over a host a person started in a terminal, for one - means
  // none of that happened.
  readonly uninstallTraycer: () => Promise<TraycerUninstallResult>;
  // Reads the persisted removal sentinel so the renderer can short-circuit to
  // the removed surface before attempting any provisioning.
  readonly getRemovalState: () => Promise<HostRemovalState>;
  // Clears the removal sentinel so a subsequent `ensureHost` reinstalls the
  // host (the Reinstall escape hatch on the removed surface).
  readonly clearRemoval: () => Promise<void>;
  // Explicit "restart the host now" (Settings / tray). Same contract as
  // `IRunnerHost.requestHostRespawn`: resolves `declined` when the host
  // was deliberately not restarted; rejects only on genuine failures.
  readonly restartHost: () => Promise<HostRestartRequestResult>;
  /**
   * This machine's host log.
   *
   * Carries `expectedHostId` for the same reason the maintenance block below
   * does, and it is the one READ in that set: the log is host-scoped content
   * rendered under a named host, so when local host A is replaced by B while
   * A's Doctor report is still on screen, an unfenced read puts B's log —
   * paths, ports, workspace names — under A's name. Main compares against the
   * live local identity and refuses a mismatch.
   *
   * An EMPTY string is the fail-CLOSED value, not an opt-out: it matches no
   * host that can name itself, so it is refused everywhere except a legacy
   * install with no identity machinery at all — exactly the population where
   * there is no second host to confuse this one with.
   */
  readonly getHostLogs: (input: {
    readonly tailLines: number;
    readonly expectedHostId: string;
  }) => Promise<HostLogsTailResult>;
  /**
   * This machine's Doctor report.
   *
   * Fenced for the same reason `getHostLogs` is: the report is host-scoped
   * content rendered under a named host, and its issues carry the port and pid
   * numbers the repairs then act on. A report produced for a replacement host
   * but shown under its predecessor hands someone another machine's repair
   * inputs.
   */
  readonly runDoctor: (input: {
    readonly expectedHostId: string;
  }) => Promise<HostDoctorReport>;
  readonly availableVersions: (
    input: HostAvailableVersionsInput,
  ) => Promise<HostAvailableSnapshot>;
  readonly installedRecord: () => Promise<HostInstalledRecord | null>;
  readonly registerService: () => Promise<
    MutationOutcome<ServiceRegistrationOk>
  >;
  readonly deregisterService: () => Promise<void>;
  // Forces (or, on cache hit, reuses) a network registry probe -
  // "Check now"/"Retry" on Settings → Host's Updates row. Distinct from
  // `getHostControllerStatus`: this hits the network and reports
  // probe-specific reachability/error state; it does not gate any
  // surface's visibility (that's `HostControllerStatus.updateReady` /
  // `.activation` now - "quiet until ready", Tech Plan D5).
  readonly registryCheck: (input: {
    readonly force: boolean;
  }) => Promise<HostRegistryUpdateState>;
  /**
   * Kill the process holding the host's port and restart it, QUEUEING behind
   * whatever the lane is running. The down-host recovery console's route: it
   * repairs a host that is already not answering, where waiting is the point.
   *
   * Fenced on identity even though it queues. The consent this carries out
   * was given for a SPECIFIC host's port and pid, and those numbers describe
   * the machine as the report saw it - running them against a replacement
   * kills whatever now holds that port. The lane exemption is about WHEN the
   * repair may run, not about WHICH host it may run against.
   */
  readonly freePortAndRestart: (
    input: FreePortAndRestartInput & { readonly expectedHostId: string },
  ) => Promise<FreePortAndRestartResult>;
  /**
   * The refusing twin, for the Doctor sheet a person is WATCHING.
   *
   * Same reasoning as `restartHostIfIdle` and `runDoctorRepairIfIdle`: the
   * renderer's own gate can only see what it last rendered, so a lifecycle
   * write that arms in main after that snapshot still lets a confirm through,
   * and this repair QUEUES rather than refusing - the kill then lands after
   * the competing write, against a host in a state nobody approved. Main
   * tests the lane and submits with no await between.
   */
  readonly freePortAndRestartIfIdle: (
    input: FreePortAndRestartInput & { readonly expectedHostId: string },
  ) => Promise<DoctorRepairDispatch>;
  readonly cliManifest: () => Promise<CliInstallManifestSnapshot | null>;
  // The four `maintenance*` members below serve ONE consumer: the GUI's
  // local-maintenance fallback, which answers the v1.2.0 `host.*` maintenance
  // RPCs over this bridge for a LOCAL host too old to have them (≤ 1.1.11 —
  // a frozen population; delete these when the supported fleet floor reaches
  // the maintenance-RPC host version). Unlike the query members above, they
  // return PROTOCOL response shapes: the desktop main process projects the
  // same CLI JSON / on-disk records the host's own resolvers project, and it
  // classifies CLI failures into the wire taxonomy there because an Electron
  // invoke rejection loses its error shape crossing the boundary — the
  // renderer could no longer tell "no CLI" from "CLI crashed".
  //
  // EVERY member below carries `expectedHostId`: the host the caller believes
  // is local. These operate on "this machine's host" implicitly, so without it
  // a request aimed at host A silently lands on its replacement B — the local
  // identity can change under a scope that froze A's id, and an id nothing
  // checks is worse than no id at all. Main compares against the live local
  // identity and refuses a mismatch.
  /** `host.update.check`'s answer from this machine's bundled CLI. */
  readonly maintenanceUpdateCheck: (
    input: HostAvailableVersionsInput & { readonly expectedHostId: string },
  ) => Promise<HostUpdateCheckResponseV11>;
  /** `host.doctor`'s answer, minus the caller-owned transport vantage. */
  readonly maintenanceDoctor: (input: {
    readonly expectedHostId: string;
  }) => Promise<MaintenanceDoctorProjection>;
  /** `host.getInstallationInfo`'s answer from the shared on-disk records. */
  readonly maintenanceInstallationInfo: (input: {
    readonly expectedHostId: string;
  }) => Promise<HostGetInstallationInfoResponse>;
  /**
   * `host.update.install`'s dispatch, refused when the mutation lane is
   * already occupied.
   *
   * Distinct from {@link installVersion} because the REFUSAL has to be atomic
   * with the submission. The lane is exclusive but it does not reject a
   * distinct intent — it QUEUES it — so a renderer that reads
   * `getHostControllerStatus` and then submits has a window in which the
   * banner, the tray or the background reconciler can take the lane, and its
   * install lands right after that one finishes (retargeting, possibly
   * downgrading, a host nobody asked to move). Main tests the lane and
   * submits in one synchronous stretch, which is what closes it.
   *
   * `installVersion` keeps its queueing semantics for the surfaces that want
   * them; only the compatibility lane, whose caller has no other way to see
   * the refusal, takes this one.
   */
  readonly maintenanceInstallVersion: (input: {
    readonly version: string;
    readonly force: boolean;
    readonly expectedHostId: string;
  }) => Promise<MaintenanceInstallDispatch>;
  /**
   * Respawn the local host, REFUSED (not queued) when the desktop's exclusive
   * mutation lane already owns an intent.
   *
   * `restartHost` queues behind whatever is running, and stays that way for
   * the tray and menu deliberately — those are RECOVERY surfaces, the ones
   * still reachable when Settings cannot render, so they must never learn to
   * say no (they confirm first, exactly like Settings does). Queueing IS
   * wrong for a Settings restart the person is watching: by the time an
   * install or service cycle finishes, the kill they authorised is aimed at a
   * host in a different state, and the update they were waiting for has
   * already restarted it once. Force overrides the HOST's veto (busy work, a
   * live claim); it was never meant to override the desktop's own
   * serialization.
   *
   * A lane refusal arrives as `declined` with a message, the same arm a host's
   * own refusal uses — informational, self-clearing, retryable.
   */
  readonly restartHostIfIdle: (input: {
    readonly expectedHostId: string;
  }) => Promise<HostRestartRequestResult>;
  /**
   * The lifecycle card's "Restart host" while the running supervisor predates
   * lifecycle enforcement: `host restart --if-idle --defer-if-parked`, a
   * SERVICE cycle, so the supervisor itself is replaced. The cooperative
   * `host.restart` cannot do that: it exits the host for an in-process child
   * respawn by whatever supervisor is running, and an old one respawns only
   * its child.
   *
   * Fenced on `expectedHostId` and refused when the mutation lane is occupied,
   * exactly like {@link restartHostIfIdle} - someone is watching this one too.
   * Unlike it, the HOST's veto stands: a busy host resolves `host-busy` and
   * keeps running, and Force is the caller's separate, disclosed choice.
   */
  readonly restartHostServiceIfHostIdle: (input: {
    readonly expectedHostId: string;
  }) => Promise<HostServiceRestartResult>;
  /**
   * The down-host recovery console's four lifecycle repairs, identity-fenced
   * and QUEUEING. See {@link QueuedDoctorRepair} for why those two properties
   * belong together rather than being traded off.
   */
  readonly runDoctorRepairQueued: (input: {
    readonly repair: QueuedDoctorRepair;
    readonly expectedHostId: string;
  }) => Promise<QueuedDoctorRepairResult>;
  /**
   * The WATCHED Doctor sheet's two lifecycle repairs, refused when the
   * exclusive lane is occupied or this machine's host is no longer the
   * expected one.
   *
   * `convergeReady` converges to LATEST and `registerService` adds a service
   * cycle; both QUEUE behind a running intent rather than being refused, so a
   * repair clicked during a pinned install would otherwise land after it and
   * override the version the person actually chose. That sheet's start/restart
   * take `restartHostIfIdle` above, not this method; the down-host console
   * keeps the queueing path for all four via `runDoctorRepairQueued`.
   */
  readonly runDoctorRepairIfIdle: (input: {
    readonly repair: DoctorRepairIntent;
    readonly expectedHostId: string;
  }) => Promise<DoctorRepairDispatch>;
  readonly getHostName: () => Promise<HostNameSettings>;
  readonly setHostName: (input: {
    readonly customName: string | null;
  }) => Promise<HostNameSettings>;
}

/**
 * Tray-side host command channel. Shells that surface a native tray
 * forward `HostTrayCommand` payloads through `onCommand`; the renderer
 * routes each one through `IHostManagement` or via navigation.
 */
export interface IHostTray {
  onCommand(handler: (command: HostTrayCommand) => void): Disposable;
}
