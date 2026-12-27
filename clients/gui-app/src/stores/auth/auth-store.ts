import { create } from "zustand";
import type { SubscriptionStatus } from "@traycer/protocol/auth/user";
import { Analytics } from "@/lib/analytics";

/**
 * Authoritative client-side auth state.
 *
 * The store keeps status as plain string literals so `gui-app` does not pull
 * in the AuthnV3 user type graph just for four status tokens.
 *
 * `unverified` is the state this union used to be missing, and its absence was
 * a product defect: `signed-out` was doing double duty for "we know there is no
 * session" and "we could not reach authn to find out". Those are different
 * facts with different correct renderings - the first belongs on
 * `AuthLandingPage`, the second belongs in the app, reading the epics already
 * sitting on this machine's disk.
 *
 * `unverified` means: a stored session identity IS present on this device, but
 * no successful `/api/v3/user` verdict is currently held for it. It is
 * deliberately a fourth member of THIS union rather than an orthogonal
 * "offline" flag beside it: the session is in exactly one of these states, and
 * a boolean alongside `status` could contradict it - which is the very
 * conflation this member exists to remove.
 *
 * IT IS NOT ONLY THE OFFLINE STATE, and the next reader will be tempted to
 * narrow it back to one. THREE causes reach it, and the line that matters is
 * not "hold or clear" - it is whether an identity is still ON DISK:
 *
 *  - authn UNREACHABLE - no verdict at all. -> `unverified`.
 *  - `refresh-rejected-credential` (authn answered 400/401) - a statement about
 *    a TOKEN. The person at the keyboard is still whoever the stored identity
 *    says they are. -> `unverified`.
 *  - `refresh-rejected-account` (authn answered 403/404) - a statement about
 *    the ACCOUNT. Also -> `unverified`, and the reason is worth reading before
 *    anyone "corrects" it: gating the renderer here is UNENFORCEABLE. The host
 *    serves local-homed epics with zero `/api/v3/user` calls and the CLI reads
 *    the same files, so refusing to render them deletes nothing and
 *    inconveniences only the legitimate owner. What the account verdict DOES
 *    change is the copy - `AUTH_ERROR_ACCOUNT_UNAVAILABLE`, terminal, must not
 *    invite a retry - and that wake recovery stops re-spending a refresh token
 *    the server has refused.
 *
 * What clears to `signed-out` is `deleted` / `tombstoned` / `user-mismatch`:
 * LOCAL credentials-file states, where the identity the plane was held FOR is
 * genuinely gone. No amount of server-side termination produces them.
 *
 * WHERE ACCOUNT TERMINATION ACTUALLY ARRIVES, because two earlier versions of
 * this comment got it wrong in opposite directions:
 *
 *  - A DELETED account -> `UserNotFoundError`, a 404 ->
 *    `refresh-rejected-account` -> HOLDS, with terminal copy.
 *  - A REVOKED account ("sign out everywhere", the per-user epoch gate) ->
 *    a 401 stamped `revocation_scope: user_epoch` -> credential-scoped ->
 *    HOLDS, with expiry copy.
 *
 * So the split does not decide who keeps their local epics - everyone with an
 * identity on disk does. It decides what they are TOLD and what the recovery
 * loop is allowed to spend.
 *
 * This ruling DEPENDS on the user being told. Holding the app open means
 * there is no `AuthLandingPage` left to carry the "session expired" message,
 * so `AuthSessionExpiredToastBridge` must admit `unverified` too - without it
 * the expiry is announced nowhere and the user silently stops syncing. Do not
 * narrow that bridge back to `signed-out` without revisiting this line.
 *
 * The load-bearing consequence: every `status === "signed-in"` test in the app
 * stays FALSE under `unverified`, so cloud-dependent surfaces remain gated by
 * construction and entitlement policy is untouched. Only the surfaces that
 * opt in through {@link admitsLocalPlane} admit it.
 */
export type AuthStatus =
  | "signed-out"
  | "signing-in"
  | "signed-in"
  | "unverified";

/**
 * Whether this session may render the LOCAL, disk-served plane - the epics the
 * host already serves without any network call.
 *
 * This is the renderer's admission predicate, and it is deliberately a named
 * function rather than an inlined `!== "signed-out"`: admission is a product
 * decision that several route bodies and the root layout must make
 * identically, and the next state added to `AuthStatus` must be classified
 * here, once, rather than in each of them.
 *
 * It is NOT an authorization predicate. Anything that reaches the cloud keeps
 * testing `status === "signed-in"`, because only that state carries a verdict
 * the server actually issued.
 *
 * Both admitted states guarantee non-null `profile` / `contextMetadata` (see
 * {@link AuthState}), so admitted surfaces may read an identity unconditionally.
 */
export function admitsLocalPlane(status: AuthStatus): boolean {
  return status === "signed-in" || status === "unverified";
}

/**
 * {@link admitsLocalPlane} with the SHELL taken into account - the predicate a
 * surface that decides where a person lands should read.
 *
 * `admitsLocalPlane` answers a question about the STATUS alone, and its
 * `unverified` arm rests on a premise it cannot check: "the epics it would
 * show are served from this machine's disk and need no network at all". That
 * premise is false on a relay-only shell. A phone or a browser window has no
 * local host, so every epic it can reach is served over the relay, and the
 * relay is reached with a CLOUD credential (`authorizesCloudCapability`) that
 * `unverified` by definition does not have. There is no local disk to fall
 * back to and no remote host to attach to.
 *
 * Admitting that session put it in a workspace nothing could serve, and - the
 * part that made it worse than a wrong screen - SILENTLY: the host directory's
 * cardinality reads `unknown` rather than `zero` while the registry listing
 * has never been fetched (deliberately, so a failed poll never tells a user
 * with a live Mac to go connect a host), so the no-host guidance surface does
 * not fire either, and the window narrator holds its tongue awaiting
 * discovery. An empty page with no sentence on it.
 *
 * So the relay-only shell goes back to the auth surface, which is the one
 * place that can say why and offer the only action that helps. A shell WITH a
 * local host is unaffected: its premise still holds, and that is the case
 * `unverified` was added for.
 *
 * The same premise fails a second way on a shell that DOES have a local host:
 * the host verifies the held bearer like any other, and refuses it once it has
 * expired. After authn has refused the session there is no fresh bearer
 * coming, so from that expiry on (`hostRefusedHeldBearer`) nothing in the
 * workspace can load, and the auth surface is again the only place that can
 * say why and offer the action that helps.
 *
 * Not a replacement for {@link admitsLocalPlane}: every surface that merely
 * asks "may I render local-plane data" keeps reading that one, and stays
 * mounted under `unverified` exactly as before. This is the narrower
 * ADMISSION question - "is there a plane here at all" - and only the route
 * bodies and the root layout ask it.
 */
export function admitsLocalPlaneOnShell(input: {
  readonly status: AuthStatus;
  readonly hasLocalHost: boolean;
  readonly hostRefusedHeldBearer: boolean;
}): boolean {
  if (!admitsLocalPlane(input.status)) return false;
  // Positive statements, not a negation of the other arm: `signed-in` is
  // admitted on any shell because it can mint the relay credential, and a new
  // `AuthStatus` member has to be classified here rather than inheriting an
  // answer from whichever branch it happens to miss.
  if (input.status === "signed-in") return true;
  return input.hasLocalHost && !input.hostRefusedHeldBearer;
}

/**
 * Whether this session may spend a CLOUD CAPABILITY - ask the account's servers
 * to issue something, or act on the account.
 *
 * The exact complement of {@link admitsLocalPlane} in intent, and deliberately
 * NOT its negation in code: both are positive statements about what a status
 * permits, so a fifth `AuthStatus` member has to be classified in each rather
 * than falling into one by default.
 *
 * This exists because the boundary needed a name somewhere below the UI. Most
 * cloud gating is a `status === "signed-in"` test inside a component, which is
 * fine there - the component is the surface being gated. But the attach-grant
 * mint in `createRemoteHostTransport` is a capability spend with no component
 * anywhere near it, and an inlined comparison in transport wiring reads as an
 * arbitrary state check rather than as the product rule it is.
 *
 * `AuthService.cloudBearer()` is the same rule applied to that class's own
 * egress; it is expressed there as `hasVerifiedSession()` (this predicate AND a
 * non-null bearer) because a method that returns a token has to answer for the
 * token as well as the permission.
 */
export function authorizesCloudCapability(status: AuthStatus): boolean {
  return status === "signed-in";
}

/** Which sign-in flow started the attempt currently projected as running. */
export type SignInAttemptKind = "device" | "link";

/**
 * WHY the current `signed-out` was projected - the one fact the status alone
 * cannot carry, and the only one any consumer reads to decide whether a
 * `signed-out` deletes account-scoped state.
 *
 * - `retired` - the identity is gone: an explicit `signOut()` that deleted
 *   the credentials file, a file found deleted / tombstoned / owned by another
 *   user, or another window's retirement projected into this one. The only
 *   destructive cause: account-scoped state is purged.
 * - `attempt-failed` - an interactive sign-in attempt failed. `applyFailure`
 *   never touches the shared credentials file, so the stored identity is still
 *   on disk and recovery re-admits it. Held.
 * - `no-credentials` - startup read the credential store successfully and
 *   found no session. This names no account and retires nothing.
 * - `unclassified` - no retirement was established: the launch default before
 *   any session is read, a credentials store that could not be read, or a
 *   verdict the file is deliberately kept through. Held, and never applied by
 *   a sibling window.
 */
export type SignedOutCause =
  | "retired"
  | "attempt-failed"
  | "no-credentials"
  | "unclassified";

/**
 * Subset of the AuthnV3 `/api/v3/user` response that the GUI surfaces in the
 * UserMenu. Identity fields are present because `AuthService.validateToken`
 * treats a 2xx response without a usable identity as a rejection - the menu
 * therefore never has to fall back to the raw bearer token as an email.
 * `avatarUrl` is absent or null when the user has no avatar; the menu then
 * falls back to initials.
 */
export interface AuthProfile {
  readonly userId: string;
  readonly userName: string;
  readonly email: string;
  readonly avatarUrl?: string | null;
  /** A cached account picture admitted for local display only. */
  readonly displayCachedAvatar?: true;
}

/**
 * Identity metadata projected from the live `RequestContext` so UI code can
 * key on the authenticated user without ever reading the bearer string.
 *
 * `userId` mirrors `ctx.identity.userId` and is the cache-key authority for
 * host-scoped TanStack queries; `username` mirrors `ctx.identity.username`
 * (resolved through `usernameFromAuthenticatedUser`) and is shown in headers
 * / chat presence widgets where the narrow profile email is not a fit.
 */
export interface AuthContextMetadata {
  readonly userId: string;
  readonly username: string;
}

/**
 * Team the signed-in user can share epics with, projected from their
 * `teamSubscriptions` at sign-in. Kept here (rather than read from the live
 * `RequestContext`) because the identity snapshot no longer embeds the full
 * `AuthenticatedUser`; this is the narrow UI projection the sharing panel
 * needs (slug + avatar), in the same spirit as `AuthProfile`.
 */
export interface EpicShareableTeam {
  readonly teamId: string;
  readonly slug: string;
  readonly avatarUrl: string | null;
}

/**
 * Why an `unverified` session holds no cloud verdict. Meaningful only under
 * that status.
 *
 * - `unreachable`         - authn could not be asked. A network fact; it
 *   clears by itself when authn answers.
 * - `session-rejected`    - authn refused the credential (an expired or
 *   revoked refresh, a sign-out everywhere). Signing in again is the fix.
 * - `account-unavailable` - authn refused the ACCOUNT. Terminal: signing in
 *   again as the same account cannot succeed.
 * - `ended-elsewhere`     - a sibling window saw authn refuse this bearer and
 *   said so; the revoke carries the bearer and no verdict, so WHICH refusal it
 *   was is not known in this window. The copy names no remedy it cannot
 *   stand behind.
 *
 * It exists because they all look identical to everything downstream of the
 * status, and one surface has to tell them apart long after the toast that
 * announced the loss is gone: a host that refuses a share for an unverified
 * caller knows only THAT the verdict is missing (the verdict crosses the wire
 * as a boolean), so the copy that says what to do about it has to come from
 * here.
 */
export type CloudVerdictLoss =
  | "unreachable"
  | "session-rejected"
  | "account-unavailable"
  | "ended-elsewhere";

/** The losses that latch: every one except the merely unreachable. */
export type TerminalCloudVerdictLoss = Exclude<CloudVerdictLoss, "unreachable">;

/**
 * Invariant: when `admitsLocalPlane(status)` - that is, `signed-in` OR
 * `unverified` - `profile` and `contextMetadata` are both non-null. The
 * `setSignedIn` / `setUnverifiedSession` reducers enforce this at the type
 * level by requiring both values. They stay nullable on the state shape
 * because `signed-out` and `signing-in` still need to represent the absence
 * of a resolved identity.
 *
 * Under `unverified` that identity is read from the on-disk credentials file
 * rather than from a `/api/v3/user` response, so it is exactly as trustworthy
 * as the disk it came from - which is precisely the trust level the local
 * plane needs, and no more. `subscriptionStatus` deliberately stays `null`
 * there: entitlement is a server verdict and we hold none.
 *
 * The Zustand store deliberately holds NO raw bearer token. The runtime auth
 * authority for host / shared-core / runtime consumers is the
 * `RequestContext` exposed through `AuthService.getRequestContextProvider()`.
 * Persistence-boundary callers that genuinely need the bearer (the desktop
 * windows bridge cross-window projection, the persisted token store) read it
 * through the explicit `AuthService.getCurrentSessionSnapshot()` /
 * `AuthService.onSessionSnapshotChange(...)` boundary - never through
 * `useAuthStore`. Static guard tests below enforce this constraint.
 */
export interface AuthState {
  /** Main-process storage condition, independent of the signed-in identity. */
  readonly signInStorageLow: boolean;
  setSignInStorageLow(low: boolean): void;
  readonly status: AuthStatus;
  /**
   * See {@link CloudVerdictLoss}. `AuthService` keeps it current from the
   * latch that already decides whether a wake may re-probe; read it only
   * while `status === "unverified"`.
   */
  readonly cloudVerdictLoss: CloudVerdictLoss;
  /**
   * The bearer this `unverified` session holds has expired or been revoked
   * ("sign out everywhere"), so the host refuses it, AFTER authn refused the
   * session, i.e. while `cloudVerdictLoss`
   * is not `unreachable`. No fresh bearer can arrive in that state, so the
   * local plane `unverified` holds the app open for is gone too and
   * {@link admitsLocalPlaneOnShell} sends the person to sign in. The status
   * stays `unverified` - the identity is still on disk, nothing account-scoped
   * is purged, and signing back in returns to the same state. Every status
   * change resets it; `AuthService.noteHostRefusedHeldBearer` sets it, because
   * only the service holds the bearer whose expiry decides it.
   */
  readonly hostRefusedHeldBearer: boolean;
  readonly profile: AuthProfile | null;
  readonly contextMetadata: AuthContextMetadata | null;
  readonly shareableTeams: ReadonlyArray<EpicShareableTeam>;
  /**
   * Mirrors `userSubscription.subscriptionStatus` from the signed-in user.
   * `null` while signed-out or signing-in. AuthService projects it after each
   * successful validation so entitlement-gated surfaces react to restores.
   */
  readonly subscriptionStatus: SubscriptionStatus | null;
  /**
   * Which flow owns the in-flight attempt, or `null` when none is running.
   *
   * `status === "signing-in"` alone cannot answer that, and surfaces do need
   * to know: the device flow's "Taking too long? Retry" is a correct escape
   * hatch from a stalled browser round trip and a destructive one during a
   * link claim, where `signIn()` would supersede a claim the user is being
   * asked to approve on their desktop right now.
   */
  readonly signingInAttempt: SignInAttemptKind | null;
  /**
   * Set while `status === "signed-out"`, `null` under every other status. See
   * {@link SignedOutCause}. Display only: a consumer deletes from
   * {@link namedRetirementAccountId}, never from this cause.
   */
  readonly signedOutCause: SignedOutCause | null;
  /**
   * The account a real retirement of this window named, or `null` when the
   * signed-out display is a failed attempt, an unreadable store, or the
   * launch default. Set in the same update as `signed-out`.
   */
  readonly namedRetirementAccountId: string | null;
  setCloudVerdictLoss(loss: CloudVerdictLoss): void;
  /**
   * Record that the host refuses the held bearer. A no-op unless the session
   * is `unverified` on a refused cloud verdict - see `hostRefusedHeldBearer`.
   * The expiry half of the rule is `AuthService`'s, which holds the bearer.
   */
  noteHostRefusedHeldBearer(): void;
  setSigningIn(attempt: SignInAttemptKind): void;
  setSignedIn(
    profile: AuthProfile,
    contextMetadata: AuthContextMetadata,
    shareableTeams: ReadonlyArray<EpicShareableTeam>,
  ): void;
  setSubscriptionStatus(status: SubscriptionStatus | null): void;
  /**
   * Project a stored-but-unvalidated session (see {@link AuthStatus}).
   *
   * Takes the same identity pair as `setSignedIn` because the local plane
   * needs exactly the same identity to render - a user id to scope
   * host-scoped caches by, and a profile to put in the header. What it does
   * NOT take is a subscription status: no server verdict is held, so the
   * entitlement projection is cleared rather than guessed.
   */
  setUnverifiedSession(
    profile: AuthProfile,
    contextMetadata: AuthContextMetadata,
  ): void;
  /** Project `signed-out` with cause `retired` - the identity is gone. */
  setSignedOut(): void;
  /**
   * Display of a session main ended. The cause is `retired` and no account is
   * named, so nothing deletes until the named command has run.
   */
  setCommittedSignOutDisplay(): void;
  /**
   * The named command retired `accountId` and this window is already signed
   * out. Names the account so the identity transition runs. A no-op while a
   * session is still projected.
   */
  noteNamedRetirement(accountId: string): void;
  /**
   * Project `signed-out` with cause `attempt-failed`: the same projection as
   * {@link setSignedOut} for every surface that renders status, but the
   * credentials file was not touched, so a held attempt's bridges do not
   * treat it as a retirement. `AuthService.applyInteractiveFailure` is its
   * only caller.
   */
  setInteractiveAttemptFailed(): void;
  /** Establish that startup found no session, if the window is still unresolved. */
  noteNoStoredCredentials(): void;
  /**
   * Project `signed-out` with cause `unclassified`: this window holds no
   * session, and nothing established that the identity is gone.
   */
  setSignedOutUnclassified(): void;
}

function signedOutState(
  cause: SignedOutCause,
): Pick<
  AuthState,
  | "status"
  | "signingInAttempt"
  | "signedOutCause"
  | "profile"
  | "contextMetadata"
  | "shareableTeams"
  | "subscriptionStatus"
  | "hostRefusedHeldBearer"
> {
  return {
    status: "signed-out",
    signingInAttempt: null,
    signedOutCause: cause,
    profile: null,
    contextMetadata: null,
    shareableTeams: [],
    subscriptionStatus: null,
    hostRefusedHeldBearer: false,
  };
}

/**
 * Coalesce a profile's display name to a guaranteed string. `userName` and
 * `email` are typed `string` on `AuthProfile`, but a persisted or
 * cross-window-projected snapshot can violate that at runtime; declaring the
 * params nullable makes the fallback a genuine guard (and preserves an
 * explicitly empty `userName` rather than overwriting it with the email).
 */
function coalesceUserName(
  userName: string | undefined,
  email: string | undefined,
): string {
  return userName ?? email ?? "";
}

/** The verified person's id; none while signed out or unverified. */
export function signedInUserId(state: AuthState): string | null {
  return state.status === "signed-in"
    ? (state.contextMetadata?.userId ?? null)
    : null;
}

/** The id of the account on this device, verified or not; none signed out. */
export function accountUserId(state: AuthState): string | null {
  return state.contextMetadata?.userId ?? null;
}

export function showsAccountMenu(state: AuthState): boolean {
  return (
    state.status === "signed-in" ||
    (state.status === "unverified" &&
      state.profile?.displayCachedAvatar === true)
  );
}

/**
 * The account's saved address, or `null` when it has none: authn leaves a
 * second account on an address with none, which `/api/v3/user` sends as null
 * or blank and the profile carries as `""`. Nullable for the same runtime
 * reason as {@link coalesceUserName}.
 */
export function savedEmailOrNull(email: string | undefined): string | null {
  if (email === undefined) return null;
  return email.trim().length > 0 ? email : null;
}

export const useAuthStore = create<AuthState>()((set) => ({
  signInStorageLow: false,
  setSignInStorageLow: (low) => set({ signInStorageLow: low }),
  status: "signed-out",
  signingInAttempt: null,
  // No session has been read yet, which retires nothing.
  signedOutCause: "unclassified",
  namedRetirementAccountId: null,
  profile: null,
  contextMetadata: null,
  shareableTeams: [],
  subscriptionStatus: null,
  cloudVerdictLoss: "unreachable",
  hostRefusedHeldBearer: false,
  setCloudVerdictLoss: (loss: CloudVerdictLoss) => {
    set({ cloudVerdictLoss: loss });
  },
  noteHostRefusedHeldBearer: () => {
    set((state) =>
      state.status === "unverified" && state.cloudVerdictLoss !== "unreachable"
        ? { hostRefusedHeldBearer: true }
        : state,
    );
  },
  setSigningIn: (attempt: SignInAttemptKind) => {
    set({
      status: "signing-in",
      signingInAttempt: attempt,
      signedOutCause: null,
      namedRetirementAccountId: null,
      hostRefusedHeldBearer: false,
    });
  },
  setSignedIn: (
    profile: AuthProfile,
    contextMetadata: AuthContextMetadata,
    shareableTeams: ReadonlyArray<EpicShareableTeam>,
  ) => {
    // Store chokepoint: every signed-in profile lands here, including the
    // projected/persisted-snapshot override paths (AuthService.ingestProjected
    // SessionSnapshot / applyExternalSession) that bypass `profileFromUser`.
    // `AuthProfile.userName` is typed `string`, but a stale or partial snapshot
    // can deliver it absent at runtime - the type is a serialization-boundary
    // guarantee the wire can violate. Coerce here so it is never absent
    // downstream; otherwise startup consumers throw on it:
    // `readFirstName(userName)` in the bot's greeting and
    // `computeInitials(userName).trim()` in the header avatar.
    const safeProfile = {
      ...profile,
      userName: coalesceUserName(profile.userName, profile.email),
    };
    set({
      status: "signed-in",
      signingInAttempt: null,
      signedOutCause: null,
      namedRetirementAccountId: null,
      hostRefusedHeldBearer: false,
      profile: safeProfile,
      contextMetadata,
      shareableTeams,
    });
    // Email is the one person property sent (deliberate product decision so
    // PostHog dashboards can look users up); the final sanitizer drops
    // everything else the SDK stages on $identify.
    Analytics.getInstance().identify(
      contextMetadata.userId,
      savedEmailOrNull(safeProfile.email),
    );
  },
  setSubscriptionStatus: (status: SubscriptionStatus | null) => {
    set({ subscriptionStatus: status });
  },
  setUnverifiedSession: (
    profile: AuthProfile,
    contextMetadata: AuthContextMetadata,
  ) => {
    // Same runtime coercion as `setSignedIn`, and for a sharper reason: this
    // profile comes off the credentials FILE, which a stale writer can leave
    // partial. `readFirstName(userName)` in the bot's greeting throws on an
    // absent one, and that greeting is on the very surface this state exists
    // to render.
    set({
      status: "unverified",
      signingInAttempt: null,
      signedOutCause: null,
      namedRetirementAccountId: null,
      // `AuthService` re-derives it for the bearer it has just projected.
      hostRefusedHeldBearer: false,
      profile: {
        ...profile,
        userName: coalesceUserName(profile.userName, profile.email),
      },
      contextMetadata,
      // No server verdict is held, so no team list and no entitlement can be
      // projected. Sharing surfaces read `shareableTeams` and gate themselves
      // on emptiness; entitlement-gated surfaces read `subscriptionStatus`
      // and gate themselves on null. Both therefore fail CLOSED here without
      // needing to know this state exists.
      shareableTeams: [],
      subscriptionStatus: null,
    });
    // Deliberately no `Analytics.identify`: identification is a claim about a
    // verified account, and this identity was read off local disk. The
    // `applySignedIn` that follows a successful revalidation makes it.
  },
  setSignedOut: () => {
    set((state) => ({
      ...signedOutState("retired"),
      namedRetirementAccountId:
        state.profile?.userId ?? state.namedRetirementAccountId,
    }));
    Analytics.getInstance().reset();
  },
  setCommittedSignOutDisplay: () => {
    set({
      ...signedOutState("retired"),
      namedRetirementAccountId: null,
    });
    Analytics.getInstance().reset();
  },
  noteNamedRetirement: (accountId: string) => {
    if (accountId.length === 0) return;
    set((state) =>
      state.status === "signed-out"
        ? { signedOutCause: "retired", namedRetirementAccountId: accountId }
        : state,
    );
  },
  setInteractiveAttemptFailed: () => {
    set({
      ...signedOutState("attempt-failed"),
      namedRetirementAccountId: null,
    });
    // The analytics identity is reset exactly as for a retirement: the failed
    // attempt held no verified account, and whatever `unverified` identity
    // recovery re-admits was never `identify`-ed (see `setUnverifiedSession`).
    Analytics.getInstance().reset();
  },
  noteNoStoredCredentials: () => {
    set((state) =>
      state.status === "signed-out" && state.signedOutCause === "unclassified"
        ? { signedOutCause: "no-credentials" }
        : state,
    );
  },
  setSignedOutUnclassified: () => {
    set({
      ...signedOutState("unclassified"),
      namedRetirementAccountId: null,
    });
    Analytics.getInstance().reset();
  },
}));
