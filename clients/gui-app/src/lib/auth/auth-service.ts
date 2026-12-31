import { listActivity } from "@/lib/list-reads";
import type { DirectoryRead } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { ListRead } from "@traycer/protocol/common/list-read";
import {
  BASE_COUNT,
  BASE_TOTAL_BYTES,
} from "@traycer/protocol/common/list-check";
import { ListCheckReader } from "@traycer/protocol/common/list-check-reader";
import type {
  SandboxSetupApproval,
  SandboxSetupServerResult,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { applyHostKeyPinsGuarded } from "@traycer-clients/shared/host-client/host-key-pin";
import { retireStagedCreatesBeforeSignOut } from "@/stores/composer/staged-sandbox-store";
import {
  recordSignInRequestViaHttp,
  type SignInRequestRecordAnswer,
} from "@traycer-clients/shared/host-client/provider-sign-in-request";
import type { ProviderLoginSignInRequest } from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentWriteTarget } from "@traycer-clients/shared/environment/expected-host";
import {
  setProfileRecordEnabledViaHttp,
  setProfileRecordColorViaHttp,
  type ProfileRecordColorClient,
  type ProfileRecordColorChange,
  type ProfileRecordEnablementClient,
  type ProfileRecordEnabledChange,
  type ProfileRecordEnablementResult,
} from "@traycer-clients/shared/host-client/provider-profile-enablement";
import {
  readProfileRecordsViaHttp,
  signOutProfileRecordViaHttp,
  removeProfileRecordViaHttp,
  nameProfileRecordViaHttp,
  profileRecordActionFailure,
  type ProfileRecordClient,
  type ProfileRecordListResult,
  type ProfileRecordActionResult,
  type ProfileRecordNameResult,
  type ProfileRecordNameChange,
} from "@traycer-clients/shared/host-client/profile-record-actions";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import {
  changeProviderKeyRecordViaHttp,
  type ProviderApiKeyChange,
  type ProviderKeyProviderId,
  type ProviderKeyRecordChangeResult,
} from "@traycer-clients/shared/host-client/provider-api-key-change";
import {
  AUTH_ERROR_DISK_FULL,
  isDiskFullSignInError,
} from "@traycer-clients/shared/auth/sign-in-storage";
import type { TeamComputersResult } from "@traycer-clients/shared/host-client/team-computers";
import type { AutoPolicySaveResult } from "@traycer-clients/shared/host-client/auto-policy-save";
import type {
  TaskEnvironmentAttachmentRequest,
  TaskEnvironmentAttachmentResult,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  TaskMoveCall,
  TaskMoveResult,
} from "@traycer-clients/shared/host-client/task-move";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { TeamComputerInstallTokenResult } from "@traycer-clients/shared/host-client/team-computer-install";
import type { TeamComputerReleaseResult } from "@traycer-clients/shared/host-client/team-computer-release";
import type { SandboxCatalogueReadinessRequest } from "@traycer/protocol/host/sandbox-control";
import type {
  CredentialsMigrationOutcome,
  IRunnerHost,
  DeviceFlowResult,
  DeviceFlowSession,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  AccountCredentialDeletion,
  AuthRefreshRejection,
  TokenRotateResult,
} from "@traycer-clients/shared/platform/runner-host";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { shouldWipeLegacyCredentials } from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  ListUserSessionsResponse,
  MintHostCredentialRequest,
} from "@traycer/protocol/auth/devices-sessions";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  MintHostCredentialFetchResult,
  RetainedStepUpVerifyFetchResult,
  RevokeAllSessionsFetchResult,
  WhatsNewClaimFetchResult,
  WhatsNewRelease,
  RevokeUserSessionFetchResult,
  StepUpChallengeFetchResult,
} from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import {
  claimLinkLoginCodeViaHttp,
  linkLoginTokenViaHttp,
  type LinkLoginStatusFetchResult,
  type MintLinkLoginCodeFetchResult,
  type RespondLinkLoginFetchResult,
} from "@traycer-clients/shared/auth/link-login";
import type {
  UpdateHostVersionPolicyFetchResult,
  UpdateHostVersionPolicyInput,
} from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import type { DeregisterHostFetchResult } from "@traycer-clients/shared/host-client/host-deregister-fetcher";
import type {
  SandboxAutomationFetchResult,
  SandboxAutomationOpenFetchResult,
  SandboxCatalogueFetchResult,
  SandboxCostsFetchResult,
  SandboxCostFetchResult,
  SandboxFetchResult,
  SandboxCreateFetchResult,
  SandboxDestroyGuard,
  SandboxListFetchResult,
  SandboxListSend,
  SandboxCancelWakeFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxVerbFetchResult,
  SandboxVersionPolicyFetchResult,
  TraycerModelsFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  VoiceAnswerFetchResult,
  VoiceAnswerRequest,
  VoiceAvailabilityFetchResult,
  VoiceSessionEndFetchResult,
  VoiceSessionMintFetchResult,
  VoiceSessionMintRequest,
} from "@traycer-clients/shared/host-client/voice-sessions";
import type {
  EnvironmentApiKeyReplaceRequest,
  EnvironmentApiKeyReplaceResult,
  SandboxGrantsFetchResult,
  TeamEnvironmentFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import {
  fetchEnvironmentInvitations,
  acceptEnvironmentInvitation,
} from "@traycer-clients/shared/auth/environment-invitations";
import {
  fetchEnvironmentPerson,
  type EnvironmentPersonResult,
} from "@traycer-clients/shared/auth/environment-people";
import {
  fetchClaimedComputers,
  type ClaimedComputersResult,
} from "@traycer-clients/shared/auth/claimed-computers";
import {
  claimCreditOfferViaHttp,
  listCreditOffersViaHttp,
  type ClaimCreditOfferFetchResult,
  type ListCreditOffersFetchResult,
} from "@traycer-clients/shared/auth/credit-offers";
import type {
  EnvironmentInvitationsListResponse,
  EnvironmentInvitationsAcceptResponse,
} from "@traycer/protocol/host/environment/contracts";
import {
  SANDBOX_ANSWER_ONCE_RECORDED_KEY,
  type SandboxAutomationOpenTarget,
  type SandboxCreateRequest,
  type SandboxLifecycleVerb,
  type SandboxPatchRequest,
  type SandboxVerbGesture,
  type SandboxLifecycleVerbRequest,
} from "@traycer/protocol/host/sandbox-control";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import {
  DefaultRequestContextProvider,
  type AuthEra,
  type RequestContextProvider,
} from "@traycer-clients/shared/auth/request-context-provider";
import type { OpenFrameBearerSource } from "@traycer-clients/shared/auth/bearer-source";
import { retireRemoteSessionsOnVerdictLoss } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  createProactiveRefreshScheduler,
  DEFAULT_REFRESH_LEAD_MS,
  DEFAULT_REFRESH_MIN_DELAY_MS,
  type ProactiveRefreshScheduler,
} from "@traycer-clients/shared/auth/token-refresh-scheduler";
import {
  readAccessTokenExpiryMs,
  readAccessTokenFamilyId,
  readHostTokenOrderClaims,
  sameSignInSession,
} from "@traycer-clients/shared/auth/jwt-exp";
import { usernameFromAuthenticatedUser } from "@traycer/protocol/auth/request-context";
import type { SubscriptionStatus } from "@traycer/protocol/auth/user";
import {
  admitsLocalPlaneOnShell,
  useAuthStore,
  type AuthContextMetadata,
  type AuthProfile,
  type AuthStatus,
  type EpicShareableTeam,
  type CloudVerdictLoss,
  type TerminalCloudVerdictLoss,
  type SignedOutCause,
} from "@/stores/auth/auth-store";
import type {
  DesktopAccountRetirement,
  DesktopAuthAttempt,
  DesktopAuthProjection,
  DesktopProvisionalAvatar,
  DesktopAuthPresentation,
  DesktopCredentialEnd,
} from "@/lib/windows/types";
import { type AccountPreferenceTarget } from "@/lib/persist/preference-storage";
import { releaseRetiredAccountLocally } from "@/providers/account-preference-edge";
import {
  readVerifiedProfile,
  useVerifiedProfileCacheStore,
} from "@/stores/auth/verified-profile-cache-store";
import { normalizeAvatarUrl } from "@/lib/avatar-url";
import {
  browserChatPartCacheStorage,
  clearChatPartCache,
  clearStagingChatPartCaches,
} from "@/lib/chats/cloud-chat-part-cache";
import {
  Analytics,
  AnalyticsEvent,
  type AnalyticsBlocker,
} from "@/lib/analytics";
import { projectShareableTeams } from "@/hooks/epic/use-epic-shareable-teams";
import { onWakeReconnect } from "@/lib/host/wake-reconnect";
import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableIpcError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  recordAuthServerTime,
  recordRotatedBearer,
} from "@/lib/clock/app-server-clock";
import { AuthTokenStore } from "./auth-token-store";
import { pressSignIn } from "./press-sign-in";
import {
  clearProvisionalSessionSnapshot,
  readProvisionalSessionSnapshot,
  writeProvisionalSessionSnapshot,
} from "./provisional-session-snapshot";

// Legacy encrypted-localStorage token slots (the old desktop store). Two
// separate string slots — NOT one JSON blob — matching the retired
// `desktop-runner-host` keys. The write path is gone; a migration reads these one
// last time via the generic `secureStorage` seam to migrate the pair onto the
// shared file, then wipes them.
const LEGACY_ACCESS_TOKEN_KEY = "traycer.token";
const LEGACY_REFRESH_TOKEN_KEY = "traycer.refresh-token";

/**
 * The kinds a surface actually renders: the CODE VERDICTS, and nothing else.
 * A completed sign-in speaks for itself, and the two non-verdict outcomes
 * (`superseded`, `failed`) are either silent or already presented globally.
 */
export type LinkLoginFailureKind = Exclude<
  LinkLoginSignInResult["kind"],
  "signed-in" | "superseded" | "failed"
>;

/**
 * Terminal outcome of {@link AuthService.signInWithLinkCode}. `invalid-code`
 * covers expired, claimed-elsewhere, and never-existed codes
 * indistinguishably (the server does not say which); `denied` is the desktop
 * explicitly rejecting the claim; `timed-out` means the approval window
 * elapsed with no decision.
 *
 * Two members are NOT code verdicts and carry no copy of their own:
 * `superseded` (the attempt stopped being ours - nothing was projected, say
 * nothing) and `failed` (the code was approved and the finalization itself
 * failed - `AuthService` has already projected the global sign-in error, so a
 * caller adding the code-verdict copy would both duplicate the message and
 * misdescribe it). `LinkLoginFailureKind` is the set a surface may render.
 */
export type LinkLoginSignInResult =
  | { readonly kind: "signed-in" }
  /**
   * The attempt stopped being ours - a newer sign-in superseded it, or the
   * service was disposed. NOT a failure, and deliberately not presentable:
   * whoever superseded this attempt owns the surface now, and reporting a
   * result from a discarded attempt would put its complaint under the
   * successor's progress. Callers must render nothing for this kind.
   */
  | { readonly kind: "superseded" }
  /**
   * The claim was approved, and applying the resulting credentials failed on
   * THIS attempt - an empty token, a rejected persist, or validation that was
   * rejected or unreachable. A real failure, already surfaced globally.
   */
  | { readonly kind: "failed" }
  | { readonly kind: "invalid-code" }
  | { readonly kind: "denied" }
  | { readonly kind: "timed-out" }
  | { readonly kind: "rate-limited" }
  | { readonly kind: "network-error" };

/**
 * How long the phone keeps polling for the desktop's decision before giving
 * up locally. Matches the server's claim window; the record is gone by then.
 */
const LINK_LOGIN_APPROVAL_TIMEOUT_MS = 120_000;

/** So a write sent later can tell an ended sign-in from a refreshed token. */
export interface ChosenSignIn {
  readonly identityGeneration: number;
  readonly accountGeneration: number;
  /** The live token's session family; null for a token that names none. */
  readonly sessionFamily: string | null;
  readonly userId: string | null;
}

/**
 * Thrown when a read is asked for on behalf of a credential era that is no
 * longer the live one — the request would go out under a bearer from a
 * different era than the answer is meant for.
 *
 * A distinct type rather than a bare `Error` so a caller can tell it apart
 * from a transport failure if it ever needs to; today every caller treats it
 * the same way, which is the correct one: no answer, retain what you have,
 * and let the refresh the new era triggers for itself provide the real one.
 */
export class SupersededAuthEraError extends Error {
  constructor() {
    super("Refusing a read issued for a superseded credential era");
    this.name = "SupersededAuthEraError";
  }
}

/**
 * Thrown by {@link AuthService.fetchAuthenticatedUser} when the check it ran
 * was overtaken: its answer is about a credential that is no longer the live
 * one (an account switch, an adoption) or it stood down for an interactive
 * sign-in. Retryable: asking again revalidates the live credential.
 */
export class SupersededUserCheckError extends Error {
  constructor() {
    super("The user check was overtaken by a newer credential");
    this.name = "SupersededUserCheckError";
  }
}

// Stored-session recovery backoff bounds (see `sessionRecoveryTimer`).
const SESSION_RECOVERY_INITIAL_DELAY_MS = 1_000;
const SESSION_RECOVERY_MAX_DELAY_MS = 30_000;
/**
 * The steady-state ceiling once the local plane has been admitted.
 *
 * The 30s ceiling above was chosen when a failure to validate meant the user
 * was LOCKED OUT: re-probing hard was the only way to let them back into the
 * app, so the cost was worth it. Each probe is up to
 * `AUTH_FETCH_MAX_ATTEMPTS` (3) `/api/v3/user` requests, so that ceiling is
 * ~5.7 requests/minute sustained forever against a server we already know is
 * unreachable.
 *
 * Once `unverified` is projected that justification is gone - the user is
 * already in the app, working against local disk - and the loop's job narrows
 * to noticing when the network comes back. Five minutes does that at roughly a
 * tenth of the traffic. The early ramp is deliberately unchanged: a short blip
 * still recovers in seconds, which is what the fast ramp is for.
 */
const SESSION_RECOVERY_ADMITTED_MAX_DELAY_MS = 300_000;

/** Backoff for rereading main's session while this window does not know it. */
const MAIN_AUTHORITY_RETRY_INITIAL_MS = 500;
const MAIN_AUTHORITY_RETRY_MAX_MS = 30_000;

interface UnverifiedSessionInput {
  readonly token: string;
  readonly user: StoredCredentials["user"];
  readonly desktopAvatar?: DesktopProvisionalAvatar | null;
  readonly terminalRevocation?: true;
}

export interface AuthServiceOptions {
  readonly runnerHost: IRunnerHost;
}

export type AuthListener = (status: AuthStatus) => void;
export type AuthErrorListener = (error: string | null) => void;

/**
 * Boundary-only persisted-session snapshot.
 *
 * Host/runtime consumers must NOT read this - they thread the
 * `RequestContext` produced by `getRequestContextProvider()` instead. The
 * snapshot is exposed exclusively for cross-window/persistence projection
 * (e.g. the desktop windows bridge) where the bearer is required so a
 * second window can resume the same authenticated session.
 *
 * Per the auth boundary contract, raw bearer material is allowed only in
 * persistence/validation/refresh code paths; this snapshot is one of those
 * narrow exits.
 */
export interface AuthSessionSnapshot {
  readonly status: AuthStatus;
  readonly token: string | null;
  readonly profile: AuthProfile | null;
  readonly contextMetadata: AuthContextMetadata | null;
  /**
   * For `signed-out`, why (see {@link SignedOutCause}), so a sibling window
   * ends the same way the projecting one did; `null` for every other status,
   * and for a signed-out no window has caused.
   */
  readonly signedOutCause: SignedOutCause | null;
  readonly credentialEnd?: DesktopCredentialEnd;
  readonly desktopAvatar?: DesktopProvisionalAvatar | null;
}

/**
 * The identity and credential authority that started an account-scoped
 * operation. `identityGeneration` alone cannot distinguish a projected or
 * reconciled account replacement, so callers also retain the live credential
 * object and bearer they are allowed to use.
 */
interface LiveSessionAuthority {
  readonly credentials: OpenFrameBearerSource;
  readonly userId: string;
  readonly bearer: string;
  readonly generation: number;
}

/**
 * Which account a session belongs to: its identity generation, its user and
 * its live credential object. No bearer: that is read from the live session
 * when a request is sent.
 */
type SessionPrincipal = Pick<
  LiveSessionAuthority,
  "credentials" | "userId" | "generation"
>;

/**
 * The account one voice call was started under. Every mint and end of that
 * call, renewals included, goes out under it or not at all. Opaque: only the
 * AuthService that captured it can read what it stands for, and neither a
 * structured clone nor JSON keeps anything of it.
 */
class VoiceCallAuthority {
  readonly #issuer: AuthService;
  readonly #principal: SessionPrincipal;

  constructor(issuer: AuthService, principal: SessionPrincipal) {
    this.#issuer = issuer;
    this.#principal = principal;
  }

  /** What `handle` stands for, to the service that captured it; `null` to any other. */
  static capturedBy(
    handle: VoiceCallAuthority,
    service: AuthService,
  ): SessionPrincipal | null {
    return handle.#issuer === service ? handle.#principal : null;
  }
}
export type { VoiceCallAuthority };

/**
 * Where a call's sign-in stands now, for a send of its words:
 * - `live`: the session the call was started under (the same identity
 *   generation, user and credentials) is signed in with a bearer.
 * - `suspended`: that session is still the one held, but holds no verified
 *   bearer (unverified, while it recovers): no send is admitted under it yet.
 * - `retired`: it is gone for good. A new identity generation (a sign-out
 *   started, even one whose delete then fails; a sign-in started), another
 *   user, replaced credentials, or this service disposed.
 */
export type VoiceCallStanding = "live" | "suspended" | "retired";

/**
 * A call's request that was not sent: its account is no longer the one
 * signed in (signed out, switched, replaced credentials, or this service
 * disposed). Never retried under whoever is signed in now.
 */
export interface VoiceCallPrincipalChanged {
  readonly kind: "principal-changed";
}

export type AuthSessionSnapshotListener = (
  snapshot: AuthSessionSnapshot,
) => void;

/** Sign-in fixture accepted by `applyExternalSession`. */
export interface ExternalSignedInSession {
  readonly status: "signed-in";
  readonly token: string;
  readonly profile: AuthProfile;
  readonly user: AuthenticatedUser;
}

export type ExternalSession =
  | ExternalSignedInSession
  | { readonly status: "signing-in" };

/**
 * Stable error identifier emitted when the device-authorization request itself
 * fails (network/5xx, or the shell has no device-flow backend) so no poll loop
 * ever starts. This must fail the flow immediately - there is no browser tab to
 * wait on - so the UI shows a retry CTA.
 */
export const AUTH_ERROR_LAUNCH_FAILED = "auth-launch-failed";

/**
 * Stable error identifier emitted when AuthnV3 rejects a stored bearer token
 * during `start()`-time rehydration. Surfaced on the signed-out auth surface
 * so the user understands their previous session expired and a fresh sign-in
 * is needed. Distinct from `AUTH_ERROR_SIGN_IN_FAILED` so the UI copy matches
 * the flow the user was actually in.
 */
export const AUTH_ERROR_SESSION_EXPIRED = "session-expired";

/**
 * The credential-scoped rejection that was the user's OWN doing: a "sign out
 * everywhere" (authn's per-user epoch gate, a 401 stamped
 * `revocation_scope: user_epoch`). Held and recovered exactly like
 * {@link AUTH_ERROR_SESSION_EXPIRED} - it is still a verdict about tokens -
 * and distinct only so the copy can say the true thing: "expired" for an
 * action the user took is the kind of message that reads as our bug.
 */
export const AUTH_ERROR_SIGNED_OUT_EVERYWHERE = "signed-out-everywhere";

/**
 * Stable error identifier emitted when AuthnV3 rejects (or the network fails
 * for) a token delivered through the OAuth callback during an active sign-in
 * attempt. Distinct from `AUTH_ERROR_SESSION_EXPIRED` so the signed-out auth
 * surface can render "Sign-in failed - please try again" copy instead of the
 * "Session expired" copy that belongs to the stored-token-rehydration path.
 */
export const AUTH_ERROR_SIGN_IN_FAILED = "sign-in-failed";

/**
 * Stable error identifier for an ACCOUNT-scoped rejection - authn answered
 * 403/404 for this user, so the server's verdict is about the account rather
 * than the token.
 *
 * Distinct from {@link AUTH_ERROR_SESSION_EXPIRED} because that copy ("sign in
 * again") describes a RECOVERABLE state, and this one is not: signing in again
 * with the same account cannot succeed. Telling someone whose account is gone
 * to sign in again sends them round a loop that has no exit, and the loop looks
 * like our bug rather than their account state.
 */
export const AUTH_ERROR_ACCOUNT_UNAVAILABLE = "account-unavailable";

function classifyAuthFailureForLog(error: string): string {
  if (
    error === AUTH_ERROR_LAUNCH_FAILED ||
    error === AUTH_ERROR_SESSION_EXPIRED ||
    error === AUTH_ERROR_SIGNED_OUT_EVERYWHERE ||
    error === AUTH_ERROR_SIGN_IN_FAILED ||
    error === AUTH_ERROR_DEVICE_DENIED ||
    error === AUTH_ERROR_DEVICE_EXPIRED ||
    error === AUTH_ERROR_STORE_UNAVAILABLE
  ) {
    return error;
  }
  return "external-callback-error";
}

/**
 * Stable error identifier emitted when the user denies a device-flow request in
 * the browser. Distinct from `AUTH_ERROR_SIGN_IN_FAILED` so the device-code
 * surface can render "Request denied" copy.
 */
export const AUTH_ERROR_DEVICE_DENIED = "device-denied";

/**
 * Stable error identifier emitted when a device-flow attempt's `device_code`
 * TTL elapses before approval (the controller's terminal `expired`, or the
 * epoch+kind-scoped attempt timeout). Distinct so the device surface can render
 * "The code expired - start again" copy.
 */
export const AUTH_ERROR_DEVICE_EXPIRED = "device-expired";

/**
 * Stable error identifier emitted when the credentials-file token store cannot
 * be read or rotated (EACCES/EIO, malformed sidecar, etc.). Surfaced as a
 * UI-only signed-out with a store-unavailable state — never tears down the
 * host runtime, and never writes/deletes the file.
 */
export const AUTH_ERROR_STORE_UNAVAILABLE = "store-unavailable";
export { AUTH_ERROR_DISK_FULL };

/**
 * Record of the single in-flight sign-in attempt. Device flow is now the only
 * interactive login, so there is one completion channel and one stale guard:
 * the monotonically-increasing `epoch`. A finalizer (the device poll result, or
 * the expiry timeout) only acts while `activeAttempt?.epoch` still matches the
 * epoch it captured, so a superseded attempt's late result is dropped. The
 * `abortController` is aborted on supersede/sign-out/dispose; `deviceSession` is
 * the main-process poll handle, cancelled on supersede so no ~10-minute poll
 * leaks and nudged (`pollNow`) on the browser-return signal.
 */
interface Attempt {
  readonly epoch: number;
  readonly abortController: AbortController;
  deviceSession: DeviceFlowSession | null;
  // Subscription to the device session's terminal result. Retained so it can be
  // disposed when the attempt is superseded, torn down, or finished - otherwise
  // the `onResult` closure (and the IPC listener behind it) leaks.
  resultDisposable: Disposable | null;
}

/**
 * Projected device-flow progress for the GUI: the human-handled `userCode` +
 * the verification URIs to show, and the absolute expiry so the surface can
 * render a countdown instead of a silent spinner. `null` whenever no device
 * attempt is in flight.
 */
export interface DeviceFlowProgress {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  readonly expiresAtMs: number;
  /**
   * `waiting-approval` while the `/device/token` poll is outstanding;
   * `finalizing` once the poll returned `authorized` and the token is being
   * validated/persisted - the surface must stop saying "Waiting for approval"
   * the moment the approval has actually landed.
   */
  readonly phase: "waiting-approval" | "finalizing";
}

export type DeviceFlowProgressListener = (
  progress: DeviceFlowProgress | null,
) => void;

/**
 * Projected link-login poll progress for the phone's QR sign-in surface, so
 * the approval wait is a visibly ticking loop rather than an indefinite
 * spinner. `null` whenever no link attempt is polling.
 *
 * `nextPollAtMs` is ABSOLUTE, not a remaining duration: the surface subtracts
 * its own clock and therefore holds no copy of the poll interval. A server
 * directive that stretches the wait (a `slow_down` 429 carrying `Retry-After`)
 * moves this timestamp, so the countdown cannot advertise a cadence the loop
 * is no longer running at.
 */
export interface LinkLoginProgress {
  readonly nextPollAtMs: number;
  /**
   * `waiting` between polls; `checking` while a `/link/token` request is
   * outstanding; `finalizing` once a poll returned `authorized` and the token
   * is being validated/persisted — the surface must stop counting down the
   * moment the approval has actually landed.
   */
  readonly phase: "waiting" | "checking" | "finalizing";
  /**
   * The claim's match code — the two digits the desktop's prompt is showing
   * for THIS claim — so the phone can display them for the human to compare.
   * Constant for the life of the poll; `null` from a server that predates
   * it, in which case the desktop is showing no code either.
   */
  readonly matchCode: string | null;
}

export type LinkLoginProgressListener = (
  progress: LinkLoginProgress | null,
) => void;

type ValidationOutcome = AuthIdentityValidationResult;

/**
 * What a live revalidation of the current context answers. `null` means only
 * that there is no live context, or the service is disposed. `superseded`
 * means a live context exists but this check's answer is stale: a newer
 * identity, credential, revalidation or interactive sign-in overtook it, or
 * it stood down for an attempt in flight. Ask again, and the next check
 * revalidates the live state. The internal stages return `null` for "stale
 * or absent" alike and drop their side effects; only
 * {@link AuthService.revalidateCurrentContext} tells the two apart.
 */
export type LiveRevalidationOutcome =
  | ValidationOutcome
  | { readonly kind: "superseded" };

/**
 * What a live same-user rotation did. These name the fate of the REQUEST that
 * triggered the rotation, which since `unverified` arrived is no longer the
 * same thing as the fate of the session:
 *
 *  - `rotated`        - a fresh pair is live; re-drive the request.
 *  - `signed-out`     - the UI session was cleared; the request cannot proceed.
 *                       The credentials file is kept: only explicit user intent
 *                       destroys it, and every automatic path clears the UI
 *                       session alone.
 *  - `credential-dead`- the refresh token is terminally rejected, so the request
 *                       cannot proceed EITHER, but the session was demoted to
 *                       `unverified` rather than cleared and the local plane is
 *                       still live. Distinct from `signed-out` because the two
 *                       leave the app in opposite states, and distinct from
 *                       `transient` because a dead credential must NOT be
 *                       retried - callers map `transient` to `network-error`,
 *                       which is precisely an instruction to try again.
 *  - `transient`      - nothing terminal; the bearer in hand is still usable.
 */
type SameUserRotateResult =
  | {
      readonly status: "rotated";
      readonly token: string;
      readonly pair: StoredCredentials;
    }
  | { readonly status: "signed-out" }
  | { readonly status: "credential-dead" }
  | { readonly status: "transient" };

interface ProvisionalValidationPending {
  readonly stored: StoredCredentials;
  readonly provisionalUserId: string;
  readonly startGeneration: number;
  readonly credentialGeneration: number;
  readonly postRotate: boolean;
}

/**
 * How a token finalization ended.
 *
 * The distinction that matters is `superseded` vs `failed`, and it is not a
 * shade of the same thing: `superseded` means the attempt stopped being ours
 * (an epoch/generation fence, or disposal) and NOTHING was projected, so a
 * caller must stay silent; `failed` means this attempt was still current and a
 * real failure was projected through `applyFailure`, so the global sign-in
 * error is already showing and a caller must not add a second message.
 * Collapsing them into a boolean is what let a genuine validation or
 * persistence failure be reported to callers as somebody else's attempt.
 */
type TokenApplicationOutcome = "applied" | "superseded" | "failed";

/**
 * The link flow's terminal result for a token finalization.
 *
 * Three outcomes, three answers, and `failed` is the one worth naming: it is a
 * REAL failure of this attempt - an empty token, a rejected persist, or
 * validation that was rejected or unreachable - which `applyTokenInternal` has
 * already projected as the global sign-in error. It comes back as its own kind
 * rather than as a code verdict because "that code is invalid or expired" is
 * the wrong sentence for a network blip after the desktop approved.
 */
function linkResultForTokenApplication(
  outcome: TokenApplicationOutcome,
): LinkLoginSignInResult {
  switch (outcome) {
    case "applied":
      return { kind: "signed-in" };
    case "failed":
      return { kind: "failed" };
    case "superseded":
      return { kind: "superseded" };
  }
}

/** The session a terminal verdict loss is about; see `onCloudAuthorizationRevoked`. */
export interface RevokedCloudAuthorization {
  /** The bearer the cloud rejected - the fence a copy held elsewhere applies. */
  readonly token: string;
  /**
   * `user-epoch` when the refusal was the user's own "sign out everywhere".
   * A host refuses such a bearer at once rather than at its expiry, so a
   * sibling window holding it needs to know (`revokedHeldBearer`).
   */
  readonly revocation: "user-epoch" | null;
}

/** A local credential-removal fact for one in-memory sign-in session. */
export interface LocalCredentialRemovalFact {
  readonly pending: Promise<void> | null;
  readonly outcome: "none" | "retained" | "removed" | "unknown" | "revoked";
}

interface LocalCredentialSession {
  readonly accountId: string;
  familyId: string | null;
  removed: boolean;
  revoked: boolean;
  count: number;
  pending: Promise<void> | null;
  release: (() => void) | null;
  rawVerification: object | null;
  activeVerification: object | null;
}

interface CleanCredentialEvidence {
  valid: boolean;
}

interface LocalRemovalInterval {
  recorded: "none" | "retained" | "unknown";
}

function newLocalCredentialSession(
  accountId: string,
  bearer: string,
): LocalCredentialSession {
  return {
    accountId,
    familyId: readAccessTokenFamilyId(bearer),
    removed: false,
    revoked: false,
    count: 0,
    pending: null,
    release: null,
    rawVerification: null,
    activeVerification: null,
  };
}

class LocalCredentialRemoval implements LocalCredentialRemovalFact {
  constructor(
    private readonly session: LocalCredentialSession,
    private readonly cleanContinuity: CleanCredentialEvidence,
    private readonly issueIdentity: object,
    private readonly interval: LocalRemovalInterval,
  ) {}

  get pending(): Promise<void> | null {
    return this.session.pending;
  }

  get outcome(): LocalCredentialRemovalFact["outcome"] {
    if (this.session.removed) return "removed";
    return this.session.revoked ? "revoked" : this.interval.recorded;
  }

  cleanForInteractiveContinuation(): boolean {
    return (
      this.cleanContinuity.valid &&
      this.outcome === "none" &&
      this.pending === null &&
      this.session.count === 0 &&
      this.session.activeVerification === null &&
      this.session.rawVerification === null
    );
  }

  belongsToAccount(accountId: string): boolean {
    return this.session.accountId === accountId;
  }

  matchesKnownFamily(accountId: string, familyId: string): boolean {
    return (
      this.session.accountId === accountId && this.session.familyId === familyId
    );
  }

  /** A confirmed deletion changes the outcome to removed but keeps the revocation. */
  revokedWithoutFamily(): boolean {
    return this.session.familyId === null && this.session.revoked;
  }

  sameKnownSession(accountId: string, bearer: string): boolean {
    const familyId = readAccessTokenFamilyId(bearer);
    return (
      this.session.accountId === accountId &&
      this.session.familyId !== null &&
      familyId === this.session.familyId
    );
  }

  mayBeSameSession(accountId: string, bearer: string): boolean {
    if (this.session.accountId !== accountId) return false;
    const familyId = readAccessTokenFamilyId(bearer);
    return (
      this.session.familyId === null ||
      familyId === null ||
      familyId === this.session.familyId
    );
  }

  noteKnownFamily(bearer: string): void {
    const familyId = readAccessTokenFamilyId(bearer);
    if (familyId !== null) this.session.familyId = familyId;
  }

  continueAcrossInteractiveSession(
    accountId: string,
    bearer: string,
  ): LocalCredentialRemoval {
    return new LocalCredentialRemoval(
      newLocalCredentialSession(accountId, bearer),
      this.cleanContinuity,
      {},
      { recorded: "none" },
    );
  }

  uncertainSessionInterval(): LocalCredentialRemoval {
    return new LocalCredentialRemoval(
      this.session,
      { valid: true },
      {},
      { recorded: "unknown" },
    );
  }

  canStartNewInterval(): boolean {
    return (
      this.outcome === "unknown" &&
      this.pending === null &&
      this.session.count === 0 &&
      this.session.activeVerification === null
    );
  }

  newIntervalForSession(): LocalCredentialRemoval {
    return new LocalCredentialRemoval(
      this.session,
      { valid: true },
      this.issueIdentity,
      this.outcome === "unknown" ? { recorded: "none" } : this.interval,
    );
  }

  continuesCleanEvidence(other: LocalCredentialRemoval): boolean {
    return (
      this.cleanContinuity.valid &&
      this.cleanContinuity === other.cleanContinuity
    );
  }

  invalidateCleanEvidence(): void {
    this.cleanContinuity.valid = false;
  }

  canRenewCleanEvidence(): boolean {
    return (
      !this.cleanContinuity.valid &&
      this.pending === null &&
      this.session.count === 0 &&
      this.session.activeVerification === null &&
      (this.outcome === "none" || this.outcome === "retained")
    );
  }

  sameIssueIdentity(other: LocalCredentialRemoval): boolean {
    return this.issueIdentity === other.issueIdentity;
  }

  sameRemovalInterval(other: LocalCredentialRemoval): boolean {
    return (
      this.issueIdentity === other.issueIdentity &&
      this.interval === other.interval
    );
  }

  markRevoked(): void {
    this.invalidateCleanEvidence();
    this.session.revoked = true;
    this.session.activeVerification = null;
    this.releasePending();
  }

  begin(): void {
    // A newer operation supersedes the old read, even if IPC cannot cancel it.
    this.session.activeVerification = null;
    if (
      this.session.pending === null &&
      this.outcome !== "removed" &&
      this.outcome !== "revoked"
    ) {
      this.session.pending = new Promise<void>((resolve) => {
        this.session.release = resolve;
      });
    }
    this.session.count += 1;
  }

  record(outcome: "retained" | "removed" | "unknown"): void {
    if (this.session.removed) return;
    if (outcome === "removed" || outcome === "unknown")
      this.invalidateCleanEvidence();
    if (outcome === "removed") this.session.removed = true;
    else if (this.session.revoked) return;
    else if (outcome === "unknown" || this.interval.recorded === "none")
      this.interval.recorded = outcome;
    if (outcome === "removed" || outcome === "unknown")
      this.session.activeVerification = null;
    if (this.session.removed) this.releasePending();
  }

  startVerification(): object | null {
    if (
      this.session.rawVerification !== null ||
      this.outcome === "removed" ||
      this.outcome === "revoked" ||
      this.outcome === "unknown"
    )
      return null;
    const owner = {};
    this.session.rawVerification = owner;
    this.session.activeVerification = owner;
    return owner;
  }

  finishVerification(owner: object, outcome: "retained" | "unknown"): void {
    if (this.session.rawVerification !== owner) return;
    this.session.rawVerification = null;
    if (this.session.activeVerification === owner) {
      this.session.activeVerification = null;
      this.record(outcome);
    }
    this.releaseIfIdle();
  }

  end(): void {
    this.session.count -= 1;
    this.releaseIfIdle();
  }

  private releaseIfIdle(): void {
    if (this.session.count === 0 && this.session.activeVerification === null)
      this.releasePending();
  }

  private releasePending(): void {
    const release = this.session.release;
    this.session.release = null;
    this.session.pending = null;
    release?.();
  }
}

interface CleanCredentialContinuation {
  readonly fact: LocalCredentialRemoval | null;
  readonly generation: number;
}

interface LocalSignOutOperation {
  readonly fact: LocalCredentialRemoval;
  classified: boolean;
}

/** Whether a projected session commits its entitlement now, and its clean continuation. */
interface SessionProjectionMode {
  readonly entitlement: "commit" | "defer";
  readonly cleanContinuation: CleanCredentialContinuation | null;
}

interface PendingSignIn {
  readonly token: string;
  readonly accountId: string;
}

interface SignOutCommit {
  readonly accountId: string | null;
  readonly pendingToken: string | null;
  readonly authnBaseUrl: string | null;
  readonly expectedToken: string | null | undefined;
  readonly generation: number;
  readonly priorStatus: AuthStatus;
  readonly priorBearer: string | null;
  readonly priorAccountId: string | null;
  readonly operation: LocalSignOutOperation | null;
  readonly allowRetentionCheck: boolean;
}

type SignOutDeletion =
  | AccountCredentialDeletion
  | { readonly kind: "unscoped" }
  | { readonly kind: "error"; readonly error: unknown };

/** The session a refused sign-out may have kept, while its identity generation holds. */
interface RetainedSession {
  readonly priorBearer: string;
  readonly priorAccountId: string;
  readonly generation: number;
}

/** The delete removed exactly the prior session, not a pending sign-in's. */
function removedPriorSession(
  deletion: Exclude<SignOutDeletion, { kind: "error" }>,
  { pendingToken, priorAccountId, priorBearer }: SignOutCommit,
): boolean {
  return (
    deletion.kind === "deleted" &&
    pendingToken === null &&
    priorAccountId !== null &&
    deletion.accountId === priorAccountId &&
    priorBearer !== null &&
    sameSignInSession(priorBearer, deletion.token)
  );
}

function retentionUnclassified(
  outcome: LocalCredentialRemovalFact["outcome"],
): boolean {
  return (
    outcome !== "removed" && outcome !== "revoked" && outcome !== "unknown"
  );
}

/**
 * GUI-owned auth service. Drives the sign-in flow through the shell-owned
 * runner host and projects the current authenticated session into:
 *
 *   - the Zustand auth store (status / profile / context metadata only -
 *     never the raw bearer string), and
 *   - a `RequestContextProvider` boundary that host/runtime/shared-core
 *     consumers subscribe to. The provider is the SOLE runtime auth surface
 *     past the boundary; the legacy `getToken()` / `onTokenChange(...)`
 *     pair has been retired in favour of `RequestContext` snapshots.
 *
 * Interactive tokens are validated against AuthnV3 before being projected
 * as `signed-in`; startup may project a stored session provisionally from
 * its cached identity before validation. The validation/refresh helper
 * returns the FULL `AuthenticatedUser` so the minted `RequestContext`
 * carries the same identity shape that host-minted contexts already carry.
 *
 * Interactive sign-in is the OAuth 2.0 Device Authorization Grant (RFC 8628):
 * `signIn()` opens the browser to the device-approval page and the shell's
 * main-process controller polls `/device/token`; the terminal `authorized`
 * result is finalized through `applyTokenInternal`.
 *
 * Two distinct failure paths drive distinct `lastError` codes so the UI
 * copy can match the flow the user was actually in:
 *
 *   1. `start()`-time stored-token rehydration failure →
 *      `AUTH_ERROR_SESSION_EXPIRED` ("Session expired - sign in again"),
 *      or `AUTH_ERROR_SIGNED_OUT_EVERYWHERE` for a user-epoch revoke.
 *      Startup preserves the credentials file and attempts to hold the
 *      local plane through an `unverified` session.
 *   2. The device-flow poll path - a minted token that AuthnV3 then `rejected`
 *      (or a `network-error`) surfaces `AUTH_ERROR_SIGN_IN_FAILED` ("Sign-in
 *      failed - please try again") without clearing persisted credentials.
 */
export class AuthService
  implements
    ProfileRecordClient,
    ProfileRecordEnablementClient,
    ProfileRecordColorClient
{
  private readonly runnerHost: IRunnerHost;
  private readonly tokenStore: AuthTokenStore;
  private readonly contextProvider: DefaultRequestContextProvider;
  private readonly sandboxLists: ListCheckReader;
  private readonly listeners = new Set<AuthListener>();
  private readonly errorListeners = new Set<AuthErrorListener>();
  private readonly cloudAuthorizationRevokedListeners = new Set<
    (revoked: RevokedCloudAuthorization) => void
  >();
  /**
   * Set only while {@link ingestCloudAuthorizationRevoked} is demoting.
   *
   * The listeners exist to tell copies of this session held OUTSIDE the
   * renderer. When the demotion was CAUSED by one of those copies telling us,
   * re-announcing it sends the fact back where it came from - main revokes
   * again and fans the edge out again. Re-entry terminates on its own (the
   * second pass holds no verified session), but a loop that stops because a
   * later guard happens to catch it is not the same as one that never runs.
   */
  private suppressCloudAuthorizationRevokedFanOut = false;
  private readonly sessionSnapshotListeners =
    new Set<AuthSessionSnapshotListener>();
  private localPreferenceAccount: AccountPreferenceTarget | null = null;
  /** Status to restore when a relayed attempt fails over a live session. */
  private relayedAttempt: DesktopAuthAttempt | null = null;
  /**
   * The sign-in save still in flight, plus the pair it displaced. Sign-out
   * of that save must not delete a different account the file moved to.
   */
  private pendingSignIn: PendingSignIn | null = null;
  /** Account presentation to resume when a sign-in attempt ends. */
  private committedPresentation: {
    readonly status: "signed-in" | "unverified";
    readonly profile: AuthProfile;
    readonly desktopAvatar?: null;
    readonly contextMetadata: AuthContextMetadata;
    readonly shareableTeams: ReadonlyArray<EpicShareableTeam>;
  } | null = null;
  /**
   * Each registration of the voice-call standing signal, with its own
   * auth-store unsubscribe. One entry per registration, so a listener
   * registered twice is removed once per handle.
   */
  private readonly voiceCallStandingRegistrations = new Set<{
    readonly listener: () => void;
    readonly unsubscribe: () => void;
  }>();
  private readonly authStoreUnsubscribe: () => void;
  private lastEmittedStatus: AuthStatus;
  /**
   * Persistence-only retained bearer. Mirrors the credential lease on the
   * current `RequestContext` and is kept here so cross-window projection
   * (windows-bridge) and the persisted token store can read the bearer without
   * reaching through a context - a reach that is now lint-fenced outside the
   * two host-local transport files
   * (`eslint/traycer-cloud-bearer-fence-rules.mjs`), so this field is the
   * sanctioned alternative rather than merely the convenient one. Host /
   * runtime consumers must NEVER read it - they thread the context.
   *
   * Inside this class it has TWO classes of reader and they are not
   * interchangeable: the auth machinery's own recovery reads it directly, and
   * every cloud product call goes through {@link cloudBearer}, which withholds
   * it unless a `/api/v3/user` verdict is held. Read that method before adding
   * a third caller.
   */
  private currentBearer: string | null = null;
  /**
   * The account a promotion into `signed-in` is being projected for, set only
   * inside `applySessionProjection`'s synchronous window; `null` otherwise.
   * Read through {@link isProjectingVerdictFor}.
   */
  private verdictProjectionIdentity: string | null = null;
  /**
   * The `GET /api/v3/hosts` request currently in flight, together with the
   * bearer it was ISSUED UNDER. Both halves are load-bearing — see
   * `fetchRegisteredHosts`.
   */
  private registeredHostsInFlight: {
    readonly bearer: string;
    readonly era: AuthEra;
    readonly request: Promise<RegisteredHostList | null>;
    readonly started: number | undefined;
  } | null = null;
  private currentProfile: AuthProfile | null = null;
  // The last confirmed owner survives a temporary withdrawal of the live
  // profile. Undefined means this service has yet to confirm an owner or
  // complete a retirement.
  private localCacheOwnerId: string | null | undefined = undefined;
  /**
   * The session main last projected as verified. While it names another
   * account than the credentials file, whose account authn has not confirmed
   * to this window, this window shows main's account, never the file's.
   * Every window then shows one account, and all of them move when main
   * verifies the file's account.
   */
  private mainVerifiedSession: {
    readonly token: string;
    readonly user: StoredCredentials["user"];
  } | null = null;
  /**
   * What this window knows of main's session. `absent` off the desktop;
   * `unknown` until main has answered, a failed read included; `known` once
   * any answer or projection arrived.
   */
  private mainAuthority: "absent" | "unknown" | "known" = "absent";
  /** Counts main's observed sessions, so a late startup answer loses to a newer one. */
  private mainObservations = 0;
  private mainAuthorityTimer: number | null = null;
  /**
   * The latest unverified session this window was asked to show while main's
   * authority was unknown, shown once main answers if nothing moved since.
   */
  private heldUnverified: {
    readonly session: UnverifiedSessionInput;
    readonly generation: number;
  } | null = null;
  /**
   * The signed-in account's subscription tier, as of the last session commit
   * or revalidation — the SAME value projected into the auth store beside every
   * write below, kept here so a caller can read it without React.
   *
   * Kept here for synchronous consumers outside React. Remote-host
   * connectivity does not read it; authn owns that decision at grant minting.
   * `null` means "not signed in, or not yet known".
   */
  private currentSubscription: SubscriptionStatus | null = null;
  private lastError: string | null = null;
  private callbackDisposable: Disposable | null = null;
  // Owned-watcher subscription (tokenStore.subscribe); disposed on dispose().
  private tokenStoreChangeDisposable: Disposable | null = null;
  private signInStorageRevision = 0;
  private signInStorageChangeDisposable: Disposable | null = null;
  private pendingTimeoutHandle: number | null = null;
  private currentRevalidation: Promise<LiveRevalidationOutcome | null> | null =
    null;
  private currentRevalidationBearer: OpenFrameBearerSource | null = null;
  private currentRevalidationGeneration: number | null = null;
  private currentProvisionalPostRotateRevalidation: Promise<LiveRevalidationOutcome | null> | null =
    null;
  private pendingInvalidationRevalidation: {
    readonly expected: OpenFrameBearerSource;
    readonly generation: number;
    readonly promise: Promise<LiveRevalidationOutcome | null>;
  } | null = null;
  // Single-flight guard for the proactive force-refresh path so the refresh
  // scheduler can't stack overlapping `/api/v3/auth/refresh` rotations.
  private currentForceRefresh: Promise<void> | null = null;
  private currentForceRefreshAuthority: LiveSessionAuthority | null = null;
  private currentForceRefreshSignals: Array<AbortSignal | null> = [];
  private currentForceRefreshRunId: number = 0;
  private currentForceRefreshActiveRunId: number | null = null;
  private currentForceRefreshDispatched: boolean = false;
  // The bearer `fetchUserSessions()` already spent a repair refresh on without
  // reaching an identified current session. Skips repeating that rotation on
  // every 30s poll/focus refetch for an unchanging bearer; a bearer change
  // (sign-in, sign-out, or any other rotation) naturally clears this by no
  // longer matching.
  private unrepairableSessionsBearer: string | null = null;
  // Reconcile worker: single-flight + trailing re-run so overlapping watcher
  // events never interleave applies. Never writes, never spends.
  private currentReconcile: Promise<void> | null = null;
  private reconcileQueued = false;
  private reconcileRetryTimer: number | null = null;
  private reconcileRetryDelayMs = SESSION_RECOVERY_INITIAL_DELAY_MS;
  // Bumped at the start of every reconcile; a newer reconcile drops an older one
  // after any await (mirrors identityGeneration for local mutations).
  private reconcileGeneration = 0;
  // Bumped by every projected snapshot this window ingests, a terminal one
  // that changes nothing here included: a projected sign-in still validating
  // when a later one arrives is stale, whichever validation answers first.
  private inboundSnapshotGeneration = 0;
  // Proactively rotates the bearer shortly before its ~4h TTL so a long-open
  // session never carries a dead token into a live host call. Constructed in the
  // constructor; armed on every bearer (re)assignment, stopped on sign-out.
  private readonly refreshScheduler: ProactiveRefreshScheduler;
  // Teardown hooks for the OS-wake refresh listeners, released in `dispose()`.
  private readonly wakeDisposers: Array<() => void> = [];
  private disposed = false;
  // Monotonically increasing counter used to tag every sign-in attempt, so a
  // finalizer (device poll result / expiry timeout) can detect that a newer
  // `signIn()` has superseded the attempt it captured and drop its stale result.
  private nextEpoch: number = 0;
  // Monotonic identity-transition generation, bumped by every transition this
  // service initiates (`signIn` / `signOut` / `dispose`) and re-checked after
  // each await of the sign-in finalization tail (token save, local
  // provisioning) and of `start()`'s rehydration. Complements the attempt
  // epoch rather than replacing it: the epoch fences replayed/superseded
  // results of the SAME interactive flow, but it is consumed before the
  // save/provision awaits, so only this generation can see a `signOut()` or
  // newer `signIn()` that lands inside that window - the newer transition
  // always wins over the already-started finalization.
  private identityGeneration: number = 0;
  // Advances at the one commit site whenever the live account changes, local,
  // projected or reconciled, signed out included; a token rotation leaves it.
  private accountGeneration = 0;
  // Only sign-out cleanup can follow this owner across an unreadable store.
  private stagedCreateOwner: { readonly userId: string } | null = null;
  // Replaced only with a different committed account/sign-in session.
  private localCredentialRemoval: LocalCredentialRemoval | null = null;
  // The single in-flight sign-in attempt, or null when no attempt is live. Holds
  // the main-process device poll handle so superseding the attempt cancels it.
  // Set before the shell is asked to start the device poll; cleared by a
  // matching finalizer, by `handleAttemptTimeout`, or by an authorize failure so
  // the same attempt cannot be resurrected by a stale result.
  private activeAttempt: Attempt | null = null;
  // Projected device-flow progress (null unless a device attempt is in flight).
  private deviceProgress: DeviceFlowProgress | null = null;
  private readonly deviceProgressListeners =
    new Set<DeviceFlowProgressListener>();
  // Projected link-login poll progress (null unless a link poll is running).
  private linkLoginProgress: LinkLoginProgress | null = null;
  private readonly linkLoginProgressListeners =
    new Set<LinkLoginProgressListener>();

  private static readonly scheduleTimeout: (
    handler: () => void,
    ms: number,
  ) => number = (handler, ms) => window.setTimeout(handler, ms);

  private static readonly cancelTimeout: (handle: number) => void = (handle) =>
    window.clearTimeout(handle);
  // True while `start()` is awaiting `tokenStore.load()`. A device-flow result
  // or expiry that resolves during this window must be treated as authoritative
  // over the persisted-token rehydration that runs after the load resolves.
  private starting: boolean = false;
  // Set when startup painted before its validation answered: the rehydration
  // then outlives `start()` and owns clearing `starting` itself.
  private startSettlesInBackground: boolean = false;
  // The expired bearer of a session startup shows while its rotation has not
  // been answered. Any rotation or sign-out moves the live bearer off it.
  private unrenewedStartupBearer: string | null = null;
  // A rotated bearer that read as expired the moment it arrived: this clock
  // runs ahead, so it lapses one token life (`exp - iat`) after arrival.
  private expiredOnArrival: {
    readonly bearer: string;
    readonly lifetimeMs: number;
    readonly at: number;
    readonly monotonicAt: number;
  } | null = null;
  // Set when a device-flow outcome (sign-in success or terminal failure) or the
  // expiry timeout has deterministically decided the auth state during
  // `start()`. When true, `start()` skips its "rehydrate persisted token" branch
  // so a stale token cannot resurrect signed-in state after a failure has
  // already projected signed-out.
  private authResolvedDuringStart: boolean = false;
  // Background stored-session recovery - the anti-latch. Armed whenever an
  // AUTOMATIC path lands on signed-out for a TRANSIENT reason (lock-busy, a
  // refresh network blip, a sibling's still-landing spend, a store I/O fault)
  // while the shared credentials file may still hold a refreshable session.
  // Without it a single bad moment - authn still booting next to the app in a
  // dev stack, a laptop waking - latched signed-out until an app restart,
  // because `applySignedOut()` also stops the proactive scheduler. Exponential
  // backoff; reset and disarmed by any settled state (signed in, terminal
  // rejection, explicit sign-out, no file left to recover).
  private sessionRecoveryTimer: number | null = null;
  private sessionRecoveryDelayMs: number = SESSION_RECOVERY_INITIAL_DELAY_MS;
  private sessionRecoveryAttempt: number = 0;
  private tokenStoreReadFailures = 0;
  // Single-flight for the ASYNC probe, distinct from `sessionRecoveryTimer`
  // which only covers the WAIT before it. The timer nulls
  // itself the instant it fires, so between that and the probe settling there
  // is a window - three `withAuthNetworkRetry` attempts wide - in which the
  // loop looks idle to anything that checks the timer. A wake landing there
  // would start a second, concurrent probe, and repeated wakes would keep
  // doing so, which is how the "18 calls in minute one, 5.7/min at
  // cap" stopped being a ceiling.
  private sessionRecoveryInFlight: boolean = false;
  // A wake that arrived DURING a probe. The probe re-arms from the floor when
  // it settles rather than being raced; deferring keeps the wake's intent
  // (re-try now, discard the accumulated backoff) without its concurrency.
  private sessionRecoveryRerunRequested: boolean = false;
  // Bounded retry for a desktop cached-provisional startup whose initial
  // `/api/v3/user` check hit `network-error`: while `displayCachedAvatar`
  // remains set, main stays `unverified` and cannot list hosts for the pool.
  private provisionalValidationTimer: number | null = null;
  private provisionalValidationDelayMs: number =
    SESSION_RECOVERY_INITIAL_DELAY_MS;
  private provisionalValidationPending: ProvisionalValidationPending | null =
    null;
  private provisionalStoredCredentials: {
    readonly stored: StoredCredentials;
    readonly postRotate: boolean;
  } | null = null;
  private deferredPostRotateRejection: {
    readonly token: string;
    readonly generation: number;
    readonly credentialGeneration: number;
  } | null = null;
  private provisionalValidationRunId: number = 0;
  private provisionalValidationInFlightRunId: number | null = null;
  private provisionalValidationRerunRequested: boolean = false;
  // Set when authn issued a TERMINAL verdict on the stored refresh token - a
  // rejection, as opposed to an unreachable authn. `settleSessionRecovery`
  // disarms the loop either way, but disarming is not remembering: the wake
  // nudge re-arms any unverified session on `online` / OS resume, so without
  // this a terminal 404 was re-POSTed on every laptop open, forever, against a
  // credential the server had already refused.
  //
  // Distinct from "settled" on purpose. A session settled because authn was
  // unreachable SHOULD re-probe on wake - that is the event it is waiting for.
  // A session settled because the credential is dead has nothing a network
  // event can change, and only a new credential (interactive sign-in, or a
  // sibling writing a fresh pair) can clear this.
  private sessionRecoveryTerminallyRejected: boolean = false;
  /**
   * The latch's ONE writer, because the store mirrors it as
   * `cloudVerdictLoss`: a share the host refuses for an unverified caller is
   * explained from that mirror, long after the toast that announced the loss
   * (and the transient `lastError` behind it) is gone.
   *
   * The cause is PASSED, never read back from `lastError`. It used to be
   * inferred from it, on the claim that every latching site had just called
   * `setLastError`; the cross-window revoke intake had not. It carries a
   * bearer and nothing else, so a window told by a sibling that the account
   * was refused classified itself `session-rejected` and advised signing in
   * again to an account that cannot. A site that does not know the cause says
   * `ended-elsewhere`.
   */
  private setSessionRecoveryTerminallyRejected(loss: CloudVerdictLoss): void {
    this.sessionRecoveryTerminallyRejected = loss !== "unreachable";
    if (loss === "unreachable") {
      this.revokedHeldBearer = null;
    }
    useAuthStore.getState().setCloudVerdictLoss(loss);
    // The stored-session arms latch AFTER projecting `unverified`, so this is
    // their moment to notice a held bearer that has already expired.
    this.noteHostRefusedHeldBearer();
  }

  /**
   * The bearer held when authn's refusal was a user-epoch revocation ("sign
   * out everywhere"). The host refuses a revoked bearer as soon as the
   * account's token floor reaches it, not at the bearer's expiry, so it counts
   * as refused straight away. Cleared with the latch.
   */
  private revokedHeldBearer: string | null = null;

  /**
   * A host refused the bearer this session holds - or would, because it has
   * expired or been revoked. On a session authn has refused (the terminal
   * latch) no fresh bearer can arrive, so the local plane `unverified` holds
   * the app open for is gone too, and the shell sends the person to sign in
   * (`hostRefusedHeldBearer`).
   *
   * Gated on the held bearer being EXPIRED or REVOKED, not on a refusal alone:
   * a host also answers UNAUTHORIZED to requests that need the cloud verdict
   * this session no longer has, while it keeps serving the local plane on the
   * same bearer until then. A token whose expiry cannot be read is not treated
   * as expired, as in `start()`.
   *
   * Called wherever that can change: on a host refusal (unary and stream), when
   * the latch is set, and on every `unverified` projection.
   */
  noteHostRefusedHeldBearer(): void {
    const bearer = this.currentBearer;
    if (!this.sessionRecoveryTerminallyRejected || bearer === null) {
      return;
    }
    if (bearer === this.revokedHeldBearer || hasExpired(bearer)) {
      useAuthStore.getState().noteHostRefusedHeldBearer();
    }
  }
  // Superseded-save undos whose conditional deletes have not LANDED yet
  // (in flight or failed): each stale pair may still be durable. Every
  // adoption path must drain this set before trusting anything it reads —
  // adopting first would resurrect exactly the zombie credential the
  // attempt fence dropped. A SET with per-token removal, not a single
  // slot: overlapping undos (A superseded by B superseded by C) must not
  // let one undo's settled `kept` clear the record of another undo that is
  // still failing — that would lose the failing token forever.
  //
  // BOUNDARY, before you assume this set is authoritative: it is INSTANCE
  // state, while the credentials file it guards is per-MACHINE. A sibling
  // window's undo is invisible here, so this is a per-window fence over
  // shared state, not a machine-wide one. The cross-window guarantee is the
  // store's own conditional delete (`deleteIfToken`), which serializes at
  // main's file lock; this set only ensures THIS window never adopts or
  // spends a pair it is itself still trying to delete. Widening it would mean
  // moving the record to the store authority, not adding another local set.
  private readonly pendingUndoTokens = new Set<string>();

  constructor(options: AuthServiceOptions) {
    this.runnerHost = options.runnerHost;
    this.sandboxLists =
      this.runnerHost.sandboxListTransport?.inProcess?.reader ??
      new ListCheckReader({ count: BASE_COUNT, bytes: BASE_TOTAL_BYTES });
    this.tokenStore = new AuthTokenStore(options.runnerHost.tokenStore);
    // A host-only token is minted only with a sign-in authn has confirmed.
    options.runnerHost.hostTokens.bindSignIn((userId) =>
      this.currentProfile?.userId === userId ? this.cloudBearer() : null,
    );
    this.contextProvider = new DefaultRequestContextProvider({
      origin: "renderer",
    });
    this.contextProvider.onChange(() => this.sandboxLists.clear());
    this.contextProvider.onBearerRotated(() => this.sandboxLists.clear());
    this.refreshScheduler = createProactiveRefreshScheduler<number>({
      getToken: () => this.currentBearer,
      revalidate: () => this.forceRefresh(),
      now: () => Date.now(),
      setTimer: (handler, ms) => AuthService.scheduleTimeout(handler, ms),
      clearTimer: (handle) => AuthService.cancelTimeout(handle),
      leadMs: DEFAULT_REFRESH_LEAD_MS,
      minDelayMs: DEFAULT_REFRESH_MIN_DELAY_MS,
      onDiagnostic: null,
    });
    this.installWakeRefreshListeners();
    const initialAuth = useAuthStore.getState();
    this.lastEmittedStatus = initialAuth.status;
    // Watch the public auth store ONLY to relay status transitions to
    // `onChange` listeners. The store no longer carries a bearer token, so
    // there is nothing to reconcile here - cross-window projection lands
    // through `ingestProjectedSessionSnapshot` (the explicit persistence
    // boundary) instead of via store mutations.
    this.authStoreUnsubscribe = useAuthStore.subscribe((state) => {
      this.emit(state.status);
    });
  }

  /**
   * Refresh the bearer on device wake, since the scheduler's `setTimeout` is
   * frozen while the runtime is - a sleeping machine, or a WebView the OS
   * suspends when its app leaves the foreground - and would otherwise rot the
   * token past its TTL. Mirrors `subscribeStreamWakeReconnect`'s two triggers:
   * `window 'online'` (network back) and `onSystemResumed` (the shell's own
   * wake signal: Electron resume, or the app foregrounding on mobile - the
   * app-switch case the `online` fallback cannot see). `notifyResumed` is a no-op
   * while signed out; the resume wiring is best-effort so it can't wedge
   * construction, leaving the `online` listener as the fallback.
   */
  private installWakeRefreshListeners(): void {
    this.wakeDisposers.push(
      onWakeReconnect(() => {
        this.refreshScheduler.notifyResumed();
        this.nudgeSessionRecoveryOnWake();
        this.nudgeProvisionalValidationOnWake();
      }),
    );
    try {
      const resume = this.runnerHost.onSystemResumed(() => {
        this.refreshScheduler.notifyResumed();
        this.nudgeSessionRecoveryOnWake();
        this.nudgeProvisionalValidationOnWake();
      });
      this.wakeDisposers.push(() => resume.dispose());
    } catch (error) {
      appLogger.warn("[auth] OS-resume wake refresh unavailable", {
        error: describeLogError(error),
      });
    }
  }

  /**
   * Live identity-transition generation for observing interactive sign-in,
   * sign-out, and disposal independently of same-user credential rotations.
   *
   * NOT a credential counter, and it must not be pressed into service as one:
   * it moves on `signIn` / `signOut` / `dispose` only, so every ordinary
   * same-user rotation (proactive refresh, reconcile adopt, external
   * projection) leaves it exactly where it was. Callers fencing a DESTRUCTIVE
   * decision on "is the credential that observed this still current?" want
   * {@link getCredentialGeneration}.
   */
  getIdentityGeneration(): number {
    return this.identityGeneration;
  }

  /** Capture only non-credential removal evidence for the current session. */
  captureLocalCredentialRemoval(): LocalCredentialRemovalFact | null {
    return this.localCredentialRemoval;
  }

  /** A new admitted gesture may start evidence after an inconclusive interval or invalidated continuity. */
  beginLocalCredentialRemovalInterval(
    accountId: string,
  ): LocalCredentialRemovalFact | null {
    const fact = this.localCredentialRemoval;
    if (
      fact !== null &&
      (fact.canStartNewInterval() || fact.canRenewCleanEvidence()) &&
      this.isCommittedLocalIdentityAdmitted(accountId)
    ) {
      this.localCredentialRemoval = fact.newIntervalForSession();
    }
    return this.localCredentialRemoval;
  }

  /** A checked interactive commit can continue clean evidence across a new session. */
  localCredentialEvidenceContinues(
    original: LocalCredentialRemovalFact,
    current: LocalCredentialRemovalFact,
  ): boolean {
    return (
      original === current ||
      (original instanceof LocalCredentialRemoval &&
        current instanceof LocalCredentialRemoval &&
        (original.sameRemovalInterval(current) ||
          original.continuesCleanEvidence(current)))
    );
  }

  /** A transferred request keeps the exact issuing session through its queue. */
  localCredentialIssueCurrent(original: LocalCredentialRemovalFact): boolean {
    const current = this.localCredentialRemoval;
    return (
      original instanceof LocalCredentialRemoval &&
      current !== null &&
      this.currentBearer !== null &&
      this.currentProfile !== null &&
      current.belongsToAccount(this.currentProfile.userId) &&
      original.sameIssueIdentity(current) &&
      original.pending === null &&
      current.pending === null &&
      original.outcome !== "removed" &&
      original.outcome !== "revoked" &&
      current.outcome !== "removed" &&
      current.outcome !== "revoked"
    );
  }

  /** Read-only identity admission; it does not renew an earlier write press. */
  isCommittedLocalIdentityAdmitted(accountId: string): boolean {
    const state = useAuthStore.getState();
    const context = this.contextProvider.current();
    return (
      !this.disposed &&
      !this.isInteractiveAttemptInFlight() &&
      this.currentBearer !== null &&
      this.currentProfile?.userId === accountId &&
      context !== null &&
      !context.isAborted &&
      !context.credentials.isReleased &&
      context.identity.userId === accountId &&
      state.contextMetadata?.userId === accountId &&
      admitsLocalPlaneOnShell({
        status: state.status,
        hasLocalHost: this.shellServesLocalPlane(),
        hostRefusedHeldBearer: state.hostRefusedHeldBearer,
      })
    );
  }

  /**
   * Live credential generation — advances on every bearer change, including
   * same-user rotations (see `RequestContextProvider.getCredentialGeneration`).
   *
   * Delegated to the context provider rather than counted here because the
   * provider is the object every rotation already goes through; a second
   * counter maintained alongside it would be one more thing to forget to bump
   * on a new rotation path, which is exactly the failure this replaces.
   */
  getCredentialGeneration(): number {
    return this.contextProvider.getCredentialGeneration();
  }

  /**
   * The era the live credential belongs to, for a caller that has no era of
   * its own — an ambient poll, a focus refetch, a picker-open read. Both
   * fields are read together from committed state, so the pair is coherent
   * even though the two sources are separate.
   *
   * A caller reacting to a TRANSITION must not use this: it threads the era
   * the emission handed it (`onChange`'s second argument), which is the whole
   * mechanism that keeps the incoming account's refresh from running under
   * the outgoing account's bearer.
   */
  currentAuthEra(): AuthEra {
    return {
      identity: this.currentProfile?.userId ?? null,
      credentialGeneration: this.getCredentialGeneration(),
    };
  }

  /**
   * Records whether main holds a verified session, from every projection it
   * sends, before the bridge decides whether to ingest it.
   */
  observeMainSession(snapshot: DesktopAuthProjection): void {
    this.mainObservations += 1;
    this.mainAuthority = "known";
    this.mainVerifiedSession =
      snapshot.status === "signed-in" &&
      snapshot.verified === true &&
      snapshot.token !== null &&
      snapshot.profile !== null
        ? {
            token: snapshot.token,
            user: {
              id: snapshot.profile.userId,
              name: snapshot.profile.userName,
              email: snapshot.profile.email,
            },
          }
        : null;
    const held = this.heldUnverified;
    this.heldUnverified = null;
    const end = snapshot.credentialEnd;
    // A credential this projection ends is never shown first; a newer one is.
    const ended =
      held !== null &&
      end !== undefined &&
      (held.session.token === end.token ||
        held.session.token === end.committedToken);
    if (held !== null && !ended && held.generation === this.identityGeneration)
      this.applyUnverifiedSession(held.session);
  }

  /**
   * Whether a verdict is being projected for `era` right now: the credential
   * is committed, the store does not read `signed-in` yet, and the verdict
   * edge (`announceSessionVerified`) will go out once it does (see
   * `applySessionProjection`). A cloud read {@link cloudBearer} refuses inside
   * that window was not asked rather than failed, and is asked again.
   *
   * Scoped to the synchronous projection and its incoming account, never to
   * a status: a settled `unverified` session, whose check came back without a
   * verdict, answers `false`, so a read refused there is an honest "could not
   * load". The generation is deliberately not compared: the provider bumps it
   * inside the very calls whose listeners ask, so a stamp taken before them
   * is always one behind. A read issued for an older generation is refused
   * by the era check (`SupersededAuthEraError`) before this is consulted.
   */
  isProjectingVerdictFor(era: AuthEra): boolean {
    const identity = this.verdictProjectionIdentity;
    return identity !== null && identity === era.identity;
  }

  /**
   * Cross-window projection inbound entry point used by the desktop windows
   * bridge. Each sibling window writes its persisted-session snapshot into
   * the desktop bridge; the receiving `AuthService` ingests the snapshot
   * here so the local `RequestContext` is minted/aborted to match.
   *
   * Re-validates the bearer through AuthnV3 because the bridge persists only
   * the narrow profile - `RequestContext` minting needs the full
   * `AuthenticatedUser` to keep identity shape consistent with host-minted
   * contexts. A `network-error` or `rejected` outcome is silent: the source
   * window already validated end-to-end, so a transient outage on this side
   * must not log the user out.
   *
   * Generation fence: capture before any await; drop the projection if a local
   * mutation or reconcile moved the live identity while validation was in flight.
   */
  // Linear guard sequence (disposed / outcome kinds / identity validation);
  // each branch is an independent gate, not reducible nesting.
  // eslint-disable-next-line complexity
  async ingestProjectedSessionSnapshot(
    snapshot: AuthSessionSnapshot,
  ): Promise<void> {
    if (this.isDisposed()) {
      return;
    }
    const generation = this.identityGeneration;
    const end = snapshot.credentialEnd;
    if (end !== undefined) this.recordCredentialEnd(end);
    const heldToken = this.currentBearer ?? this.pendingSignIn?.token ?? null;
    const heldAccountId =
      this.currentProfile?.userId ?? this.pendingSignIn?.accountId;
    const holdsEndedToken =
      heldToken !== null &&
      end !== undefined &&
      (heldToken === end.token || heldToken === end.committedToken);
    const holdsDiscardedToken = end?.retired === false && holdsEndedToken;
    if (snapshot.status === "signed-out") {
      if (end !== undefined) {
        await this.ingestTerminalCredentialEnd(
          end,
          heldToken,
          heldAccountId,
          holdsEndedToken,
        );
        return;
      }
      if (snapshot.signedOutCause === "retired" && heldToken !== null) return;
    }
    if (end !== undefined) this.clearPendingSignIn(end.token);
    // A signed-out no window classified - main's launch baseline, or a
    // sibling whose credentials store could not be read - says nothing about
    // the identity: it changes nothing here, not even a validation in flight.
    if (
      snapshot.status === "signed-out" &&
      snapshot.signedOutCause !== "retired" &&
      snapshot.signedOutCause !== "attempt-failed"
    ) {
      return;
    }
    this.inboundSnapshotGeneration += 1;
    const inbound = this.inboundSnapshotGeneration;
    if (snapshot.status === "signing-in") {
      if (!this.isIdentityCurrent(generation)) {
        return;
      }
      this.startRelayedAttempt();
      return;
    }
    if (snapshot.status === "signed-out") {
      if (!this.isIdentityCurrent(generation)) {
        return;
      }
      // A failed attempt is display. It must not sign a live session out.
      if (snapshot.signedOutCause === "attempt-failed") {
        this.endRelayedAttempt();
        return;
      }
      if (useAuthStore.getState().status !== "signed-out") {
        this.applySignedOut("retired", false);
      }
      return;
    }
    if (snapshot.token === null || snapshot.profile === null) {
      return;
    }
    if (snapshot.status === "unverified") {
      if (holdsDiscardedToken) this.clearUiSession();
      if (
        this.activeAttempt === null &&
        (this.currentBearer === null ||
          (this.currentBearer === snapshot.token &&
            snapshot.desktopAvatar !== undefined))
      ) {
        const { userId, userName, email } = snapshot.profile;
        const applied = this.applyUnverifiedSession({
          token: snapshot.token,
          user: { id: userId, name: userName, email },
          desktopAvatar: snapshot.desktopAvatar,
        });
        if (applied || !this.hasVerifiedSession()) {
          this.scheduleSessionRecovery("desktop-local-session");
        }
      }
      return;
    }
    const inboundToken = snapshot.token;
    if (inboundToken === this.currentBearer) {
      return;
    }
    if (this.mainWithdrewVerdict(inboundToken, snapshot.profile.userId)) return;
    // Capture the live bearer before the validate await. A file-watcher
    // reconcile (or local rotate) that adopts a newer token during the await
    // bumps reconcileGeneration / currentBearer, not identityGeneration — so
    // isIdentityCurrent alone would still pass and we'd clobber the newer
    // file-authoritative token with a staler projection. Symmetric with the
    // reconcile path's post-validate currentBearer no-op.
    const bearerBefore = this.currentBearer;
    // Access-only validation: the cross-window snapshot is a UI projection,
    // not a token write. A stale projected bearer is handled by the local rotate
    // path; here we only mint the local UI session for the same identity.
    const outcome = await this.validateToken(inboundToken);
    if (!this.isIdentityCurrent(generation)) {
      return;
    }
    if (inbound !== this.inboundSnapshotGeneration) {
      // A later projection - another sign-in, or a sign-out - arrived while
      // this one validated, and the window that acted has moved past it.
      return;
    }
    if (this.currentBearer !== bearerBefore) {
      // Concurrent reconcile/rotate landed a (file-authoritative) newer bearer
      // while we validated — defer to it. A projection is never newer than the
      // file, so dropping is always correct.
      return;
    }

    if (outcome.kind !== "valid") {
      if (holdsDiscardedToken) this.clearUiSession();
      // Main verified this account and authn cannot confirm it from here:
      // the window shows it unverified rather than another account, a
      // verified one included. Cloud authorization waits for this window's
      // own verdict, which recovery asks for.
      if (
        outcome.kind === "network-error" &&
        this.mainVerifiedSession?.token === inboundToken &&
        this.activeAttempt === null &&
        this.pendingSignIn === null &&
        this.currentProfile?.userId !== snapshot.profile.userId
      ) {
        if (this.currentBearer !== null) this.clearUiSession();
        const { userId, userName, email } = snapshot.profile;
        this.applyUnverifiedSession({
          token: inboundToken,
          user: { id: userId, name: userName, email },
        });
        this.scheduleSessionRecovery("desktop-main-session");
      }
      return;
    }

    // Main can withdraw its verdict while this window was validating.
    if (this.mainWithdrewVerdict(inboundToken, snapshot.profile.userId)) return;
    this.applySignedIn(inboundToken, outcome.user, snapshot.profile, null);
  }

  /**
   * Whether main has answered and does not hold this signed-in session
   * verified (its verification was withdrawn), while this window shows
   * another account: such a session moves no window, even when this window's
   * own access check of it passes.
   */
  private mainWithdrewVerdict(token: string, accountId: string): boolean {
    return (
      this.mainAuthority === "known" &&
      this.mainVerifiedSession?.token !== token &&
      this.currentProfile !== null &&
      this.currentProfile.userId !== accountId
    );
  }

  private async ingestTerminalCredentialEnd(
    end: DesktopCredentialEnd,
    heldToken: string | null,
    heldAccountId: string | undefined,
    holdsEndedToken: boolean,
  ): Promise<void> {
    // Even a window that has no local bearer can be validating an older
    // projection. Fence that continuation before checking the local session.
    const inbound = ++this.inboundSnapshotGeneration;
    const rerunReconcile = this.currentReconcile !== null;
    this.reconcileGeneration += 1;
    try {
      this.clearPendingSignIn(end.token);
      this.retireCacheOwnerOnEnd(end, heldToken);
      if (!holdsEndedToken) {
        if (
          !end.retired ||
          heldToken === null ||
          heldAccountId !== end.accountId
        ) {
          return;
        }
        // A window can still hold A1 when main retires A2. A same-account
        // replacement already on disk or adopted during this read takes precedence.
        const generation = this.identityGeneration;
        if (
          (await this.storedSessionStillOnDisk(heldToken)) ||
          !this.isIdentityCurrent(generation) ||
          inbound !== this.inboundSnapshotGeneration ||
          heldToken !==
            (this.currentBearer ?? this.pendingSignIn?.token ?? null)
        ) {
          return;
        }
      }
      if (useAuthStore.getState().status === "signed-out") return;
      if (end.retired) this.applySignedOut("retired", true);
      else this.clearUiSession();
    } finally {
      // The fenced read may have been validating a replacement that already
      // delivered its only file notice. Re-read after settling the old bearer.
      if (rerunReconcile) void this.requestReconcile();
    }
  }

  private recordCredentialEnd(end: DesktopCredentialEnd): void {
    const fact = this.localCredentialRemoval;
    if (!end.retired || fact === null || !fact.belongsToAccount(end.accountId))
      return;
    // Main retires the session named by either token.
    const ends = (token: string): boolean =>
      (this.currentBearer !== null &&
        this.currentProfile?.userId === end.accountId &&
        sameSignInSession(this.currentBearer, token)) ||
      fact.sameKnownSession(end.accountId, token);
    if (
      ends(end.token) ||
      (end.committedToken !== null && ends(end.committedToken))
    )
      fact.record("removed");
  }

  private credentialFactFor(
    accountId: string,
    bearer: string,
  ): LocalCredentialRemoval | null {
    const fact = this.localCredentialRemoval;
    if (fact === null || !fact.belongsToAccount(accountId)) return null;
    return (this.currentProfile?.userId === accountId &&
      this.currentBearer !== null &&
      sameSignInSession(this.currentBearer, bearer)) ||
      fact.sameKnownSession(accountId, bearer)
      ? fact
      : null;
  }

  private recordRotateRevocation(
    rotated: TokenRotateResult,
    accountId: string,
    bearer: string,
    captured: LocalCredentialRemoval | null,
  ): void {
    if (
      rotated.outcome !== "refresh-rejected-credential" ||
      refreshRejectionRevocation(rotated.rejection) !== "user-epoch"
    )
      return;
    captured?.markRevoked();
    const current = this.credentialFactFor(accountId, bearer);
    if (current !== captured) current?.markRevoked();
  }

  private async initializeSignInStorageStatus(): Promise<void> {
    if (this.signInStorageChangeDisposable === null) {
      this.signInStorageChangeDisposable =
        this.tokenStore.subscribeSignInStorageLow((low) => {
          this.signInStorageRevision += 1;
          useAuthStore.getState().setSignInStorageLow(low);
        });
    }
    const storageRevision = this.signInStorageRevision;
    try {
      const low = await this.tokenStore.getSignInStorageLow();
      if (!this.disposed && storageRevision === this.signInStorageRevision) {
        useAuthStore.getState().setSignInStorageLow(low);
      }
    } catch (error) {
      appLogger.warn("[auth] sign-in storage status unavailable", {
        error: describeLogError(error),
      });
    }
  }

  /**
   * {@link start} on the desktop. Main's session is read alongside it, and
   * until main has answered, no identity this window has not verified is
   * shown: so a window opened while main holds another account verified
   * never shows the credentials file's account first. Validation does not
   * wait for main.
   */
  async startWithMainSession(
    readMainSession: (() => Promise<DesktopAuthProjection>) | null,
  ): Promise<void> {
    if (readMainSession !== null) {
      this.mainAuthority = "unknown";
      this.readMainAuthority(readMainSession, MAIN_AUTHORITY_RETRY_INITIAL_MS);
    }
    await this.start();
  }

  /**
   * Reads main's session, and reads it again with backoff after a failure
   * while this window still does not know it. An answer counts only if no
   * newer session from main was observed while it was in flight.
   */
  private readMainAuthority(
    read: () => Promise<DesktopAuthProjection>,
    retryMs: number,
  ): void {
    const observed = this.mainObservations;
    void read().then(
      (projection) => {
        if (this.mainObservations === observed)
          this.observeMainSession(projection);
      },
      (error: unknown) => {
        if (this.disposed || this.mainAuthority !== "unknown") return;
        if (retryMs === MAIN_AUTHORITY_RETRY_INITIAL_MS)
          appLogger.warn("[auth] could not read main's session; will retry", {
            error: describeLogError(error),
          });
        this.mainAuthorityTimer = AuthService.scheduleTimeout(() => {
          this.mainAuthorityTimer = null;
          if (this.disposed || this.mainAuthority !== "unknown") return;
          this.readMainAuthority(
            read,
            Math.min(retryMs * 2, MAIN_AUTHORITY_RETRY_MAX_MS),
          );
        }, retryMs);
      },
    );
  }

  async start(): Promise<void> {
    if (this.disposed) {
      return;
    }
    void clearStagingChatPartCaches(browserChatPartCacheStorage());
    // Rehydration defers to any identity transition that starts while it is
    // in flight: an interactive `signIn()` (its outcome supersedes the stored
    // token either way) or a `signOut()` both bump the generation and stop
    // this flow at the next gate.
    const startGeneration = this.identityGeneration;
    this.starting = true;
    this.authResolvedDuringStart = false;
    // Subscribe to the browser-return signal BEFORE awaiting the token load so a
    // shell-delivered nudge that arrives during the `tokenStore.load()` microtask
    // is not missed. The signal is payload-free - it only pokes an in-flight
    // device poll - so on a cold start with no live attempt it is a harmless
    // no-op.
    this.callbackDisposable = this.runnerHost.onAuthCallback(() => {
      this.handleReturnSignal();
    });
    // Subscribe to the owned credentials-file watcher. Events are a hint;
    // the reconcile worker re-reads the store (disk is truth) and never spends.
    // Subscribe before the first get so a change that lands during rehydration
    // is not missed (the reconcile generation fence drops any race with start).
    if (this.tokenStoreChangeDisposable === null) {
      this.tokenStoreChangeDisposable = this.tokenStore.subscribe(() => {
        void this.requestReconcile();
      });
    }

    try {
      await this.initializeSignInStorageStatus();
      if (this.shouldStopStartFlow(startGeneration)) return;
      // One-time migration of the legacy per-window localStorage token pair
      // onto the shared file, BEFORE the first file read so the rehydrate below
      // adopts the migrated session. Bounded + single-flighted in main; on any
      // fault it declines and leaves the legacy slots for a later launch. Never
      // deletes the file — the rehydrate below is what establishes the session.
      await this.migrateLegacyCredentialsIfPresent();
      if (this.shouldStopStartFlow(startGeneration)) {
        return;
      }
      let stored: StoredCredentials | null;
      try {
        stored = await this.readTokenStore(
          "start.get",
          () => !this.shouldStopStartFlow(startGeneration),
        );
      } catch {
        if (this.shouldStopStartFlow(startGeneration)) {
          return;
        }
        // Unreadable store (EACCES/EIO/…) must never escape start() — the host
        // runtime provider would dispose the entire runtime. UI-only signed-out
        // + store-unavailable; no file write.
        this.projectStoreUnavailable("start.get");
        return;
      }
      if (this.shouldStopStartFlow(startGeneration)) {
        return;
      }
      if (stored === null || stored.token.length === 0) {
        useAuthStore.getState().noteNoStoredCredentials();
        return;
      }
      // PAINT BEFORE VALIDATING, when there is a validated identity to paint
      // with. The awaited `validateToken` below is a cloud round trip, and the
      // app shell renders `HostRuntimeBootFallback` until this method resolves
      // - 616 ms of the 968 ms to first paint on a LAN, and 8.0 s on a cold
      // launch whose authn answered late.
      //
      // Not with an access token this client can already see is expired: it
      // opens nothing, and painting with it would move the wait from one round
      // trip to a cascade of host 401s. Authn could only refuse it too, so it
      // goes straight to the rotate, which paints with the token it brings
      // back. The read is unverified and advisory: an undecodable token is not
      // treated as expired, and a clock running fast costs one rotation.
      if (hasExpired(stored.token)) {
        await this.rotateStoredSession(
          stored,
          () => !this.shouldStopStartFlow(startGeneration),
          "startup",
          startGeneration,
        );
        return;
      }
      if (await this.paintStartupSession(stored, startGeneration, false)) {
        return;
      }

      const outcome = await this.validateToken(stored.token);
      if (this.shouldStopStartFlow(startGeneration)) {
        return;
      }
      if (outcome.kind === "valid") {
        this.applySignedIn(stored.token, outcome.user, undefined, null);
        return;
      }
      if (outcome.kind === "network-error") {
        // No verdict (authn unreachable) is no reason to spend: the recovery
        // loop re-validates on backoff, and only a REJECTED verdict ever
        // authorizes the locked rotate. Rotating here instead would let a
        // half-reachable authn (identity probe down, refresh up) burn one
        // refresh generation per retry for pairs it can never validate.
        appLogger.warn(
          "[auth] stored session could not be validated at startup",
          {},
        );
        // Authn is unreachable, but this machine's epics are not: the host
        // serves local-homed data from disk with no network call at all.
        // Project the stored identity as `unverified` so the renderer mounts
        // the app around that local plane instead of parking the user on the
        // sign-in page in front of their own data. Recovery stays armed and
        // upgrades this to a real signed-in session when authn returns.
        this.applyUnverifiedSession(stored);
        this.scheduleSessionRecovery("startup:validate-network");
        return;
      }
      // Invalid/expired: route to the locked rotate rather than clearing the
      // file. The rotate's own outcome is the arbiter - its refresh either
      // lands a fresh pair, fails as a transient the recovery loop retries,
      // or returns the definitive rejection.
      appLogger.warn("[auth] stored session access token invalid at startup", {
        outcome: outcome.kind,
      });
      await this.rotateStoredSession(
        stored,
        () => !this.shouldStopStartFlow(startGeneration),
        "startup",
        startGeneration,
      );
    } finally {
      if (!this.startSettlesInBackground) {
        this.starting = false;
      }
    }
  }

  /**
   * Startup's paint: applies `session` from the saved snapshot and finishes its
   * validation in the background. `false` means nothing was painted and the
   * caller must await the verdict. `postRotate` marks a pair authn has just
   * issued, rather than the one read off disk.
   */
  private async paintStartupSession(
    session: StoredCredentials,
    startGeneration: number | null,
    postRotate: boolean,
  ): Promise<boolean> {
    if (startGeneration === null) return false;
    const provisional = await this.applyProvisionalSession(
      session,
      startGeneration,
      postRotate,
    );
    if (provisional === null) {
      return false;
    }
    if (postRotate) {
      // The tracked check: another `/api/v3/user` caller joins it, so a
      // refused fresh token is final rather than a reason to rotate again.
      this.startTrackedPostRotateValidation(
        {
          stored: session,
          provisionalUserId: provisional.user.id,
          startGeneration,
          credentialGeneration: this.getCredentialGeneration(),
          postRotate: true,
        },
        "[auth] provisional post-rotation validation threw",
      );
      return true;
    }
    // `starting` deliberately stays TRUE until this settles. It exists to
    // make an interactive sign-in that resolves mid-rehydration set
    // `authResolvedDuringStart`, and on this path the rehydration really
    // is still in flight after `start()` returns - clearing it there would
    // silently narrow that guard to the part of the flow that no longer
    // contains the validation.
    this.startSettlesInBackground = true;
    void this.settleProvisionalSession(
      session,
      provisional.user.id,
      startGeneration,
      true,
    )
      // `validateToken` is unguarded on the awaited path too, where a
      // rejection escapes into `start()`'s caller. Nothing awaits this
      // one, so the same rejection would surface as a process-level
      // unhandled rejection and - worse - strand `starting` at true, which
      // would silently disarm the `authResolvedDuringStart` guard for the
      // rest of the session.
      .catch((error: unknown) => {
        appLogger.warn("[auth] provisional session validation threw", {
          error: describeLogError(error),
        });
      })
      .finally(() => {
        this.starting = false;
      });
    return true;
  }

  /**
   * Applies the STORED session without waiting for the cloud to confirm it,
   * returning the identity applied - or `null` when there is nothing safe to
   * apply, which means "carry on and await the verdict as before".
   *
   * Identity only. `commitSubscriptionStatus` is deliberately NOT called here:
   * a stored tier may be stale for anyone whose subscription changed since
   * their last session, and `null` is the documented not-yet-known state. The
   * tier lands with the verdict, which is exactly where it lands today for the
   * whole of boot.
   *
   * The host never needed the cloud's answer either way: every `/rpc` and
   * `/stream` socket validates the bearer itself, so host traffic may start on
   * a provisional session. What the tradeoff really costs is the UI showing an
   * account whose token has since been revoked, for the length of one
   * validation - a window this app already accepts after every token refresh.
   */
  private async applyProvisionalSession(
    stored: StoredCredentials,
    startGeneration: number,
    postRotate: boolean,
  ): Promise<AuthenticatedUser | null> {
    const snapshot = await readProvisionalSessionSnapshot(
      this.runnerHost.secureStorage,
      stored.user.id,
    );
    if (snapshot === null) return null;
    // The rotation was a round trip: a sign-out in another window can have
    // deleted the pair it committed. Last await before the paint, so nothing
    // can land between this answer and the projection.
    if (postRotate && !(await this.storedSessionStillOnDisk(stored.token))) {
      return null;
    }
    // A competing path (the watcher adopting the rotated file) can have
    // established a verified session during those reads.
    if (
      this.shouldStopStartFlow(startGeneration) ||
      this.hasVerifiedSession()
    ) {
      return null;
    }
    // The file's account is painted only when main has already answered and
    // holds no other account verified; otherwise this window verifies it
    // first. Startup never waits on main.
    if (this.mainAuthority === "unknown") return null;
    const main = this.mainVerifiedSession;
    if (main !== null && main.user.id !== stored.user.id) return null;
    this.applySessionProjection(stored.token, snapshot, undefined, {
      entitlement: "defer",
      cleanContinuation: null,
    });
    if (postRotate || this.currentProfile?.displayCachedAvatar === true) {
      this.provisionalStoredCredentials = { stored, postRotate };
      if (postRotate) this.noteRotatedBearer(stored.token);
    }
    return snapshot;
  }

  /**
   * Finishes the validation the provisional apply skipped ahead of.
   *
   * The entry fence is the new one, and it is new because the usual one
   * inverts here. Every other automatic tail stands down when it observes a
   * live bearer ("someone else established a session while I was awaiting") -
   * but on this path the provisional apply IS that bearer, and it is the very
   * session this verdict is about. So the question becomes "is the live bearer
   * still the exact one I applied, at the same identity": anything else means
   * a sign-out, a sign-in, or a rotation landed while the cloud was answering,
   * and the verdict describes a session that no longer exists.
   *
   * Past that fence each branch converges back onto the ordinary rules rather
   * than carrying the inversion further - see the rejected branch, which
   * clears the session first precisely so it can.
   */
  private async settleProvisionalSession(
    stored: StoredCredentials,
    provisionalUserId: string,
    startGeneration: number,
    isInitialStartFlow: boolean,
  ): Promise<void> {
    const credentialGeneration = this.getCredentialGeneration();
    const pending = {
      stored,
      provisionalUserId,
      startGeneration,
      credentialGeneration,
      postRotate: false,
    };
    if (this.isInteractiveAttemptInFlight()) {
      if (this.isProvisionalRetryStillRelevant(pending)) {
        this.deferProvisionalValidation(pending);
      }
      return;
    }
    const runId = (this.provisionalValidationRunId += 1);
    this.provisionalValidationInFlightRunId = runId;
    try {
      const outcome = await this.validateToken(stored.token);
      if (this.provisionalValidationRunId !== runId) {
        return;
      }
      if (
        !this.isProvisionalFlowCurrent(startGeneration, isInitialStartFlow) ||
        !this.currentBearerIs(stored.token) ||
        this.getCredentialGeneration() !== credentialGeneration
      ) {
        this.clearProvisionalValidationRetry();
        return;
      }
      if (this.isInteractiveAttemptInFlight()) {
        if (this.currentProfile?.displayCachedAvatar === true) {
          this.deferProvisionalValidation(pending);
        }
        return;
      }

      if (outcome.kind === "valid") {
        // NOT a second `applySignedIn`. That method re-broadcasts the session to
        // every other window, restarts the refresh scheduler and rewrites the
        // auth store with a freshly allocated teams array, so every subscriber
        // churns for an identity that did not change. This is the same rule
        // `revalidateLiveSession` already applies to a validated live session:
        // project the entitlement, and re-sign-in only when the bearer turns out
        // to name a different user.
        this.commitProvisionalValidVerdict(
          stored.token,
          provisionalUserId,
          outcome.user,
        );
        return;
      }

      if (outcome.kind === "network-error") {
        // No verdict, and deliberately NO `scheduleSessionRecovery` - which the
        // awaited path calls here and which would be a no-op anyway: the
        // recovery tick's first act is to stand down for a live bearer
        // (`already-signed-in`), and the provisional session IS one.
        //
        // On desktop (`displayCachedAvatar === true`), main was handed only
        // `restoreLocal` so it stays `unverified` and declines host listing
        // until `/api/v3/user` confirms and clears that mark. Arm bounded
        // validation retry so a transient startup timeout does not strand a
        // connected server pool behind unsettled desktop discovery.
        appLogger.warn(
          "[auth] provisional session could not be validated at startup",
          {},
        );
        if (this.currentProfile?.displayCachedAvatar === true) {
          this.scheduleProvisionalValidationRetry(pending);
        }
        return;
      }

      // Rejected. The session on screen is not real, so take it back BEFORE
      // rotating rather than after.
      //
      // Not only honesty: it restores the invariant the rest of this machinery
      // is written against. `rotateStoredSession` and every recovery tick stand
      // down when a live bearer exists, so rotating with the rejected session
      // still installed would make a TRANSIENT rotate failure terminal - the
      // loop would settle as `already-signed-in` against the very session that
      // was just refused, and nothing would ever retry it. Cleared first, this
      // is byte-for-byte the path a cold boot takes today.
      this.clearProvisionalValidationRetry();
      appLogger.warn("[auth] provisional session rejected at startup", {
        outcome: outcome.kind,
      });
      this.clearUiSessionIfSignedIn();
      await this.rotateStoredSession(
        stored,
        () =>
          this.isProvisionalFlowCurrent(startGeneration, isInitialStartFlow),
        "startup:provisional",
        null,
      );
    } finally {
      this.finishProvisionalValidationRun(runId);
    }
  }

  private isProvisionalFlowCurrent(
    startGeneration: number,
    isInitialStartFlow: boolean,
  ): boolean {
    return isInitialStartFlow
      ? !this.shouldStopStartFlow(startGeneration)
      : this.isIdentityCurrent(startGeneration);
  }

  private commitProvisionalValidVerdict(
    token: string,
    provisionalUserId: string,
    user: AuthenticatedUser,
  ): void {
    this.clearProvisionalValidationRetry();
    this.provisionalStoredCredentials = null;
    this.commitSubscriptionStatus(user.userSubscription.subscriptionStatus);
    if (user.user.id !== provisionalUserId) {
      this.applySignedIn(token, user, undefined, null);
      return;
    }
    // Same user, but not necessarily the same PERSON-FACING identity: the
    // provisional apply painted the CACHED snapshot, and a name, avatar or
    // team membership changed since the last launch is only in the verdict.
    // Without this the header, the mobile drawer, the home hero and the
    // share picker's team list all stayed one launch behind, and nothing
    // else on this path ever corrected them - `commitSubscriptionStatus`
    // above writes the entitlement alone.
    this.reprojectSameUserIdentity(user);
    this.cacheValidatedIdentity(user);
  }

  private finishProvisionalValidationRun(runId: number): void {
    if (this.provisionalValidationInFlightRunId !== runId) {
      return;
    }
    this.provisionalValidationInFlightRunId = null;
    if (
      !this.provisionalValidationRerunRequested ||
      this.isInteractiveAttemptInFlight()
    ) {
      return;
    }
    this.provisionalValidationRerunRequested = false;
    const pending = this.provisionalValidationPending;
    if (
      pending !== null &&
      !this.disposed &&
      this.isProvisionalRetryStillRelevant(pending)
    ) {
      this.replaceProvisionalValidationRetry(pending);
    }
  }

  private applyProvisionalPostRotateOutcome(
    revalidated: ValidationOutcome,
    pending: ProvisionalValidationPending,
  ): void {
    if (!this.holdsUnconfirmedSession()) {
      return;
    }
    if (this.isInteractiveAttemptInFlight()) {
      this.deferProvisionalValidation(pending);
      return;
    }
    if (revalidated.kind === "valid") {
      this.commitProvisionalValidVerdict(
        pending.stored.token,
        pending.provisionalUserId,
        revalidated.user,
      );
      return;
    }
    if (revalidated.kind === "network-error") {
      this.scheduleProvisionalValidationRetry(pending);
    }
  }

  /**
   * Whether the live credential is still the exact bearer a caller applied.
   *
   * Deliberately identity of the TOKEN, not of the user: a same-user rotation
   * replaces the bearer while `identityGeneration` stays put, and a verdict
   * about the pre-rotation token has nothing to say about the one now in use.
   */
  private currentBearerIs(bearerToken: string): boolean {
    return this.currentBearer === bearerToken;
  }

  /**
   * Migration pre-step. Reads the legacy per-window localStorage token pair
   * (retired) one last time and hands it to the main store, which
   * reconciles it onto the shared file and single-flights across windows. The
   * legacy slots are wiped only on an outcome that consolidated or discarded the
   * pair (`shouldWipeLegacyCredentials`); `retryable`/`commit-failed` keeps them
   * for a fresh process. Every fault is swallowed — migration must never break
   * startup, which falls through to the normal file rehydrate.
   */
  private async migrateLegacyCredentialsIfPresent(): Promise<void> {
    let legacy: StoredAuthTokens;
    try {
      const token = await this.runnerHost.secureStorage.get(
        LEGACY_ACCESS_TOKEN_KEY,
      );
      if (token === null || token.length === 0) {
        return; // no legacy session to migrate
      }
      const refreshToken =
        (await this.runnerHost.secureStorage.get(LEGACY_REFRESH_TOKEN_KEY)) ??
        "";
      legacy = { token, refreshToken };
    } catch (error) {
      appLogger.warn(
        "[auth] legacy credentials read failed; skipping migration",
        { error: describeLogError(error) },
      );
      return;
    }
    let outcome: CredentialsMigrationOutcome;
    try {
      outcome = await this.tokenStore.migrateLegacyCredentials(legacy);
    } catch (error) {
      // An IPC/store fault mid-migration is non-fatal: keep the legacy slots (a
      // fresh process retries) and fall through to the normal rehydrate.
      appLogger.warn("[auth] legacy credentials migration failed", {
        error: describeLogError(error),
      });
      return;
    }
    appLogger.info("[auth] legacy credentials migration", { outcome });
    if (shouldWipeLegacyCredentials(outcome)) {
      await this.wipeLegacyCredentials();
    }
  }

  private async wipeLegacyCredentials(): Promise<void> {
    try {
      await this.runnerHost.secureStorage.delete(LEGACY_ACCESS_TOKEN_KEY);
      await this.runnerHost.secureStorage.delete(LEGACY_REFRESH_TOKEN_KEY);
    } catch (error) {
      // A failed wipe is benign and idempotent: re-running migration next launch
      // resolves to `file-wins` (a present file) or a spent → `terminal-dead`
      // legacy pair. Never break startup over it.
      appLogger.warn("[auth] legacy credentials wipe failed", {
        error: describeLogError(error),
      });
    }
  }

  /**
   * The one spend-capable re-establishment path for a stored-but-stale session,
   * shared by startup rehydration, the background recovery loop, and the
   * reconcile (via recovery) when the file's access token no longer validates.
   * Runs the locked `rotate` (the one spend, under the file lock in main), then
   * either mints a fresh signed-in session from the rotated/adopted pair or
   * projects a UI-only signed-out. TERMINAL outcomes (a genuine refresh
   * rejection, a standing sign-out, an account switch) settle the recovery
   * loop; TRANSIENT ones (lock-busy, a sibling's still-landing spend, network,
   * a store fault) schedule a backoff retry so no blip ever latches
   * signed-out. The credentials file is NEVER deleted here - only explicit
   * sign-out destroys it (settled decision / H1).
   *
   * Stand-down invariant: every caller enters with NO live bearer, so a
   * bearer observed after any await means a competing path (the watcher
   * adopting an externally-written session mid-flight) already established a
   * session - one that may belong to a DIFFERENT user and does not bump the
   * identity generation the `stillWanted` fences watch. Applying or clearing
   * anything past that point would clobber it, so every gate checks both.
   *
   * `startGeneration` is set by startup alone, whose caller holds the boot
   * screen until this resolves: it paints as soon as the rotation answers, and
   * the user is re-checked in the background.
   */
  private async rotateStoredSession(
    stored: StoredCredentials,
    stillWanted: () => boolean,
    trigger: string,
    startGeneration: number | null,
  ): Promise<void> {
    const capturedFact = this.credentialFactFor(stored.user.id, stored.token);
    let rotated: TokenRotateResult;
    try {
      rotated = await this.tokenStore.rotate({
        userId: stored.user.id,
        token: stored.token,
      });
    } catch (error) {
      if (!stillWanted() || this.hasVerifiedSession()) {
        return;
      }
      this.markStoreUnavailable(`${trigger}.rotate`, error);
      return;
    }
    this.recordRotateRevocation(
      rotated,
      stored.user.id,
      stored.token,
      capturedFact,
    );
    if (!stillWanted() || this.hasVerifiedSession()) {
      return;
    }
    appLogger.info("[auth] stored-session rotate outcome", {
      trigger,
      outcome: rotated.outcome,
    });
    const pair = rotatedLivePair(rotated);
    // `commit-failed` can surface a process-wide pending continuation for a
    // *different* user (one main-process store shared across windows). Never
    // adopt a foreign pair into this session.
    if (pair !== null && pair.user.id === stored.user.id) {
      if (await this.paintStartupSession(pair, startGeneration, true)) {
        return;
      }
      // The rotated pair carries only the cached identity; re-validate it
      // (access-only) to mint the full `AuthenticatedUser` the context needs.
      const revalidated = await this.validateToken(pair.token);
      if (!stillWanted() || this.hasVerifiedSession()) {
        return;
      }
      if (revalidated.kind === "valid") {
        // Same deletion race as the recovery path: our locked rotate committed
        // this pair, but an explicit sign-out can land (and delete the file)
        // while the identity probe is in flight.
        if (!(await this.storedSessionStillOnDisk(pair.token))) {
          this.scheduleSessionRecovery(`${trigger}:rotated-pair-superseded`);
          return;
        }
        if (!stillWanted() || this.hasVerifiedSession()) {
          return;
        }
        this.settleSessionRecovery("recovered");
        this.applySignedIn(pair.token, revalidated.user, undefined, null);
        return;
      }
      if (revalidated.kind === "network-error") {
        // The rotated pair is committed on disk; only the identity probe
        // blipped. Admit the local plane on the ROTATED token (the one now on
        // disk, not the stale `stored.token` we came in with) and let the
        // retry re-validate without spending anything.
        this.applyUnverifiedSession({ token: pair.token, user: stored.user });
        this.scheduleSessionRecovery(`${trigger}:post-rotate-network`);
        return;
      }
      // A freshly-rotated pair the server rejects outright: terminal
      // server-side state (epoch revoke / sign-out-everywhere). The cloud
      // session is over, but the epics on this disk are still this user's:
      // hold the local plane rather than tearing it down mid-use. The error
      // copy is what tells them to sign in again.
      this.setLastError(AUTH_ERROR_SESSION_EXPIRED);
      this.applyUnverifiedSession({
        token: pair.token,
        user: stored.user,
        desktopAvatar: null,
      });
      this.setSessionRecoveryTerminallyRejected("session-rejected");
      this.settleSessionRecovery("rotated-pair-rejected");
      return;
    }
    await this.applyUnadoptedStoredRotateOutcome(
      rotated,
      trigger,
      stored,
      startGeneration,
    );
  }

  /**
   * Startup on a shell with no local plane, when the rotation came back
   * without a verdict. That says nothing about the person, and such a shell has no
   * `unverified` state to show, only the sign-in page. So it shows the saved
   * session, which is where a phone resumed offline after its token expired
   * already stands: the recovery loop, the refresh scheduler and the wake
   * listeners retry the rotation, and a definitive refusal ends the session.
   */
  private async holdUnrenewedStartupSession(
    stored: StoredCredentials,
    startGeneration: number | null,
  ): Promise<boolean> {
    if (
      startGeneration === null ||
      this.shellServesLocalPlane() ||
      (await this.applyProvisionalSession(stored, startGeneration, false)) ===
        null
    ) {
      return false;
    }
    // The user behind this session is still unconfirmed, so the rotation that
    // lands re-checks it (`holdsUnconfirmedSession`).
    this.provisionalStoredCredentials = { stored, postRotate: false };
    // The lost reply may be to a rotation authn committed, which it replays
    // for a few seconds only: the recovery loop retries at once.
    this.unrenewedStartupBearer = stored.token;
    this.scheduleSessionRecovery("startup:unrenewed-session");
    return true;
  }

  /**
   * Whether the live session was painted from the saved snapshot and
   * `/api/v3/user` has not confirmed it yet.
   */
  private holdsUnconfirmedSession(): boolean {
    return (
      this.currentProfile?.displayCachedAvatar === true ||
      this.provisionalStoredCredentials !== null
    );
  }

  /**
   * Tail of {@link rotateStoredSession} for every outcome that did NOT yield
   * an adoptable same-user pair: terminal ones settle the recovery loop,
   * transient ones re-arm it.
   */
  private async applyUnadoptedStoredRotateOutcome(
    rotated: TokenRotateResult,
    trigger: string,
    stored: StoredCredentials,
    startGeneration: number | null,
  ): Promise<void> {
    const outcome = rotated.outcome;
    const rejection = rotated.rejection;
    // This switch is where the CREDENTIAL-scoped / ACCOUNT-scoped line is
    // actually enforced; the line itself is stated at the `AuthStatus`
    // definition in `stores/auth/auth-store.ts`. Read it before moving a case
    // across the boundary.
    switch (outcome) {
      case "refresh-rejected-credential": {
        // CREDENTIAL-scoped: a verdict about a TOKEN, not about the account or
        // the person. The file is deliberately KEPT here, and with it the
        // identity that names this machine's local epics - so the person at
        // the keyboard is still who the disk says, and holding the plane
        // grants them nothing they did not already have. A dead credential
        // ends the CLOUD session; it is not grounds to evict someone from data
        // on their own disk that the host serves without asking authn
        // anything. The "session expired" copy (surfaced by
        // `AuthSessionExpiredToastBridge`, which MUST admit `unverified` for
        // exactly this case) is what drives the re-sign-in.
        //
        // This arm is where authn's 400/401 land, INCLUDING a user-initiated
        // "sign out everywhere" (the per-user epoch gate, which answers 401 and
        // stamps `revocation_scope`). A global sign-out is still a statement
        // about tokens, so it holds the plane exactly like an expiry does -
        // what differs is what the user is TOLD, and what an operator reading
        // the log can tell apart: their own sign-out from a fork-suspicious
        // reject. That is what `rejection.revocation` travelled here for.
        appLogger.info("[auth] stored session refresh rejected", {
          trigger,
          scope: "credential",
          revocation: refreshRejectionRevocation(rejection),
        });
        this.setLastError(refreshRejectedCredentialError(rejection));
        this.revokedHeldBearer =
          refreshRejectionRevocation(rejection) === "user-epoch"
            ? stored.token
            : null;
        this.applyUnverifiedSession({
          ...stored,
          desktopAvatar: null,
          ...(refreshRejectionRevocation(rejection) === "user-epoch"
            ? { terminalRevocation: true }
            : {}),
        });
        this.setSessionRecoveryTerminallyRejected("session-rejected");
        this.settleSessionRecovery("refresh-rejected-credential");
        return;
      }
      case "refresh-rejected-account":
        // HOLDS, by product ruling, and it is the one arm on this side of the
        // line that does. The three below are statements about the LOCAL file -
        // no identity remains on disk to hold a plane for. This one is a SERVER
        // verdict about an account whose identity block is still on disk and
        // whose epics are still on it.
        //
        // The deciding argument was enforceability: gating the renderer deletes
        // nothing. The host serves local-homed epics with zero `/api/v3/user`
        // calls and the CLI reads the same files, so refusing to render them
        // inconveniences the legitimate owner and protects nobody. Cloud
        // surfaces stay gated by `authorizesCloudCapability`; the file stays
        // kept, which was never in question.
        //
        // The error is TERMINAL, not an expiry: re-authenticating as the same
        // account cannot succeed. `AUTH_ERROR_ACCOUNT_UNAVAILABLE` is what keeps
        // the copy off "sign in again", and it must reach a surface that renders
        // under `unverified` - see `SignInErrorMessage` and the toast bridge,
        // both of which were keyed on `signed-out` until this arm started
        // holding.
        this.setLastError(AUTH_ERROR_ACCOUNT_UNAVAILABLE);
        this.applyUnverifiedSession({ ...stored, desktopAvatar: null });
        this.setSessionRecoveryTerminallyRejected("account-unavailable");
        this.settleSessionRecovery(outcome);
        return;
      case "user-mismatch":
      case "deleted":
      case "tombstoned":
        await this.requestReconcile();
        return;
      case "lock-busy":
      case "spend-pending":
      case "disk-full":
      case "refresh-network":
      case "applied":
      case "superseded":
      case "commit-failed":
        if (await this.holdUnrenewedStartupSession(stored, startGeneration)) {
          return;
        }
        // Transient. (`applied`/`superseded`/`commit-failed` land here only
        // when the adopt guard declined a null or foreign-user pair from the
        // shared main-process store.)
        this.applyUnverifiedSession(stored);
        this.scheduleSessionRecovery(`${trigger}:${outcome}`);
        return;
    }
  }

  /**
   * Whether a SETTLED, server-confirmed session is live. A method (not a
   * direct field read) so checks that straddle `await`s re-read the CURRENT
   * value - TypeScript's narrowing of the mutable field would otherwise flag
   * (and a reader would misjudge) the re-checks as tautological.
   *
   * Every "someone else established a session, stand down" guard in this class
   * means THIS, not the weaker `hasLiveBearer()`. The two came apart when
   * `unverified` arrived: that state holds a real bearer (read off disk, and
   * genuinely usable for local host work) while holding no verdict at all, so
   * a guard written as `hasLiveBearer()` would read it as a settled session,
   * stand the recovery loop down, and strand the user in a state that can
   * never upgrade itself when the network returns.
   *
   * Derived from the store rather than tracked in a second field on purpose:
   * the store's `status` is already the one authority on which of the four
   * session states is live, and a private mirror of it here could disagree.
   */
  private hasVerifiedSession(): boolean {
    return (
      this.currentBearer !== null &&
      useAuthStore.getState().status === "signed-in"
    );
  }

  /**
   * The bearer for a CLOUD PRODUCT call, or `null` when this session holds no
   * `/api/v3/user` verdict. No method on this class issues a request to authn
   * on a caller's behalf without first clearing this gate.
   *
   * Stated as a gate rather than as "the one place a cloud bearer is read",
   * which would be the tidier claim and is false: {@link fetchUserSessions}
   * clears the gate and then takes its token from
   * {@link captureLiveSessionAuthority}, because its repair path needs the whole
   * authority object to fence a rotation on. A rule about where the token comes
   * from would have to carve that out; a rule about what every caller must clear
   * does not.
   *
   * `unverified` holds a real bearer, read off this machine's disk. That token
   * is the right credential for local, host-served work - the host serves
   * local-homed epics from it without asking authn anything - and it is NOT a
   * capability to act on the account. Nothing has confirmed it is still live,
   * whose it is, or that the account behind it still exists, so a non-null
   * check is not an authorization: it answers "is a string present", which is
   * true for a token revoked an hour ago.
   *
   * WHY THIS IS A METHOD AND NOT A GUARD AT EACH CALLER: eight of the nine
   * callers were unreachable before this change. Admitting the local plane
   * mounted the app shell (`root-route-components.tsx#isStandalone`) and the
   * settings surfaces (`settings-layout.tsx`) under `unverified`, which is what
   * put `devices-sessions-panel`, the hosts panel and
   * `HostCredentialProvisionProvider` in front of a user holding no verdict.
   * The reachability arrived with the admission, so the refusal lives at one
   * decision point rather than as nine copies that can drift apart.
   *
   * DELIBERATELY NOT GATED: every read that serves the auth machinery's OWN
   * recovery - the work of turning `unverified` back into `signed-in` - plus the
   * cross-window projection of what this window holds. Those keep reading
   * `currentBearer` directly. Gating them would remove the only path out of
   * `unverified` and strand the session there permanently, which is the defect
   * `hasVerifiedSession()` exists to prevent, reintroduced one layer down. Today
   * that class is `revalidateCurrentContextOnce`, `rotateLiveSession`, the
   * proactive scheduler's `getToken`, `getCurrentSessionSnapshot`, and the
   * snapshot-ingest comparisons; the class is the rule and the list is examples
   * of it, so a new recovery read belongs outside this gate without amending
   * anything here.
   *
   * `captureLiveSessionAuthority` is the edge worth knowing about: it is NOT
   * gated, because rotation is one of its callers and rotation must keep
   * working while unverified - but it is not exclusively recovery machinery
   * either. A PRODUCT caller that takes its bearer from it therefore has to
   * clear this gate on its own, which is what {@link fetchUserSessions} does.
   * "Serves recovery" is a property of a call site, not of an accessor.
   *
   * A method rather than a field for the same reason as
   * {@link hasVerifiedSession}: callers that straddle an `await` re-read the
   * current value instead of a narrowed snapshot.
   */
  private cloudBearer(): string | null {
    return this.hasVerifiedSession() ? this.currentBearer : null;
  }

  /**
   * Arm (or extend) the background recovery loop. One timer, exponential
   * backoff, generation-fenced: a user sign-in/sign-out that lands while a
   * tick is pending makes the tick a no-op via `isIdentityCurrent`.
   */
  private scheduleSessionRecovery(trigger: string): void {
    if (this.disposed || this.sessionRecoveryTimer !== null) {
      return;
    }
    const delayMs = this.sessionRecoveryDelayMs;
    // Read at each scheduling rather than latched: the ceiling relaxes as soon
    // as the local plane is admitted, and tightens again if that session is
    // ever cleared, without this loop having to be restarted.
    const maxDelayMs =
      useAuthStore.getState().status === "unverified"
        ? SESSION_RECOVERY_ADMITTED_MAX_DELAY_MS
        : SESSION_RECOVERY_MAX_DELAY_MS;
    this.sessionRecoveryDelayMs = Math.min(delayMs * 2, maxDelayMs);
    this.sessionRecoveryAttempt += 1;
    if (trigger !== "recovery:store-unavailable") {
      appLogger.info("[auth] stored-session recovery scheduled", {
        trigger,
        delayMs,
        attempt: this.sessionRecoveryAttempt,
      });
    }
    const generation = this.identityGeneration;
    this.sessionRecoveryTimer = AuthService.scheduleTimeout(() => {
      this.sessionRecoveryTimer = null;
      this.sessionRecoveryInFlight = true;
      void this.runSessionRecovery(generation).finally(() => {
        this.sessionRecoveryInFlight = false;
        if (!this.sessionRecoveryRerunRequested) {
          return;
        }
        this.sessionRecoveryRerunRequested = false;
        // A wake landed mid-probe. Honour it now, from the floor, and only if
        // the state it was about still holds - `runSessionRecovery` may have
        // settled the loop (signed in) or the session may have been cleared
        // while the probe ran, and neither wants a re-arm.
        if (this.disposed || useAuthStore.getState().status !== "unverified") {
          return;
        }
        // REPLACE, never `scheduleSessionRecovery`. The probe that is settling
        // right now has almost always already armed its own ordinary backoff -
        // it schedules on the way out of each failure arm, which happens
        // BEFORE its promise resolves and therefore before this `finally`. So
        // by the time we get here `sessionRecoveryTimer` is non-null, and
        // `scheduleSessionRecovery`'s first line returns early: the wake was
        // recorded, honoured, and then silently dropped, leaving the user
        // `unverified` for up to the full ceiling.
        //
        // Resetting `sessionRecoveryDelayMs` does not rescue it either. The
        // live timeout captured its delay when it was armed; the field only
        // decides what the NEXT arming waits.
        this.replaceScheduledSessionRecovery("wake:deferred-during-probe");
      });
    }, delayMs);
  }

  /**
   * Arm the recovery loop from the FLOOR, displacing any timer already pending.
   *
   * The wake paths' primitive. Both of them mean "the accumulated backoff
   * describes how long authn was unreachable, and this event invalidates that
   * history" - which is a statement `scheduleSessionRecovery` cannot make,
   * because it is single-armed by design: its `sessionRecoveryTimer !== null`
   * guard is what stops overlapping ticks, and a wake path is precisely the
   * caller that must not be deduplicated against a pending tick.
   *
   * A separate method rather than a flag on `scheduleSessionRecovery` so the
   * distinction is a thing a reader (and a test) can hold: "arm if idle" and
   * "arm instead of whatever is pending" are different requests, and the one
   * bug this closes was written as the first while meaning the second.
   */
  private replaceScheduledSessionRecovery(trigger: string): void {
    if (this.disposed) {
      return;
    }
    if (this.sessionRecoveryTimer !== null) {
      AuthService.cancelTimeout(this.sessionRecoveryTimer);
      this.sessionRecoveryTimer = null;
    }
    this.sessionRecoveryDelayMs = SESSION_RECOVERY_INITIAL_DELAY_MS;
    this.scheduleSessionRecovery(trigger);
  }

  /**
   * Network-returned nudge for a session holding the local plane.
   *
   * `online` / OS-resume is the precise event the recovery loop spends its
   * whole life polling FOR, so hearing it directly is strictly better than
   * waiting out a backoff step. It is also what makes the relaxed
   * `SESSION_RECOVERY_ADMITTED_MAX_DELAY_MS` ceiling affordable: the long
   * ceiling covers the case where nothing announces the network's return,
   * while this covers the common case where something does - so a user who
   * regains connectivity upgrades to a real session in about a second rather
   * than sitting at `unverified` for up to five minutes.
   *
   * Scoped to `unverified` deliberately. A signed-in session's wake handling
   * is the refresh scheduler's job (above), and a signed-out one has nothing
   * to recover.
   */
  private nudgeSessionRecoveryOnWake(): void {
    if (this.disposed) {
      return;
    }
    if (useAuthStore.getState().status !== "unverified") {
      return;
    }
    // A network event cannot revive a credential the server has REFUSED. Waking
    // is evidence about the network, and this session did not stop for the
    // network.
    if (this.sessionRecoveryTerminallyRejected) {
      return;
    }
    // A probe is already running. Record the intent and let it re-arm from the
    // floor when it settles - starting a second one here is exactly the overlap
    // we need to avoid, and the running probe is already asking the question this
    // event wants asked.
    if (this.sessionRecoveryInFlight) {
      this.sessionRecoveryRerunRequested = true;
      return;
    }
    // Re-arm from the FLOOR: the accumulated backoff describes how long authn
    // was unreachable, which is exactly the history this event invalidates.
    this.replaceScheduledSessionRecovery("wake:network-returned");
  }

  /** Disarm the loop and reset the backoff - the session state is settled. */
  private settleSessionRecovery(reason: string): void {
    if (this.sessionRecoveryTimer !== null) {
      AuthService.cancelTimeout(this.sessionRecoveryTimer);
      this.sessionRecoveryTimer = null;
    }
    if (this.sessionRecoveryAttempt > 0) {
      appLogger.info("[auth] stored-session recovery settled", { reason });
    }
    this.sessionRecoveryDelayMs = SESSION_RECOVERY_INITIAL_DELAY_MS;
    this.sessionRecoveryAttempt = 0;
    // A wake deferred during the probe that is settling right now must not
    // re-arm a loop this call just stood down.
    this.sessionRecoveryRerunRequested = false;
  }

  private isProvisionalRetryStillRelevant(pending: {
    readonly stored: StoredCredentials;
    readonly startGeneration: number;
    readonly credentialGeneration: number;
  }): boolean {
    return (
      this.isIdentityCurrent(pending.startGeneration) &&
      this.currentBearerIs(pending.stored.token) &&
      this.getCredentialGeneration() === pending.credentialGeneration &&
      this.holdsUnconfirmedSession()
    );
  }

  private scheduleProvisionalValidationRetry(
    pending: ProvisionalValidationPending,
  ): void {
    if (this.disposed || this.provisionalValidationTimer !== null) {
      return;
    }
    this.provisionalValidationPending = pending;
    const delayMs = this.provisionalValidationDelayMs;
    this.provisionalValidationDelayMs = Math.min(
      delayMs * 2,
      SESSION_RECOVERY_ADMITTED_MAX_DELAY_MS,
    );
    this.provisionalValidationTimer = AuthService.scheduleTimeout(() => {
      this.provisionalValidationTimer = null;
      const current = this.provisionalValidationPending;
      if (
        current === null ||
        this.disposed ||
        !this.isProvisionalRetryStillRelevant(current)
      ) {
        this.clearProvisionalValidationRetry();
        return;
      }
      if (this.isInteractiveAttemptInFlight()) {
        this.deferProvisionalValidation(current);
        return;
      }
      this.runProvisionalValidation(
        current,
        "[auth] provisional session validation retry threw",
      );
    }, delayMs);
  }

  private replaceProvisionalValidationRetry(
    pending: ProvisionalValidationPending,
  ): void {
    if (this.disposed) {
      return;
    }
    if (this.provisionalValidationTimer !== null) {
      AuthService.cancelTimeout(this.provisionalValidationTimer);
      this.provisionalValidationTimer = null;
    }
    this.provisionalValidationDelayMs = SESSION_RECOVERY_INITIAL_DELAY_MS;
    this.scheduleProvisionalValidationRetry(pending);
  }

  private deferProvisionalValidation(
    pending: ProvisionalValidationPending,
  ): void {
    if (this.disposed) {
      return;
    }
    if (this.provisionalValidationTimer !== null) {
      AuthService.cancelTimeout(this.provisionalValidationTimer);
      this.provisionalValidationTimer = null;
    }
    this.provisionalValidationPending = pending;
    this.provisionalValidationDelayMs = SESSION_RECOVERY_INITIAL_DELAY_MS;
    this.provisionalValidationRerunRequested = false;
  }

  private resumeDeferredProvisionalValidation(): void {
    if (
      this.disposed ||
      this.isInteractiveAttemptInFlight() ||
      this.provisionalValidationInFlightRunId !== null ||
      this.provisionalValidationTimer !== null
    ) {
      return;
    }
    const pending = this.provisionalValidationPending;
    if (pending === null || !this.isProvisionalRetryStillRelevant(pending)) {
      return;
    }
    this.runProvisionalValidation(
      pending,
      "[auth] deferred provisional session validation threw",
    );
  }

  private activeRevalidationFor(
    expected: OpenFrameBearerSource,
    generation: number,
  ): Promise<LiveRevalidationOutcome | null> | null {
    return this.currentRevalidation !== null &&
      this.currentRevalidationBearer === expected &&
      this.currentRevalidationGeneration === generation
      ? this.currentRevalidation
      : null;
  }

  private runProvisionalValidation(
    pending: ProvisionalValidationPending,
    logMessage: string,
  ): void {
    // Authn refuses an expired bearer whatever the account, so that answer
    // would be no verdict on it. Renew it: adopting the new pair checks that.
    if (this.hasLapsed(pending.stored.token)) {
      void this.forceRefresh();
      return;
    }
    if (pending.postRotate) {
      this.startTrackedPostRotateValidation(pending, logMessage);
      return;
    }
    const expected = this.contextProvider.current()?.credentials ?? null;
    const active =
      expected !== null
        ? this.activeRevalidationFor(expected, pending.startGeneration)
        : null;
    if (active !== null) {
      this.ensureProvisionalRetryAfterActiveRevalidation(active, pending);
      return;
    }
    void this.settleProvisionalSession(
      pending.stored,
      pending.provisionalUserId,
      pending.startGeneration,
      false,
    ).catch((error: unknown) => {
      appLogger.warn(logMessage, {
        error: describeLogError(error),
      });
    });
  }

  private noteRotatedBearer(bearer: string): void {
    if (this.expiredOnArrival?.bearer === bearer || !hasExpired(bearer)) return;
    const expiresAtMs = readAccessTokenExpiryMs(bearer);
    const issuedAt = readHostTokenOrderClaims(bearer)?.issuedAtSeconds;
    // With no lifetime to go by, the wall clock decides, which errs to renewal.
    if (expiresAtMs === null || issuedAt === undefined) return;
    this.expiredOnArrival = {
      bearer,
      lifetimeMs: expiresAtMs - issuedAt * 1000,
      at: Date.now(),
      monotonicAt: performance.now(),
    };
  }

  private hasLapsed(bearer: string): boolean {
    const arrival = this.expiredOnArrival;
    if (arrival?.bearer !== bearer) return hasExpired(bearer);
    // `Date.now()` counts through a phone's sleep and `performance.now()`
    // ignores a corrected wall clock. Neither does both, so take the longer:
    // too long only renews early.
    const elapsedMs = Math.max(
      Date.now() - arrival.at,
      performance.now() - arrival.monotonicAt,
    );
    return elapsedMs >= arrival.lifetimeMs;
  }

  private ensureProvisionalRetryAfterActiveRevalidation(
    active: Promise<LiveRevalidationOutcome | null>,
    pending: ProvisionalValidationPending,
  ): void {
    void active
      .catch(() => undefined)
      .finally(() => {
        if (
          this.disposed ||
          this.provisionalValidationTimer !== null ||
          !this.isProvisionalRetryStillRelevant(pending)
        ) {
          return;
        }
        if (this.isInteractiveAttemptInFlight()) {
          this.deferProvisionalValidation(pending);
          return;
        }
        this.scheduleProvisionalValidationRetry(pending);
      });
  }

  private startTrackedPostRotateValidation(
    pending: ProvisionalValidationPending,
    logMessage: string,
  ): void {
    const expected = this.contextProvider.current()?.credentials ?? null;
    if (expected === null) {
      return;
    }
    const active = this.activeRevalidationFor(
      expected,
      pending.startGeneration,
    );
    if (active !== null) {
      this.ensureProvisionalRetryAfterActiveRevalidation(active, pending);
      return;
    }
    const tracked = this.validateRotatedLiveBearer(
      pending.stored,
      pending.provisionalUserId,
      pending.startGeneration,
      true,
    ).finally(() => {
      if (this.currentRevalidation === tracked) {
        this.currentRevalidation = null;
        this.currentRevalidationBearer = null;
        this.currentRevalidationGeneration = null;
      }
      if (this.currentProvisionalPostRotateRevalidation === tracked) {
        this.currentProvisionalPostRotateRevalidation = null;
      }
    });
    this.currentRevalidation = tracked;
    this.currentRevalidationBearer = expected;
    this.currentRevalidationGeneration = pending.startGeneration;
    this.currentProvisionalPostRotateRevalidation = tracked;
    void tracked.catch((error: unknown) => {
      appLogger.warn(logMessage, {
        error: describeLogError(error),
      });
    });
  }

  private rearmProvisionalValidationIfNeeded(generation: number): void {
    if (
      this.disposed ||
      this.currentProfile === null ||
      this.currentBearer === null ||
      this.provisionalStoredCredentials === null ||
      this.provisionalStoredCredentials.stored.token !== this.currentBearer ||
      !this.isIdentityCurrent(generation)
    ) {
      return;
    }
    const pending = {
      stored: this.provisionalStoredCredentials.stored,
      provisionalUserId: this.currentProfile.userId,
      startGeneration: generation,
      credentialGeneration: this.getCredentialGeneration(),
      postRotate: this.provisionalStoredCredentials.postRotate,
    };
    if (this.isInteractiveAttemptInFlight()) {
      this.deferProvisionalValidation(pending);
    } else {
      this.scheduleProvisionalValidationRetry(pending);
    }
  }

  private nudgeProvisionalValidationOnWake(): void {
    if (this.disposed || this.isInteractiveAttemptInFlight()) {
      return;
    }
    const pending = this.provisionalValidationPending;
    if (pending === null || !this.isProvisionalRetryStillRelevant(pending)) {
      return;
    }
    if (this.provisionalValidationInFlightRunId !== null) {
      this.provisionalValidationRerunRequested = true;
      return;
    }
    this.replaceProvisionalValidationRetry(pending);
  }

  private applyDeferredPostRotateRejection(): boolean {
    const deferred = this.deferredPostRotateRejection;
    this.deferredPostRotateRejection = null;
    if (
      deferred === null ||
      this.disposed ||
      !this.isIdentityCurrent(deferred.generation) ||
      !this.currentBearerIs(deferred.token) ||
      this.getCredentialGeneration() !== deferred.credentialGeneration
    ) {
      return false;
    }
    this.setLastError(AUTH_ERROR_SESSION_EXPIRED);
    this.demoteLiveSessionOnTerminalVerdict(deferred.token, "session-rejected");
    return true;
  }

  private clearProvisionalValidationRetry(): void {
    // Advance the run epoch only when a provisional run is actually in flight:
    // steady-state `/api/v3/user` revalidations call this on every valid read,
    // and bumping an enumerable counter unconditionally churns structural query
    // hashes (`authQueryKeys.user(auth)`) in QueryClients using the default hash.
    if (this.provisionalValidationInFlightRunId !== null) {
      this.provisionalValidationRunId += 1;
      this.provisionalValidationInFlightRunId = null;
    }
    const invalidated = this.currentProvisionalPostRotateRevalidation;
    this.currentProvisionalPostRotateRevalidation = null;
    if (invalidated !== null && this.currentRevalidation === invalidated) {
      this.currentRevalidation = null;
      this.currentRevalidationBearer = null;
      this.currentRevalidationGeneration = null;
    }
    if (this.provisionalValidationTimer !== null) {
      AuthService.cancelTimeout(this.provisionalValidationTimer);
      this.provisionalValidationTimer = null;
    }
    this.provisionalValidationDelayMs = SESSION_RECOVERY_INITIAL_DELAY_MS;
    this.provisionalValidationPending = null;
    this.provisionalValidationRerunRequested = false;
    this.deferredPostRotateRejection = null;
  }

  /**
   * One recovery tick: re-read the file, validate access-only, and either
   * adopt, spend through the locked rotate, or re-arm. Stands down for a live
   * session, an interactive attempt, or an emptied file.
   */
  private async runSessionRecovery(generation: number): Promise<void> {
    if (!this.isIdentityCurrent(generation)) {
      return;
    }
    if (this.hasVerifiedSession()) {
      if (this.currentBearer === this.unrenewedStartupBearer) {
        await this.retryUnrenewedSession();
        return;
      }
      this.settleSessionRecovery("already-signed-in");
      return;
    }
    if (
      this.activeAttempt !== null ||
      useAuthStore.getState().status === "signing-in"
    ) {
      // Never race an interactive sign-in; its success settles the loop via
      // `applySignedIn`, its failure leaves the next tick to try again.
      this.scheduleSessionRecovery("recovery:interactive-attempt");
      return;
    }
    // A failed superseded-save undo left a stale pair durable. Complete that
    // conditional delete BEFORE reading anything to adopt — otherwise this
    // very loop would validate and re-adopt the zombie the fence dropped.
    if (await this.pendingUndoBlocksAdoption("recovery")) {
      return;
    }
    let stored: StoredCredentials | null;
    try {
      stored = await this.readTokenStore("recovery.get", () =>
        this.isIdentityCurrent(generation),
      );
    } catch {
      if (!this.isIdentityCurrent(generation)) {
        return;
      }
      this.scheduleSessionRecovery("recovery:store-unavailable");
      return;
    }
    if (stored === null || stored.token.length === 0) {
      this.acknowledgeMissingCredential(
        this.clearUnclassifiedOnEmptyRecovery(generation),
      );
      this.settleSessionRecovery("no-stored-session");
      return;
    }
    if (!this.isIdentityCurrent(generation) || this.hasVerifiedSession()) {
      return;
    }
    const outcome = await this.validateToken(stored.token);
    if (!this.isIdentityCurrent(generation) || this.hasVerifiedSession()) {
      return;
    }
    await this.applyRecoveryValidationOutcome(stored, outcome, generation);
  }

  /**
   * A recovery tick for the session {@link holdUnrenewedStartupSession} holds:
   * renew its bearer, and re-arm while it is still the one on screen.
   */
  private async retryUnrenewedSession(): Promise<void> {
    await this.forceRefresh();
    if (this.currentBearer === this.unrenewedStartupBearer) {
      this.scheduleSessionRecovery("recovery:unrenewed-session");
      return;
    }
    // A store fault inside the renewal signs the window out and arms this
    // same loop, which settling would cancel.
    if (this.hasVerifiedSession()) this.settleSessionRecovery("recovered");
  }

  /**
   * Tail of {@link runSessionRecovery}, once `validateToken` has answered.
   *
   * Extracted for the same reason as {@link adoptRecoveredStoredSession}: the
   * recovery tick has to stay under the complexity ceiling, and the two
   * pending-undo re-checks here are branches it cannot afford inline. They
   * live together because they answer one question at two exits - whether the
   * pair this tick read is still the pair the store means to serve.
   */
  private async applyRecoveryValidationOutcome(
    stored: StoredCredentials,
    outcome: ValidationOutcome,
    generation: number,
  ): Promise<void> {
    if (outcome.kind === "valid") {
      await this.adoptRecoveredStoredSession(stored, outcome.user, generation);
      return;
    }
    if (outcome.kind === "network-error") {
      // No verdict is no reason to spend: re-validate on the next tick. Only
      // a REJECTED verdict authorizes the locked rotate - otherwise a
      // half-reachable authn (identity probe down, refresh up) would rotate
      // the freshly-committed pair again on every tick, burning one refresh
      // generation per backoff step for pairs it can never validate.
      //
      // Admit the local plane here too, not just at startup: this tick is
      // also reached from a store fault and from a reconcile blip, and the
      // user is equally entitled to their own disk in all three.
      //
      // "Their own disk" is the premise, so the undo fence is re-checked
      // here for the same reason the valid branch re-checks it: the entry
      // fence ran BEFORE `validateToken`, and an undo that registered during
      // that round trip means the pair we read is a write that lost and has
      // not finished losing. Admitting the local plane on it would project
      // another identity's bearer and profile - violating this arm's policy
      // while wearing its words.
      if (this.pendingUndoTokens.size > 0) {
        this.scheduleSessionRecovery("recovery:validate-network-pending-undo");
        return;
      }
      this.applyUnverifiedSession(stored);
      this.scheduleSessionRecovery("recovery:validate-network");
      return;
    }
    // Same re-check BEFORE the spend. `rotateStoredSession` performs the
    // locked rotate, so a pending-undo zombie here is not a wrong session but
    // an irreversible server-side act on a credential we have already decided
    // we do not own - and against rotation-replay controls, spending a
    // superseded refresh token can burn the whole refresh family.
    if (this.pendingUndoTokens.size > 0) {
      this.scheduleSessionRecovery("recovery:rotate-pending-undo");
      return;
    }
    await this.rotateStoredSession(
      stored,
      () => this.isIdentityCurrent(generation),
      "recovery",
      null,
    );
  }

  /**
   * Tail of {@link runSessionRecovery} for a stored session the server just
   * called valid: confirm the file still holds it, then sign in. Extracted so
   * the recovery tick stays under the complexity ceiling.
   */
  private async adoptRecoveredStoredSession(
    stored: StoredCredentials,
    user: AuthenticatedUser,
    generation: number,
  ): Promise<void> {
    if (!(await this.storedSessionStillOnDisk(stored.token))) {
      // A sign-out (or a sibling rotation) landed while `/user` was in flight.
      // Re-arm rather than settle: if the file is gone the next tick reads null
      // and settles on `no-stored-session`; if it was rotated the next tick
      // adopts the CURRENT pair.
      this.scheduleSessionRecovery("recovery:stored-session-superseded");
      return;
    }
    if (!this.isIdentityCurrent(generation) || this.hasVerifiedSession()) {
      return;
    }
    // Same adoption-time fence re-check as the reconcile tail: an undo that
    // registered while this tick's validation was in flight must win.
    if (this.pendingUndoTokens.size > 0) {
      this.scheduleSessionRecovery("recovery:pending-undo");
      return;
    }
    this.settleSessionRecovery("recovered");
    this.applySignedIn(stored.token, user, undefined, null);
  }

  private shouldStopStartFlow(startGeneration: number): boolean {
    return (
      this.disposed ||
      this.authResolvedDuringStart ||
      startGeneration !== this.identityGeneration
    );
  }

  private isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * True while `generation` is still the live identity transition (and the
   * service is not disposed). Async credential tails capture the generation
   * before their first await and re-check through this after each one, so a
   * newer `signIn()` / `signOut()` / `dispose()` always wins over an
   * already-started save/rotate/provision. A direct bot write's caller fences
   * its own later steps the same way (`lib/auth/press-sign-in.ts`).
   */
  isIdentityCurrent(generation: number): boolean {
    return !this.disposed && generation === this.identityGeneration;
  }

  /**
   * Re-read the file and confirm it still carries `token` before an AUTOMATIC
   * path adopts it into a signed-in UI.
   *
   * The generation fences cannot cover this. `identityGeneration` moves only on
   * a LOCAL `signIn`/`signOut`/`dispose`; an external mutation - most
   * importantly another slot's explicit sign-out, which deletes the shared file
   * for the whole machine by design - arrives through the watcher and reconcile,
   * which deliberately leave it alone. So a deletion that lands while our
   * `/user` probe is in flight leaves every fence intact: the UI is already
   * signed out (nothing to clear, no bearer installed), and the stale token is
   * still valid server-side for hours. Adopting it would resurrect a session
   * the user explicitly ended, with no further file event to correct it.
   *
   * A read fault answers "not current": refusing to adopt is recoverable (the
   * loop retries), adopting a session that is gone is not.
   */
  private async storedSessionStillOnDisk(token: string): Promise<boolean> {
    const generation = this.identityGeneration;
    try {
      const latest = await this.readTokenStore("verify.get", () =>
        this.isIdentityCurrent(generation),
      );
      return latest !== null && latest.token === token;
    } catch {
      return false;
    }
  }

  private isExpectedBearerCurrent(expected: OpenFrameBearerSource): boolean {
    const current = this.contextProvider.current();
    return (
      current !== null &&
      current.credentials === expected &&
      !current.credentials.isReleased
    );
  }

  private isExpectedBearerLive(
    expected: OpenFrameBearerSource,
    generation: number,
  ): boolean {
    return (
      this.isIdentityCurrent(generation) &&
      this.isExpectedBearerCurrent(expected)
    );
  }

  private captureLiveSessionAuthority(): LiveSessionAuthority | null {
    const ctx = this.contextProvider.current();
    const bearer = this.currentBearer;
    if (ctx === null || ctx.credentials.isReleased || bearer === null) {
      return null;
    }
    return {
      credentials: ctx.credentials,
      userId: ctx.identity.userId,
      bearer,
      generation: this.identityGeneration,
    };
  }

  private isLiveSessionAuthority(expected: LiveSessionAuthority): boolean {
    const ctx = this.contextProvider.current();
    return (
      !this.disposed &&
      this.identityGeneration === expected.generation &&
      ctx !== null &&
      ctx.identity.userId === expected.userId &&
      ctx.credentials === expected.credentials &&
      !ctx.credentials.isReleased &&
      this.currentBearer === expected.bearer
    );
  }

  private isCloudAuthorizedAuthority(expected: LiveSessionAuthority): boolean {
    const ctx = this.contextProvider.current();
    return (
      this.isLiveSessionAuthority(expected) &&
      this.hasVerifiedSession() &&
      ctx?.cloudAuthorized === true
    );
  }

  private captureCloudAuthorizedSessionAuthority(
    expected: SessionPrincipal,
  ): LiveSessionAuthority | null {
    if (
      !this.hasVerifiedSession() ||
      this.contextProvider.current()?.cloudAuthorized !== true
    ) {
      return null;
    }
    return this.captureUpdatedSessionAuthority(expected);
  }

  private captureUpdatedSessionAuthority(
    expected: SessionPrincipal,
  ): LiveSessionAuthority | null {
    const current = this.captureLiveSessionAuthority();
    if (
      current === null ||
      current.generation !== expected.generation ||
      current.userId !== expected.userId ||
      current.credentials !== expected.credentials
    ) {
      return null;
    }
    return current;
  }

  /**
   * Primary (and only) interactive sign-in: the OAuth 2.0 Device Authorization
   * Grant (RFC 8628). `beginAttempt` first supersedes any in-flight attempt (a
   * stalled retry the user is abandoning) - aborting it and cancelling its
   * main-process device poll - so a stale poll resolving later is dropped by
   * epoch. The shell's privileged process owns `/device/authorize` + the
   * `/device/token` poll loop (CORS-safe, survives renderer close/sleep); the
   * terminal `authorized` outcome arrives via `session.onResult` and converges
   * on the SAME `applyTokenInternal` tail a rehydrated token uses. Sign-in
   * completes from the poll alone - the browser-return deep link only nudges the
   * poll to fire sooner (see `handleReturnSignal`) and never delivers a token.
   */
  async signIn(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.advanceIdentityGeneration();
    // Explicit user intent replaces the automatic loop: a pending recovery
    // tick would only race the attempt (it stands down, but its timer would
    // fire a stale no-op). A failed attempt re-arms recovery (applyFailure);
    // a successful one settles it again (applySignedIn).
    this.settleSessionRecovery("interactive-attempt");
    this.clearProvisionalValidationRetry();
    this.clearReconcileRetry();
    this.setLastError(null);
    const attempt = this.beginAttempt();
    useAuthStore.getState().setSigningIn("device");
    this.runnerHost.beginAuthAttempt();
    let session: DeviceFlowSession | null;
    try {
      session = await this.runnerHost.deviceFlow.start();
    } catch {
      // A rejected `start()` (host/IPC failure) must route to the SAME
      // launch-failed cleanup as a `null` return - otherwise the UI stays stuck
      // in `signing-in` with a live attempt that never settles. Guard on the
      // attempt still being current so a superseded/disposed attempt is left
      // alone.
      if (this.activeAttempt === attempt) {
        this.activeAttempt = null;
        if (this.starting) {
          this.authResolvedDuringStart = true;
        }
        this.applyFailure(AUTH_ERROR_LAUNCH_FAILED);
      }
      return;
    }
    if (this.isDisposed()) {
      session?.cancel();
      return;
    }
    // A newer attempt may have superseded this one while `/device/authorize`
    // was in flight - drop the session rather than adopt it.
    if (this.activeAttempt !== attempt) {
      session?.cancel();
      return;
    }
    if (session === null) {
      // `/device/authorize` failed (network/5xx) or the shell has no device
      // backend. Fail like a launch failure so the UI shows a retry CTA.
      this.activeAttempt = null;
      if (this.starting) {
        this.authResolvedDuringStart = true;
      }
      this.applyFailure(AUTH_ERROR_LAUNCH_FAILED);
      return;
    }
    attempt.deviceSession = session;
    const authorization = session.authorization;
    this.setDeviceProgress({
      userCode: authorization.userCode,
      verificationUri: authorization.verificationUri,
      verificationUriComplete: authorization.verificationUriComplete,
      expiresAtMs: Date.now() + authorization.expiresInSeconds * 1000,
      phase: "waiting-approval",
    });
    // The attempt times out at the `device_code` TTL (`expires_in`); the handler
    // is epoch-scoped so a superseded attempt's timer can't kill a newer one.
    // This is a backstop - the controller also emits a terminal `expired`.
    this.scheduleAttemptTimeout(
      attempt.epoch,
      authorization.expiresInSeconds * 1000,
    );
    // Best-effort: open the pre-filled verification page so the user does not
    // have to type the code. Failure is non-fatal (the code + URI are shown).
    void this.runnerHost
      .openExternalLink(authorization.verificationUriComplete)
      .catch(() => {});
    attempt.resultDisposable = session.onResult((result) => {
      void this.finalizeDeviceResult(result, attempt.epoch);
    });
  }

  signOut(): Promise<boolean> {
    return this.finishSignOut(true, this.currentBearer ?? undefined);
  }

  /** Keep this confirmation and its retries on the same sign-in. */
  prepareSignOut(): () => Promise<boolean> {
    const bearer = this.currentBearer;
    return () => {
      if (!sameSignInSession(bearer, this.currentBearer))
        return Promise.resolve(true);
      return bearer === null ? this.finishSignOut(true, null) : this.signOut();
    };
  }

  prepareSessionRevocation(familyId: string | null): {
    readonly isCurrent: () => boolean;
    readonly confirmRevoked: () => void;
    readonly finishSignOut: () => Promise<boolean>;
  } {
    const bearer = this.currentBearer;
    const accountId = this.currentProfile?.userId ?? null;
    const fact = this.localCredentialRemoval;
    const generation = this.identityGeneration;
    const matched =
      familyId === null ||
      (bearer !== null && readAccessTokenFamilyId(bearer) === familyId);
    const confirmRevoked = (): void => {
      if (accountId === null) return;
      if (matched && bearer !== null) fact?.markRevoked();
      const liveBearer = this.currentBearer;
      if (
        familyId !== null &&
        this.localCredentialRemoval?.matchesKnownFamily(accountId, familyId) ===
          true
      )
        this.localCredentialRemoval.markRevoked();
      if (
        this.liveSessionIsRevocationTarget(
          accountId,
          familyId,
          bearer,
          liveBearer,
        )
      )
        this.localCredentialRemoval?.markRevoked();
      else if (familyId !== null && !matched)
        this.invalidateUnmatchedFamilyEvidence(accountId, familyId, fact);
    };
    return {
      isCurrent: () =>
        bearer !== null &&
        !this.isDisposed() &&
        this.identityGeneration === generation &&
        this.currentBearer === bearer,
      confirmRevoked,
      finishSignOut: () =>
        matched ? this.finishSignOut(false, bearer) : Promise.resolve(true),
    };
  }

  /** The live session is the one a revocation of `familyId` (or of `bearer`) ended. */
  private liveSessionIsRevocationTarget(
    accountId: string,
    familyId: string | null,
    bearer: string | null,
    liveBearer: string | null,
  ): boolean {
    if (this.currentProfile?.userId !== accountId || liveBearer === null)
      return false;
    return familyId === null
      ? bearer !== null && sameSignInSession(bearer, liveBearer)
      : readAccessTokenFamilyId(liveBearer) === familyId;
  }

  /** A revoked family this account's live fact never knew leaves its clean evidence unproven. */
  private invalidateUnmatchedFamilyEvidence(
    accountId: string,
    familyId: string,
    fact: LocalCredentialRemoval | null,
  ): void {
    const live = this.localCredentialRemoval;
    if (
      live?.belongsToAccount(accountId) === true &&
      !live.matchesKnownFamily(accountId, familyId) &&
      (fact === null || !fact.sameIssueIdentity(live))
    )
      live.invalidateCleanEvidence();
  }

  private async finishSignOut(
    endServerSession: boolean,
    expectedToken: string | null | undefined,
  ): Promise<boolean> {
    if (this.isDisposed()) return false;
    if (
      expectedToken !== undefined &&
      !sameSignInSession(expectedToken, this.currentBearer)
    )
      return true;
    // Invalidate any sign-in finalization that already passed its epoch fence
    // and is now awaiting its token save - the sign-out wins.
    const priorStatus = useAuthStore.getState().status;
    const priorBearer = this.currentBearer;
    const priorAccountId = this.currentProfile?.userId ?? null;
    const operation = this.beginLocalSignOut();
    const cancelling = this.pendingSignInToCancel();
    const accountId = this.signOutAccountId(cancelling);
    this.pendingSignIn = null;
    try {
      this.advanceIdentityGeneration();
      const generation = this.identityGeneration;
      // Stop the proactive refresh timer up front so a timer firing during the
      // delete can't race a `rotate` against the credential removal; the
      // recovery loop stands down for the same reason (explicit intent settles
      // it - nothing to recover after a deliberate sign-out).
      this.refreshScheduler.stop();
      this.clearProvisionalValidationRetry();
      this.settleSessionRecovery("explicit-sign-out");
      this.clearReconcileRetry();
      this.clearPendingTimeout();
      // Tear down any in-flight attempt: abort it and cancel its main-process
      // device poll so no ~10-minute poll leaks.
      this.discardActiveAttempt();
      return await this.commitSignOut({
        accountId,
        pendingToken: cancelling?.token ?? null,
        authnBaseUrl: endServerSession ? this.runnerHost.authnBaseUrl : null,
        expectedToken,
        generation,
        priorStatus,
        priorBearer,
        priorAccountId,
        operation,
        allowRetentionCheck: endServerSession,
      });
    } finally {
      if (operation !== null) {
        if (!operation.classified) operation.fact.record("unknown");
        operation.fact.end();
      }
    }
  }

  /** Open the live removal fact's sign-out window, if there is a fact. */
  private beginLocalSignOut(): LocalSignOutOperation | null {
    const fact = this.localCredentialRemoval;
    if (fact === null) return null;
    fact.begin();
    return { fact, classified: false };
  }

  /** The pending sign-in this sign-out cancels: the live one, or one still being attempted. */
  private pendingSignInToCancel(): PendingSignIn | null {
    const pending = this.pendingSignIn;
    return pending !== null &&
      (pending.token === this.currentBearer || this.activeAttempt !== null)
      ? pending
      : null;
  }

  private signOutAccountId(cancelling: PendingSignIn | null): string | null {
    return (
      cancelling?.accountId ??
      this.currentProfile?.userId ??
      this.localPreferenceAccount?.accountId ??
      null
    );
  }

  private async commitSignOut(commit: SignOutCommit): Promise<boolean> {
    const {
      accountId,
      pendingToken,
      expectedToken,
      generation,
      priorStatus,
      priorBearer,
      operation,
    } = commit;
    const deletion = await this.deleteForSignOut(
      accountId,
      pendingToken,
      commit.authnBaseUrl,
      expectedToken,
    );
    if (operation !== null && deletion.kind !== "error") {
      // Kept, absent and pending-sign-in cancellation do not prove that this
      // particular prior session survived or was removed.
      operation.fact.record(
        removedPriorSession(deletion, commit) ? "removed" : "unknown",
      );
      operation.classified = true;
    }
    if (this.isDisposed()) {
      return false;
    }
    if (deletion.kind === "kept") {
      const sameSession =
        deletion.credentials !== null &&
        sameSignInSession(priorBearer, deletion.credentials.token);
      if (this.isIdentityCurrent(generation)) {
        await this.requestReconcile();
        if (sameSession) {
          this.rearmProvisionalValidationIfNeeded(generation);
        }
      }
      return (
        pendingToken === null &&
        deletion.blockedByPendingSignIn !== true &&
        !sameSession
      );
    }
    if (!this.isIdentityCurrent(generation)) return pendingToken === null;
    if (
      pendingToken === null &&
      this.currentBearer !== null &&
      !sameSignInSession(priorBearer, this.currentBearer)
    )
      return true;
    if (deletion.kind === "error") {
      this.restoreAfterFailedSignOut(priorStatus, deletion.error, generation);
      this.startRetentionCheck(commit);
      return false;
    }
    this.applySignOutRemoval(deletion, pendingToken !== null);
    this.setLastError(null);
    // Drop any in-flight reconcile that raced the delete chain (a superseded
    // finalization's signIn may have re-written the file and notified before
    // delete landed; its adopt must not resurrect signed-in after we cleared).
    this.reconcileGeneration += 1;
    return true;
  }

  private deleteForSignOut(
    accountId: string | null,
    pendingToken: string | null,
    authnBaseUrl: string | null,
    expectedToken: string | null | undefined,
  ): Promise<SignOutDeletion> {
    return (
      accountId === null
        ? this.tokenStore
            .delete(authnBaseUrl, expectedToken)
            .then<AccountCredentialDeletion | { kind: "unscoped" }>((outcome) =>
              outcome === "kept"
                ? { kind: "kept", credentials: null }
                : { kind: "unscoped" },
            )
        : this.tokenStore.deleteIfAccount(
            accountId,
            pendingToken,
            authnBaseUrl,
            expectedToken,
          )
    ).catch((error: unknown) => ({ kind: "error" as const, error }));
  }

  /**
   * After a refused delete, a fact not yet classified waits for the exact
   * file read when the prior session still looks live.
   */
  private startRetentionCheck(commit: SignOutCommit): void {
    const { operation, priorBearer, priorAccountId, generation } = commit;
    if (
      !commit.allowRetentionCheck ||
      operation === null ||
      !retentionUnclassified(operation.fact.outcome) ||
      commit.pendingToken !== null ||
      priorBearer === null ||
      priorAccountId === null ||
      commit.accountId !== priorAccountId
    )
      return;
    const retained: RetainedSession = {
      priorBearer,
      priorAccountId,
      generation,
    };
    if (!this.retainedSessionLive(operation.fact, retained)) return;
    // A lost acknowledgement can look like a rejection. The UI's failed
    // sign-out returns now; only this fact waits for the exact file read.
    const owner = operation.fact.startVerification();
    operation.classified = true;
    if (owner === null) operation.fact.record("unknown");
    else
      void this.verifyRetainedLocalCredential(operation.fact, owner, retained);
  }

  /** The prior session is still the live, presented one for this fact. */
  private retainedSessionLive(
    fact: LocalCredentialRemoval,
    { priorBearer, priorAccountId, generation }: RetainedSession,
  ): boolean {
    const state = useAuthStore.getState();
    return (
      this.isIdentityCurrent(generation) &&
      this.localCredentialRemoval === fact &&
      this.currentProfile?.userId === priorAccountId &&
      state.contextMetadata?.userId === priorAccountId &&
      (state.status === "signed-in" || state.status === "unverified") &&
      sameSignInSession(priorBearer, this.currentBearer)
    );
  }

  private async verifyRetainedLocalCredential(
    fact: LocalCredentialRemoval,
    owner: object,
    retained: RetainedSession,
  ): Promise<void> {
    const { priorBearer, priorAccountId, generation } = retained;
    try {
      const latest = await this.readTokenStore("verify.get", () =>
        this.isIdentityCurrent(generation),
      );
      const stored =
        latest !== null &&
        latest.token === priorBearer &&
        latest.user.id === priorAccountId;
      if (stored && this.retainedSessionLive(fact, retained))
        fact.finishVerification(owner, "retained");
      else fact.finishVerification(owner, "unknown");
    } catch {
      fact.finishVerification(owner, "unknown");
    }
  }

  private applySignOutRemoval(
    removed:
      | Exclude<AccountCredentialDeletion, { kind: "kept" }>
      | { kind: "unscoped" },
    cancelledPending: boolean,
  ): void {
    if (removed.kind === "unscoped") {
      this.applySignedOut("retired", true);
    } else if (removed.kind === "absent" || cancelledPending) {
      this.applySignedOut("unclassified", false);
    } else if (!this.tokenStore.retiresAccountsInMain) {
      this.retireLocalAccount(removed.accountId, true);
    }
  }

  private restoreAfterFailedSignOut(
    priorStatus: AuthStatus,
    error: unknown,
    generation: number,
  ): void {
    appLogger.warn(
      "[auth] sign-out could not delete the credentials file; staying signed in",
      { error: describeLogError(error) },
    );
    if (priorStatus === "unverified") {
      if (!this.sessionRecoveryTerminallyRejected) {
        this.scheduleSessionRecovery("sign-out-delete-failed");
      }
      return;
    }
    // Resume refresh so it can observe the server verdict after a failed delete.
    this.refreshScheduler.start();
    this.rearmProvisionalValidationIfNeeded(generation);
  }

  private acknowledgeMissingCredential(clearUnclassified: boolean): void {
    if (
      !this.tokenStore.retiresAccountsInMain &&
      this.localPreferenceAccount !== null
    ) {
      this.retireLocalAccount(this.localPreferenceAccount.accountId, false);
      return;
    }
    // On desktop, main owns the removal and publishes the committed end.
    if (this.currentProfile === null && clearUnclassified) {
      this.clearUiSession();
    }
  }

  private clearPendingSignIn(token: string): void {
    if (this.pendingSignIn?.token === token) this.pendingSignIn = null;
  }

  private rememberPendingSignIn(token: string, accountId: string): void {
    this.pendingSignIn = { token, accountId };
  }

  private restoreCommittedPresentation(): boolean {
    const committed = this.committedPresentation;
    if (
      committed === null ||
      this.currentBearer === null ||
      this.currentProfile?.userId !== committed.profile.userId
    ) {
      return false;
    }
    const state = useAuthStore.getState();
    if (committed.status === "unverified") {
      state.setUnverifiedSession(committed.profile, committed.contextMetadata);
      this.noteHostRefusedHeldBearer();
    } else {
      state.setSignedIn(
        committed.profile,
        committed.contextMetadata,
        committed.shareableTeams,
      );
      if (!this.applyDeferredPostRotateRejection()) {
        this.resumeDeferredProvisionalValidation();
      }
    }
    return true;
  }

  private projectSignedInPresentation(
    profile: AuthProfile,
    contextMetadata: AuthContextMetadata,
    shareableTeams: ReadonlyArray<EpicShareableTeam>,
  ): void {
    this.committedPresentation = {
      status: "signed-in",
      profile,
      contextMetadata,
      shareableTeams,
    };
    useAuthStore
      .getState()
      .setSignedIn(profile, contextMetadata, shareableTeams);
  }

  /**
   * Returns the `RequestContextProvider` boundary surface host / runtime
   * consumers subscribe to. The provider's `current()` always reflects the
   * live authenticated context (or `null` when signed out), and
   * `onChange(...)` fires on every identity transition (sign-in / sign-out /
   * cross-user). Same-user refresh rotates the existing context's lease in
   * place and is observably silent on the provider - the rotated bearer is
   * picked up the next time a transport reads its injected bearer source,
   * which is the same lease object. (Deliberately not spelled
   * `ctx.credentials.getBearerToken()`: that reach is lint-fenced outside the
   * two transport files, and a doc that spells a banned shape teaches it.)
   */
  getRequestContextProvider(): RequestContextProvider {
    return this.contextProvider;
  }

  /**
   * Returns the current persisted-session snapshot for cross-window
   * projection callers (windows-bridge). This is a persistence boundary -
   * host / runtime consumers must NOT read the bearer here; they thread
   * the `RequestContext` from `getRequestContextProvider()`.
   */
  getCurrentSessionSnapshot(): AuthSessionSnapshot {
    const state = useAuthStore.getState();
    return {
      status: state.status,
      token: this.currentBearer,
      profile: this.currentProfile,
      ...(this.committedPresentation?.desktopAvatar === null
        ? { desktopAvatar: null }
        : {}),
      contextMetadata: state.contextMetadata,
      signedOutCause:
        state.status === "signed-out" ? state.signedOutCause : null,
    };
  }

  /**
   * Subscribes to session-snapshot transitions for cross-window projection
   * callers. The handler is invoked synchronously on subscribe with the
   * current snapshot (matching the `IRunnerHost.onLocalHostChange`
   * convention) and again on every signed-in / signing-in / signed-out
   * transition. Same-user refresh fires once with the rotated bearer so the
   * desktop windows bridge keeps its persisted snapshot up-to-date.
   */
  onSessionSnapshotChange(handler: AuthSessionSnapshotListener): Disposable {
    this.sessionSnapshotListeners.add(handler);
    handler(this.getCurrentSessionSnapshot());
    return {
      dispose: () => {
        this.sessionSnapshotListeners.delete(handler);
      },
    };
  }

  /**
   * Fires when a session that HELD a cloud verdict loses it on a terminal
   * server rejection (`demoteVerifiedSessionToUnverified`) - never for the
   * `unverified` a cold start or an unreachable authn lands in, which is no
   * transition at all. The snapshot listeners cannot carry this edge: an
   * `unverified` snapshot is deliberately never projected cross-window, and
   * the status it would flatten to signs sibling windows out. Consumers that
   * hold their own copy of the session outside this renderer (the desktop
   * main process, whose jar plane speaks for the account on it) subscribe
   * here to withdraw it. Edge only: no replay on subscribe. Carries the
   * rejected bearer so a copy can fence the withdrawal to THAT session: the
   * desktop main process serves every window, and a demotion here can reach
   * it after a sibling window's fresh sign-in did.
   */
  onCloudAuthorizationRevoked(
    handler: (revoked: RevokedCloudAuthorization) => void,
  ): Disposable {
    this.cloudAuthorizationRevokedListeners.add(handler);
    return {
      dispose: () => {
        this.cloudAuthorizationRevokedListeners.delete(handler);
      },
    };
  }

  /** Acknowledges the exact sign-in main committed. */
  acknowledgeDesktopCredential(token: string): void {
    this.clearPendingSignIn(token);
  }

  /** Drops the named local buckets after main accepts a retirement. */
  ingestAccountRetired(retirement: DesktopAccountRetirement): void {
    if (this.disposed) return;
    releaseRetiredAccountLocally(retirement);
  }

  /** The main-owned attempt changes only the displayed mode. */
  ingestPresentation(presentation: DesktopAuthPresentation): void {
    if (this.disposed) return;
    if (presentation.kind === "signing-in") {
      this.relayedAttempt = presentation;
      if (this.activeAttempt === null) this.startRelayedAttempt();
      return;
    }
    if (
      this.relayedAttempt?.attemptId !== presentation.attemptId ||
      this.relayedAttempt.ownerWindowId !== presentation.ownerWindowId
    ) {
      return;
    }
    this.relayedAttempt = null;
    if (this.activeAttempt === null) this.endRelayedAttempt();
  }

  private startRelayedAttempt(): void {
    const state = useAuthStore.getState();
    if (state.status === "signing-in") return;
    state.setSigningIn("device");
  }

  private restoreRelayedAttemptDisplay(): void {
    if (this.relayedAttempt !== null && this.activeAttempt === null) {
      this.startRelayedAttempt();
    }
  }

  private endRelayedAttempt(): void {
    if (useAuthStore.getState().status !== "signing-in") return;
    if (this.restoreCommittedPresentation()) return;
    this.applySignedOut("attempt-failed", false);
    this.scheduleSessionRecovery("interactive-failure");
  }

  /**
   * The INBOUND half of {@link onCloudAuthorizationRevoked}: another window
   * lost its cloud verdict, and this one holds the same bearer.
   *
   * Without it a demotion was strictly window-local. Main withdrew its own
   * verification and republished an unchanged snapshot, so every sibling's
   * store stayed `signed-in` and kept spending the refused bearer on cloud
   * work until it happened to revalidate. The demotion is the same act the
   * originating window performed, so it runs through the same method - the
   * local plane is kept, the proactive scheduler is stopped, and on a shell
   * with no local plane it lands signed-out rather than admitted-but-empty.
   *
   * FENCED to the bearer, for the reason main fences its own copy: windows'
   * IPC is unordered, so this can arrive after a sibling's fresh sign-in, and
   * a revoke naming a bearer this window no longer holds must not touch the
   * new session.
   *
   * Re-entry terminates on its own and is additionally suppressed. The
   * demotion fires `cloudAuthorizationRevokedListeners`, whose desktop
   * subscriber invokes main's revoke again; the flag stops that echo at the
   * source rather than relying on the idempotence guard downstream to absorb
   * a loop it never intended to run.
   */
  ingestCloudAuthorizationRevoked(
    rejectedToken: string,
    revocation: "user-epoch" | null,
  ): void {
    if (this.disposed) return;
    if (rejectedToken.length === 0) return;
    if (this.mainVerifiedSession?.token === rejectedToken)
      this.mainVerifiedSession = null;
    if (this.currentBearer !== rejectedToken) return;
    if (revocation === "user-epoch") this.localCredentialRemoval?.markRevoked();
    if (!this.hasVerifiedSession()) return;
    this.suppressCloudAuthorizationRevokedFanOut = true;
    try {
      // The sibling saw a "sign out everywhere", so the host refuses this
      // bearer now, not at its expiry. Recorded before the demotion latches,
      // which is when `noteHostRefusedHeldBearer` reads it. A shell that
      // predates the scope passes nothing here, which reads as no revocation.
      this.revokedHeldBearer =
        revocation === "user-epoch" ? rejectedToken : null;
      // The same entry point the local terminal-verdict paths use, so an
      // inbound revoke and a locally-observed one cannot drift: it builds the
      // session from `currentProfile` and returns false when there is no
      // identity to demote, rather than inventing one.
      //
      // `ended-elsewhere`: main's revoke carries the bearer and no verdict, so
      // whether the sibling saw an expiry or a refused account is not known
      // here, and this window has no `lastError` of its own to say.
      this.demoteLiveSessionOnTerminalVerdict(rejectedToken, "ended-elsewhere");
    } finally {
      this.suppressCloudAuthorizationRevokedFanOut = false;
    }
  }

  /**
   * Re-mints a local auth context for a fixture that already has a validated
   * identity.
   *
   * If the inbound session matches the current local identity (same userId)
   * AND the bearer differs, the call rotates the existing context's
   * credential lease in place - observably silent on the provider but
   * visible to persistence subscribers via `onSessionSnapshotChange`.
   */
  applyExternalSession(session: ExternalSession): void {
    if (this.disposed) {
      return;
    }
    if (session.status === "signing-in") {
      // As above: an external session's attempt kind is not carried.
      useAuthStore.getState().setSigningIn("device");
      return;
    }
    const liveContext = this.contextProvider.current();
    if (
      liveContext !== null &&
      liveContext.identity.userId === session.user.user.id &&
      this.currentBearer !== session.token
    ) {
      // Read BEFORE the store commit below, for the same announcement rule
      // `applySignedIn` applies: only a promotion (`unverified` ->
      // `signed-in`) moved an ambient answer, so only a promotion announces.
      const heldVerdict = useAuthStore.getState().status === "signed-in";
      // COMMIT BEFORE EMIT (see `applySignedIn`) - the rotation notification
      // below is synchronous, and this projection path rotates just as often
      // as the local ones.
      this.commitLiveCredential(session.token, session.profile, null);
      this.commitSubscriptionStatus(
        session.user.userSubscription.subscriptionStatus,
      );
      // RESTORE THE VERDICT: a sibling window validated this session end to
      // end, so this is a verdict-bearing transition and not merely a new
      // token - the store lands on `signed-in` a few lines below. An in-place
      // rotation moves the bearer and nothing else, so a window that took this
      // path while `unverified` would otherwise show a signed-in session whose
      // every direct cloud worker is still fenced by
      // `buildBearerHeadersFromContext`, with no later edge to release it.
      liveContext.setCloudAuthorized(true);
      this.contextProvider.rotateCurrentBearer({
        userId: liveContext.identity.userId,
        bearerToken: session.token,
      });
      const contextMetadata =
        useAuthStore.getState().contextMetadata ??
        this.contextMetadataFromUser(session.user);
      this.projectSignedInPresentation(
        session.profile,
        contextMetadata,
        projectShareableTeams(session.user),
      );
      this.emitSessionSnapshot();
      this.refreshScheduler.start();
      // The post-commit verdict announcement, exactly as `applySignedIn`
      // makes it as its last act. `HostRuntime` retries the directory refresh
      // that was refused while unverified on THIS event and on nothing else -
      // the bearer-rotation notification above only invalidates in-flight
      // work - so a window that restored its verdict through this branch and
      // did not announce kept an empty remote directory until an ambient poll.
      if (!heldVerdict) {
        this.contextProvider.announceSessionVerified();
      }
      // The verdict this branch RESTORED, announced to the transports so an
      // already-open connection stops being refused by the host. Separate from
      // the promotion-only announcement above and unconditional like the
      // `setCloudAuthorized` it reports: `announceSessionVerified` is a
      // directory-refresh signal keyed on a transition, while this states what
      // the live context now permits. Announced LAST, after the store commit,
      // because the stream clients read the verdict they put on the wire from
      // that store.
      this.contextProvider.announceCloudVerdictChanged();
      return;
    }
    this.applySignedIn(session.token, session.user, session.profile, null);
  }

  /**
   * Re-validates the current authenticated session against AuthnV3.
   *
   * Same as `revalidateCurrentToken` semantics from the legacy raw-token
   * surface, but operates on the active `RequestContext` boundary:
   *
   *   - `valid` (no refresh)  → reprojects the latest identity; the lease
   *                             keeps its bearer.
   *   - `valid` with refresh  → rotates the existing context's credential
   *                             lease in place (observably silent on the
   *                             provider's `onChange`), persists the new
   *                             token, and emits a session snapshot for
   *                             persistence callers.
   *   - `rejected`            → aborts the current context, clears the
   *                             persisted bearer, surfaces
   *                             `AUTH_ERROR_SESSION_EXPIRED`, and projects
   *                             signed-out.
   *   - `network-error`       → leaves auth state untouched; a transient
   *                             outage must not log the user out.
   *   - `superseded`          → stale under a live context (overtaken, or
   *                             standing down for an interactive sign-in);
   *                             ask again.
   *
   * `null` when there is no live context (or the service is disposed).
   */
  async revalidateCurrentContext(): Promise<LiveRevalidationOutcome | null> {
    const expected = this.contextProvider.current()?.credentials ?? null;
    if (expected === null) {
      return null;
    }
    const outcome = await this.revalidateExpectedContext(expected);
    // An internal fence's `null` is "stale or absent". Under a live context
    // every one of them is stale: a join on a different bearer, the check
    // after a force refresh finding its credential no longer current,
    // credentials released or no longer the expected ones, the identity
    // fence, and `rotateLiveSession`'s fences. None is a case where the
    // context is gone, so a consumer must not read it as one.
    if (
      outcome === null &&
      !this.isDisposed() &&
      this.contextProvider.current() !== null
    ) {
      return { kind: "superseded" };
    }
    return outcome;
  }

  /**
   * An identity invalidation needs a read started after the signal. Ordinary
   * callers still join an existing read; invalidations queue one trailing read
   * instead. Signals share that pending read only until it starts, so a later
   * signal can queue the next one without overlapping identity reads.
   */
  async revalidateCurrentContextAfterInvalidation(): Promise<LiveRevalidationOutcome | null> {
    const expected = this.contextProvider.current()?.credentials ?? null;
    if (expected === null || this.isDisposed()) return null;
    const generation = this.identityGeneration;
    const queued = this.pendingInvalidationRevalidation;
    if (queued?.expected === expected && queued.generation === generation)
      return queued.promise;
    const running =
      this.currentRevalidationGeneration === generation
        ? this.currentRevalidation
        : null;
    if (running === null) return this.revalidateCurrentContext();

    // A failed earlier call still leaves this signal needing a fresh read.
    const revalidation = running
      .catch(() => undefined)
      .then<LiveRevalidationOutcome | null>(() => {
        if (this.pendingInvalidationRevalidation?.promise === revalidation)
          this.pendingInvalidationRevalidation = null;
        if (!this.isExpectedBearerLive(expected, generation))
          return !this.isDisposed() && this.contextProvider.current() !== null
            ? { kind: "superseded" }
            : null;
        return this.revalidateCurrentContext();
      });
    this.pendingInvalidationRevalidation = {
      expected,
      generation,
      promise: revalidation,
    };
    return revalidation;
  }

  /**
   * Revalidates only the credential object that produced an unauthorized host
   * frame. A session replacement never joins the old single-flight operation
   * and cannot be mutated by its eventual result.
   */
  async revalidateExpectedBearer(
    expected: OpenFrameBearerSource,
  ): Promise<"rotated" | "rejected" | "network-error" | "superseded"> {
    const generation = this.identityGeneration;
    if (!this.isExpectedBearerLive(expected, generation)) {
      return "superseded";
    }
    if (
      this.currentRevalidation !== null &&
      this.currentRevalidationGeneration === generation &&
      this.currentRevalidationBearer !== expected
    ) {
      return "superseded";
    }
    const outcome = await this.revalidateExpectedContext(expected);
    if (!this.isIdentityCurrent(generation) || outcome === null) {
      return "superseded";
    }
    if (outcome.kind === "superseded") {
      // Something newer overtook this authority's recovery, and that settles
      // the session: the call fails once, with no latch and no refresh spent.
      return "superseded";
    }
    if (outcome.kind === "rejected") {
      // This method's caller is a host that just refused `expected`.
      this.noteHostRefusedHeldBearer();
      return "rejected";
    }
    if (outcome.kind === "network-error") {
      return "network-error";
    }
    return this.isExpectedBearerLive(expected, generation)
      ? "rotated"
      : "superseded";
  }

  private revalidateExpectedContext(
    expected: OpenFrameBearerSource,
  ): Promise<LiveRevalidationOutcome | null> {
    const generation = this.identityGeneration;
    if (
      this.currentRevalidation !== null &&
      this.currentRevalidationGeneration === generation
    ) {
      return this.currentRevalidationBearer === expected
        ? this.currentRevalidation
        : Promise.resolve(null);
    }
    const revalidation = this.revalidateAfterPendingForceRefresh(
      expected,
      generation,
    ).finally(() => {
      if (this.currentRevalidation === revalidation) {
        this.currentRevalidation = null;
        this.currentRevalidationBearer = null;
        this.currentRevalidationGeneration = null;
      }
    });
    this.currentRevalidation = revalidation;
    this.currentRevalidationBearer = expected;
    this.currentRevalidationGeneration = generation;
    return revalidation;
  }

  /**
   * Serializes against an in-flight proactive force-refresh before revalidating.
   * Both paths spend the same single-use refresh token, so overlapping would
   * double-spend it and sign the user out on the loser path. `forceRefreshOnce`
   * awaits us in reverse, making the lock mutual. Deadlock-free: each path checks
   * the other's flag once, synchronously, so only the later starter ever waits.
   * Runs inside the `currentRevalidation` single-flight, so concurrent callers
   * coalesce onto this one promise.
   */
  private async revalidateAfterPendingForceRefresh(
    expected: OpenFrameBearerSource,
    generation: number,
  ): Promise<LiveRevalidationOutcome | null> {
    this.releaseStaleQueuedForceRefresh();
    if (this.currentForceRefresh !== null) {
      await this.currentForceRefresh;
      if (
        this.isDisposed() ||
        !this.isIdentityCurrent(generation) ||
        !this.isExpectedBearerCurrent(expected)
      ) {
        return null;
      }
    }
    return this.revalidateCurrentContextOnce(expected);
  }

  /**
   * Fetches the full `AuthenticatedUser` (identity + credits + team
   * subscriptions) for the signed-in session by revalidating the current
   * context against AuthnV3's `/api/v3/user`. Returns `null` when signed-out
   * or when validation does not yield a user (`rejected` / no live context).
   * Throws on `network-error` so a transient outage surfaces as a retryable
   * query error instead of a misleading "no subscription" empty state, and
   * {@link SupersededUserCheckError} on `superseded` so the query asks again
   * rather than caching "no user" for the live account.
   *
   * The Settings subscription panel consumes this through TanStack Query so
   * credits live only in the query cache - never duplicated into the store.
   */
  async fetchAuthenticatedUser(): Promise<AuthenticatedUser | null> {
    const outcome = await this.revalidateCurrentContext();
    // `null` (no live context) or `rejected` (revalidate already signed out) →
    // no user; the panel renders its signed-out/empty state, not an error.
    if (outcome === null || outcome.kind === "rejected") {
      return null;
    }
    if (outcome.kind === "valid") {
      return outcome.user;
    }
    // A stale answer describes a credential that is no longer the live one,
    // so there is no user to show from it - and "no user" would be cached as
    // the live account's answer. Throw so the query asks again, against the
    // live credential.
    if (outcome.kind === "superseded") {
      throw new SupersededUserCheckError();
    }
    // `network-error`: a transient outage that did NOT sign the user out. Throw
    // so TanStack Query surfaces a retryable error on the panel (refresh button)
    // instead of a misleading "no subscription" empty state.
    throw new Error("Couldn't reach Traycer to load your subscription.");
  }

  /** The native request dispatched or joined for this current era and bearer. */
  pendingNativeRead(era: AuthEra): number | undefined {
    if (!this.runnerHost.nativeHostListings || this.disposed) return undefined;
    const bearer = this.cloudBearer();
    const live = this.currentAuthEra();
    const inFlight = this.registeredHostsInFlight;
    if (
      bearer === null ||
      live.identity !== era.identity ||
      live.credentialGeneration !== era.credentialGeneration ||
      inFlight === null ||
      inFlight.bearer !== bearer ||
      inFlight.era.identity !== era.identity ||
      inFlight.era.credentialGeneration !== era.credentialGeneration
    ) {
      return undefined;
    }
    return inFlight.started;
  }

  currentNativeListing() {
    const bearer = this.cloudBearer();
    const { identity } = this.currentAuthEra();
    if (this.disposed || identity === null || bearer === null) return null;
    return (
      this.runnerHost.nativeHostListings?.current(identity, bearer) ?? null
    );
  }

  private deliveredListing(
    response: RegisteredHostList | null,
    era: AuthEra,
    started: number | undefined,
  ): RegisteredHostList | null {
    if (
      !this.runnerHost.nativeHostListings ||
      started === undefined ||
      response === null
    )
      return response;
    const live = this.currentAuthEra();
    if (
      this.disposed ||
      era.identity !== live.identity ||
      era.credentialGeneration !== live.credentialGeneration ||
      this.cloudBearer() === null
    )
      throw new SupersededAuthEraError();
    const current = this.currentNativeListing();
    return current && current.read >= started ? current.response : response;
  }

  /**
   * Fetches the signed-in user's host registry + live status via the runner
   * host (`GET /api/v3/hosts`, run in Electron main for CORS). Mirrors
   * {@link fetchAuthenticatedUser}: the raw bearer stays inside this service
   * (the auth boundary), so the My Hosts query hook consumes the parsed
   * envelope without ever touching the token.
   *
   *   - no CLOUD bearer        → `null` (the panel renders its signed-out
   *                              state). That is signed-out, and equally an
   *                              `unverified` session: it holds a token off
   *                              disk but no verdict, so it may not read the
   *                              account's host registry. See
   *                              {@link cloudBearer}.
   *   - `unauthorized`         → `null` (a rare mid-rotation 401; the proactive
   *                              refresh keeps the bearer fresh and the ~60s poll
   *                              recovers on the next tick — no forced sign-out
   *                              from a background list poll).
   *   - `network-error`        → throws so TanStack Query surfaces a retriable
   *                              error instead of a misleading empty list.
   *   - superseded `era`       → throws {@link SupersededAuthEraError} WITHOUT
   *                              fetching (see below). Deliberately not `null`:
   *                              `null` means signed-out, which the directory
   *                              treats as an authoritative CLEAR, and "I
   *                              refused to ask" is not evidence of anything.
   *                              A throw takes the retain-last-known path.
   *
   * `era` is the credential era the caller is asking on behalf of — threaded
   * from the `onChange` emission for a transition-driven refresh, or
   * {@link currentAuthEra} for an ambient one.
   */
  async fetchRegisteredHosts(
    era: AuthEra,
    trigger: DirectoryRead | void,
  ): Promise<RegisteredHostList | null> {
    // THE ISSUE-TIME CREDENTIAL CHECK, and it lives here because this is where
    // the credential is read. Every previous attempt to fence this refresh put
    // the check one layer up — on the memo, on the commit — and each time the
    // request still went out under a bearer belonging to somebody else,
    // because the layer doing the checking never saw which credential the
    // fetch would actually use.
    //
    // `era` names the credential era this refresh was ISSUED FOR; the pair
    // below is the era the live bearer actually belongs to, written together
    // in `commitLiveCredential`. If they disagree, this call is about to send
    // a credential from a different era than the one it is answering for —
    // refuse instead, and let the caller take its retain-last-known path.
    //
    // The identity half is what makes the ordering contract fail CLOSED: if a
    // future edit moves an assignment back after its emission, this sees a
    // bearer still belonging to A while being asked for B and stops, rather
    // than fetching A's hosts and committing them under B. The generation
    // half catches the same mismatch within one identity, where the user id
    // is identical and only the token has been replaced.
    const liveEra = this.currentAuthEra();
    if (
      liveEra.identity !== era.identity ||
      liveEra.credentialGeneration !== era.credentialGeneration
    ) {
      appLogger.debug("[auth] refusing a hosts read for a superseded era", {
        requestedIdentity: era.identity,
        requestedGeneration: era.credentialGeneration,
        liveGeneration: liveEra.credentialGeneration,
      });
      throw new SupersededAuthEraError();
    }
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return null;
    }
    // Two independent callers reach this endpoint: the globally-mounted
    // `HostDirectoryService` poll and the Settings liveness query, plus their
    // event triggers (focus refetch, picker open, context change). They are
    // on different sides of the TanStack cache, so nothing above this point
    // can deduplicate them, and their triggers genuinely coincide — a window
    // regaining focus fires both at once.
    //
    // In-flight coalescing only, deliberately: callers that arrive together
    // share one request, and a caller that arrives after it settles gets a
    // real fetch. A result memo would have been the way to halve the steady
    // rate too, but `directory.refresh()` on picker-open is a correctness
    // path — it exists to be current at that instant — and handing it a
    // seconds-old answer to save a request is the wrong trade.
    // KEYED BY BEARER, and that is the whole safety property. An unkeyed memo
    // hands whoever arrives next the answer to somebody else's question: sign
    // out of A and into B while A's request is in flight, and B is served A's
    // host list — another account's machine names, ids and platforms rendered
    // as B's own. The same slot would also let B await a request whose bearer
    // is already invalid and inherit its 401.
    //
    // Losing the coalescing across a token rotation is an acceptable cost (one
    // extra request); serving one identity's data to another is not, so the
    // comparison is on the exact bearer rather than on user id — a rotated
    // token for the SAME user is still a different request than the one in
    // flight, and cheap to just re-issue.
    const inFlight = this.registeredHostsInFlight;
    if (
      inFlight !== null &&
      inFlight.bearer === bearer &&
      inFlight.era.identity === era.identity &&
      inFlight.era.credentialGeneration === era.credentialGeneration
    ) {
      if (typeof trigger === "object") trigger.joined();
      listActivity.count(
        typeof trigger === "object"
          ? "registry-directory:ring"
          : (trigger ?? "registry-directory:reconcile"),
        "join",
        1,
      );
      return this.deliveredListing(
        await inFlight.request,
        era,
        inFlight.started,
      );
    }
    const dispatched = this.dispatchRegisteredHosts(bearer, era, trigger);
    this.registeredHostsInFlight = dispatched;
    try {
      return this.deliveredListing(
        await dispatched.request,
        era,
        dispatched.started,
      );
    } finally {
      this.releaseRegisteredHostsSlot(dispatched.request);
    }
  }

  private dispatchRegisteredHosts(
    bearer: string,
    era: AuthEra,
    trigger: DirectoryRead | void,
  ) {
    const before = this.runnerHost.nativeHostListings?.started();
    const request = this.performFetchRegisteredHosts(
      bearer,
      era,
      trigger ?? "registry-directory:reconcile",
    );
    const after = this.runnerHost.nativeHostListings?.started();
    const started =
      before !== undefined && after !== undefined && after > before
        ? before + 1
        : undefined;
    return { bearer, era, request, started };
  }

  /**
   * Clears the in-flight slot, but only if it is still OURS.
   *
   * Called whether the request resolved or threw: a failed read must not pin a
   * rejected promise that every later caller re-awaits. Guarded because a
   * request superseded by an identity change must not clear the NEWER slot
   * when it finally settles — the superseding caller has its own request in
   * there, and clearing it would drop the coalescing for everyone waiting on
   * it.
   *
   * A separate method rather than an inline `finally` body on purpose: inside
   * `fetchRegisteredHosts`, TypeScript still has the slot narrowed to the
   * object assigned a few lines above and reports the null check as
   * unnecessary. It is not — reentrancy across the `await` is exactly what it
   * guards — and narrowing that is wrong about concurrency is not a reason to
   * delete a live guard.
   */
  private releaseRegisteredHostsSlot(
    request: Promise<RegisteredHostList | null>,
  ): void {
    if (this.registeredHostsInFlight?.request === request) {
      this.registeredHostsInFlight = null;
    }
  }

  private async performFetchRegisteredHosts(
    bearer: string,
    era: AuthEra,
    read: DirectoryRead,
  ): Promise<RegisteredHostList | null> {
    const result = await this.runnerHost.listRegisteredHosts(bearer, read);
    if (result.kind === "unauthorized") {
      return null;
    }
    if (result.kind === "network-error") {
      throw new Error("Couldn't reach Traycer to load your hosts.");
    }
    const current = (): boolean => {
      const live = this.currentAuthEra();
      return (
        live.identity === era.identity &&
        live.credentialGeneration === era.credentialGeneration
      );
    };
    if (!current()) throw new SupersededAuthEraError();
    if (this.runnerHost.nativeHostListings) return result.response;
    const pinned = await applyHostKeyPinsGuarded(
      result.response.hosts,
      current,
    );
    if (!current()) throw new SupersededAuthEraError();
    pinned.notify();
    if (!current()) throw new SupersededAuthEraError();
    const unchanged =
      pinned.hosts.length === result.response.hosts.length &&
      pinned.hosts.every((host, index) => {
        const original = result.response.hosts[index];
        return host === original || host.pqPublicKey === original.pqPublicKey;
      });
    return unchanged
      ? result.response
      : { ...result.response, hosts: pinned.hosts };
  }

  /**
   * Fetches the signed-in user's device/session list via authn-v3. The raw
   * bearer remains inside this auth boundary; callers consume a parsed DTO from
   * TanStack Query and render signed-out as an empty state.
   *
   * `signal` is the reading query's cancellation, and it is load-bearing for
   * more than the request: the repair below spends a single-use refresh
   * rotation. Identity fencing alone does not cover this, because the common
   * cancellations - a revoke invalidating the list, a panel unmount, a poll
   * superseded by a focus refetch - leave the SAME account live, so every
   * authority check still passes while nobody is waiting for the answer.
   * Aborting is therefore checked on entry and after each list await, and
   * throws rather than returning `null`, so a cancelled read can never be
   * mistaken for the signed-out empty state.
   */
  async fetchUserSessions(
    signal: AbortSignal,
  ): Promise<ListUserSessionsResponse | null> {
    signal.throwIfAborted();
    // Clears {@link cloudBearer}'s gate before taking a token from anywhere
    // else. This method cannot READ its bearer from that accessor - the repair
    // path below needs the whole `LiveSessionAuthority` to fence its rotation
    // on - but it is a cloud product read like the eight that do, and the
    // panel that drives it mounts under `unverified` since the settings
    // surfaces were admitted.
    //
    // Refusing here also keeps an unverified session out of the REPAIR, which
    // spends a single-use refresh rotation. That spend belongs to the recovery
    // loop and its backoff; reached from a 30s panel poll instead, the loop's
    // request ceiling would not be a ceiling.
    if (this.cloudBearer() === null) {
      return null;
    }
    const initialAuthority = this.captureLiveSessionAuthority();
    if (initialAuthority === null) {
      return null;
    }
    const initial = await this.runnerHost.listUserSessions(
      initialAuthority.bearer,
      signal,
    );
    // This is the fence that keeps a cancelled read out of the repair below:
    // everything between here and the rotation is synchronous, so bailing here
    // is the same as bailing there.
    //
    // Ordered before the authority check on purpose: an aborted read is a
    // non-answer, not an account change, and the two shells disagree on how an
    // aborted request surfaces (in-process `fetch` collapses it into
    // `network-error`; the desktop bridge rejects). Checking here makes both
    // reach the caller as the same cancellation.
    signal.throwIfAborted();
    if (!this.isCloudAuthorizedAuthority(initialAuthority)) {
      return null;
    }
    if (initial.kind === "network-error") {
      throw new Error("Couldn't reach Traycer to load your sessions.");
    }
    if (
      initial.kind === "ok" &&
      initial.response.sessions.some(
        (session) => session.current && session.clientKind !== "unknown",
      )
    ) {
      this.unrepairableSessionsBearer = null;
      return initial.response;
    }

    // A prior repair already rotated this exact bearer without reaching an
    // identified current session (e.g. the server-side condition is stuck,
    // not transient). Repeating the rotate on every 30s poll/focus refetch
    // would keep spending `/api/v3/auth/refresh` against an unchanging bearer
    // forever and permanently error the panel; return what we have instead.
    if (
      initial.kind === "ok" &&
      this.unrepairableSessionsBearer === initialAuthority.bearer
    ) {
      return initial.response;
    }

    // A still-valid credential from before individual session tracking has no
    // row/family yet, and the original upgrader recorded an existing desktop
    // row as `unknown`. Listing used to turn either case into an authoritative
    // empty/unknown UI. One locked refresh lets authn create or enrich the row;
    // then read again with the rotated bearer. The existing single-flight +
    // cross-process credential lock keeps this from double-spending a refresh.
    const repairedAuthority = await untilAborted(
      this.forceRefreshExpectedSession(initialAuthority, signal),
      signal,
    );
    signal.throwIfAborted();
    if (repairedAuthority === null || this.cloudBearer() === null) {
      return null;
    }

    const repaired = await this.runnerHost.listUserSessions(
      repairedAuthority.bearer,
      signal,
    );
    signal.throwIfAborted();
    if (!this.isCloudAuthorizedAuthority(repairedAuthority)) {
      return null;
    }
    if (repaired.kind === "network-error") {
      throw new Error("Couldn't reach Traycer to load your sessions.");
    }
    if (repaired.kind === "unauthorized") {
      if (useAuthStore.getState().status === "signed-in") {
        throw new Error("Couldn't refresh your signed-in session.");
      }
      return null;
    }
    const hasIdentifiedCurrentSession = repaired.response.sessions.some(
      (session) => session.current && session.clientKind !== "unknown",
    );
    if (!hasIdentifiedCurrentSession) {
      this.unrepairableSessionsBearer = repairedAuthority.bearer;
      throw new Error("Couldn't register this signed-in session yet.");
    }
    this.unrepairableSessionsBearer = null;
    return repaired.response;
  }

  /**
   * Revokes one session family. `useStepUpCredential` is false for the first
   * attempt; if authn responds `step-up-required`, the UI verifies an OTP and
   * retries by asking the runner-host boundary to attach its retained step-up
   * bearer internally.
   */
  async revokeUserSession(
    familyId: string,
    useStepUpCredential: boolean,
  ): Promise<RevokeUserSessionFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.revokeUserSession(
      bearer,
      familyId,
      useStepUpCredential,
    );
  }

  /**
   * Global sign-out is intentionally tighter than per-session cleanup: callers
   * verify a fresh step-up challenge for each invocation, then the runner-host
   * boundary attaches and clears the retained step-up bearer internally.
   */
  async revokeAllSessions(): Promise<RevokeAllSessionsFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.revokeAllSessions(bearer);
  }

  /** Throws when the answer is for an account no longer signed in. */
  async claimWhatsNew(
    release: WhatsNewRelease,
    expectedUserId: string,
  ): Promise<WhatsNewClaimFetchResult> {
    this.refuseAnotherAccount(expectedUserId);
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    const result = await this.runnerHost.claimWhatsNew(bearer, release);
    this.refuseAnotherAccount(expectedUserId);
    return result;
  }

  /**
   * Mints a device credential for a connected host. A single attempt on the
   * ordinary bearer: unlike `revokeUserSession` there is no step-up retry,
   * because the mint is not step-up gated (see the mint route's doc comment).
   */
  async mintHostCredential(
    request: MintHostCredentialRequest,
  ): Promise<MintHostCredentialFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.mintHostCredential(bearer, request);
  }

  async requestStepUpChallenge(): Promise<StepUpChallengeFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.requestStepUpChallenge(bearer);
  }

  /**
   * Mints a one-time link-login code for the "Link mobile app" QR surface. The
   * raw bearer stays inside this auth boundary; the panel consumes only the
   * short-lived one-time code, which is itself the thing being displayed.
   */
  async mintLinkLoginCode(
    signal: AbortSignal,
  ): Promise<MintLinkLoginCodeFetchResult> {
    // Gated on the VERDICT, not on a non-null bearer. `this.currentBearer !==
    // null` was a correct verdict check when this was written - on `main` a
    // present bearer meant a confirmed one, because no other state existed.
    // `unverified` is exactly that other state, so OUR change falsified this
    // gate rather than this gate failing to meet our policy. See
    // {@link cloudBearer}.
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.mintLinkLoginCode(bearer, signal);
  }

  async verifyStepUpChallenge(
    code: string,
  ): Promise<RetainedStepUpVerifyFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.verifyStepUpChallenge(bearer, code);
  }

  /**
   * "Update now" / auto-update policy toggle / "Apply now — ends N sessions"
   * (T16): `PATCH /api/v3/hosts/:hostId` via the
   * runner host (run in Electron main for CORS, mirroring
   * {@link fetchRegisteredHosts}). Never returns `null` when there is no cloud
   * bearer: it throws, because a mutation has no empty state to render the way
   * the read path does, so its refusal has to be loud enough to reach the user.
   *
   * TWO states reach that throw and only one of them is a caller bug. Signed-out
   * is — nothing should offer this. `unverified` is NOT: the app admits the
   * settings surfaces without a `/api/v3/user` verdict, so the hosts panel
   * genuinely mounts for someone holding a token nothing has confirmed, and the
   * button is genuinely pressable. The copy already says the right thing to
   * them. See {@link cloudBearer}.
   */
  async updateHostVersionPolicy(
    hostId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<UpdateHostVersionPolicyFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      throw new Error("Sign in to update this host.");
    }
    return this.runnerHost.updateHostVersionPolicy(bearer, hostId, input);
  }

  async readHostOwnership(
    hostId: string,
    era: AuthEra,
  ): Promise<HostOwnershipResult> {
    this.assertLiveAuthEra(era);
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    const result = await this.runnerHost.readHostOwnership(bearer, hostId);
    this.assertLiveAuthEra(era);
    return result;
  }

  async listEnvironments(): Promise<EnvironmentDirectoryResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    return this.runnerHost.listEnvironments(bearer);
  }

  async saveAutoPolicy(body: string): Promise<AutoPolicySaveResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    return this.runnerHost.saveAutoPolicy(bearer, body);
  }

  async attachTaskEnvironment(
    request: TaskEnvironmentAttachmentRequest,
  ): Promise<TaskEnvironmentAttachmentResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    return this.runnerHost.attachTaskEnvironment(bearer, request);
  }

  /** One call to a task move route on traycer-server. */
  async taskMove(call: TaskMoveCall): Promise<TaskMoveResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unavailable" };
    return this.runnerHost.taskMove(bearer, call);
  }

  /** One call to a bot's connector settings on traycer-server. */
  async botConnectorSettings(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    return this.runnerHost.botConnectorSettings(bearer, request);
  }

  /**
   * One skills call for the person its query or action named. The bearer
   * stays here. A refreshed token for that same person still sends; another
   * account does not, and an answer that arrives after the switch is dropped
   * rather than stored for the person who asked.
   */
  async skillsRequest(
    route: SkillsRoute,
    body: object,
    expectedUserId: string,
  ): Promise<SkillsRequestResult> {
    this.refuseAnotherAccount(expectedUserId);
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    const result = await this.runnerHost.skillsRequest(bearer, route, body);
    this.refuseAnotherAccount(expectedUserId);
    return result;
  }

  /** Identity only. A same-person credential refresh is still this account. */
  private refuseAnotherAccount(expectedUserId: string): void {
    if (this.currentAuthEra().identity !== expectedUserId)
      throw new SupersededAuthEraError();
  }

  async listTeamComputers(environmentId: string): Promise<TeamComputersResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    return this.runnerHost.listTeamComputers(bearer, environmentId);
  }
  async mintTeamComputerInstallToken(
    environmentId: string,
  ): Promise<TeamComputerInstallTokenResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    return this.runnerHost.mintTeamComputerInstallToken(bearer, environmentId);
  }

  async releaseTeamComputer(
    hostId: string,
    environmentId: string,
  ): Promise<TeamComputerReleaseResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) throw new Error("Sign in to claim this computer.");
    return this.runnerHost.releaseTeamComputer(bearer, hostId, environmentId);
  }

  /**
   * "Remove from account": `POST /api/v3/hosts/:hostId/deregister` via the
   * runner host (run in Electron main for CORS, mirroring
   * {@link fetchRegisteredHosts}). Throws with no cloud bearer for the same
   * reason {@link updateHostVersionPolicy} does, and reachable from the same
   * two states — read the note there before narrowing this one back to
   * signed-out.
   */
  async deregisterHostFromAccount(
    hostId: string,
  ): Promise<DeregisterHostFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      throw new Error("Sign in to remove this host.");
    }
    return this.runnerHost.deregisterHostFromAccount(bearer, hostId);
  }

  /**
   * The sandbox control plane (`/api/sandboxes` on traycer-server) via the
   * runner host, which runs it where {@link fetchRegisteredHosts} runs (Electron
   * main on desktop, for CORS). The reads answer `unauthorized` with no cloud
   * bearer, the way a list has an empty state to render; the writes throw, for
   * the reason {@link updateHostVersionPolicy} gives.
   */

  /**
   * A read answered across a credential change is dropped, for the new era's
   * own read to replace. A write the server accepted has happened, so only a
   * different account since it was sent discards its answer: a same-account
   * refresh must not report an accepted rebuild as failed and invite a
   * duplicate.
   */
  private async withSandboxSetupBuildBearer<T>(
    operation: "read" | "write",
    run: (bearer: string) => Promise<SandboxSetupServerResult<T>>,
  ): Promise<SandboxSetupServerResult<T>> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    const era = this.currentAuthEra();
    const result = await run(bearer);
    if (operation === "read") this.assertLiveAuthEra(era);
    else if (this.currentAuthEra().identity !== era.identity)
      throw new SupersededAuthEraError();
    return result;
  }

  listSandboxSetupBuilds(environmentId: string) {
    return this.withSandboxSetupBuildBearer("read", (bearer) =>
      this.runnerHost.listSandboxSetupBuilds(bearer, environmentId),
    );
  }

  readSandboxSetupBuildLog(
    environmentId: string,
    buildId: string,
    before: string | null,
  ) {
    return this.withSandboxSetupBuildBearer("read", (bearer) =>
      this.runnerHost.readSandboxSetupBuildLog(
        bearer,
        environmentId,
        buildId,
        before,
      ),
    );
  }

  rebuildSandboxSetup(environmentId: string, approval: SandboxSetupApproval) {
    return this.withSandboxSetupBuildBearer("write", (bearer) =>
      this.runnerHost.rebuildSandboxSetup(bearer, environmentId, approval),
    );
  }

  cancelSandboxSetupBuild(
    environmentId: string,
    approval: SandboxSetupApproval,
  ) {
    return this.withSandboxSetupBuildBearer("write", (bearer) =>
      this.runnerHost.cancelSandboxSetupBuild(bearer, environmentId, approval),
    );
  }

  selectSandboxSetupBuild(
    environmentId: string,
    buildId: string,
    turnOnCount: number,
  ) {
    return this.withSandboxSetupBuildBearer("write", (bearer) =>
      this.runnerHost.useSandboxSetupBuild(
        bearer,
        environmentId,
        buildId,
        turnOnCount,
      ),
    );
  }

  /** Only the account query negotiates list checks. Resolve the live bearer
   * after proxy preparation, including on recovery, without exposing it to
   * the query or retaining it alongside a list. */
  beginSandboxListQuery(userId: string | null) {
    const transport = this.runnerHost.sandboxListTransport;
    if (!transport || userId === null) return null;
    const initial = this.cloudBearer();
    if (initial === null) return null;
    const stored = transport.inProcess?.capture(userId, initial);
    const chosen = this.chosenSignIn();
    const credentialGeneration = this.getCredentialGeneration();
    const sameSignIn = () =>
      userId === chosen.userId && this.signInCurrent(chosen);
    const current = () =>
      (stored === undefined || stored()) &&
      sameSignIn() &&
      this.getCredentialGeneration() === credentialGeneration &&
      this.cloudBearer() !== null;
    return {
      reader: this.sandboxLists,
      userId,
      credentialGeneration,
      current,
      rotated: () =>
        sameSignIn() && this.getCredentialGeneration() > credentialGeneration,
      prepare: () => transport.prepare(),
      send: (id: number, request: Omit<SandboxListSend, "bearer">) => {
        const bearer = this.cloudBearer();
        if (bearer === null || !current()) return null;
        return transport.send(id, { ...request, bearer });
      },
      finish: transport.finish.bind(transport),
    };
  }

  async listSandboxes(read: ListRead | void): Promise<SandboxListFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    const chosen = this.chosenSignIn();
    const result = await this.runnerHost.listSandboxes(bearer, read);
    if (this.signInCurrent(chosen)) return result;
    if (result.kind === "ok")
      listActivity.count(read ?? "sandbox-query:user-action", "discard", 1);
    return { kind: "unauthorized" };
  }

  async getSandboxCosts(
    timezone: string | null,
  ): Promise<SandboxCostsFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    const era = this.currentAuthEra();
    const result = await this.runnerHost.getSandboxCosts(bearer, timezone);
    this.assertLiveAuthEra(era);
    return result;
  }

  async getSandboxCost(
    sandboxId: string,
    timezone: string | null,
  ): Promise<SandboxCostFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    const era = this.currentAuthEra();
    const result = await this.runnerHost.getSandboxCost(
      bearer,
      sandboxId,
      timezone,
    );
    this.assertLiveAuthEra(era);
    return result;
  }

  async getSandbox(sandboxId: string): Promise<SandboxFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    const era = this.currentAuthEra();
    const result = await this.runnerHost.getSandbox(bearer, sandboxId);
    this.assertLiveAuthEra(era);
    return result;
  }

  async getSandboxCatalogue(
    context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.getSandboxCatalogue(bearer, context);
  }

  chosenSignIn(): ChosenSignIn {
    return {
      identityGeneration: this.identityGeneration,
      accountGeneration: this.accountGeneration,
      sessionFamily: this.liveSessionFamily(),
      userId: this.currentProfile?.userId ?? null,
    };
  }

  /**
   * Whether `chosen` is still the sign-in this window sends on. A local sign-in
   * or sign-out ends it when it starts; an account change from anywhere,
   * another window's included, ends it when it lands; the same account signed
   * in again elsewhere ends it once the tokens name different session
   * families. A token rotation within the session keeps it.
   */
  signInCurrent(chosen: ChosenSignIn): boolean {
    if (
      this.disposed ||
      chosen.identityGeneration !== this.identityGeneration ||
      chosen.accountGeneration !== this.accountGeneration
    )
      return false;
    const live = this.liveSessionFamily();
    return (
      chosen.sessionFamily === null ||
      live === null ||
      live === chosen.sessionFamily
    );
  }

  private liveSessionFamily(): string | null {
    return this.currentBearer === null
      ? null
      : readAccessTokenFamilyId(this.currentBearer);
  }

  private assertLiveAuthEra(era: AuthEra): void {
    const live = this.currentAuthEra();
    if (
      live.identity !== era.identity ||
      live.credentialGeneration !== era.credentialGeneration
    )
      throw new SupersededAuthEraError();
  }

  async getTraycerModels(): Promise<TraycerModelsFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.getTraycerModels(bearer);
  }

  /**
   * The voice routes, with the cloud bearer: whether this deployment offers
   * voice, the SDP exchange that opens a session on the person's own
   * account, and its end.
   *
   * A call's mint and end go out under the account the call was started
   * under (`captureVoiceCallAuthority`), or not at all: a session is the
   * account's that minted it, and nothing of one call is sent as another
   * account. A request already dispatched is not recalled by a later change.
   */
  async getVoiceAvailability(): Promise<VoiceAvailabilityFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.getVoiceAvailability(bearer);
  }

  /**
   * The signed-in account, captured for one voice call; `null` with no
   * verified session.
   */
  captureVoiceCallAuthority(): VoiceCallAuthority | null {
    if (this.disposed || !this.hasVerifiedSession()) return null;
    const authority = this.captureLiveSessionAuthority();
    if (authority === null) return null;
    const { credentials, userId, generation } = authority;
    return new VoiceCallAuthority(this, { credentials, userId, generation });
  }

  /**
   * The bearer a call's request is sent with now: its account's current one,
   * a rotation of the same credentials included, or `null` once that account
   * is not the one signed in. Read with no await before the dispatch.
   */
  private voiceCallBearer(handle: VoiceCallAuthority): string | null {
    return this.voiceCallStanding(handle) === "live"
      ? this.currentBearer
      : null;
  }

  /**
   * Whether a call's account is still the one signed in, checked without
   * sending anything: a sign-out moves the identity before its storage
   * settles, so an answer that arrives in between is no longer the call's.
   */
  isVoiceCallAuthorityLive(authority: VoiceCallAuthority): boolean {
    return this.voiceCallBearer(authority) !== null;
  }

  /**
   * Where a call's sign-in stands now (see {@link VoiceCallStanding}), read
   * with no await before the requester admits a send of the call's words.
   * The one decider: a call's
   * mint and end take their bearer only while it reads `live`
   * ({@link voiceCallBearer}), and the live pump also tells the two ways of not
   * being live apart.
   */
  voiceCallStanding(authority: VoiceCallAuthority): VoiceCallStanding {
    if (this.disposed) return "retired";
    const captured = VoiceCallAuthority.capturedBy(authority, this);
    if (captured === null) return "retired";
    const ctx = this.contextProvider.current();
    if (
      ctx === null ||
      ctx.credentials.isReleased ||
      this.identityGeneration !== captured.generation ||
      ctx.identity.userId !== captured.userId ||
      ctx.credentials !== captured.credentials
    ) {
      return "retired";
    }
    return this.hasVerifiedSession() ? "live" : "suspended";
  }

  /**
   * The one change signal for {@link voiceCallStanding}: `listener` runs
   * after every write to the auth store, and after the two changes the store
   * does not see, a new identity generation and this service's disposal. The
   * standing read inside it is already the new one.
   */
  onVoiceCallStandingChange(listener: () => void): Disposable {
    if (this.disposed) return { dispose: () => undefined };
    const registration = {
      listener,
      unsubscribe: useAuthStore.subscribe(() => {
        AuthService.notifyVoiceCallStanding(listener);
      }),
    };
    this.voiceCallStandingRegistrations.add(registration);
    return {
      dispose: () => {
        if (this.voiceCallStandingRegistrations.delete(registration)) {
          registration.unsubscribe();
        }
      },
    };
  }

  private static notifyVoiceCallStanding(listener: () => void): void {
    try {
      listener();
    } catch (error) {
      appLogger.warn("[auth] voice call standing listener failed", {
        error: describeLogError(error),
      });
    }
  }

  /**
   * A new identity generation: whatever was captured under the old one (a
   * call's sign-in among it) no longer stands, and the voice-call standing
   * signal says so, since no store write marks it.
   */
  private advanceIdentityGeneration(): void {
    this.identityGeneration += 1;
    this.sandboxLists.clear();
    this.releaseStaleQueuedForceRefresh();
    for (const { listener } of Array.from(
      this.voiceCallStandingRegistrations,
    )) {
      AuthService.notifyVoiceCallStanding(listener);
    }
  }

  /**
   * The availability read a call makes as it starts, under its own account:
   * the voices it may ask for come from this answer, never from a cached
   * one.
   */
  async getVoiceAvailabilityForCall(
    authority: VoiceCallAuthority,
  ): Promise<VoiceAvailabilityFetchResult | VoiceCallPrincipalChanged> {
    const bearer = this.voiceCallBearer(authority);
    if (bearer === null) return { kind: "principal-changed" };
    return this.runnerHost.getVoiceAvailability(bearer);
  }

  async mintVoiceSession(
    request: VoiceSessionMintRequest,
    authority: VoiceCallAuthority,
  ): Promise<VoiceSessionMintFetchResult | VoiceCallPrincipalChanged> {
    const bearer = this.voiceCallBearer(authority);
    if (bearer === null) return { kind: "principal-changed" };
    return this.runnerHost.mintVoiceSession(bearer, request);
  }

  async answerVoiceCard(
    voiceSessionId: string,
    request: VoiceAnswerRequest,
    authority: VoiceCallAuthority,
  ): Promise<VoiceAnswerFetchResult | VoiceCallPrincipalChanged> {
    const bearer = this.voiceCallBearer(authority);
    if (bearer === null) return { kind: "principal-changed" };
    return this.runnerHost.answerVoiceCard(bearer, voiceSessionId, request);
  }

  async endVoiceSession(
    voiceSessionId: string,
    authority: VoiceCallAuthority,
  ): Promise<VoiceSessionEndFetchResult | VoiceCallPrincipalChanged> {
    const bearer = this.voiceCallBearer(authority);
    if (bearer === null) return { kind: "principal-changed" };
    return this.runnerHost.endVoiceSession(bearer, voiceSessionId);
  }

  /** Advances when the live account leaves, independently of sign-out attempts. */
  getAccountGeneration(): number {
    return this.accountGeneration;
  }

  /** Identity for retiring an observed create, never for issuing work. */
  getStagedCreateCleanupOwner(userId: string | null): object | null {
    return userId !== null &&
      this.stagedCreateOwner?.userId === userId &&
      this.currentProfile?.userId === userId &&
      this.hasVerifiedSession()
      ? this.stagedCreateOwner
      : null;
  }

  async createSandbox(
    request: SandboxCreateRequest,
  ): Promise<SandboxCreateFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      throw new Error("Sign in to create a sandbox.");
    }
    return this.runnerHost.createSandbox(bearer, request);
  }

  async destroySandbox(
    sandboxId: string,
    onlyIfIdle: SandboxDestroyGuard,
    answerOnceRecorded: boolean | void,
  ): Promise<SandboxVerbFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      throw new Error("Sign in to destroy this sandbox.");
    }
    return answerOnceRecorded === true
      ? this.runnerHost.destroySandbox(bearer, sandboxId, onlyIfIdle, true)
      : this.runnerHost.destroySandbox(bearer, sandboxId, onlyIfIdle);
  }

  async patchSandbox(
    sandboxId: string,
    request: SandboxPatchRequest,
  ): Promise<SandboxVerbFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      throw new Error("Sign in to change this sandbox.");
    }
    return this.runnerHost.patchSandbox(bearer, sandboxId, request);
  }

  /**
   * A team sandbox's Auto-update switch, Update now and Apply now: the
   * control plane admits whoever may stop or destroy it, where
   * {@link updateHostVersionPolicy} admits the owner only.
   */
  async updateSandboxVersionPolicy(
    sandboxId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<SandboxVersionPolicyFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      throw new Error("Sign in to update this host.");
    }
    return this.runnerHost.updateSandboxVersionPolicy(bearer, sandboxId, input);
  }

  async keepSandbox(sandboxId: string): Promise<SandboxVerbFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      throw new Error("Sign in to keep this sandbox.");
    }
    return this.runnerHost.keepSandbox(bearer, sandboxId);
  }

  supportsCapacityWait(): boolean {
    return (
      typeof this.runnerHost.cancelSandboxWake === "function" &&
      this.runnerHost.supportsCapacityWait?.() === true
    );
  }

  async cancelSandboxWake(
    sandboxId: string,
    operationId: string,
  ): Promise<SandboxCancelWakeFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null || this.disposed) return { kind: "unauthorized" };
    if (
      !this.supportsCapacityWait() ||
      this.runnerHost.cancelSandboxWake === undefined
    ) {
      return { kind: "network-error", detail: "wake cancellation unavailable" };
    }
    const chosen = this.chosenSignIn();
    const result = await this.runnerHost.cancelSandboxWake(
      bearer,
      sandboxId,
      operationId,
    );
    return this.signInCurrent(chosen) ? result : { kind: "unauthorized" };
  }

  /**
   * A lifecycle verb: the card's suspend / resume / stop / start, and the
   * wake a tab open runs, with the gesture it came from. Answers `unauthorized` with no cloud bearer rather
   * than throwing, because the tab-open wake reads it as an outcome.
   */
  async runSandboxVerb(
    sandboxId: string,
    verb: SandboxLifecycleVerb,
    request: SandboxVerbGesture | SandboxLifecycleVerbRequest | null,
    timeoutMs: number,
  ): Promise<SandboxLifecycleVerbFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null || this.disposed) return { kind: "unauthorized" };
    const chosen = this.chosenSignIn();
    const { gesture, waitForCapacity, answerOnceRecorded } =
      typeof request === "object" && request !== null
        ? {
            gesture: request.gesture,
            waitForCapacity: request.waitForCapacity,
            answerOnceRecorded: request[SANDBOX_ANSWER_ONCE_RECORDED_KEY],
          }
        : {
            gesture: request,
            waitForCapacity: undefined,
            answerOnceRecorded: undefined,
          };
    const args = [bearer, sandboxId, verb, gesture, timeoutMs] as const;
    const wait =
      waitForCapacity === true &&
      (verb === "start" || verb === "resume") &&
      this.supportsCapacityWait();
    let result: SandboxLifecycleVerbFetchResult;
    if (
      (verb === "suspend" || verb === "stop") &&
      typeof request === "object" &&
      request?.force === true
    )
      result = await this.runnerHost.runSandboxVerb(
        ...args,
        false,
        answerOnceRecorded,
        true,
      );
    else if (answerOnceRecorded === true)
      result = await this.runnerHost.runSandboxVerb(...args, wait, true);
    else if (wait) result = await this.runnerHost.runSandboxVerb(...args, true);
    else result = await this.runnerHost.runSandboxVerb(...args);
    return this.signInCurrent(chosen) ? result : { kind: "unauthorized" };
  }

  /**
   * `GET /api/sandboxes/automation`: the user's Automations host, or a team's
   * pods when `environmentId` names the team's environment. A read.
   */
  async getSandboxAutomation(
    environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.getSandboxAutomation(bearer, environmentId);
  }

  /**
   * `POST /api/sandboxes/automation`: creates or wakes it, a write; a team's
   * pod when `target` names it.
   */
  async openSandboxAutomation(
    target: SandboxAutomationOpenTarget | null,
  ): Promise<SandboxAutomationOpenFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      throw new Error("Sign in to start Automations.");
    }
    return this.runnerHost.openSandboxAutomation(bearer, target);
  }

  /** The team computers a member claimed away from this team, kept 30 days. */
  async listClaimedComputers(
    environmentId: string,
    signal: AbortSignal | null,
  ): Promise<ClaimedComputersResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    return fetchClaimedComputers(
      this.runnerHost.authnBaseUrl,
      bearer,
      environmentId,
      signal,
    );
  }

  /** Explicit invitation access when the serving tier predates the host methods. */
  async listEnvironmentInvitations(
    signal: AbortSignal | null,
  ): Promise<EnvironmentInvitationsListResponse> {
    const bearer = this.cloudBearer();
    if (bearer === null) throw new Error("Sign in to review team invitations.");
    return fetchEnvironmentInvitations(
      this.runnerHost.authnBaseUrl,
      bearer,
      signal,
    );
  }

  async acceptEnvironmentInvitation(
    environmentId: string,
  ): Promise<EnvironmentInvitationsAcceptResponse> {
    const bearer = this.cloudBearer();
    if (bearer === null) throw new Error("Sign in to accept this invitation.");
    return acceptEnvironmentInvitation(
      this.runnerHost.authnBaseUrl,
      bearer,
      environmentId,
    );
  }

  /** Still names a member who has left, whom the directory no longer lists. */
  async readEnvironmentPerson(
    environmentId: string,
    userId: string,
    signal: AbortSignal | null,
  ): Promise<EnvironmentPersonResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) throw new Error("Sign in to read team members.");
    return fetchEnvironmentPerson(
      this.runnerHost.authnBaseUrl,
      bearer,
      environmentId,
      userId,
      signal,
    );
  }

  /**
   * The secrets one sandbox host may use, from the broker (authn). A build
   * with no sandboxes never asks.
   */
  async getSandboxGrants(
    environmentId: string | null,
    hostId: string,
  ): Promise<SandboxGrantsFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.getSandboxGrants(bearer, environmentId, hostId);
  }

  /**
   * A team's environment id, read for a team the person picked in the create
   * form. The route creates the environment and syncs the member's items on its
   * first call, so it is never read for every team.
   */
  async getTeamEnvironment(
    teamId: string,
  ): Promise<TeamEnvironmentFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.getTeamEnvironment(bearer, teamId);
  }

  async replaceEnvironmentApiKey(
    request: EnvironmentApiKeyReplaceRequest,
  ): Promise<EnvironmentApiKeyReplaceResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    try {
      return await this.runnerHost.replaceEnvironmentApiKey(bearer, request);
    } catch {
      return { kind: "failed" };
    }
  }

  /** The person's own provider-key change, sent only on a verified session. */
  async changeProviderKeyRecord(
    target: EnvironmentWriteTarget,
    providerId: ProviderKeyProviderId,
    change: ProviderApiKeyChange,
    callerSignal: AbortSignal | null,
  ): Promise<ProviderKeyRecordChangeResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "refused", code: "UNAUTHORIZED" };
    return changeProviderKeyRecordViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      pressSignIn(this).isCurrent,
      target.environmentId,
      providerId,
      change,
      target.expectedHost,
      callerSignal,
    );
  }

  async readProfileRecords(
    environmentId: string,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordListResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    return readProfileRecordsViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      environmentId,
      callerSignal,
    );
  }

  async signOutProfileRecord(
    target: EnvironmentWriteTarget,
    providerId: string,
    profileId: string,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordActionResult> {
    const bearer = this.cloudBearer();
    if (bearer === null)
      return profileRecordActionFailure("sign-out", { kind: "unauthorized" });
    return signOutProfileRecordViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      pressSignIn(this).isCurrent,
      target.environmentId,
      providerId,
      profileId,
      target.expectedHost,
      callerSignal,
    );
  }

  async removeProfileRecord(
    target: EnvironmentWriteTarget,
    providerId: string,
    profileId: string,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordActionResult> {
    const bearer = this.cloudBearer();
    if (bearer === null)
      return profileRecordActionFailure("remove", { kind: "unauthorized" });
    return removeProfileRecordViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      pressSignIn(this).isCurrent,
      target.environmentId,
      providerId,
      profileId,
      target.expectedHost,
      callerSignal,
    );
  }

  async nameProfileRecord(
    target: EnvironmentWriteTarget,
    providerId: string,
    change: ProfileRecordNameChange,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordNameResult> {
    const bearer = this.cloudBearer();
    if (bearer === null)
      return profileRecordActionFailure("name", { kind: "unauthorized" });
    return nameProfileRecordViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      pressSignIn(this).isCurrent,
      target.environmentId,
      providerId,
      change.profileId,
      change.name,
      target.expectedHost,
      callerSignal,
    );
  }

  async setProfileRecordColor(
    target: EnvironmentWriteTarget,
    harnessId: string,
    change: ProfileRecordColorChange,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordEnablementResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "failed", mayHaveLanded: false };
    return setProfileRecordColorViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      pressSignIn(this).isCurrent,
      target.environmentId,
      harnessId,
      change,
      target.expectedHost,
      callerSignal,
    );
  }

  async setProfileRecordEnabled(
    target: EnvironmentWriteTarget,
    harnessId: string,
    change: ProfileRecordEnabledChange,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordEnablementResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "failed", mayHaveLanded: false };
    const result = await setProfileRecordEnabledViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      pressSignIn(this).isCurrent,
      target.environmentId,
      harnessId,
      change.profileId,
      change.enabled,
      target.expectedHost,
      callerSignal,
    );
    return result.kind === "unauthorized" || result.kind === "not-found"
      ? { kind: "failed", mayHaveLanded: false }
      : result;
  }

  /** A 401 hands the session to the shared revalidator: it rotates, or signs out. */
  async recordSignInRequest(
    request: ProviderLoginSignInRequest,
    signal: AbortSignal,
  ): Promise<SignInRequestRecordAnswer> {
    const bearer = this.cloudBearer();
    if (bearer === null) return { kind: "unauthorized" };
    const answer = await recordSignInRequestViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      request,
      signal,
    );
    if (answer.kind === "unauthorized") void this.revalidateCurrentContext();
    return answer;
  }

  private async revalidateCurrentContextOnce(
    expected: OpenFrameBearerSource,
  ): Promise<LiveRevalidationOutcome | null> {
    if (this.isDisposed()) {
      return null;
    }
    // Same fence as the sign-in finalization: a signOut()/newer signIn()
    // landing during any await below owns the state - this revalidation must
    // not re-persist or re-project the identity it started with.
    const generation = this.identityGeneration;
    const ctx = this.contextProvider.current();
    if (
      ctx === null ||
      ctx.credentials !== expected ||
      ctx.credentials.isReleased ||
      this.currentBearer === null
    ) {
      return null;
    }
    // An interactive sign-in owns the session while it runs, and this
    // automatic check stands down for one as session recovery does, whatever
    // authn would answer or the latch below holds: a refusal would demote
    // `signing-in` to `unverified` under the running attempt, and a verdict
    // would promote it, either way taking the approval screen away while the
    // attempt's own result is still to land. A check started before the
    // attempt is fenced by the identity generation the attempt advanced.
    if (this.isInteractiveAttemptInFlight()) {
      return { kind: "superseded" };
    }
    // A session authn has already refused, held open for its local plane.
    // Asking again cannot change the answer: `/api/v3/user` refuses the same
    // bearer, and the rotate re-spends a refresh token authn has refused and
    // re-raises "session expired". Every host request that failed on the held
    // bearer used to run that round trip, so the toast came back after each
    // one (a refresh every ~3 s, measured). The wake nudge stands down on the
    // same latch; a successful sign-in clears it. `signed-in` is excluded: it
    // holds a verdict, whatever the latch says.
    if (
      this.sessionRecoveryTerminallyRejected &&
      useAuthStore.getState().status === "unverified"
    ) {
      return { kind: "rejected" };
    }
    const currentUserId = ctx.identity.userId;
    const currentToken = this.currentBearer;
    const credentialGeneration = this.getCredentialGeneration();
    // Access-only: validate the live bearer without spending. A stale bearer
    // comes back `rejected`, and the spend routes through the locked `rotate`.
    const outcome = await this.validateToken(currentToken);
    if (!this.isIdentityCurrent(generation)) {
      return null;
    }
    // The stand-down again, after the await: a sibling window's `signing-in`
    // arrives as a projection alone, with no attempt of ours and no identity
    // generation advanced, so the fence above lets it through. Acting on the
    // answer from here would spend the refresh token and could demote
    // `unverified` over the projected attempt.
    if (this.isInteractiveAttemptInFlight()) {
      return { kind: "superseded" };
    }
    // The answer is about `currentToken` as it stood when the check was sent.
    // Adoptions, demotions and a cross-window account switch leave the
    // identity generation alone, so a credential that moved meanwhile (a
    // reconcile adopting a bearer authn has refused, a demotion that withdrew
    // the verdict, a sibling window signing in as someone else) is caught
    // here, whatever the answer. A verdict would be written onto a credential
    // it is not about, or name a user who may not be the live one; a refusal
    // would rotate the previous credential, and against another account's
    // stored pair that rotate signs the live session out.
    if (this.getCredentialGeneration() !== credentialGeneration) {
      return { kind: "superseded" };
    }

    if (outcome.kind === "valid") {
      this.clearProvisionalValidationRetry();
      this.provisionalStoredCredentials = null;
      // Subscription entitlement can change without a bearer rotation (for
      // example after a purchase or restore). Project every successful
      // validation so entitlement-gated surfaces react without an app restart.
      this.commitSubscriptionStatus(
        outcome.user.userSubscription.subscriptionStatus,
      );
      if (outcome.user.user.id !== currentUserId) {
        // The bearer now validates to a different user (a cross-user re-seed) -
        // treat as a fresh sign-in so the old context aborts cleanly.
        this.applySignedIn(currentToken, outcome.user, undefined, null);
      } else {
        // Same argument as the subscription commit above, applied to the rest
        // of the person-facing identity: a display name, avatar or team
        // membership can change without a bearer rotation, and projecting only
        // entitlement left every other field one launch stale. Projection plus
        // the service's own profile copy, gated on a real difference - see
        // `reprojectSameUserIdentity` for why re-entering `applySignedIn` is
        // not available for a `signed-in` session, and why one that is not
        // yet signed in is promoted through it.
        this.reprojectSameUserIdentity(outcome.user);
        // ...and DURABLY, which the projection alone is not. `applySignedIn`
        // is the only other writer of this snapshot and this path avoids it
        // for a `signed-in` session, so nothing else there persists anything: the
        // next launch paints the cached identity again, and if that launch's
        // validation takes the accepted network-error path the stale name and
        // avatar stand for the whole session. `settleProvisionalSession` pairs
        // these two calls for exactly this reason; this is the same pair on
        // the live-revalidation path, which had only the first half.
        //
        // Unconditional, matching that sibling. Gating it on
        // `reprojectSameUserIdentity`'s notion of "changed" would couple the
        // snapshot's contents to a comparison over the PROJECTED fields, which
        // is a strict subset of what the snapshot stores.
        this.cacheValidatedIdentity(outcome.user);
      }
      return outcome;
    }
    if (outcome.kind === "rejected") {
      return this.handleRejectedLiveRevalidation(
        currentUserId,
        currentToken,
        generation,
      );
    }
    // Only `network-error` remains — the valid/rejected arms returned above.
    appLogger.warn("[auth] current session revalidation hit network error", {});
    return outcome;
  }

  private handleRejectedLiveRevalidation(
    currentUserId: string,
    currentToken: string,
    generation: number,
  ): Promise<ValidationOutcome | null> {
    if (
      this.provisionalStoredCredentials?.postRotate === true &&
      this.provisionalStoredCredentials.stored.token === currentToken &&
      !this.hasLapsed(currentToken)
    ) {
      this.setLastError(AUTH_ERROR_SESSION_EXPIRED);
      this.demoteLiveSessionOnTerminalVerdict(currentToken, "session-rejected");
      return Promise.resolve({ kind: "rejected" });
    }
    // The access token is stale/expired: run the locked rotate (the spend).
    appLogger.warn("[auth] current session access token stale; rotating", {});
    return this.rotateLiveSession(currentUserId, currentToken, generation);
  }

  /**
   * Same-user rotation of the LIVE session (reactive 401 path): run the locked
   * `rotate`, rotate the credential lease in place on success (observably silent
   * on the provider), and hand back the fresh identity outcome so callers that
   * need the full user (the subscription panel) still get it. Terminal outcomes
   * clear the UI session (never the file, except `refresh-rejected` which also
   * surfaces "session expired").
   */
  private async rotateLiveSession(
    userId: string,
    currentToken: string,
    generation: number,
  ): Promise<ValidationOutcome | null> {
    const capturedFact = this.credentialFactFor(userId, currentToken);
    let rotated: TokenRotateResult;
    try {
      rotated = await this.tokenStore.rotate({
        userId,
        token: currentToken,
      });
    } catch (error) {
      if (!this.isIdentityCurrent(generation)) {
        return null;
      }
      this.markStoreUnavailable("reactive.rotate", error);
      return { kind: "rejected" };
    }
    this.recordRotateRevocation(rotated, userId, currentToken, capturedFact);
    if (!this.isIdentityCurrent(generation)) {
      return null;
    }
    if (fileOutcomeNeedsReconcile(rotated.outcome)) {
      await this.requestReconcile();
      return this.isIdentityCurrent(generation) ? { kind: "rejected" } : null;
    }
    const result = this.applyLiveRotateOutcome(
      rotated,
      { userId, bearer: currentToken, generation },
      "reactive",
    );
    if (result.status === "rotated") {
      return this.validateRotatedLiveBearer(
        result.pair,
        userId,
        generation,
        false,
      );
    }
    // Both terminal shapes report `rejected` to the request layer: the
    // credential cannot authorize this call either way. They differ in what
    // happened to the SESSION, which is not this return value's subject - see
    // `SameUserRotateResult`.
    return result.status === "signed-out" || result.status === "credential-dead"
      ? { kind: "rejected" }
      : { kind: "network-error" };
  }

  private async validateRotatedBearer(
    bearer: string,
  ): Promise<ValidationOutcome> {
    const answer = await this.validateToken(bearer);
    // The bearer can lapse while the read's retries sleep through a
    // suspension, and authn refuses an expired one whatever the account: no
    // verdict. The scheduled retry renews it.
    return answer.kind === "rejected" &&
      this.holdsUnconfirmedSession() &&
      this.hasLapsed(bearer)
      ? { kind: "network-error" }
      : answer;
  }

  private async validateRotatedLiveBearer(
    pair: StoredCredentials,
    userId: string,
    generation: number,
    trackProvisionalRun: boolean,
  ): Promise<ValidationOutcome | null> {
    const postRotateCredentialGeneration = this.getCredentialGeneration();
    const runId = trackProvisionalRun
      ? (this.provisionalValidationRunId += 1)
      : null;
    if (runId !== null) {
      this.provisionalValidationInFlightRunId = runId;
    }
    try {
      const revalidated = await this.validateRotatedBearer(pair.token);
      if (runId !== null && this.provisionalValidationRunId !== runId) {
        return null;
      }
      if (
        !this.isIdentityCurrent(generation) ||
        !this.currentBearerIs(pair.token) ||
        this.getCredentialGeneration() !== postRotateCredentialGeneration
      ) {
        return null;
      }
      const pending: ProvisionalValidationPending = {
        stored: pair,
        provisionalUserId: userId,
        startGeneration: generation,
        credentialGeneration: postRotateCredentialGeneration,
        postRotate: true,
      };
      if (this.isInteractiveAttemptInFlight()) {
        if (revalidated.kind === "rejected") {
          this.clearProvisionalValidationRetry();
          this.deferredPostRotateRejection = {
            token: pair.token,
            generation,
            credentialGeneration: postRotateCredentialGeneration,
          };
        } else if (this.holdsUnconfirmedSession()) {
          this.deferProvisionalValidation(pending);
        }
        return null;
      }
      if (
        revalidated.kind === "valid" ||
        revalidated.kind === "network-error"
      ) {
        this.applyProvisionalPostRotateOutcome(revalidated, pending);
        return revalidated;
      }
      // The FRESHLY-ROTATED token is itself rejected. Nothing here changed
      // session state before this fix, so the store stayed `signed-in` on a
      // bearer authn had just refused: `cloudBearer()` kept handing it out,
      // attach-grant mints stayed enabled, and the scheduler stayed armed.
      //
      // Startup has always handled the same post-rotate verdict correctly (see
      // `rotateStoredSession`'s tail). This is the live path reaching the same
      // state and doing nothing about it - the third intake path that failed to
      // hold the plane, and the reason all of them were enumerated rather than
      // fixed one at a time.
      this.setLastError(AUTH_ERROR_SESSION_EXPIRED);
      this.demoteLiveSessionOnTerminalVerdict(pair.token, "session-rejected");
      return { kind: "rejected" };
    } finally {
      if (runId !== null) {
        this.finishProvisionalValidationRun(runId);
      }
    }
  }

  // Rotate the live credential lease in place onto `bearerToken` - observably
  // silent on the provider, so host-runtime / cache state survives - and re-arm
  // the refresh scheduler. The single point every same-user adoption goes through
  // (locked-rotate outcomes and the reconcile worker).
  private rotateLiveBearer(userId: string, bearerToken: string): void {
    // NO server-time sample here, deliberately. This is the generic
    // lease-adoption helper, and MOST of what it adopts is not freshly minted:
    // `applyReconciledOutcome` passes a token read straight off disk, and the
    // `superseded`/`commit-failed` rotate arms adopt a pair some other window
    // already committed. A backgrounded window that reconciles after five
    // minutes adopts a perfectly valid token whose `iat` is legitimately that
    // old - and sampling it would report the token's AGE as a server-time
    // offset, flipping the app-wide verdict to `skewed` on a correct clock.
    // That is a false banner plus every transport made eligible to park on the
    // next unrelated auth failure. See `applyLiveRotateOutcome` for the one
    // arm that is genuinely mint-proven.
    //
    // COMMIT BEFORE EMIT (see `applySignedIn`): `rotateCurrentBearer` notifies
    // its rotation listeners synchronously. The profile is unchanged - a
    // rotation is the same account with a new token - and passing the live one
    // back through the single commit site keeps the pair written together.
    this.commitLiveCredential(bearerToken, this.currentProfile, null);
    this.contextProvider.rotateCurrentBearer({ userId, bearerToken });
    this.emitSessionSnapshot();
    this.restoreRelayedAttemptDisplay();
    this.refreshScheduler.start();
  }

  // Adopt a rotated pair into the live session, but ONLY while the live context
  // is still the user we rotated for. A cross-user transition can land between
  // the rotate dispatch and here without bumping the generation (device-flow
  // ingest), and the R9 first-gate can hand back a foreign-user pending pair from
  // the shared main-process store; both are rejected here (→ transient, no
  // session/UI change). The `pair.user` check is the defense-in-depth.
  private adoptRotatedPairIntoLiveSession(
    pair: StoredCredentials | null,
    userId: string,
    generation: number,
    validateProvisionalReplacement: boolean,
  ): SameUserRotateResult {
    if (
      pair === null ||
      pair.user.id !== userId ||
      !this.isIdentityCurrent(generation) ||
      this.contextProvider.current()?.identity.userId !== userId
    ) {
      return { status: "transient" };
    }
    this.rotateLiveBearer(userId, pair.token);
    if (this.holdsUnconfirmedSession()) {
      // A same-user rotation replaced the cached provisional bearer before
      // `/api/v3/user` confirmed it, so any retry armed for the old bearer is
      // now superseded. On proactive refresh (no caller validation), validate
      // the replacement right away; on reactive rotation, `rotateLiveSession`
      // validates the replacement once and handles all outcomes.
      this.provisionalStoredCredentials = { stored: pair, postRotate: true };
      this.noteRotatedBearer(pair.token);
      this.clearProvisionalValidationRetry();
      if (validateProvisionalReplacement) {
        this.startTrackedPostRotateValidation(
          {
            stored: pair,
            provisionalUserId: userId,
            startGeneration: generation,
            credentialGeneration: this.getCredentialGeneration(),
            postRotate: true,
          },
          "[auth] provisional post-rotation validation threw",
        );
      }
    }
    return { status: "rotated", token: pair.token, pair };
  }

  /**
   * Applies a same-user `rotate` outcome to the LIVE session (shared by the
   * reactive and proactive paths). On a live pair it rotates the credential lease
   * in place - observably silent on the provider, so host-runtime / cache state
   * survives - and re-arms the scheduler. Terminal outcomes clear the UI session
   * only (the file is destroyed solely by explicit sign-out). Synchronous: the
   * caller has already re-checked identity currency after the rotate await.
   */
  private applyLiveRotateOutcome(
    rotated: TokenRotateResult,
    attempted: Pick<LiveSessionAuthority, "userId" | "bearer" | "generation">,
    trigger: string,
  ): SameUserRotateResult {
    appLogger.info("[auth] live rotate outcome", {
      trigger,
      outcome: rotated.outcome,
    });
    switch (rotated.outcome) {
      case "applied": {
        // THE server-time sample site, and the only one: `applied` means THIS
        // process's locked rotate just spent the refresh against authn and
        // committed the pair it minted, so the token is seconds old and its
        // `iat` IS authn's clock. The neighbouring arms are deliberately not
        // sampled - `superseded` adopts a pair another window committed and
        // `commit-failed` can carry a pending pair of unknown age, and a token
        // whose age we cannot bound reads as an offset we did not measure.
        const applied = this.adoptRotatedPairIntoLiveSession(
          rotated.pair,
          attempted.userId,
          attempted.generation,
          trigger !== "reactive",
        );
        if (applied.status === "rotated") {
          recordRotatedBearer(applied.token);
        }
        return applied;
      }
      case "superseded":
      case "commit-failed":
        // `superseded` is same-user by the store's user-mismatch-before-token
        // guard; `commit-failed` can carry a foreign-user pending pair from the
        // shared main-process store (R9 first-gate). The adopt guard bails on
        // either mismatch (→ transient, no session/UI change).
        return this.adoptRotatedPairIntoLiveSession(
          rotated.pair,
          attempted.userId,
          attempted.generation,
          trigger !== "reactive",
        );
      case "user-mismatch":
      case "deleted":
      case "tombstoned":
        // Callers adopt a switch or retire a file that is actually gone
        // before reaching here. A late call must not retire on its own.
        return { status: "transient" };
      case "refresh-rejected-account":
      case "refresh-rejected-credential":
        return this.applyLiveRefreshRejection(
          rotated.outcome,
          rotated.rejection,
          trigger,
        );
      case "refresh-network":
        // Only while the refresh scheduler retries it every minute: what is
        // announced ends at the retry that succeeds.
        if (this.isLiveRenewalDue(attempted.bearer)) {
          this.contextProvider.announceBearerRenewalDelayed();
        }
        return { status: "transient" };
      case "lock-busy":
      case "spend-pending":
      case "disk-full":
        // Transient; the access token in hand stays valid for its TTL.
        return { status: "transient" };
    }
  }

  /**
   * Whether the refresh scheduler is retrying `bearer`'s renewal: it runs for a
   * confirmed session only, and inside its lead window. `bearer` must still be
   * the live one, which an adoption or an account switch can replace while its
   * renewal is in flight.
   */
  private isLiveRenewalDue(bearer: string): boolean {
    if (useAuthStore.getState().status !== "signed-in") return false;
    if (this.currentBearer !== bearer) return false;
    const expiresAtMs = readAccessTokenExpiryMs(bearer);
    return (
      expiresAtMs !== null &&
      expiresAtMs - Date.now() <= DEFAULT_REFRESH_LEAD_MS
    );
  }

  /**
   * The ordinary mid-session expiry: a signed-in user editing local work whose
   * refresh authn rejects with a verdict about the TOKEN. This arm used to
   * a signed-out projection - it produced a real
   * `signed-out`, redirecting the shell out from under the work and firing
   * `useAuthIdentityTransition`'s destructive arm (which PURGES account-scoped
   * persisted state; reading positions are deleted from disk). The
   * stored-session path has always treated the identical verdict as
   * credential-scoped and held the plane, so the two disagreed about the same
   * outcome.
   *
   * The bearer in hand is the right one to hold on: the REFRESH token is what
   * was rejected, the access token keeps its own TTL, and it is the credential
   * the host is already serving local epics on. Identity comes from the live
   * profile rather than the file, because this path never re-reads the file
   * and the rotate's `pair` is `null` on every rejection.
   * Same demotion, DIFFERENT copy. Both hold the plane, but one is an expiry
   * the user can clear by signing in again and the other is terminal for this
   * account - telling the second group to "sign in again" sends them round a
   * loop with no exit. Within the credential arm the copy splits once more,
   * exactly as the stored-session path splits it: a user-epoch revoke is the
   * user's own "sign out everywhere" landing on this live session, and it is
   * told so rather than "expired" - `rejection` carries the scope here for
   * that purpose, and reading only the outcome string would drop it on the
   * path a signed-in user actually takes.
   */
  private applyLiveRefreshRejection(
    outcome: "refresh-rejected-account" | "refresh-rejected-credential",
    rejection: AuthRefreshRejection | null,
    trigger: string,
  ): SameUserRotateResult {
    if (outcome === "refresh-rejected-credential") {
      appLogger.info("[auth] live session refresh rejected", {
        trigger,
        scope: "credential",
        revocation: refreshRejectionRevocation(rejection),
      });
    }
    this.setLastError(
      outcome === "refresh-rejected-account"
        ? AUTH_ERROR_ACCOUNT_UNAVAILABLE
        : refreshRejectedCredentialError(rejection),
    );
    this.revokedHeldBearer =
      refreshRejectionRevocation(rejection) === "user-epoch"
        ? this.currentBearer
        : null;
    if (
      !this.demoteLiveSessionOnTerminalVerdict(
        this.currentBearer,
        refreshRejectedLoss(outcome),
      )
    ) {
      // No live identity to hold a plane FOR. Nothing to demote, so take the
      // old behaviour rather than inventing a session.
      this.clearUiSession();
      return { status: "signed-out" };
    }
    // NOT `signed-out` (the session was demoted, not cleared) and NOT
    // `transient` (callers read that as retriable, and re-driving a dead
    // refresh is the spend this whole path avoids).
    return { status: "credential-dead" };
  }

  /**
   * UI-only sign-out: abort the live context + project signed-out WITHOUT
   * touching the shared credentials file (only explicit user intent destroys it,
   * settled decision). Used by every automatic failure path; the watch
   * re-adopts if a sibling rotation later lands. `retired` only when the file
   * shows the identity is gone; every other fault is `unclassified`.
   */
  private clearUiSession(): void {
    this.applySignedOut("unclassified", false);
  }

  private rememberLocalPreferenceAccount(
    accountId: string,
    legacyEmail: string | null,
  ): void {
    if (!this.tokenStore.retiresAccountsInMain) {
      this.localPreferenceAccount = { accountId, legacyEmail };
    }
  }

  private clearUnclassifiedOnEmptyRecovery(generation: number): boolean {
    return (
      this.isIdentityCurrent(generation) &&
      !this.hasVerifiedSession() &&
      this.hasProjectedSession()
    );
  }

  private retireLocalAccount(
    accountId: string,
    explicitSignOut: boolean,
  ): void {
    const target = this.localPreferenceAccount;
    this.retireDepartedCacheOwner(accountId);
    releaseRetiredAccountLocally({
      accountId,
      legacyEmail: target?.accountId === accountId ? target.legacyEmail : null,
    });
    const wasHeld = target?.accountId === accountId;
    if (wasHeld) this.localPreferenceAccount = null;
    if (
      explicitSignOut ||
      wasHeld ||
      this.currentProfile?.userId === accountId
    ) {
      this.applySignedOut("retired", true);
    }
  }

  private hasProjectedSession(): boolean {
    return (
      this.currentBearer !== null ||
      this.contextProvider.current() !== null ||
      useAuthStore.getState().status === "signed-in"
    );
  }

  // Clear the UI session only when one is actually projected — avoids a redundant
  // signed-out emit when reconcile just confirms an already-absent session.
  // Both callers keep the file through a verdict, so nothing retires.
  private clearUiSessionIfSignedIn(): void {
    if (this.hasProjectedSession()) {
      this.clearUiSession();
    }
  }

  private async readTokenStore(
    context: string,
    current: () => boolean,
  ): Promise<StoredCredentials | null> {
    try {
      const stored = await this.tokenStore.get();
      if (this.tokenStoreReadFailures > 0 && current()) {
        this.tokenStoreReadFailures = 0;
        appLogger.info("[auth] token store readable again", {});
      }
      return stored;
    } catch (error) {
      if (current()) {
        const retries = this.tokenStoreReadFailures;
        this.tokenStoreReadFailures += 1;
        if (retries === 0) {
          appLogger.warn("[auth] token store unreadable", {
            context,
            error: loggableIpcError(error),
          });
        } else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0) {
          appLogger.warn("[auth] token store still unreadable", {
            context,
            error: loggableIpcError(error),
            retries,
          });
        }
      }
      throw error;
    }
  }

  private markStoreUnavailable(context: string, error: unknown): void {
    appLogger.warn(`[auth] token store unavailable (${context})`, {
      error: loggableIpcError(error),
    });
    this.projectStoreUnavailable(context);
  }

  /**
   * Credentials-file store fault (EACCES/EIO/malformed sidecar/…): surface
   * store-unavailable and project a UI-only signed-out. Never rethrows — a
   * fault must not tear down HostRuntimeProvider's startup, and never writes
   * or deletes the shared file.
   */
  private projectStoreUnavailable(context: string): void {
    this.setLastError(AUTH_ERROR_STORE_UNAVAILABLE);
    // An unreadable store hides the identity without ending its staged work.
    this.applySignedOut("store-unavailable", false);
    // Every store fault is transient from the session's point of view, so the
    // signed-out projection must never latch: arm the recovery loop here, at
    // the one seam every fault path passes through (the loop's own store read
    // keeps re-arming it while the fault persists, and stands down for a live
    // session).
    this.scheduleSessionRecovery(`${context}:store-unavailable`);
  }

  /**
   * Reconcile worker trigger. Single-flight with a trailing re-run so
   * overlapping watcher events collapse to one re-read after the in-flight
   * reconcile settles. Never writes, never spends.
   */
  private requestReconcile(): Promise<void> {
    if (this.isDisposed()) return Promise.resolve();
    if (this.currentReconcile !== null) {
      this.reconcileGeneration += 1;
      this.reconcileQueued = true;
      return this.currentReconcile;
    }
    const op = this.runReconcileOnce().finally(() => {
      if (this.currentReconcile === op) {
        this.currentReconcile = null;
      }
      if (this.reconcileQueued && !this.isDisposed()) {
        this.reconcileQueued = false;
        void this.requestReconcile();
      }
    });
    this.currentReconcile = op;
    return op;
  }

  private scheduleReconcileRetry(): void {
    if (this.disposed || this.reconcileRetryTimer !== null) return;
    const generation = this.identityGeneration;
    const delay = this.reconcileRetryDelayMs;
    this.reconcileRetryDelayMs = Math.min(
      delay * 2,
      SESSION_RECOVERY_MAX_DELAY_MS,
    );
    this.reconcileRetryTimer = AuthService.scheduleTimeout(() => {
      this.reconcileRetryTimer = null;
      if (this.isIdentityCurrent(generation)) void this.requestReconcile();
    }, delay);
  }

  private clearReconcileRetry(): void {
    if (this.reconcileRetryTimer !== null) {
      window.clearTimeout(this.reconcileRetryTimer);
      this.reconcileRetryTimer = null;
    }
    this.reconcileRetryDelayMs = SESSION_RECOVERY_INITIAL_DELAY_MS;
  }

  /**
   * VALIDATE-ONLY re-adoption from the credentials file:
   *   - file null → let main publish the desktop session end;
   *   - file present + access valid → applySignedIn (same-user rotation OR
   *     account switch OR signed-out→present);
   *   - file present + invalid/expired → hold a local session and hand off to
   *     recovery for any locked rotate.
   *
   * A local intent, a new reconcile request, or a newer live bearer overtakes
   * a validation already in flight.
   */
  private async runReconcileOnce(): Promise<void> {
    const identityGen = this.identityGeneration;
    const reconcileGen = ++this.reconcileGeneration;
    const originalBearer = this.currentBearer;
    const current = (): boolean =>
      this.isIdentityCurrent(identityGen) &&
      this.reconcileGeneration === reconcileGen &&
      this.currentBearer === originalBearer &&
      this.activeAttempt === null;
    // An undo can already own this pair while its watcher event is in flight.
    if ((await this.pendingUndoBlocksAdoption("reconcile")) || !current()) {
      return;
    }

    let stored: StoredCredentials | null;
    try {
      stored = await this.readTokenStore("reconcile.get", current);
    } catch {
      if (!current()) {
        return;
      }
      this.projectStoreUnavailable("reconcile.get");
      return;
    }
    if (!current()) return;
    if (stored === null || stored.token.length === 0) {
      this.clearReconcileRetry();
      this.acknowledgeMissingCredential(this.hasProjectedSession());
      return;
    }

    // Self-write / sibling-echo no-op: already on this bearer.
    if (stored.token === this.currentBearer) {
      this.clearReconcileRetry();
      return;
    }

    // Access-only: reconcile never spends. An expired file is left for the
    // proactive/reactive/interactive paths that own the locked rotate.
    const outcome = await this.validateToken(stored.token);
    if (!current()) {
      return;
    }
    // Adoption-time fence re-check (synchronous — no interleave between it
    // and the projection below): the entry fence can pass BEFORE a
    // superseding finalization even begins its undo, since this reconcile
    // was triggered by that very write's watcher echo. If an undo registered
    // while validation was in flight, this pass adopts nothing and the
    // recovery loop finishes the delete first.
    if (this.pendingUndoTokens.size > 0) {
      this.scheduleSessionRecovery("reconcile:pending-undo");
      return;
    }
    // The file can move without a renderer intent. Recheck that it still
    // serves the pair, including a quarantined undo owned by another window.
    const stillOnDisk = await this.storedSessionStillOnDisk(stored.token);
    if (!current()) return;
    if (!stillOnDisk) {
      this.scheduleReconcileRetry();
      return;
    }
    this.applyReconciledOutcome(stored, outcome);
  }

  /**
   * Projects a reconcile's access-only validation result onto the UI session
   * (never writes/spends itself). Same-user → rotate the lease in place
   * (host-runtime / cache state survives); signed-out→present or account
   * switch → full signed-in projection; network blip → leave the live session
   * intact; invalid/expired → UI-only sign-out plus a recovery-loop handoff
   * (the loop owns the locked rotate that can revive the stored session).
   */
  private applyReconciledOutcome(
    stored: StoredCredentials,
    outcome: ValidationOutcome,
  ): void {
    if (outcome.kind === "valid") {
      this.clearReconcileRetry();
      const liveUserId = this.contextProvider.current()?.identity.userId;
      if (
        liveUserId !== undefined &&
        liveUserId === outcome.user.user.id &&
        // ...AND we already hold a VERIFIED session. Under `unverified` the
        // live context carries the same `userId` (it was minted from the same
        // on-disk identity), so this branch would otherwise capture the
        // promotion case and rotate the bearer in place - and
        // `rotateLiveBearer` deliberately never touches the store, so the
        // status would stay `unverified` FOREVER despite a successful verdict
        // in hand. There is no later trigger to correct it: a
        // credential-scoped rejection has already settled the recovery loop.
        //
        // A first valid verdict for an unverified session is a PROMOTION, not
        // a rotation, so it falls through to `applySignedIn` - which handles
        // the same-user case by rotating the context in place anyway (keeping
        // the "same user => same context object" invariant) while also
        // projecting the signed-in state the store is missing.
        this.hasVerifiedSession()
      ) {
        // Same-user adopt (external sibling rotation or a self-write echo that
        // raced past the pre-validate no-op): rotate the lease in place.
        this.rotateLiveBearer(liveUserId, stored.token);
        if (
          this.currentProfile?.displayCachedAvatar === true &&
          !this.disposed &&
          this.currentBearer === stored.token
        ) {
          this.clearProvisionalValidationRetry();
          this.provisionalStoredCredentials = null;
          this.commitSubscriptionStatus(
            outcome.user.userSubscription.subscriptionStatus,
          );
          this.reprojectSameUserIdentity(outcome.user);
          this.cacheValidatedIdentity(outcome.user);
        }
        return;
      }
      // Signed-out → present, or account switch: full signed-in projection.
      this.applySignedIn(stored.token, outcome.user, undefined, null);
      return;
    }
    if (outcome.kind === "network-error") {
      // Transient: cannot adopt an unvalidated bearer, and a live session is
      // never torn down over a blip. With NO live session there is also no
      // later file event guaranteed (authn recovering writes nothing), so the
      // adoption is handed to the recovery loop instead of dropped.
      if (this.hasVerifiedSession()) {
        this.scheduleReconcileRetry();
        return;
      }
      this.clearReconcileRetry();
      // Same entitlement to local disk as the startup and recovery arms.
      this.applyUnverifiedSession(stored);
      this.scheduleSessionRecovery("reconcile:validate-network");
      return;
    }
    // Invalid/expired but PRESENT: the file may still hold a perfectly
    // refreshable session (a 4h-expired access token next to a 30d refresh
    // token), so the spend is handed to the recovery loop, which owns the
    // locked rotate - never latch a dead state over a file that is one refresh
    // call away from a live session.
    //
    // The rejection concerns the file's new token. This window can still
    // hold a different bearer and an unverified local session for that account.
    //
    // `stored` is non-null here, so an identity to hold the plane for exists by
    // construction - the same identity the network-error arm above holds on.
    // The file-is-gone case, which genuinely has nobody to hold it for, is
    // handled earlier and still clears.
    this.clearReconcileRetry();
    this.applyUnverifiedSession(stored);
    this.scheduleSessionRecovery("reconcile:rejected");
  }

  /**
   * Proactively rotates the access token ahead of its TTL. Driven by the refresh
   * scheduler shortly before `exp`, so a still-valid-but-soon-to-expire bearer is
   * renewed before the host's connection-captured copy can go stale (the
   * overnight-session 401). The spend runs through the locked `rotate` op (in
   * main, under the file lock), and identity is unchanged on success so the live
   * lease rotates in place (observably silent on the provider). Single-flight,
   * and serialized against the reactive `revalidateCurrentContext` path so the
   * two can't both drive a rotate on the same base; a no-op when signed out.
   */
  private forceRefresh(): Promise<void> {
    const expected = this.captureLiveSessionAuthority();
    if (expected === null) {
      return Promise.resolve();
    }
    return this.forceRefreshExpectedSession(expected, null).then(
      () => undefined,
    );
  }

  private releaseStaleQueuedForceRefresh(): void {
    if (
      this.currentForceRefresh === null ||
      this.currentForceRefreshDispatched
    ) {
      return;
    }
    const authority = this.currentForceRefreshAuthority;
    const allCancelled =
      this.currentForceRefreshSignals.length > 0 &&
      this.currentForceRefreshSignals.every(
        (entry) => entry !== null && entry.aborted,
      );
    if (
      authority === null ||
      !this.isCloudAuthorizedAuthority(authority) ||
      allCancelled
    ) {
      this.currentForceRefresh = null;
      this.currentForceRefreshAuthority = null;
      this.currentForceRefreshSignals = [];
      this.currentForceRefreshActiveRunId = null;
    }
  }

  /**
   * Refresh only the session authority supplied by the caller. This is used by
   * the session-list repair so a late response for account A cannot rotate or
   * clear the credential that account B installed in the meantime.
   */
  private async forceRefreshExpectedSession(
    expected: LiveSessionAuthority,
    signal: AbortSignal | null,
  ): Promise<LiveSessionAuthority | null> {
    if (
      !this.isCloudAuthorizedAuthority(expected) ||
      signal?.aborted === true
    ) {
      return null;
    }
    this.releaseStaleQueuedForceRefresh();
    if (this.currentForceRefresh !== null) {
      const activeAuthority = this.currentForceRefreshAuthority;
      if (
        activeAuthority === null ||
        activeAuthority.generation !== expected.generation ||
        activeAuthority.userId !== expected.userId ||
        activeAuthority.credentials !== expected.credentials
      ) {
        return null;
      }
      this.currentForceRefreshSignals.push(signal);
      await this.currentForceRefresh;
      return this.captureCloudAuthorizedSessionAuthority(expected);
    }
    const runId = (this.currentForceRefreshRunId += 1);
    const signals: Array<AbortSignal | null> = [signal];
    this.currentForceRefreshAuthority = expected;
    this.currentForceRefreshSignals = signals;
    this.currentForceRefreshActiveRunId = runId;
    this.currentForceRefreshDispatched = false;
    const op = this.forceRefreshOnce(
      expected,
      () => signals.every((entry) => entry !== null && entry.aborted),
      () => {
        if (this.currentForceRefreshActiveRunId === runId) {
          this.currentForceRefreshDispatched = true;
        }
      },
    ).finally(() => {
      if (this.currentForceRefreshActiveRunId === runId) {
        this.currentForceRefresh = null;
        this.currentForceRefreshAuthority = null;
        this.currentForceRefreshSignals = [];
        this.currentForceRefreshActiveRunId = null;
        this.currentForceRefreshDispatched = false;
      }
    });
    if (this.currentForceRefreshActiveRunId === runId) {
      this.currentForceRefresh = op;
    }
    await op;
    return this.captureCloudAuthorizedSessionAuthority(expected);
  }

  private async forceRefreshOnce(
    expected: LiveSessionAuthority,
    allCancelled: () => boolean,
    markDispatched: () => void,
  ): Promise<void> {
    if (!this.isCloudAuthorizedAuthority(expected) || allCancelled()) {
      return;
    }
    // Defer to an in-flight reactive revalidation. Both paths drive the locked
    // `rotate`; awaiting here serializes the proactive and reactive refreshes
    // within this process, and the file lock serializes across processes - so at
    // most one process ever spends a given refresh token.
    if (
      this.currentRevalidation !== null &&
      this.currentRevalidationGeneration === expected.generation
    ) {
      await this.currentRevalidation;
      if (!this.isCloudAuthorizedAuthority(expected) || allCancelled()) {
        return;
      }
    }
    markDispatched();
    const capturedFact = this.credentialFactFor(
      expected.userId,
      expected.bearer,
    );
    let rotated: TokenRotateResult;
    try {
      rotated = await this.tokenStore.rotate({
        userId: expected.userId,
        token: expected.bearer,
      });
    } catch (error) {
      if (!this.isLiveSessionAuthority(expected)) {
        return;
      }
      this.markStoreUnavailable("proactive.rotate", error);
      return;
    }
    this.recordRotateRevocation(
      rotated,
      expected.userId,
      expected.bearer,
      capturedFact,
    );
    if (!this.isLiveSessionAuthority(expected)) {
      return;
    }
    if (fileOutcomeNeedsReconcile(rotated.outcome)) {
      await this.requestReconcile();
      return;
    }
    // `superseded` here adopts a sibling's rotation without spending; `deleted`/
    // `user-mismatch`/`tombstoned`/`refresh-rejected-account` clear the UI
    // session (no resurrection); `refresh-rejected-credential` is the genuine
    // expiry and DEMOTES to `unverified` rather than clearing, so the local
    // plane survives a mid-session expiry; transient outcomes leave the bearer
    // for the reactive path. Identical handling to the reactive rotate.
    this.applyLiveRotateOutcome(rotated, expected, "proactive");
  }

  /**
   * Shared token-application tail. Invoked by the device-flow finalizer with a
   * minted `{ token, refreshToken }` pair. Validates against AuthnV3, then on
   * `valid` persists, provisions the local CLI, and projects signed-in; a
   * `rejected`/`network-error` outcome surfaces `AUTH_ERROR_SIGN_IN_FAILED` so
   * the header sign-in surface renders "Sign-in failed - please try again"
   * instead of the "Session expired" copy that belongs to the rehydration path.
   *
   * Only applied while the attempt it belongs to is still active: a pair
   * captured for epoch `E` is dropped silently if a fresh `signIn()` replaced
   * the active attempt between dispatch and final projection.
   */
  private async applyTokenInternal(
    token: string,
    refreshToken: string,
    expectedOAuthEpoch: number | null,
  ): Promise<TokenApplicationOutcome> {
    if (this.disposed) {
      return "superseded";
    }
    // Captured before the first await. The attempt epoch is consumed before
    // the save/provision awaits below, so this generation is the only fence
    // that can drop the finalization once a `signOut()` / newer `signIn()`
    // interleaves with them.
    const generation = this.identityGeneration;
    if (token.length === 0) {
      if (!this.isAttemptCurrent(expectedOAuthEpoch)) {
        appLogger.debug(
          "[auth] ignored empty token from stale OAuth callback",
          {
            expectedEpoch: expectedOAuthEpoch ?? "cold-start",
          },
        );
        return "superseded";
      }
      appLogger.warn("[auth] OAuth callback delivered an empty token", {});
      this.clearPendingTimeout();
      this.clearActiveAttempt();
      this.applyFailure(AUTH_ERROR_SIGN_IN_FAILED);
      return "failed";
    }
    if (!this.isAttemptCurrent(expectedOAuthEpoch)) {
      appLogger.debug("[auth] ignored stale OAuth callback before validation", {
        expectedEpoch: expectedOAuthEpoch ?? "cold-start",
      });
      return "superseded";
    }
    this.clearPendingTimeout();
    const outcome = await this.validateToken(token);
    if (this.isDisposed()) {
      return "superseded";
    }

    // After the async validation, the state machine may have moved on: a
    // fresh `signIn()` could have minted a new attempt. In that case this
    // result is stale and must not mutate state.
    if (!this.isAttemptCurrent(expectedOAuthEpoch)) {
      appLogger.debug("[auth] ignored stale OAuth callback after validation", {
        expectedEpoch: expectedOAuthEpoch ?? "cold-start",
      });
      return "superseded";
    }
    if (outcome.kind === "valid") {
      // Interactive sign-in: write the freshly-minted pair + validated identity to
      // the shared credentials file. `signIn` stamps `savedAt` in main and
      // rejects if the write cannot land. This is the file the host's
      // owner gate reads, written BEFORE we flip signed-in (which enables host
      // RPCs) - so on a brand-new sign-in the owner is pinned before the first
      // connection, closing the UNAUTHORIZED race that would burn refresh tokens.
      // (This subsumes the old best-effort `ensureLocalProvisioning`/`cliLogin`
      // seed, which would now be a second, unsynchronized writer to the same file.)
      //
      // The attempt stays ACTIVE through this durable write — it is consumed
      // only after the post-save fence below passes. The fence must cover the
      // write itself, not just the projection: a supersession landing mid-save
      // otherwise leaves this attempt's credentials on disk where a failed
      // successor's next launch would rehydrate them.
      this.rememberPendingSignIn(token, outcome.user.user.id);
      const signInError: unknown = await this.tokenStore
        .signIn({ token, refreshToken }, identityFromUser(outcome.user))
        .then(
          () => null,
          (error: unknown) => error ?? new Error("sign-in save rejected"),
        );
      // Checked before acting on the outcome: a transition (or dispose) that
      // landed during the write owns the state now, so neither the signed-in
      // projection nor the failure projection below may run for this stale
      // finalization — and the durable write this stale finalization just
      // made must not survive it either.
      if (
        !this.isIdentityCurrent(generation) ||
        !this.isAttemptCurrent(expectedOAuthEpoch)
      ) {
        appLogger.debug(
          "[auth] dropped sign-in finalization superseded during token save",
          {},
        );
        this.clearPendingSignIn(token);
        await this.undoSupersededCredentialSave(token);
        return "superseded";
      }
      // Consume the attempt now that the save is settled and still ours; a
      // replayed device result for this epoch is stale from here on.
      this.clearActiveAttempt();
      if (signInError !== null) {
        // Without the persisted pair the "signed-in" projection would be a
        // lie the next launch cannot rehydrate and the rotate cannot refresh.
        // Fail the sign-in as a product failure instead.
        appLogger.warn(
          "[auth] failed to persist accepted sign-in credentials",
          { error: describeLogError(signInError) },
        );
        this.clearPendingSignIn(token);
        this.applyFailure(
          isDiskFullSignInError(signInError)
            ? AUTH_ERROR_DISK_FULL
            : AUTH_ERROR_SIGN_IN_FAILED,
        );
        return "failed";
      }

      this.setLastError(null);
      if (!this.tokenStore.retiresAccountsInMain)
        this.clearPendingSignIn(token);
      this.applySignedIn(token, outcome.user, undefined, {
        fact: this.localCredentialRemoval,
        generation,
      });
      // Terminal success of an interactive device-flow attempt (this method's
      // only caller is `finalizeDeviceResult`). Passive token restores use a
      // different path and deliberately never count as sign-ins.
      Analytics.getInstance().track(AnalyticsEvent.SignInSucceeded, null);
      return "applied";
    }
    // Validation `rejected` OR `network-error`: do not persist. Surface
    // `sign-in-failed` so the header sign-in surface renders a retry CTA.
    appLogger.warn("[auth] OAuth token validation failed", {
      outcome: outcome.kind,
    });
    this.clearActiveAttempt();
    this.applyFailure(AUTH_ERROR_SIGN_IN_FAILED);
    return "failed";
  }

  /**
   * Undo for a credential save whose attempt was superseded mid-write: an
   * atomic compare-and-delete at the store's own authority (main's file
   * lock) removes the pair ONLY if the store still holds exactly the token
   * this stale finalization wrote — any other window's `signIn` serializes
   * wholly before or after it, so a successor's pair can never be destroyed
   * by a stale comparison. A failed undo has a real consequence (the stale
   * pair would rehydrate on a later launch if the successor fails), so it is
   * remembered and arms recovery, which completes the delete before adopting
   * anything durable. When nothing newer is live (a sign-out or dispose
   * superseded it and no attempt is in flight) it also surfaces through the
   * shared store-fault seam.
   */
  private async undoSupersededCredentialSave(token: string): Promise<void> {
    // Recorded BEFORE the attempt, not on failure: the very write being
    // undone has already fired the store watcher, so a reconcile can start
    // while this delete is still in flight — it must hit the fence during
    // that window too. The fence's own retry is a concurrent idempotent
    // compare-and-delete, so the overlap is harmless. On success only THIS
    // token is removed — never a blanket clear, which would drop the record
    // of a sibling undo that is still failing.
    this.pendingUndoTokens.add(token);
    try {
      await this.tokenStore.deleteIfToken(token);
      this.pendingUndoTokens.delete(token);
    } catch (error) {
      // This finalization returned before projecting a session, so a live
      // session or an attempt in flight now belongs to something newer and is
      // not this failure's to clear.
      if (this.hasProjectedSession() || this.isInteractiveAttemptInFlight()) {
        appLogger.warn(
          "[auth] superseded-save undo failed; keeping the newer session or attempt",
          { error: describeLogError(error) },
        );
        this.scheduleSessionRecovery("undo-superseded-save:store-unavailable");
        return;
      }
      this.markStoreUnavailable("undo-superseded-save", error);
    }
  }

  /**
   * The ONE fence in front of EVERY durable-adoption path — the recovery
   * tick, the watcher reconcile, and any future reader of the store. While a
   * superseded-save undo is pending, either the retry completes it now (the
   * cleaned store may then be trusted) or this pass is refused and the
   * recovery loop is armed to finish the job. A path that reads durable
   * credentials without calling this first re-adopts the exact zombie the
   * attempt fence dropped.
   */
  private async pendingUndoBlocksAdoption(trigger: string): Promise<boolean> {
    if (await this.retryPendingCredentialUndo()) {
      return false;
    }
    if (!this.disposed) {
      this.scheduleSessionRecovery(`${trigger}:pending-undo`);
    }
    return true;
  }

  /**
   * Drains the pending-undo set token by token. `true` means the store is
   * clean: nothing pending, or every retry just settled (`kept` is settled
   * too — someone else's pair owns the file now and that stale one is
   * gone). `false` means at least one conditional delete is STILL failing
   * and nothing durable may be adopted this pass. Removal is strictly
   * per-token: a settled undo never clears a sibling's record.
   */
  private async retryPendingCredentialUndo(): Promise<boolean> {
    for (const token of [...this.pendingUndoTokens]) {
      try {
        const result = await this.tokenStore.deleteIfToken(token);
        this.pendingUndoTokens.delete(token);
        appLogger.info("[auth] completed pending superseded-save undo", {
          result,
        });
      } catch (error) {
        appLogger.warn("[auth] pending superseded-save undo still failing", {
          error: describeLogError(error),
        });
      }
    }
    return this.pendingUndoTokens.size === 0;
  }

  /**
   * Device-flow terminal finalizer. Applies a device poll outcome ONLY if the
   * live attempt is still the one with this epoch - so a result for a superseded
   * attempt (a newer `signIn()` took over) is dropped. The `authorized` path
   * converges on the shared `applyTokenInternal` tail; terminal failures surface
   * a kind-specific error.
   */
  private async finalizeDeviceResult(
    result: DeviceFlowResult,
    expectedEpoch: number,
  ): Promise<void> {
    if (this.disposed) {
      return;
    }
    const attempt = this.activeAttempt;
    if (attempt === null || attempt.epoch !== expectedEpoch) {
      return;
    }
    if (result.kind === "authorized") {
      // Set BEFORE the first await, like every other terminal outcome below:
      // an overlapping start() invoked after this attempt's signIn() shares
      // its identityGeneration (nothing bumps it again until a fresh sign-in
      // /out), so the generation fence alone cannot stop a straggling
      // rehydration from clobbering the identity applyTokenInternal is about
      // to establish. `authResolvedDuringStart` is the only guard for that.
      if (this.starting) {
        this.authResolvedDuringStart = true;
      }
      // The approval has landed; only token validation/persistence remains.
      // Flip the surface off "Waiting for approval" NOW - validation can take
      // seconds (network retries, credentials-file lock), and through that
      // window the panel would otherwise claim the approval never arrived.
      const progress = this.deviceProgress;
      if (progress !== null) {
        this.setDeviceProgress({ ...progress, phase: "finalizing" });
      }
      await this.applyTokenInternal(
        result.token,
        result.refreshToken,
        expectedEpoch,
      );
      return;
    }
    // Terminal device failure (denied / expired / unrecoverable error).
    this.clearPendingTimeout();
    this.clearActiveAttempt();
    if (this.starting) {
      this.authResolvedDuringStart = true;
    }
    this.applyFailure(deviceFailureError(result));
  }

  /**
   * Link-code sign-in, confirm-gated: CLAIMS the scanned public code — which
   * grants nothing beyond the private polling secret and a spot in front of
   * the desktop's approve/reject prompt — then polls WITH THAT SECRET until
   * the desktop decides. An approved poll lands the minted pair through the
   * SAME validate → persist → signed-in tail as a device-flow authorization
   * (`applyTokenInternal`), so the resulting session is indistinguishable
   * from any other sign-in to the rest of the app.
   *
   * Runs inside the SAME `Attempt` lifecycle as device sign-in: it registers
   * as the active attempt (superseding any in-flight one), every post-await
   * branch is fenced on that attempt identity, and the token tail receives
   * the attempt epoch. A link attempt superseded by a newer sign-in becomes
   * a silent no-op — a late approval can never overwrite the newer session,
   * and a late denial/timeout can never sign it out.
   */
  async signInWithLinkCode(code: string): Promise<LinkLoginSignInResult> {
    if (this.disposed) {
      return { kind: "superseded" };
    }
    this.advanceIdentityGeneration();
    this.settleSessionRecovery("interactive-attempt");
    this.clearProvisionalValidationRetry();
    this.setLastError(null);
    const attempt = this.beginAttempt();
    // Global signing-in projection, tagged as a LINK attempt: it disables the
    // sibling device sign-in action while this claim runs (defense in depth on
    // top of the fence), and it withholds the device flow's retry escape
    // hatch, which here would supersede a claim the user is at that moment
    // being asked to approve on their desktop.
    useAuthStore.getState().setSigningIn("link");

    const authnBaseUrl = this.runnerHost.authnBaseUrl;
    // Device identity for the approver's prompt, best first: the shell's
    // native self-description ("iPhone 16 Pro") where one exists, else the
    // WebView UA. Carried in the claim BODY because the phone's native HTTP
    // layer rewrites the transport User-Agent to a generic one that names
    // nothing.
    const describer = this.runnerHost.deviceDescriber;
    const described = describer === null ? null : await describer.describe();
    // Fenced BEFORE the claim, not only after it. `describe()` is a native
    // round trip, and a newer sign-in landing during it would otherwise let
    // this dead attempt spend the account's single live unclaimed code: the QR
    // still on the desktop screen dies, and the desktop raises an approval
    // prompt for a claim nobody is waiting on.
    if (this.isDisposed() || this.activeAttempt !== attempt) {
      return { kind: "superseded" };
    }
    const claimed = await claimLinkLoginCodeViaHttp(
      authnBaseUrl,
      code,
      described ?? navigator.userAgent,
    );
    if (this.isDisposed() || this.activeAttempt !== attempt) {
      return { kind: "superseded" };
    }
    if (claimed.kind !== "claimed") {
      this.clearActiveAttempt();
      this.applyLinkLoginFailure();
      if (claimed.kind === "invalid-code" || claimed.kind === "rate-limited") {
        return { kind: claimed.kind };
      }
      return { kind: "network-error" };
    }
    return this.pollLinkLoginResult(authnBaseUrl, claimed, attempt);
  }

  /**
   * The claim's poll loop, fenced on `attempt`: a superseded attempt returns
   * silently without touching global auth state — the superseding flow owns
   * it now. Terminal outcomes for the CURRENT attempt consume it and project
   * failure exactly like a failed device attempt.
   */
  private async pollLinkLoginResult(
    authnBaseUrl: string,
    claim: {
      readonly secret: string;
      readonly pollIntervalSeconds: number;
      readonly matchCode: string | null;
    },
    attempt: Attempt,
  ): Promise<LinkLoginSignInResult> {
    const { secret, pollIntervalSeconds, matchCode } = claim;
    const failCurrent = (
      result: LinkLoginSignInResult,
    ): LinkLoginSignInResult => {
      this.clearActiveAttempt();
      this.setLinkLoginProgress(null);
      this.applyLinkLoginFailure();
      return result;
    };
    const deadline = Date.now() + LINK_LOGIN_APPROVAL_TIMEOUT_MS;
    let intervalMs = Math.max(1_000, pollIntervalSeconds * 1_000);
    let transportFailures = 0;
    while (Date.now() < deadline) {
      // Published BEFORE the sleep, off the same `intervalMs` the loop is
      // about to wait out — so a directive-stretched wait is counted down at
      // its real length, never at the interval the claim first advertised.
      const nextPollAtMs = Date.now() + intervalMs;
      this.setLinkLoginProgress({ nextPollAtMs, phase: "waiting", matchCode });
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      if (
        this.isDisposed() ||
        this.activeAttempt !== attempt ||
        attempt.abortController.signal.aborted
      ) {
        return { kind: "superseded" };
      }
      this.setLinkLoginProgress({
        nextPollAtMs,
        phase: "checking",
        matchCode,
      });
      const polled = await linkLoginTokenViaHttp(authnBaseUrl, secret);
      if (this.isDisposed() || this.activeAttempt !== attempt) {
        return { kind: "superseded" };
      }
      switch (polled.kind) {
        case "authorized": {
          this.setLinkLoginProgress({
            nextPollAtMs,
            phase: "finalizing",
            matchCode,
          });
          // The shared tail re-checks the epoch, consumes the attempt on
          // success, and drops a finalization superseded mid-persist.
          const applied = await this.applyTokenInternal(
            polled.response.token,
            polled.response.refreshToken,
            attempt.epoch,
          );
          return linkResultForTokenApplication(applied);
        }
        case "authorization-pending":
          transportFailures = 0;
          // Snap back to the server-directed floor: a transient slow-down
          // must not leave the cadence ratcheted up for the rest of the
          // wait — approval is imminent in this state by definition.
          intervalMs = Math.max(1_000, pollIntervalSeconds * 1_000);
          continue;
        case "slow-down":
          transportFailures = 0;
          // Follow the directive in both directions rather than ratcheting
          // monotonically upward.
          intervalMs = Math.max(
            1_000,
            (polled.retryAfterSeconds ?? pollIntervalSeconds) * 1_000,
          );
          continue;
        case "access-denied":
          return failCurrent({ kind: "denied" });
        case "invalid-code":
          return failCurrent({ kind: "invalid-code" });
        case "network-error":
          transportFailures += 1;
          if (transportFailures >= 3) {
            return failCurrent({ kind: "network-error" });
          }
          continue;
      }
    }
    return failCurrent({ kind: "timed-out" });
  }

  /**
   * The "Link mobile app" panel's view of its current code — whether a phone
   * has claimed it and the claimant metadata for the confirmation prompt.
   * The raw bearer stays inside this auth boundary.
   */
  async fetchLinkLoginStatus(
    code: string,
    signal: AbortSignal,
  ): Promise<LinkLoginStatusFetchResult> {
    // Verdict-gated - see `mintLinkLoginCode`. This is the APPROVAL side of
    // linking another device to the account, so an unconfirmed bearer here does
    // not leak a read: it grants account access.
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.linkLoginStatus(bearer, code, signal);
  }

  /** The panel's approve/reject decision on a claimed code. */
  async respondLinkLogin(
    code: string,
    approve: boolean,
  ): Promise<RespondLinkLoginFetchResult> {
    // Verdict-gated - see `mintLinkLoginCode`. Approving a device link on a
    // bearer nothing has confirmed is the sharpest case in this file: a token
    // revoked an hour ago would otherwise be enough to admit a new device.
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return this.runnerHost.respondLinkLogin(bearer, code, approve);
  }

  /**
   * Settings ▸ Credits: the credit offers the signed-in user can see. The raw
   * bearer stays inside this auth boundary, and a refusal is a result kind
   * the panel renders as no list, never a sign-out.
   */
  async listCreditOffers(
    signal: AbortSignal,
  ): Promise<ListCreditOffersFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return listCreditOffersViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      signal,
    );
  }

  /** Claims one credit offer for the signed-in user. */
  async claimCreditOffer(
    campaignId: string,
  ): Promise<ClaimCreditOfferFetchResult> {
    const bearer = this.cloudBearer();
    if (bearer === null) {
      return { kind: "unauthorized" };
    }
    return claimCreditOfferViaHttp(
      this.runnerHost.authnBaseUrl,
      bearer,
      campaignId,
    );
  }

  /**
   * An interactive sign-in owns the session: one of this window's attempts, or
   * a sibling window's `signing-in` projected here, which starts no attempt of
   * ours. Read fresh after every await - the projection can land during one.
   */
  private isInteractiveAttemptInFlight(): boolean {
    return (
      this.activeAttempt !== null ||
      useAuthStore.getState().status === "signing-in"
    );
  }

  /**
   * Epoch-currency check used by async finalization paths. Returns true iff
   * the captured epoch still matches the live attempt's epoch. A finalizer that
   * captured epoch `E` no-ops once a newer `signIn()` has replaced the active
   * attempt (or it was already consumed/torn down, leaving `null`).
   */
  private isAttemptCurrent(expectedEpoch: number | null): boolean {
    return (this.activeAttempt?.epoch ?? null) === expectedEpoch;
  }

  /**
   * Supersedes (or tears down) the live attempt: aborts its controller so an
   * in-flight device fetch is discarded, and cancels its main-process device
   * poll so no ~10-minute poll leaks. Leaves `activeAttempt === null`.
   */
  private discardActiveAttempt(): void {
    const attempt = this.activeAttempt;
    if (attempt === null) {
      return;
    }
    attempt.abortController.abort();
    attempt.resultDisposable?.dispose();
    if (attempt.deviceSession !== null) {
      attempt.deviceSession.cancel();
    }
    this.setDeviceProgress(null);
    this.setLinkLoginProgress(null);
    this.activeAttempt = null;
  }

  /**
   * Concludes the active attempt from a terminal finalizer: disposes its
   * device-result subscription (releasing the `onResult`/IPC closure) and clears
   * it. Unlike `discardActiveAttempt`, it does NOT abort/cancel - the attempt
   * has already settled, so there is nothing to tear down.
   */
  private clearActiveAttempt(): void {
    this.activeAttempt?.resultDisposable?.dispose();
    this.activeAttempt = null;
  }

  /**
   * Discards the current attempt (see `discardActiveAttempt`) and starts a new
   * one with a fresh, globally-unique epoch.
   */
  private beginAttempt(): Attempt {
    this.clearPendingTimeout();
    this.discardActiveAttempt();
    const epoch = ++this.nextEpoch;
    const attempt: Attempt = {
      epoch,
      abortController: new AbortController(),
      deviceSession: null,
      resultDisposable: null,
    };
    this.activeAttempt = attempt;
    return attempt;
  }

  onChange(listener: AuthListener): Disposable {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  onErrorChange(handler: AuthErrorListener): Disposable {
    this.errorListeners.add(handler);
    return {
      dispose: () => {
        this.errorListeners.delete(handler);
      },
    };
  }

  getStatus(): AuthStatus {
    return useAuthStore.getState().status;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  clearLastError(): void {
    this.setLastError(null);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.advanceIdentityGeneration();
    this.refreshScheduler.stop();
    this.clearProvisionalValidationRetry();
    this.provisionalStoredCredentials = null;
    if (this.sessionRecoveryTimer !== null) {
      AuthService.cancelTimeout(this.sessionRecoveryTimer);
      this.sessionRecoveryTimer = null;
    }
    if (this.mainAuthorityTimer !== null) {
      AuthService.cancelTimeout(this.mainAuthorityTimer);
      this.mainAuthorityTimer = null;
    }
    for (const disposeWake of this.wakeDisposers) {
      disposeWake();
    }
    this.wakeDisposers.length = 0;
    this.clearPendingTimeout();
    // Tear down any in-flight attempt so a device poll loop in the shell's main
    // process doesn't keep running after this service is gone.
    if (this.activeAttempt !== null) {
      this.activeAttempt.abortController.abort();
      this.activeAttempt.resultDisposable?.dispose();
      this.activeAttempt.deviceSession?.cancel();
      this.activeAttempt = null;
    }
    if (this.callbackDisposable !== null) {
      this.callbackDisposable.dispose();
      this.callbackDisposable = null;
    }
    if (this.tokenStoreChangeDisposable !== null) {
      this.tokenStoreChangeDisposable.dispose();
      this.tokenStoreChangeDisposable = null;
    }
    this.signInStorageChangeDisposable?.dispose();
    this.signInStorageChangeDisposable = null;
    this.reconcileQueued = false;
    this.currentReconcile = null;
    this.clearReconcileRetry();
    this.authStoreUnsubscribe();
    this.commitLiveCredential(null, null, null);
    this.contextProvider.dispose();
    this.listeners.clear();
    this.errorListeners.clear();
    this.sessionSnapshotListeners.clear();
    for (const { unsubscribe } of this.voiceCallStandingRegistrations) {
      unsubscribe();
    }
    this.voiceCallStandingRegistrations.clear();
    this.deviceProgressListeners.clear();
    this.linkLoginProgressListeners.clear();
  }

  /**
   * Browser-return signal handler. The shell delivers a payload-free nudge when
   * the user comes back from the device-approval tab (the `traycer://` deep
   * link). It carries no token or code: it only pokes the in-flight device poll
   * to fire immediately so approval is picked up without waiting out the poll
   * interval. With no live attempt (a cold-start replay, or one already
   * settled) there is nothing to nudge, so it is a no-op. The token always
   * arrives through `finalizeDeviceResult`, never here.
   */
  private handleReturnSignal(): void {
    if (this.disposed) {
      return;
    }
    this.activeAttempt?.deviceSession?.pollNow();
  }

  /**
   * Epoch-scoped attempt timeout. Fires the expiry failure ONLY when the live
   * attempt is still the exact attempt the timer was scheduled for, so a stray
   * timer from a superseded attempt can never kill a newer one (e.g. a timer
   * from an abandoned attempt firing after the user retried). The attempt times
   * out at the `device_code` TTL (`expires_in`).
   */
  private handleAttemptTimeout(epoch: number): void {
    if (this.disposed) {
      return;
    }
    this.pendingTimeoutHandle = null;
    const attempt = this.activeAttempt;
    if (attempt === null || attempt.epoch !== epoch) {
      return;
    }
    if (useAuthStore.getState().status !== "signing-in") {
      appLogger.debug(
        "[auth] sign-in timeout ignored outside signing-in state",
        {
          status: useAuthStore.getState().status,
        },
      );
      return;
    }
    // Dispose the result subscription (via clearActiveAttempt) BEFORE cancelling
    // the session, mirroring discardActiveAttempt's dispose-before-cancel order:
    // even if a session's cancel() ever delivered the terminal result
    // synchronously, there is no live onResult handler left to re-enter this
    // finalizer.
    this.clearActiveAttempt();
    attempt.deviceSession?.cancel();
    this.setDeviceProgress(null);
    this.setLinkLoginProgress(null);
    if (this.starting) {
      this.authResolvedDuringStart = true;
    }
    this.applyFailure(AUTH_ERROR_DEVICE_EXPIRED);
  }

  /**
   * Schedules the single in-flight attempt timer. Only one attempt is ever live
   * at a time, so a single handle suffices; the captured `epoch` makes the
   * handler a no-op if the attempt has been superseded by the time it fires.
   */
  private scheduleAttemptTimeout(epoch: number, durationMs: number): void {
    this.clearPendingTimeout();
    this.pendingTimeoutHandle = AuthService.scheduleTimeout(() => {
      this.handleAttemptTimeout(epoch);
    }, durationMs);
  }

  /**
   * Validates a bearer token against AuthnV3's `/api/v3/user` endpoint.
   *
   * Calls the runner-host full-identity validator so desktop validation runs
   * in Electron main instead of the CSP-constrained renderer. The `valid`
   * variant carries the complete `AuthenticatedUser` (not just the narrow
   * profile), which `RequestContext` minting needs so client-minted contexts
   * preserve the same identity shape that host-minted contexts already
   * carry.
   *
   * Access-only: validates the bearer without spending. A stale/expired
   * token returns `rejected`; the refresh spend is owned exclusively by the
   * locked `rotate` path, never here.
   *
   * Also the renderer's SERVER-TIME TAP. Every outcome that came back from a
   * real response carries the authn `Date` header, and this is the one funnel
   * all of them pass through - startup rehydration, the reactive 401
   * revalidation, device-flow finalization. The reactive path is the one that
   * matters most: it is exactly the call the stream makes when it believes its
   * bearer expired, so on a machine with a wrong clock the very first cycle of
   * what used to be the terminal loop lands a sample.
   */
  private async validateToken(token: string): Promise<ValidationOutcome> {
    const outcome = await this.runnerHost.validateAuthTokenIdentity(token);
    if (outcome.kind !== "network-error") {
      recordAuthServerTime(outcome.serverTime);
    }
    return outcome;
  }

  /**
   * Projects the validated identity into the request context, store and
   * persistence snapshot. Which context operation that means depends on who
   * is already live:
   *
   *  - SAME user already signed in -> rotate the live credential lease in
   *    place. "Same user => same context object" is a load-bearing invariant:
   *    the remote-session cache keys its auth epoch on the lease SOURCE
   *    object, and stream owners do not rebuild their transports on a
   *    same-user event - so minting a fresh context here would retire the
   *    epoch under every live session while its holders keep using it, then
   *    duplicate the physical connection on the next acquire. The rotate
   *    paths (locked rotate, reconcile, session restore) already hold this
   *    invariant; this branch closes the last two ways around it (the
   *    cross-window snapshot projection and a same-user device-flow
   *    re-sign-in).
   *  - Signed out, or a DIFFERENT user -> mint a fresh context. The
   *    provider's `setSignedIn` aborts any previously-active context, so
   *    host / runtime consumers see a single emit for the new identity.
   */
  private applySignedIn(
    bearerToken: string,
    user: AuthenticatedUser,
    profileOverride: AuthProfile | undefined,
    cleanContinuation: CleanCredentialContinuation | null,
  ): void {
    this.rememberLocalPreferenceAccount(user.user.id, user.user.email);
    this.applySessionProjection(bearerToken, user, profileOverride, {
      entitlement: "commit",
      cleanContinuation,
    });
    // Cache the identity for the NEXT launch's provisional apply. Here, and
    // not at each call site, so "a validated identity was projected" and "the
    // snapshot is current" cannot drift apart. Not awaited and unable to
    // fail - the write swallows its own errors by contract, and the cost of
    // losing one is a boot exactly as slow as it was before.
    this.cacheValidatedIdentity(user);
  }

  /**
   * What a validated identity leaves behind for a later launch: the snapshot
   * the provisional apply paints with, and the picture and name a restored
   * session the file cannot name falls back on.
   */
  private cacheValidatedIdentity(user: AuthenticatedUser): void {
    void writeProvisionalSessionSnapshot(this.runnerHost.secureStorage, user);
    const profile = this.profileFromUser(user);
    useVerifiedProfileCacheStore.getState().remember(profile.userId, {
      avatarUrl: profile.avatarUrl ?? null,
      displayName: profile.userName,
    });
  }

  /**
   * The body of {@link applySignedIn}, parameterized on the one thing the
   * provisional boot apply must NOT do.
   *
   * `"defer"` commits identity and leaves `currentSubscription` at `null`. A
   * stored tier may be stale for anyone whose subscription changed since their
   * last session; `null` is the documented not-yet-known state.
   *
   * Everything else is deliberately shared, the broadcast included: the
   * provisional session is genuinely live in this renderer, and it is the ONE
   * announcement of it. `settleProvisionalSession`'s `valid` branch commits
   * the entitlement alone rather than re-entering here, so no subscriber sees
   * a second transition for an identity that never changed.
   *
   * Broadcasting a deferred-entitlement session is safe by CONSTRUCTION, not
   * by luck: `AuthSessionSnapshot` is `{ status, token, profile,
   * contextMetadata }` and carries no `userSubscription` at all, so there is
   * no way for a not-yet-known plan - or a stale cached one - to cross the
   * window boundary from here. Add a plan to that snapshot and this stops
   * being true.
   */
  private applySessionProjection(
    bearerToken: string,
    user: AuthenticatedUser,
    profileOverride: AuthProfile | undefined,
    { entitlement, cleanContinuation }: SessionProjectionMode,
  ): void {
    if (this.disposed) {
      return;
    }
    // Read BEFORE anything commits: `false` means this call is a PROMOTION
    // into a verified session (from `unverified`, `signing-in` or
    // `signed-out`), rather than a re-validation of one that already held a
    // verdict. See the announcement at the end of this method.
    const heldVerdict = this.hasVerifiedSession();
    this.settleSessionRecovery("signed-in");
    this.clearProvisionalValidationRetry();
    this.provisionalStoredCredentials = null;
    // A session being established IS the recovery: any prior transient error
    // (store-unavailable, session-expired) is stale the moment a bearer
    // lands - including on the automatic watcher/recovery paths that never
    // pass through the interactive entry's clear.
    this.setLastError(null);
    this.setDeviceProgress(null);
    this.setLinkLoginProgress(null);
    const liveContext = this.contextProvider.current();
    const sourceProfile = profileOverride ?? this.profileFromUser(user);
    // Only the desktop bridge reads the mark, to hand main a provisional
    // session as local rather than verified. Without main it would only make
    // the same-user verdict a second announcement.
    const profile: AuthProfile =
      entitlement === "defer" && this.mainAuthority !== "absent"
        ? { ...sourceProfile, displayCachedAvatar: true }
        : sourceProfile;
    const contextMetadata = this.contextMetadataFromUser(user);
    // COMMIT BEFORE EMIT — the ordering contract for this whole class of bug.
    //
    // Every provider call below announces this transition SYNCHRONOUSLY, and
    // its listeners fetch: the host runtime answers a context change by
    // refreshing the host directory, which runs all the way down to
    // `fetchRegisteredHosts` and puts a bearer on the wire. So every ambient
    // auth read those listeners can reach must already hold its
    // post-transition value by the time the announcement goes out.
    //
    // These two assignments used to sit at the END of this method. That left
    // `currentBearer` holding the OUTGOING account's token while the incoming
    // account's mandatory refresh was being issued — the refresh whose entire
    // job is to load the new account fetched with the old one's credential,
    // and then committed those rows under the new identity, which by then had
    // caught up enough to pass the commit guard.
    //
    // The rotate branch needs it just as much: `rotateCurrentBearer` notifies
    // its own listeners, and they are entitled to the same guarantee.
    //
    // ONE THING THIS ORDERING DOES NOT BUY, because it reads as though it
    // does: the auth STORE is committed further down, and the listener chain
    // above reaches `cloudBearer()`, which gates on it. So on a transition
    // INTO `signed-in` that refresh is refused rather than sent — see
    // `commitLiveCredential`, which carries the full account, and the
    // `announceSessionVerified()` call at the end of this method, which is
    // what actually loads the directory for those transitions.
    this.commitLiveCredential(bearerToken, profile, cleanContinuation);
    // The window the note above describes, named for the fetch layer: from
    // here until the store reads `signed-in`, a cloud read the listeners
    // issue for the incoming era is refused without a request, and on a
    // promotion the verdict edge below asks it again. See
    // `isProjectingVerdictFor`.
    this.verdictProjectionIdentity = heldVerdict ? null : profile.userId;
    try {
      if (entitlement === "commit") {
        this.commitSubscriptionStatus(user.userSubscription.subscriptionStatus);
      }
      let rotatedInPlace = false;
      if (
        liveContext !== null &&
        liveContext.identity.userId === user.user.id
      ) {
        try {
          // RESTORE THE VERDICT, the exact inverse of the withdrawal in
          // `projectUnverifiedSession`. A context minted by `setUnverified`
          // carries `cloudAuthorized: false`, and rotating its bearer does not
          // undo that - so without this an `unverified` session that recovers
          // keeps every direct cloud worker fenced off permanently, the fence
          // outliving the condition it was raised for. That half is as real as
          // the over-permissive half and has no other edge to clear it: the
          // recovery path rotates rather than mints precisely so nothing tears
          // down, which also means nothing re-authorizes.
          //
          // Unconditional rather than gated on `heldVerdict`: arriving here means
          // a validated `AuthenticatedUser`, which IS the verdict, so asserting
          // it states ground truth and is idempotent on a context already
          // holding it. Ordered before the rotation announces, per COMMIT BEFORE
          // EMIT above. A rotation that then throws is harmless - the
          // `setSignedIn` fallback aborts this context, and an aborted context
          // fails closed ahead of any verdict read.
          liveContext.setCloudAuthorized(true);
          this.contextProvider.rotateCurrentBearer({
            userId: liveContext.identity.userId,
            bearerToken,
          });
          rotatedInPlace = true;
        } catch {
          // The provider's own contract: rotation refusals (no current context,
          // a released lease, an identity mismatch) are translated by
          // auth-boundary callers into a clean sign-out + re-sign-in
          // transition. Falling through to `setSignedIn` IS that transition -
          // without it, a refused rotation would abort the whole sign-in
          // projection mid-way (device progress already cleared, store never
          // updated).
          rotatedInPlace = false;
        }
      }
      if (!rotatedInPlace) {
        this.contextProvider.setSignedIn({
          user,
          bearerToken,
          operationId: undefined,
          externalAbortSignal: undefined,
        });
      }
      this.projectSignedInPresentation(
        profile,
        contextMetadata,
        projectShareableTeams(user),
      );
    } finally {
      this.verdictProjectionIdentity = null;
    }
    // A server-confirmed session clears the terminal-rejection latch: whatever
    // authn refused before, it has just accepted something now, so wake
    // recovery is meaningful again.
    //
    // Cleared HERE and not in `commitLiveCredential`, which was the tempting
    // spot because it is the single credential-commit site - but the hold paths
    // commit through it too, so the latch would be erased by the very
    // transition that sets it. The clear belongs where a credential is
    // VALIDATED, not merely where one is stored.
    this.setSessionRecoveryTerminallyRejected("unreachable");
    this.emitSessionSnapshot();
    this.restoreRelayedAttemptDisplay();
    this.refreshScheduler.start();
    // THE POST-STORE VERDICT EDGE, and it is LAST for the same reason
    // `commitLiveCredential` is first: its listeners act by reading whether
    // this session may now spend a cloud capability, and the answer to that is
    // `useAuthStore`'s `status`, committed several lines above. Everything this
    // method writes has been written by the time it goes out.
    //
    // The trap it exists to route around, since the wrong version of it
    // type-checks and runs: driving the same work from `rotateCurrentBearer`'s
    // listeners (`onBearerRotated`) puts it INSIDE the context call above,
    // where `hasVerifiedSession()` still answers `false`. A directory refresh
    // driven from there asks `fetchRegisteredHosts` for a bearer, is refused by
    // `cloudBearer()`, and produces the identical empty directory - with a
    // plausible fix in place and the symptom unchanged.
    //
    // Only on a PROMOTION. A re-validation of a session that was already
    // `signed-in` (the 401 revalidate, the reconcile adopt) moves no ambient
    // answer, so the refresh those paths already drive was never refused, and
    // re-asking would be one more `GET /api/v3/hosts` per rotation for nothing.
    if (!heldVerdict) {
      this.contextProvider.announceSessionVerified();
    }
    // The verdict edge, announced UNCONDITIONALLY where the one above is gated,
    // and the asymmetry mirrors what each signal means. `announceSessionVerified`
    // reports a TRANSITION, so re-announcing it for a session that was already
    // signed-in would drive a refresh nothing was waiting for. This reports the
    // live context's STANDING permission, which the rotate branch asserts
    // unconditionally (`setCloudAuthorized(true)`, "arriving here means a
    // validated `AuthenticatedUser`, which IS the verdict"), and which is
    // idempotent on the wire: the host compares against the verdict it holds and
    // announces nothing when the value has not moved.
    this.contextProvider.announceCloudVerdictChanged();
  }

  /**
   * Aborts the live `RequestContext` (if any) and projects signed-out
   * state. Idempotent - a second call while already signed-out is a
   * no-op for the provider.
   *
   * `cause` is what the projection cannot say on its own, and the only thing
   * every consumer decides deletion by (see {@link SignedOutCause}): the same
   * `unverified -> signing-in -> signed-out` sequence is a retirement when an
   * explicit `signOut()`'s delete lands after a sign-in began, and a hold when
   * the attempt failed. Only a named retirement retires account caches.
   */
  private applySignedOut(
    cause: Exclude<SignedOutCause, "no-credentials"> | "store-unavailable",
    nameRetirement: boolean,
  ): void {
    if (this.disposed) {
      return;
    }
    this.clearProvisionalValidationRetry();
    this.provisionalStoredCredentials = null;
    const outgoingFact =
      this.currentBearer !== null && this.currentProfile !== null
        ? this.localCredentialRemoval
        : null;
    this.committedPresentation = null;
    this.setDeviceProgress(null);
    this.setLinkLoginProgress(null);
    this.refreshScheduler.stop();
    if (cause === "retired") outgoingFact?.record("unknown");
    if (cause === "retired" && nameRetirement) this.retireLocalAuthCache(null);
    if (cause !== "store-unavailable") this.retireOutgoingStagedCreates();
    // COMMIT BEFORE EMIT (see `applySignedIn`). `signOut()` announces the
    // null context synchronously and the runtime refreshes the directory
    // inside that announcement; a bearer still readable here would be sent on
    // behalf of a signed-out session, and — if the registry happened to
    // accept it — would re-commit the signed-out user's hosts as the
    // signed-out directory.
    this.commitLiveCredential(null, null, null);
    // The plan belongs to the account that just went away. Cleared alongside
    // the credential (`setSignedOut()` nulls the store's copy too) so no host
    // list can be projected against the departed account's entitlement.
    this.currentSubscription = null;
    this.contextProvider.signOut();
    switch (cause) {
      case "attempt-failed":
        useAuthStore.getState().setInteractiveAttemptFailed();
        break;
      case "store-unavailable":
      case "unclassified":
        useAuthStore.getState().setSignedOutUnclassified();
        break;
      case "retired":
        if (nameRetirement) useAuthStore.getState().setSignedOut();
        else useAuthStore.getState().setCommittedSignOutDisplay();
        break;
    }
    this.emitSessionSnapshot();
    // The cached identity goes with the session. HERE rather than only in
    // `signOut()`, so the UI-only signed-out projection a dead credential
    // produces cannot leave a snapshot the next launch would paint with. A
    // recovery that gets the same user back re-writes it through
    // `applySignedIn`, so the cost of clearing eagerly is one slow boot.
    void clearProvisionalSessionSnapshot(this.runnerHost.secureStorage);
  }

  /**
   * THE single assignment site for the account's subscription tier: this
   * object's copy and the store projection every entitlement-gated surface
   * renders from, written together so the two can never disagree.
   *
   * Entitlement can change without a bearer rotation (a purchase, a restore, a
   * downgrade), which is why every successful validation calls through here and
   * not only sign-in.
   */
  private commitSubscriptionStatus(status: SubscriptionStatus): void {
    this.currentSubscription = status;
    useAuthStore.getState().setSubscriptionStatus(status);
  }

  /**
   * The signed-in account's subscription tier, or `null` when signed out or
   * not yet known. Synchronous, and readable without React.
   */
  currentSubscriptionStatus(): SubscriptionStatus | null {
    return this.currentSubscription;
  }

  /**
   * THE single assignment site for the live credential pair.
   *
   * `currentBearer` and `currentProfile` are one fact — a bearer and the
   * account it belongs to — and every consumer that has to tell "the current
   * credential" apart from "the credential this request is for" reads them as
   * a pair (see `fetchRegisteredHosts`). Writing them anywhere else, or in
   * two steps, re-opens the window where the bearer says A and the profile
   * says B.
   *
   * Callers assign through this BEFORE announcing the transition that made it
   * true. That is the ordering contract, and it is restated at each call site
   * because the failure it prevents is invisible from here — nothing about
   * these two lines shows that somebody is about to fetch.
   *
   * The store projection (`useAuthStore`) stays where it is, AFTER the
   * announcement — but not because nothing reads it there. This comment used
   * to claim "no synchronous listener path reads auth state from there", and
   * that claim is FALSE. It is stated as a correction rather than deleted
   * because it is the specific artifact that let a real defect through:
   *
   *   `setSignedIn` announces synchronously -> `HostRuntime` ->
   *   `directory.refreshForEra(era)` -> the auth-bound fetcher ->
   *   `fetchRegisteredHosts` -> `cloudBearer()` -> `hasVerifiedSession()`,
   *
   * every step of which runs BEFORE its first `await`. That last call reads
   * `useAuthStore.getState().status`, which is still pre-transition here — so
   * the transition-driven hosts refresh is refused on every sign-in that moves
   * the status INTO `signed-in`, and the directory stays empty until the ~60s
   * registry poll covers for it. (A cross-user A->B switch is unaffected: the
   * status reads `signed-in` on both sides of it, which is why this was only
   * ever visible on a cold start or an `unverified` promotion.)
   *
   * The FIX taken is not this ordering: `applySignedIn` announces the verdict
   * through `announceSessionVerified()` as its last act, after the store
   * commit, and the directory refresh rides that instead. Moving the store
   * projection above the context calls would be the deeper fix and was
   * deliberately not taken — zustand notifies synchronously, so it would let
   * components observe `signed-in` while `HostClient` still holds the outgoing
   * context, which is a worse class of bug than a delayed directory. If anyone
   * takes that on, it wants its own ticket.
   *
   * What IS true of the position: `currentBearer` and `currentProfile` must be
   * committed first regardless, because the fetch layer's era check reads them
   * through `currentAuthEra()` on that same synchronous path — the directory's
   * identity accessor reaches `currentProfile` via `getCurrentSessionSnapshot()`,
   * which is why THAT one is here.
   */
  private commitLiveCredential(
    bearer: string | null,
    profile: AuthProfile | null,
    cleanContinuation: CleanCredentialContinuation | null,
  ): void {
    const outgoingUserId = this.currentProfile?.userId ?? null;
    if (!this.disposed && profile !== null)
      this.retireLocalAuthCache(profile.userId);
    const incomingUserId = profile?.userId ?? null;
    if (incomingUserId !== outgoingUserId)
      this.advanceAccountGeneration(incomingUserId);
    const sameSession =
      bearer !== null &&
      profile !== null &&
      this.currentBearer !== null &&
      outgoingUserId === profile.userId &&
      sameSignInSession(this.currentBearer, bearer);
    if (!sameSession) {
      if (bearer === null || profile === null) {
        // A UI-only gap can precede a passive re-admission of this session.
        if (this.disposed) this.localCredentialRemoval = null;
      } else {
        this.localCredentialRemoval = this.nextLocalCredentialRemoval(
          profile.userId,
          bearer,
          cleanContinuation,
        );
      }
    }
    this.currentBearer = bearer;
    this.currentProfile = profile;
  }

  /** Even a transient gap fences all work issued in the old generation. */
  private advanceAccountGeneration(incomingUserId: string | null): void {
    if (
      incomingUserId !== null &&
      this.stagedCreateOwner?.userId !== incomingUserId
    ) {
      this.retireOutgoingStagedCreates();
      this.stagedCreateOwner = { userId: incomingUserId };
    }
    this.accountGeneration += 1;
  }

  private retireOutgoingStagedCreates(): void {
    const outgoingUserId = this.currentProfile?.userId ?? null;
    if (
      !this.disposed &&
      this.currentBearer !== null &&
      outgoingUserId !== null &&
      useAuthStore.getState().contextMetadata?.userId === outgoingUserId
    ) {
      retireStagedCreatesBeforeSignOut();
    }
    this.stagedCreateOwner = null;
  }

  /** The removal fact a newly committed session (not the live one) carries. */
  private nextLocalCredentialRemoval(
    userId: string,
    bearer: string,
    cleanContinuation: CleanCredentialContinuation | null,
  ): LocalCredentialRemoval {
    const previous = this.localCredentialRemoval;
    if (previous !== null && previous.sameKnownSession(userId, bearer)) {
      // A passive re-admission keeps the session veto, not the old handoff's
      // clean continuity through an unclassified blank projection.
      return previous.uncertainSessionInterval();
    }
    if (previous !== null && previous.mayBeSameSession(userId, bearer)) {
      // A verified interactive replacement starts fresh. The revoked
      // session and every Retry captured from it stay terminal.
      const replacesRevokedSession =
        previous.revokedWithoutFamily() &&
        cleanContinuation?.fact === previous &&
        this.isIdentityCurrent(cleanContinuation.generation) &&
        readAccessTokenFamilyId(bearer) !== null;
      if (!replacesRevokedSession) {
        previous.noteKnownFamily(bearer);
        return previous.uncertainSessionInterval();
      }
    }
    const continued = this.cleanContinuationFact(
      cleanContinuation,
      previous,
      userId,
    );
    if (continued !== null)
      return continued.continueAcrossInteractiveSession(userId, bearer);
    return new LocalCredentialRemoval(
      newLocalCredentialSession(userId, bearer),
      { valid: true },
      {},
      { recorded: "none" },
    );
  }

  /** The live fact an interactive sign-in continues cleanly, if it may. */
  private cleanContinuationFact(
    cleanContinuation: CleanCredentialContinuation | null,
    previous: LocalCredentialRemoval | null,
    userId: string,
  ): LocalCredentialRemoval | null {
    const fact = cleanContinuation?.fact ?? null;
    if (
      cleanContinuation === null ||
      fact === null ||
      fact !== previous ||
      !this.isIdentityCurrent(cleanContinuation.generation) ||
      !fact.cleanForInteractiveContinuation() ||
      !fact.belongsToAccount(userId)
    )
      return null;
    return fact;
  }

  /**
   * A named retirement of the account whose caches this device last kept
   * retires them even when this window shows no session for it.
   */
  private retireDepartedCacheOwner(accountId: string): void {
    // A named retirement can arrive while a store fault hides the account.
    if (
      this.currentProfile === null &&
      this.stagedCreateOwner?.userId === accountId
    )
      this.stagedCreateOwner = null;
    if (this.localCacheOwnerId === accountId) this.retireLocalAuthCache(null);
  }

  /** Main retired an account this window holds no session for. */
  private retireCacheOwnerOnEnd(
    end: DesktopCredentialEnd,
    heldToken: string | null,
  ): void {
    if (!end.retired) return;
    if (heldToken !== null && useAuthStore.getState().status !== "signed-out")
      return;
    this.retireDepartedCacheOwner(end.accountId);
  }

  private retireLocalAuthCache(currentUserId: string | null): void {
    const previousUserId = this.localCacheOwnerId;
    if (previousUserId === currentUserId) return;
    this.localCacheOwnerId = currentUserId;
    if (typeof previousUserId === "string")
      useVerifiedProfileCacheStore.getState().forget(previousUserId);
    // Published parts are content-addressed in shared storage. Retiring their
    // account drops the storage and the renderer's handle together.
    if (typeof previousUserId === "string" || currentUserId === null)
      void clearChatPartCache(browserChatPartCacheStorage());
  }

  /**
   * Projects a terminal sign-in FAILURE. UI-only: the credentials file is NOT
   * touched (only explicit sign-out destroys it). The paths that reach here
   * failed validation BEFORE any `signIn` wrote the file, so there is nothing to
   * clean up; a pre-existing file is left for the watch / next launch to
   * reconcile (H1: an automatic failure never deletes the shared file).
   */
  private applyFailure(error: string): void {
    if (this.disposed) {
      return;
    }
    this.setLastError(error);
    this.applyInteractiveFailure(error);
  }

  /**
   * A link-login claim's terminal failure: the same transition as
   * `applyFailure`, minus the durable `lastError`.
   *
   * The result kind is already returned to the caller, and both link surfaces
   * render it precisely ("that code is invalid, expired, or already used").
   * Setting `lastError` too would put the generic "Sign-in failed - please try
   * again" beside it on the same screen, saying something weaker and, for an
   * expired code, actively wrong - trying again with a dead code cannot work.
   * One failure gets one explanation, and the specific one wins.
   */
  private applyLinkLoginFailure(): void {
    if (this.disposed) {
      return;
    }
    this.applyInteractiveFailure(AUTH_ERROR_SIGN_IN_FAILED);
  }

  private applyInteractiveFailure(error: string): void {
    appLogger.warn("[auth] applying auth failure", {
      errorCode: classifyAuthFailureForLog(error),
    });
    // Every caller of this method is a terminal failure of an interactive
    // sign-in attempt (launch failure, device denial/expiry, token rejection),
    // so this is the one seam where `sign_in_failed` is emitted.
    Analytics.getInstance().track(AnalyticsEvent.SignInFailed, {
      blocker: SIGN_IN_FAILURE_BLOCKERS[error] ?? "unknown",
    });
    this.setDeviceProgress(null);
    this.setLinkLoginProgress(null);
    if (this.restoreCommittedPresentation()) {
      if (this.committedPresentation?.status === "unverified") {
        this.scheduleSessionRecovery("interactive-failure");
      } else {
        this.rearmProvisionalValidationIfNeeded(this.identityGeneration);
      }
      return;
    }
    this.applySignedOut("attempt-failed", false);
    // A failed interactive attempt says nothing about the SHARED file - a
    // recoverable stored session may still be sitting there (the entry to
    // `signIn` settled any loop that was nursing one). Re-arm; the first tick
    // settles itself when the file turns out to be empty.
    this.scheduleSessionRecovery("interactive-failure");
  }

  /**
   * Re-projects a same-user verdict's person-facing identity into the auth
   * store and the service's own live-credential copy - and nothing else, for a
   * session already `signed-in`. A session not yet `signed-in` is promoted
   * through `applySignedIn` instead (see the first branch below).
   *
   * For a `signed-in` session, deliberately not `applySignedIn` /
   * `applySessionProjection`. Those restart
   * the refresh scheduler and - the part that is load-bearing rather than
   * merely wasteful - would put the identity back through the context
   * provider, where "same user => same context object" is an invariant the
   * remote-session cache keys its auth epoch on. A fresh context here retires
   * that epoch under every live session while its holders keep using it. So
   * the profile, the context METADATA (a plain projected value, not the
   * `RequestContext`) and the shareable teams are written to the store, the
   * profile half of the credential pair is committed alongside them, and
   * neither the provider nor the scheduler is touched.
   *
   * GATED on a real difference, which is what keeps the ordinary boot silent:
   * `setSignedIn` fires `Analytics.identify` (`auth-store.ts`), so an
   * unconditional call would emit one identify per launch for an identity that
   * did not change. With the gate it fires only when the account's own details
   * actually moved.
   *
   * The comparison is shallow by construction - `AuthProfile` and
   * `AuthContextMetadata` are flat, and a team is compared on the three fields
   * `projectShareableTeams` emits - so it can be read against those types
   * rather than trusted.
   */
  private reprojectSameUserIdentity(user: AuthenticatedUser): void {
    const current = useAuthStore.getState();
    // A session that is not yet `signed-in` (an `unverified` one whose bearer
    // a reactive refresh swapped in place) holds a context with no cloud
    // verdict, and a valid check for it IS the verdict. Writing the store
    // alone here would show `signed-in` while every host call still carries
    // `cloudAuthorized: false` and is refused, and recovery would stand down
    // on the live bearer. `applySignedIn` restores the verdict on that same
    // context, settles recovery and announces it, so the store reads
    // `signed-in` only when the context holds the verdict. Without a live
    // bearer there is nothing to authorize, and the store is left alone.
    //
    // An interactive sign-in is never raced, as session recovery never races
    // one: promoting here would end its `signing-in` while the attempt still
    // runs, and the attempt's own result would then land on the promoted
    // session. Its success settles the session through `applySignedIn`.
    if (current.status !== "signed-in") {
      if (
        this.currentBearer !== null &&
        this.activeAttempt === null &&
        current.status !== "signing-in"
      ) {
        this.applySignedIn(this.currentBearer, user, undefined, null);
      }
      return;
    }
    const profile = this.profileFromUser(user);
    this.clearProvisionalValidationRetry();
    this.provisionalStoredCredentials = null;
    const contextMetadata = this.contextMetadataFromUser(user);
    const shareableTeams = projectShareableTeams(user);
    // Keyed by id, not by INDEX. `projectShareableTeams` preserves the server's
    // order verbatim, so an index-wise compare reads a pure reorder of an
    // identical team set as a change - which writes the store and fires an
    // `Analytics.identify` for nothing. Team ids are unique, so a same-length
    // set whose every id is found with matching fields is the same set.
    const currentTeamsById = new Map(
      current.shareableTeams.map((team) => [team.teamId, team]),
    );
    const unchanged =
      current.profile !== null &&
      current.contextMetadata !== null &&
      current.profile.userId === profile.userId &&
      current.profile.userName === profile.userName &&
      current.profile.email === profile.email &&
      current.profile.avatarUrl === profile.avatarUrl &&
      current.profile.displayCachedAvatar !== true &&
      current.contextMetadata.userId === contextMetadata.userId &&
      current.contextMetadata.username === contextMetadata.username &&
      current.shareableTeams.length === shareableTeams.length &&
      shareableTeams.every((next) => {
        const team = currentTeamsById.get(next.teamId);
        return (
          team !== undefined &&
          team.slug === next.slug &&
          team.avatarUrl === next.avatarUrl
        );
      });
    if (unchanged) return;
    // The service's OWN copy moves too, through the single commit site and
    // BEFORE the announcement, exactly as every other identity write does.
    // What this method must not disturb is the context provider and the
    // refresh scheduler, and `currentProfile` is neither: it is the other half
    // of the live credential pair, which `commitLiveCredential` exists to keep
    // from splitting. Left
    // behind, it is not merely stale but SELF-PERPETUATING, because the
    // rotation path re-commits `this.currentProfile` verbatim on every
    // refresh; a renamed account would keep serving its old name to
    // `getCurrentSessionSnapshot` until the process restarted.
    //
    // The bearer is passed through unchanged: this path re-projects an
    // identity, it does not mint a token, and the pair must be written
    // together rather than one field at a time.
    this.commitLiveCredential(this.currentBearer, profile, null);
    this.projectSignedInPresentation(profile, contextMetadata, shareableTeams);
    // The windows bridge holds a PUSHED copy of the same snapshot, so fixing
    // only the pull-side read would leave every other window on the old
    // identity. Reached only past the gate above, so an unchanged identity
    // still emits nothing.
    this.emitSessionSnapshot();
  }

  private profileFromUser(user: AuthenticatedUser): AuthProfile {
    return {
      userId: user.user.id,
      userName: user.user.name ?? user.user.providerHandle,
      email: user.user.email ?? "",
      avatarUrl: normalizeAvatarUrl(user.user.avatarUrl),
    };
  }

  private contextMetadataFromUser(
    user: AuthenticatedUser,
  ): AuthContextMetadata {
    return {
      userId: user.user.id,
      username: usernameFromAuthenticatedUser(user),
    };
  }

  /**
   * Project a stored session we could NOT get a verdict for into the
   * `unverified` state, so the renderer admits the local, disk-served plane.
   *
   * This is the whole point of the state: the host already serves local-homed
   * epics with zero `/api/v3/user` calls, but the renderer used to park the
   * user on `AuthLandingPage` until a validation SUCCEEDED - so data sitting
   * on their own disk was unreachable whenever authn was.
   *
   * What it deliberately does NOT do:
   *  - It does not settle the recovery loop. This is a holding state, not a
   *    resolution; the caller arms recovery and a later success upgrades it
   *    through the ordinary `applySignedIn`.
   *  - It does not start the refresh scheduler. Scheduling refreshes against
   *    an unreachable authn is exactly the spend this path exists to avoid.
   *  - It does not project entitlement or teams (`setUnverifiedSession`
   *    clears both), because those are server claims and we hold none.
   *
   * Returns whether the projection was made, so callers can log the branch
   * they actually took.
   */
  private applyUnverifiedSession(session: UnverifiedSessionInput): boolean {
    // Never downgrade a live session. A network blip while signed in leaves
    // the signed-in projection alone (`applyReconciledOutcome` documents the
    // same rule); this state is for sessions that have no verdict at all.
    //
    // A DELIBERATE demotion is a different act and has its own entry point -
    // see {@link demoteVerifiedSessionToUnverified}. Keeping them apart matters:
    // this guard protects the far more common "we just could not reach authn"
    // caller, and loosening it to serve the rare terminal one would silently
    // let a blip tear down a signed-in session.
    const withdrawsProvisionalAvatar =
      session.desktopAvatar === null &&
      this.currentBearer === session.token &&
      this.currentProfile?.displayCachedAvatar === true;
    if (this.hasVerifiedSession() && !withdrawsProvisionalAvatar) {
      return false;
    }
    // Until main has answered, nothing this window has not verified is shown;
    // the latest request is shown once it does.
    if (this.mainAuthority === "unknown") {
      this.heldUnverified = { session, generation: this.identityGeneration };
      return false;
    }
    // Main holds another account verified: the file's account waits for
    // authn, and this window shows main's account meanwhile.
    const main = this.mainVerifiedSession;
    if (main !== null && main.user.id !== session.user.id)
      return this.applyUnverifiedSession(main);
    // `unverified` is a claim that there is a LOCAL PLANE worth holding the
    // app open for. On a shell with no local host there is none, and the
    // remote alternative is closed by the same state: `cloudAuthorized` gates
    // the attach-grant mint (`host-messenger.ts`), so an unverified session
    // cannot attach a remote host either. Admitting here would mount and route
    // into an app with neither plane - `admitsLocalPlane` says yes on status
    // alone, and every one of its ~24 consumers would inherit that yes.
    //
    // Refused at the PRODUCER rather than at those consumers, so the
    // invariant `admitsLocalPlane` already documents - an admitted session has
    // something to serve - is true by construction rather than re-derived 24
    // times. The caller arms recovery either way, so authn returning still
    // upgrades this to a real `signed-in` through `applySignedIn`.
    if (!this.shellServesLocalPlane()) {
      appLogger.info(
        "[auth] declining the unverified projection: this shell has no local plane",
        {},
      );
      return false;
    }
    return this.projectUnverifiedSession(session);
  }

  /**
   * Whether this shell has a local plane an unverified session could serve.
   *
   * Desktop bundles a host and answers `true`; the mobile shell explicitly
   * declares `hasLocalHost = false` and is served entirely by a remote
   * directory entry (`clients/mobile/AGENTS.md`, "No bundled local host").
   * Read live rather than captured: the runner host is fixed for the life of
   * the shell, but reading it at the decision keeps this a statement about
   * the shell rather than about construction order.
   */
  private shellServesLocalPlane(): boolean {
    return this.runnerHost.hasLocalHost;
  }

  /**
   * Demote the LIVE session on a terminal server verdict, taking the identity
   * from the live profile rather than the credentials file.
   *
   * Shared by every live-path intake that can land on a terminal verdict, which
   * is the point: three of them existed and only one held the plane. Each was
   * found separately, and they were the same defect — an intake path
   * that reaches a rejection and leaves the store `signed-in` on a credential
   * the server has refused. Adding a fourth caller should mean calling this,
   * not re-deriving it.
   *
   * `bearerToDemoteOnto` is the credential the plane keeps running on. It is a
   * parameter rather than a re-read of `currentBearer` because the post-rotate
   * caller holds a token NEWER than the field at the moment it decides — the
   * rotate committed it, and it is the one the host is now serving on.
   *
   * Returns whether a demotion happened. `false` means there was no live
   * identity to hold a plane for, and the caller owns what to do instead —
   * this never invents a session out of a missing profile.
   */
  private demoteLiveSessionOnTerminalVerdict(
    bearerToDemoteOnto: string | null,
    loss: TerminalCloudVerdictLoss,
  ): boolean {
    const profile = this.currentProfile;
    if (profile === null || bearerToDemoteOnto === null) {
      return false;
    }
    this.demoteVerifiedSessionToUnverified(
      {
        token: bearerToDemoteOnto,
        user: {
          id: profile.userId,
          email: profile.email,
          name: profile.userName,
        },
      },
      loss,
    );
    return true;
  }

  /**
   * Demote a session that IS currently verified down to `unverified`, keeping
   * the local plane alive.
   *
   * The case this exists for is a terminal, server-issued CREDENTIAL verdict on
   * the live rotation path (`applyLiveRotateOutcome`'s
   * `refresh-rejected-credential`):
   * authn has said this refresh token is dead, which is a fact about the token
   * and not about the person or their disk. Before this existed that arm called
   * a signed-out projection, producing a real `signed-out` - which redirected the
   * shell out from under someone editing local work AND made
   * `useAuthIdentityTransition` run its destructive arm, purging account-scoped
   * persisted state (reading positions are deleted from disk outright). That
   * was the defect.
   *
   * Deliberately bypasses {@link applyUnverifiedSession}'s live-session guard
   * rather than weakening it, because the two callers mean opposite things by
   * the same state: "we hold no verdict yet" versus "the verdict we held has
   * been revoked". Only the second may demote, and naming it here is what stops
   * a future edit from relaxing the guard for everyone to reach this case.
   *
   * The bearer stays the one in hand: it is the credential
   * the host is already serving this machine's local epics on. Nulling it is not
   * an option in the way it looks: `extractBearerForOpenFrame` THROWS on a null
   * or empty bearer, so a bearerless `unverified` session cannot open the host
   * WebSocket at all and the local plane never connects. The retained bearer is
   * what the plane runs on, not a leftover of the dead one.
   *
   * KNOWN GAP, recorded rather than papered over. The two paths that reach this
   * arm leave the retained bearer in different conditions and nothing here
   * distinguishes them:
   *
   *  - REACTIVE (`revalidateCurrentContextOnce`): `/api/v3/user` rejected this
   *    access token BEFORE the rotate, so it is known-dead.
   *  - PROACTIVE (the refresh scheduler): the access token was never rejected;
   *    only its refresh token was, so it stays usable until its own TTL.
   *
   * Both are held identically, which means the reactive case retains a secret a
   * server has already refused. The fix is NOT `null` (see above) but a
   * present-but-unconfirmed representation that readers can tell apart from a
   * live bearer - today `currentBearer` has no such third state. Out of scope
   * here; it wants its own ticket rather than an inline invention.
   */
  private demoteVerifiedSessionToUnverified(
    session: {
      readonly token: string;
      readonly user: StoredCredentials["user"];
    },
    loss: TerminalCloudVerdictLoss,
  ): boolean {
    // THE TERMINAL LATCH, set here because this is the terminal arm: every
    // live-path intake that reaches a refresh-rejected / account-rejected
    // verdict demotes through this method. The stored-session paths set the
    // latch beside their own `applyUnverifiedSession`; without it here, the
    // next `online` or resume event passed `nudgeSessionRecoveryOnWake`'s
    // guard and re-spent the credential authn had just refused - and, with
    // the access token still inside its TTL after a PROACTIVE rejection,
    // that recovery could promote the session back to `signed-in` and restart
    // the scheduler, undoing the server's verdict on a network event. Any
    // recovery loop already running is stood down for the same reason.
    // `applySignedIn` clears the latch when authn accepts something again.
    this.setSessionRecoveryTerminallyRejected(loss);
    this.settleSessionRecovery("terminal-verdict");
    this.clearProvisionalValidationRetry();
    this.provisionalStoredCredentials = null;
    // Read BEFORE the projection commits: this is the only moment the two
    // states are distinguishable, and only a session that HELD a verdict is
    // losing one.
    const heldVerdict = this.hasVerifiedSession();
    // Same rule as `applyUnverifiedSession`, reached by the opposite claim.
    // Holding the app open under `unverified` is only defensible when there is
    // a local plane to hold it open FOR; a shell without one lands in an app
    // with neither plane, which is worse than the auth surface.
    //
    // A refused refresh can withdraw the live session while the stored
    // account still owns its caches and any pending route restore.
    const projected = this.shellServesLocalPlane()
      ? this.projectUnverifiedSession({ ...session, desktopAvatar: null })
      : this.projectSignedOutOnVerdictLossWithoutLocalPlane();
    if (!projected || !heldVerdict) {
      return projected;
    }
    // THE VERDICT-LOSS EDGE, and it has to be an explicit act because every
    // mechanism that would otherwise have caught it is deliberately inert here.
    //
    // The demotion retains the live context (that is the point - the local
    // plane runs on it), so `onChange` never fires, so the host runtime's
    // `auth-changed` sweep never runs. The remote session cache keys its
    // `authEpoch` on the bearer SOURCE OBJECT, which an in-place rotation does
    // not change, so every established remote session stays a cache HIT and
    // keeps dispatching. And `cloudAuthorized` gates the attach-grant MINT,
    // which an already-attached session does not perform again for the life of
    // the relay's client-leg deadline.
    //
    // So an account that has just been refused - including a deliberate "sign
    // out of all devices" - would keep being served on the connections it
    // already had. Closing them is the enforcement.
    //
    // `retireRemoteSessionsOnVerdictLoss` force-closes entries a consumer
    // still HOLDS, which is the property this call site needs and the one it
    // did not have until this change: an open tab is exactly such a holder.
    // It leaves local-host entries running: the plane `unverified` exists to
    // protect runs on exactly those, and the request context - and with it
    // their auth epoch - has not changed, only the cloud verdict alongside it.
    appLogger.info(
      "[auth] closing remote sessions on cloud authorization loss",
      { userId: session.user.id },
    );
    retireRemoteSessionsOnVerdictLoss();
    // The copies of this session held OUTSIDE the renderer - the desktop main
    // process above all, whose jar plane keeps speaking for the account on
    // the bearer it verified until told otherwise. See
    // `onCloudAuthorizationRevoked`.
    if (!this.suppressCloudAuthorizationRevokedFanOut) {
      for (const listener of Array.from(
        this.cloudAuthorizationRevokedListeners,
      )) {
        try {
          listener({
            token: session.token,
            revocation:
              this.revokedHeldBearer === session.token ? "user-epoch" : null,
          });
        } catch (error) {
          appLogger.warn(
            "[auth] a cloud-authorization-revoked listener failed",
            { cause: error instanceof Error ? error.message : String(error) },
          );
        }
      }
    }
    return projected;
  }

  /**
   * The no-local-plane counterpart of {@link projectUnverifiedSession}: a
   * verdict loss on a shell that has nothing to serve locally ends at the auth
   * surface rather than in an admitted-but-empty app.
   *
   * Returns `true` unconditionally - a state WAS projected - so the caller's
   * verdict-loss enforcement (retiring remote sessions, notifying the
   * revocation listeners) still runs. That enforcement is about credentials
   * held outside this store and is owed whichever state we land in.
   */
  private projectSignedOutOnVerdictLossWithoutLocalPlane(): boolean {
    appLogger.info(
      "[auth] verdict lost on a shell with no local plane: projecting signed-out",
      {},
    );
    this.applySignedOut("attempt-failed", false);
    return true;
  }

  private unverifiedProfile(
    user: StoredCredentials["user"],
    desktopAvatar: DesktopProvisionalAvatar | null | undefined,
  ): AuthProfile {
    if (desktopAvatar !== undefined && desktopAvatar !== null) {
      return {
        userId: user.id,
        userName: desktopAvatar.userName,
        email: user.email,
        avatarUrl: desktopAvatar.avatarUrl,
        displayCachedAvatar: true,
      };
    }
    // The credentials file carries no avatar and can omit the display name.
    const verified = readVerifiedProfile(user.id);
    return {
      userId: user.id,
      userName:
        user.name.length > 0 ? user.name : (verified?.displayName ?? user.name),
      email: user.email,
      avatarUrl: verified?.avatarUrl ?? null,
    };
  }

  private hasNewDesktopAvatarEvidence(
    avatar: DesktopProvisionalAvatar | null | undefined,
  ): boolean {
    if (avatar === undefined) return false;
    const withdrawn = this.committedPresentation?.desktopAvatar === null;
    if (avatar === null) return !withdrawn;
    return !withdrawn && this.currentProfile?.displayCachedAvatar !== true;
  }

  /** A terminal revocation marks this account's live removal fact revoked. */
  private markTerminalRevocation(
    terminalRevocation: true | undefined,
    accountId: string,
  ): void {
    if (
      terminalRevocation === true &&
      this.localCredentialRemoval?.belongsToAccount(accountId) === true
    )
      this.localCredentialRemoval.markRevoked();
  }

  private projectUnverifiedSession(session: {
    readonly token: string;
    readonly user: StoredCredentials["user"];
    readonly desktopAvatar?: DesktopProvisionalAvatar | null;
    readonly terminalRevocation?: true;
  }): boolean {
    if (this.disposed) {
      return false;
    }
    // Idempotence, and it is load-bearing rather than an optimization: the
    // recovery loop calls through here on EVERY failed tick, and re-minting
    // would abort the live context each time - tearing down exactly the
    // in-progress local work this state exists to protect, once per backoff
    // step.
    if (
      this.currentBearer === session.token &&
      this.committedPresentation?.status === "unverified" &&
      !this.hasNewDesktopAvatarEvidence(session.desktopAvatar)
    ) {
      this.markTerminalRevocation(session.terminalRevocation, session.user.id);
      return false;
    }
    const profile = this.unverifiedProfile(session.user, session.desktopAvatar);
    const identity = {
      userId: session.user.id,
      username:
        session.user.name.length > 0 ? session.user.name : session.user.email,
      // The file carries no provider handle either, and `null` is what
      // `identityFromAuthenticatedUser` projects for a user without one.
      providerHandle: null,
    };
    // STOP THE PROACTIVE SCHEDULER before committing anything.
    //
    // Every caller that arrives here from `signed-out` or startup finds it
    // already stopped and this is a no-op. The caller that does NOT is the
    // demotion (`demoteVerifiedSessionToUnverified`): `applySignedIn` started
    // the scheduler, and nothing on the way here stops it. Left running it
    // re-reads `getToken: () => this.currentBearer` on a timer and spends
    // refreshes against a refresh token authn has already rejected - which is
    // the exact spend `unverified` exists to prevent, arriving through the one
    // path that reaches this state from a live session.
    //
    // It is stopped here rather than in the demotion arm so the invariant is
    // "no unverified session carries a running refresh scheduler", which holds
    // for a caller added later without that caller having to know it.
    this.refreshScheduler.stop();
    this.clearProvisionalValidationRetry();
    this.provisionalStoredCredentials = null;
    // COMMIT BEFORE EMIT, for the same reason `applySignedIn` documents at
    // length: the context transition below announces synchronously and its
    // listeners fetch, so every ambient auth read they can reach must already
    // hold its post-transition value.
    this.commitLiveCredential(session.token, profile, null);
    this.markTerminalRevocation(session.terminalRevocation, session.user.id);
    // RETAIN THE LIVE CONTEXT WHEN THERE IS ONE FOR THIS SAME IDENTITY.
    //
    // `setUnverified` mints a FRESH context and aborts the previous one as
    // `auth-resigned-in`. Downstream, `HostClient` reads that abort as an
    // identity change: it invalidates every host scope, cancels in-flight
    // requests and resets the messenger. On a cold start that costs nothing -
    // there is no context yet. On a DEMOTION it tears down the host runtime
    // serving the very local work this state exists to protect, which is the
    // rule - "refresh-token rejection must not abort in-progress
    // local access" - broken by the mechanism meant to honour it.
    //
    // A same-user demotion is a credential change, not an identity change, so
    // it takes the same in-place rotation an ordinary refresh does: the context
    // object and its lease survive, subscribers see no emission, and host
    // scopes stay warm. Only the verdict, the store and the scheduler move.
    //
    // The `setUnverified` branch remains for the case it was written for: no
    // live context, or one belonging to a different identity, where there is
    // nothing to retain and minting is the only option.
    const live = this.contextProvider.current();
    const canRetainLiveContext =
      live !== null &&
      live.identity.userId === identity.userId &&
      !live.credentials.isReleased;
    if (canRetainLiveContext) {
      // WITHDRAW THE VERDICT. This is the half of `setUnverified` that
      // retention cannot inherit by rotating, and the line above - "only the
      // verdict, the store and the scheduler move" - described an intent the
      // code did not carry out: the verdict was the one thing that did not
      // move. The mint branch below asserts `cloudAuthorized: false` at
      // construction; an in-place rotation moves the bearer alone, so the
      // retained context kept the `true` it was signed in with and
      // `buildBearerHeadersFromContext` kept minting headers from it - for
      // precisely the background timers, mount effects and detached promises
      // no surface gate reaches, which is why the verdict lives on the context
      // at all.
      //
      // Ordered before `rotateCurrentBearer` on this file's COMMIT BEFORE EMIT
      // rule: that call notifies its listeners synchronously and they are
      // entitled to read the post-transition verdict.
      live.setCloudAuthorized(false);
      this.contextProvider.rotateCurrentBearer({
        userId: identity.userId,
        bearerToken: session.token,
      });
    } else {
      this.contextProvider.setUnverified({
        identity,
        bearerToken: session.token,
      });
    }
    this.rememberLocalPreferenceAccount(identity.userId, profile.email);
    const contextMetadata = {
      userId: identity.userId,
      username: identity.username,
    };
    this.committedPresentation = {
      status: "unverified",
      profile,
      contextMetadata,
      shareableTeams: [],
      ...(session.desktopAvatar === null ? { desktopAvatar: null } : {}),
    };
    useAuthStore.getState().setUnverifiedSession(profile, contextMetadata);
    // The projection reset the refusal; re-derive it for the bearer just
    // projected, so re-admitting an expired, refused bearer (recovery after a
    // cancelled sign-in) goes straight back to the sign-in page.
    this.noteHostRefusedHeldBearer();
    this.emitSessionSnapshot();
    this.restoreRelayedAttemptDisplay();
    // THE WITHDRAWAL, ON THE WIRE. The in-place branch above deliberately does
    // not mint or abort a context, so nothing tears down and nothing redials -
    // which is what keeps local work alive across a demotion, and is also why
    // the host would otherwise never hear about it. The bearer rotation that
    // rode along carries the token only; a host reading it re-leases the same
    // credential and keeps the `true` it was signed in with.
    //
    // Announced after the store commit, per the provider's own contract: the
    // frame this drives reads the verdict from that store.
    this.contextProvider.announceCloudVerdictChanged();
    appLogger.info("[auth] local plane admitted on an unverified session", {
      userId: session.user.id,
    });
    return true;
  }

  private clearPendingTimeout(): void {
    if (this.pendingTimeoutHandle !== null) {
      AuthService.cancelTimeout(this.pendingTimeoutHandle);
      this.pendingTimeoutHandle = null;
    }
  }

  /**
   * Subscribes to device-flow progress transitions (user code / verification
   * URIs / expiry). Fires synchronously on subscribe with the current value,
   * then on every change. `null` whenever no device attempt is in flight.
   */
  onDeviceProgressChange(handler: DeviceFlowProgressListener): Disposable {
    this.deviceProgressListeners.add(handler);
    handler(this.deviceProgress);
    return {
      dispose: () => {
        this.deviceProgressListeners.delete(handler);
      },
    };
  }

  getDeviceProgress(): DeviceFlowProgress | null {
    return this.deviceProgress;
  }

  /**
   * Subscribes to link-login poll progress (when the next `/link/token` poll
   * fires, and whether one is outstanding). Fires synchronously on subscribe
   * with the current value, then on every change. `null` whenever no link
   * poll is running.
   */
  onLinkLoginProgressChange(handler: LinkLoginProgressListener): Disposable {
    this.linkLoginProgressListeners.add(handler);
    handler(this.linkLoginProgress);
    return {
      dispose: () => {
        this.linkLoginProgressListeners.delete(handler);
      },
    };
  }

  getLinkLoginProgress(): LinkLoginProgress | null {
    return this.linkLoginProgress;
  }

  /**
   * Re-opens the pre-filled approval page (`verification_uri_complete`, with the
   * user code embedded) for the in-flight device attempt. Backs the sign-in
   * surface's one-click "open approval page" affordance so the user never has to
   * type the code if the initial auto-open was missed. Best-effort; no-op when
   * no attempt is in flight.
   */
  openVerificationPage(): void {
    const progress = this.deviceProgress;
    if (progress === null) {
      return;
    }
    void this.runnerHost
      .openExternalLink(progress.verificationUriComplete)
      .catch(() => {});
  }

  private setDeviceProgress(next: DeviceFlowProgress | null): void {
    if (this.deviceProgress === next) {
      return;
    }
    this.deviceProgress = next;
    for (const handler of this.deviceProgressListeners) {
      handler(next);
    }
  }

  private setLinkLoginProgress(next: LinkLoginProgress | null): void {
    const current = this.linkLoginProgress;
    if (
      current === next ||
      (current !== null &&
        next !== null &&
        current.nextPollAtMs === next.nextPollAtMs &&
        current.phase === next.phase &&
        current.matchCode === next.matchCode)
    ) {
      return;
    }
    this.linkLoginProgress = next;
    for (const handler of this.linkLoginProgressListeners) {
      handler(next);
    }
  }

  private setLastError(next: string | null): void {
    if (this.lastError === next) {
      return;
    }
    this.lastError = next;
    for (const handler of this.errorListeners) {
      handler(next);
    }
  }

  private emit(status: AuthStatus): void {
    if (this.lastEmittedStatus === status) {
      return;
    }
    this.lastEmittedStatus = status;
    for (const listener of this.listeners) {
      listener(status);
    }
  }

  private emitSessionSnapshot(): void {
    if (this.sessionSnapshotListeners.size === 0) {
      return;
    }
    const snapshot = this.getCurrentSessionSnapshot();
    for (const handler of this.sessionSnapshotListeners) {
      handler(snapshot);
    }
  }

  /**
   * The bearer is asked at each call; after a sign-out or a sign-in, as anyone, the
   * operation sends nothing more. A same-user refresh keeps it.
   */
  environmentCloud(): EnvironmentCloud {
    const chosen = this.chosenSignIn();
    return {
      authnBaseUrl: this.runnerHost.authnBaseUrl,
      bearer: { kind: "cloud", getBearerToken: () => this.cloudBearer() },
      transport: this.runnerHost.environmentTransport,
      onOriginSignIn: () =>
        chosen.userId !== null && this.signInCurrent(chosen),
    };
  }
}

function fileOutcomeNeedsReconcile(
  outcome: TokenRotateResult["outcome"],
): boolean {
  return (
    outcome === "user-mismatch" ||
    outcome === "deleted" ||
    outcome === "tombstoned"
  );
}

/**
 * The credentials pair a `rotate` outcome hands back to adopt: present for
 * `applied`/`superseded`/`commit-failed`, `null` for the terminal/transient
 * outcomes that carry no pair (`deleted`/`user-mismatch`/`tombstoned`/
 * `lock-busy`/`refresh-rejected-credential`/`refresh-rejected-account`/
 * `refresh-network`).
 */
function rotatedLivePair(rotated: TokenRotateResult): StoredCredentials | null {
  if (
    rotated.outcome === "applied" ||
    rotated.outcome === "superseded" ||
    rotated.outcome === "commit-failed"
  ) {
    return rotated.pair;
  }
  return null;
}

/**
 * The revocation authn stamped on a CREDENTIAL-scoped refresh rejection, or
 * `null` for a plain expiry, an account-scoped verdict, or a producer that
 * did not read one. Shared by the stored-session and live-session rejection
 * arms so both read the scope the same way.
 */
function refreshRejectionRevocation(
  rejection: AuthRefreshRejection | null,
): "user-epoch" | null {
  return rejection?.kind === "credential" ? rejection.revocation : null;
}

/**
 * Whether an access token's `exp` has passed on this machine's clock - the
 * clock the local host checks it against. An unreadable expiry is not expired.
 */
function hasExpired(token: string): boolean {
  const expiresAtMs = readAccessTokenExpiryMs(token);
  return expiresAtMs !== null && expiresAtMs <= Date.now();
}

/**
 * The error copy for a CREDENTIAL-scoped refresh rejection. A user-epoch
 * revoke is the user's own "sign out everywhere" - same hold, same recovery
 * as an expiry, but told as what it was. Both the stored-session and the
 * live-session rejection arms select through this so the copy cannot
 * disagree between the two paths that land the identical verdict.
 */
function refreshRejectedCredentialError(
  rejection: AuthRefreshRejection | null,
): string {
  return refreshRejectionRevocation(rejection) === "user-epoch"
    ? AUTH_ERROR_SIGNED_OUT_EVERYWHERE
    : AUTH_ERROR_SESSION_EXPIRED;
}

/**
 * What a terminal refresh rejection latches as. Authn refuses either the
 * ACCOUNT, which signing in again cannot fix, or the credential, which it can.
 */
function refreshRejectedLoss(
  outcome: "refresh-rejected-account" | "refresh-rejected-credential",
): TerminalCloudVerdictLoss {
  return outcome === "refresh-rejected-account"
    ? "account-unavailable"
    : "session-rejected";
}

/**
 * Projects the credentials-file identity block (`{ id, email, name }`) from a
 * validated `AuthenticatedUser`. The store stamps `savedAt`; only the user
 * identity crosses the `signIn` seam.
 */
function identityFromUser(user: AuthenticatedUser): StoredCredentialsIdentity {
  // Single source of truth for the projection lives in shared auth-validation
  // (the migration probe stamps the same shape from main).
  return credentialsIdentityFromAuthenticatedUser(user);
}

/**
 * Maps a terminal (non-`authorized`) device-flow result to the stable error id
 * the device surface renders. `error` (invalid grant / exhausted retries) reuses
 * the generic sign-in-failed copy.
 */
function deviceFailureError(
  result: Exclude<DeviceFlowResult, { kind: "authorized" }>,
): string {
  switch (result.kind) {
    case "denied":
      return AUTH_ERROR_DEVICE_DENIED;
    case "expired":
      return AUTH_ERROR_DEVICE_EXPIRED;
    default:
      return AUTH_ERROR_SIGN_IN_FAILED;
  }
}

const SIGN_IN_FAILURE_BLOCKERS: Readonly<Record<string, AnalyticsBlocker>> = {
  [AUTH_ERROR_LAUNCH_FAILED]: "network",
  [AUTH_ERROR_DEVICE_DENIED]: "authorization",
  [AUTH_ERROR_DEVICE_EXPIRED]: "timeout",
  [AUTH_ERROR_SIGN_IN_FAILED]: "authentication",
};
