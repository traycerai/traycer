import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { readDoorReason } from "@traycer/protocol/framework/door-reason";
import type {
  DoorAdmissionRelease,
  HostDoorObserver,
  HostDoorStateKind,
  StreamDoorObserver,
} from "../host-transport/host-door-state";
import type {
  BearerSourceProvider,
  OpenFrameBearerSource,
} from "./bearer-source";
import type {
  RefusalAwareAuthRevalidator,
  RevalidateOutcome,
  StreamAuthRevalidator,
} from "./bearer-revalidator";

export type HostTokenRevalidator = StreamAuthRevalidator & {
  readonly revalidateRefused: (
    refusal: FatalErrorDetails,
  ) => Promise<RevalidateOutcome>;
};

/**
 * A session's recovery, asked with the transport's own `stillWanted`: whether
 * the session that asked still wants the answer. A sign-in recovery it starts
 * reads it last, after every await, and starts no rotation once it is false.
 */
export type HostTokenSessionRevalidator = {
  readonly revalidateForReconnect: (
    stillWanted: () => boolean,
  ) => Promise<RevalidateOutcome>;
  readonly revalidateRefused: (
    refusal: FatalErrorDetails,
    stillWanted: () => boolean,
  ) => Promise<RevalidateOutcome>;
  readonly admitted: () => void;
};

/**
 * A recovery's outcome before it leaves the lease. `"process-replaced"` is a
 * mint lost to a replacement of the host process it was for, told apart from
 * a mint that could not reach authn. `"sign-in-rejected"` is a rejection whose
 * reason is the person's sign-in, told apart from one about the host. Only the
 * CLI's revalidator hands them out; every other entry answers them as
 * `"network-error"` and `"rejected"`.
 */
export type HostTokenRecoveryOutcome =
  | RevalidateOutcome
  | "process-replaced"
  | "sign-in-rejected";

/** The CLI's session revalidator: {@link HostTokenSessionRevalidator}, with a mint lost to a replacement and a rejected sign-in told apart. */
export type CliHostTokenSessionRevalidator = {
  readonly revalidateForReconnect: (
    stillWanted: () => boolean,
  ) => Promise<HostTokenRecoveryOutcome>;
  readonly revalidateRefused: (
    refusal: FatalErrorDetails,
    stillWanted: () => boolean,
  ) => Promise<HostTokenRecoveryOutcome>;
  readonly admitted: () => void;
};

/** One caller's recovery inside the lease, before a transport reads it. */
interface RecoveringRevalidator {
  readonly revalidateForReconnect: () => Promise<HostTokenRecoveryOutcome>;
  readonly revalidateRefused: (
    refusal: FatalErrorDetails,
  ) => Promise<HostTokenRecoveryOutcome>;
}

// A transport reads a mint lost to a replacement as it reads any mint that
// produced nothing (it redials, and the redial reads the current process), and
// a rejected sign-in as any rejection.
function transportOutcome(
  outcome: HostTokenRecoveryOutcome,
): RevalidateOutcome {
  if (outcome === "process-replaced") return "network-error";
  if (outcome === "sign-in-rejected") return "rejected";
  return outcome;
}

function transportRevalidator(
  recovery: RecoveringRevalidator,
): HostTokenRevalidator {
  return {
    revalidateForReconnect: () =>
      recovery.revalidateForReconnect().then(transportOutcome),
    revalidateRefused: (refusal) =>
      recovery.revalidateRefused(refusal).then(transportOutcome),
  };
}
import type {
  HostInstance,
  ReleasedHostMemory,
  SignInRecovery,
  SignInRecoveryOutcome,
  SignInRefusal,
} from "../host-transport/released-sign-on";
import type {
  HostTokenAsk,
  RemoteTokenBinding,
  HostTokenMintFailure,
  HostTokenMintOutcome,
  HostTokenSource,
} from "./host-token-source";
import { isUsableHostToken, type HostToken } from "./host-token-store";

/** A door's tokens, with whether the stored ones are read yet. */
export type HostTokenAccess = Pick<
  HostTokenSource,
  "current" | "obtain" | "loaded" | "whenLoaded" | "lastFailureOf"
>;

/** The process instances a door's mints and marks belong to. */
export type HostInstanceOwners = Pick<
  ReleasedHostMemory,
  "currentInstance" | "isCurrent"
>;

/**
 * A local door's token source, answering for the host's current process
 * instance: how its last mint ended, and which held token it refused as
 * expired. Both belong to the instance, so a replaced one starts with neither.
 */
export interface TrackedHostTokens extends Pick<
  HostTokenAccess,
  "current" | "obtain" | "loaded" | "whenLoaded"
> {
  readonly hosts: HostInstanceOwners;
  /**
   * {@link obtain}, with the refusal its outcome stands for and the host
   * process the outcome was recorded on (the replacement, where the mint was
   * re-owned). `signIn` and `order` are set only on a refusal that counts.
   */
  readonly obtainIdentified: (
    userId: string,
    hostId: string,
    fresh: boolean,
    ask: HostTokenAsk,
  ) => Promise<IdentifiedHostTokenMint>;
  /** `lastFailureOf` for the host's current instance. */
  readonly lastFailure: (
    userId: string,
    hostId: string,
  ) => HostTokenMintFailure | null;
  /**
   * `instance` refused `presented` as expired: it reads authn reachable, so
   * presenting that token to it again cannot open. Any other token, one minted
   * while the refusal was on its way included, and any other instance, is not
   * affected.
   */
  readonly noteHeldRefused: (
    instance: HostInstance,
    userId: string,
    presented: string,
  ) => void;
  /** Whether the host's current instance refused the held token. */
  readonly heldRefused: (userId: string, hostId: string) => boolean;
  /**
   * The refusal noted above makes way only for the owner's sign-in. Where that
   * cannot follow, the held token is presented again: the host admits it once
   * it, too, cannot reach authn.
   */
  readonly forgetHeldRefused: (userId: string, hostId: string) => void;
}

/**
 * A mint's outcome with what it stands for: `signIn` (a sign-in key) and
 * `order` on a counting `sign-in-rejected` only, and the host process it was
 * recorded on. Lives only in the frame that asked for it.
 */
export interface IdentifiedHostTokenMint {
  readonly outcome: HostTokenMintOutcome;
  readonly signIn: string | null;
  readonly order: number | null;
  readonly owner: HostInstance;
}

export function trackHostTokenMints(
  tokens: HostTokenAccess,
  hosts: HostInstanceOwners,
): TrackedHostTokens {
  const refusedHeld = new WeakMap<HostInstance, Map<string, string>>();
  return {
    hosts,
    current: (userId, hostId) => tokens.current(userId, hostId),
    loaded: () => tokens.loaded(),
    whenLoaded: () => tokens.whenLoaded(),
    obtain: (userId, hostId, fresh, ask) =>
      tokens.obtain(userId, hostId, fresh, ask),
    // A door's tokens identify no refusal: their recoveries judge none.
    obtainIdentified: async (userId, hostId, fresh, ask) => ({
      outcome: await tokens.obtain(userId, hostId, fresh, ask),
      signIn: null,
      order: null,
      owner: hosts.currentInstance(hostId),
    }),
    lastFailure: (userId, hostId) =>
      tokens.lastFailureOf(userId, hosts.currentInstance(hostId)),
    noteHeldRefused: (instance, userId, presented) => {
      if (!hosts.isCurrent(instance)) return;
      let byUser = refusedHeld.get(instance);
      if (byUser === undefined) {
        byUser = new Map();
        refusedHeld.set(instance, byUser);
      }
      byUser.set(userId, presented);
    },
    forgetHeldRefused: (userId, hostId) => {
      refusedHeld.get(hosts.currentInstance(hostId))?.delete(userId);
    },
    heldRefused: (userId, hostId) => {
      const refused = refusedHeld
        .get(hosts.currentInstance(hostId))
        ?.get(userId);
      return (
        refused !== undefined &&
        tokens.current(userId, hostId)?.token === refused
      );
    },
  };
}

/**
 * Whether authn has not answered a mint for the pair, so no dial waits on it:
 * none has answered in this process (none started, one pending, or none since
 * the last success, whose token then runs out while its renewal is pending),
 * the era moved under it (`superseded`), authn could not be reached
 * (`unavailable`), or the window holds a sign-in authn has not confirmed yet
 * (`no-sign-in`: an app started or restarted while authn could not be reached,
 * whose session is still unverified). Asked only where the caller holds the
 * person's sign-in lease, so `no-sign-in` never means signed out here. Only a
 * refusal authn sent ends it. Never before the stored tokens are read: until
 * then no token is known to be missing, so nothing is presented or probed.
 */
export function authnDidNotAnswer(
  tokens: TrackedHostTokens,
  userId: string,
  hostId: string,
): boolean {
  if (!tokens.loaded()) return false;
  const failure = tokens.lastFailure(userId, hostId);
  return (
    failure === null ||
    failure === "superseded" ||
    failure === "unavailable" ||
    failure === "no-sign-in"
  );
}

/**
 * The held host-only token a local door presents whatever its age while authn
 * has not answered a mint (see {@link authnDidNotAnswer}): never after authn
 * refused one, and never once the host refused that token as expired. The
 * token is kept on disk, so this holds across an app restart. The host admits
 * one past its end while it cannot reach authn either; once a mint succeeds,
 * the fresh token is presented.
 */
export function heldWhileAuthnUnreachable(
  tokens: TrackedHostTokens,
  userId: string,
  hostId: string,
): HostToken | null {
  return authnDidNotAnswer(tokens, userId, hostId) &&
    !tokens.heldRefused(userId, hostId)
    ? tokens.current(userId, hostId)
    : null;
}

/**
 * Whether a usable token is held now that was not when a mint was asked:
 * another ask got it while this one was failing, so the failure raises no
 * state. A later admission is no substitute: a computer that is asleep gives
 * none.
 */
export function heldSinceAsked(
  tokens: Pick<HostTokenAccess, "current">,
  userId: string,
  hostId: string,
  heldWhenAsked: HostToken | null,
  nowMs: number,
): boolean {
  const held = tokens.current(userId, hostId);
  return (
    held !== null &&
    held.token !== heldWhenAsked?.token &&
    isUsableHostToken(held, nowMs)
  );
}

/** Where a failed mint's state goes. */
export type HostTokenStateSink = (
  hostId: string,
  kind: HostDoorStateKind,
) => void;

/**
 * Whether a caller that asked for a mint is still live: a subscription that
 * closed, or a call that was aborted, is not, and a shared client that merely
 * stays open is no caller. A mint's state is reported only while its caller
 * is live; callers that join one mint each report on their own, so it shows
 * while any of them is live.
 */
export type MintCaller = () => boolean;

/** For a read made on no caller's behalf: a mint it starts reports nothing. */
export const NO_MINT_CALLER: MintCaller = () => false;

// A mint's report: delivered only while the process instance it started under
// is still the host's and a caller that asked for it is live.
function mintReport(
  onState: HostTokenStateSink,
  hosts: HostInstanceOwners,
  owner: HostInstance,
  caller: MintCaller,
): HostTokenStateSink {
  return (hostId, kind) => {
    if (hosts.isCurrent(owner) && caller()) onState(hostId, kind);
  };
}

// A token is held and past its end: one the host refused as expired reads the
// same as the stream's recovery reads it, never as no token at all.
function holdsExpiredToken(
  tokens: TrackedHostTokens,
  userId: string,
  hostId: string,
): boolean {
  const held = tokens.current(userId, hostId);
  return held !== null && !isUsableHostToken(held, Date.now());
}

function stateOfFailedMint(
  outcome: Exclude<HostTokenMintOutcome, { readonly kind: "ok" }>,
  heldTokenExpired: boolean,
): HostDoorStateKind | null {
  if (outcome.kind === "not-a-member") return "not-a-member";
  if (outcome.kind === "not-admitted") return "not-admitted";
  if (outcome.kind === "unavailable")
    return heldTokenExpired ? "token-expired" : "token-unavailable";
  return null;
}

// The held token goes as it is: usable by this clock and not refused by the host.
function presentsHeldAsIs(
  tokens: TrackedHostTokens,
  userId: string,
  hostId: string,
): boolean {
  return (
    !tokens.heldRefused(userId, hostId) &&
    isUsableHostToken(tokens.current(userId, hostId), Date.now())
  );
}

// Starts a mint for the host's current instance, read as the dial or call asks
// for its credential: the attempt's own. Its failure is
// reported through `mintReport`, unless a held token is still presented after
// it. A held token the host refused is replaced however usable it reads: a
// mint that is not fresh would hand it back.
function mintInBackground(
  tokens: TrackedHostTokens,
  userId: string,
  hostId: string,
  onState: HostTokenStateSink,
  caller: MintCaller,
): Promise<HostTokenMintOutcome> {
  const owner = tokens.hosts.currentInstance(hostId);
  const report = mintReport(onState, tokens.hosts, owner, caller);
  const minted = tokens.obtain(
    userId,
    hostId,
    tokens.heldRefused(userId, hostId),
    {
      signal: null,
      owner,
      observedNow: () => tokens.hosts.currentInstance(hostId).observed,
    },
  );
  void minted.then(
    (outcome) => {
      if (outcome.kind === "ok") return;
      if (heldWhileAuthnUnreachable(tokens, userId, hostId) !== null) return;
      const state = stateOfFailedMint(
        outcome,
        holdsExpiredToken(tokens, userId, hostId),
      );
      if (state !== null) report(hostId, state);
    },
    () => undefined,
  );
  return minted;
}

// Never the sign-in token. One lease object per sign-in lease: transports keyed
// on it see a new object exactly when the sign-in context changes. Local doors
// only. `null` only when no token can be presented: the stream then probes
// while authn has not answered, and never waits on the mint. Before the stored
// tokens are read it is `null` too, and the stream waits out its reconnect.
//
// Asked with the host the stream's socket was selected for: `hostId`'s token goes
// only to `hostId`, and any other host is answered `null`. A held token the host
// refused counts as none. `caller` is the stream session the read is for.
export function hostTokenBearer(
  tokens: TrackedHostTokens,
  signIn: BearerSourceProvider,
  hostId: string,
  onState: HostTokenStateSink,
): (
  selectedHostId: string,
  caller: MintCaller,
) => OpenFrameBearerSource | null {
  const leases = new WeakMap<OpenFrameBearerSource, OpenFrameBearerSource>();
  return (selectedHostId, caller) => {
    if (selectedHostId !== hostId) return null;
    const signInLease = signIn();
    if (signInLease === null) return null;
    const userId = signInLease.identity.userId;
    if (!presentsHeldAsIs(tokens, userId, hostId)) {
      void mintInBackground(tokens, userId, hostId, onState, caller);
      if (heldWhileAuthnUnreachable(tokens, userId, hostId) === null)
        return null;
    }
    const existing = leases.get(signInLease);
    if (existing !== undefined) return existing;
    const lease: OpenFrameBearerSource = {
      identity: { userId },
      getBearerToken: () => tokens.current(userId, hostId)?.token ?? "",
    };
    leases.set(signInLease, lease);
    return lease;
  };
}

/**
 * `WsRpcClientOptions.heldHostBearerFor`: the host-only token held now, only
 * while it is usable and not refused, read from the stored tokens alone. It
 * never starts a mint.
 */
export function heldHostTokenBearerFor(
  tokens: TrackedHostTokens,
): (
  hostId: string,
  signIn: OpenFrameBearerSource,
) => OpenFrameBearerSource | null {
  return (hostId, signIn) => {
    const userId = signIn.identity.userId;
    if (!tokens.loaded() || !presentsHeldAsIs(tokens, userId, hostId))
      return null;
    return {
      identity: { userId },
      getBearerToken: () => tokens.current(userId, hostId)?.token ?? "",
    };
  };
}

/**
 * `WsRpcClientOptions.hostBearerFor` for a local door. A usable token goes at
 * once. With `waitForMint` false (before any dial) so does a held one of any
 * age while authn has not answered, with the mint in the background, and the
 * next call reads whatever it buys; with none, the mint starts and the answer
 * is `null` at once (the call probes). `true` is asked only after a current
 * host named its reason for the probe: the mint is awaited, and only a token
 * it bought is presented. Either waits first for the stored tokens to be
 * read, a local wait. A held token the host refused counts as none. The call
 * is the mint's caller: nothing is reported once `callSignal` is aborted.
 */
export function hostTokenBearerFor(
  tokens: TrackedHostTokens,
  onState: HostTokenStateSink,
): (
  hostId: string,
  signIn: OpenFrameBearerSource,
  waitForMint: boolean,
  callSignal: AbortSignal,
) => Promise<OpenFrameBearerSource | null> {
  return async (hostId, signIn, waitForMint, callSignal) => {
    if (!tokens.loaded()) await tokens.whenLoaded();
    const userId = signIn.identity.userId;
    const lease: OpenFrameBearerSource = {
      identity: { userId },
      getBearerToken: () => tokens.current(userId, hostId)?.token ?? "",
    };
    if (presentsHeldAsIs(tokens, userId, hostId)) return lease;
    const minted = mintInBackground(
      tokens,
      userId,
      hostId,
      onState,
      () => !callSignal.aborted,
    );
    if (!waitForMint)
      return heldWhileAuthnUnreachable(tokens, userId, hostId) === null
        ? null
        : lease;
    // The lease carries no minted token: it reads the one held when it presents.
    return (await minted).kind === "ok" ? lease : null;
  };
}

// A relay redials with the token its attach grant brings, so a session's bound
// lasts until its open is admitted; a unary call's holds the token minted after the
// last refusal until the host answers a call that started with it.
interface ReplacementBound {
  readonly final: (userId: string, held: string | null) => boolean;
  readonly retried: (userId: string, minted: string | null) => void;
}

function untilAdmittedBound(): ReplacementBound {
  let retried = false;
  return {
    final: () => retried,
    retried: () => {
      retried = true;
    },
  };
}

interface SameTokenBound extends ReplacementBound {
  readonly admitted: (userId: string, token: string) => void;
}

function sameTokenBound(): SameTokenBound {
  let minted: { readonly userId: string; readonly token: string } | null = null;
  return {
    final: (userId, held) =>
      held !== null && minted?.userId === userId && held === minted.token,
    retried: (userId, token) => {
      minted = token === null ? null : { userId, token };
    },
    admitted: (userId, token) => {
      if (minted?.userId === userId && minted.token === token) minted = null;
    },
  };
}

interface ReplacementBounds {
  readonly expiry: ReplacementBound;
  readonly notAdmitted: ReplacementBound;
  /**
   * Refreshes the sign-in, asked because authn refused it on a mint, or `null`
   * when the budget allows none. A session's dial sequence spends at most one
   * refresh that authn answered (rotated or refused), until an admission, and
   * a caller that asks while one runs joins it and shares its outcome; each
   * unary recovery spends its own. A sibling's rotation taken from the store
   * (`adopted`) was not authn's answer, and spends nothing. `owner` is the
   * host process the refusal was recorded on and `refusal` what it refused,
   * both passed on to the recovery as asked. `stillWanted` is the asking
   * caller's: the recovery reads it last before it rotates.
   */
  readonly refreshSignIn: (
    recovery: SignInRecovery,
    owner: HostInstance,
    refusal: SignInRefusal | null,
    stillWanted: () => boolean,
  ) => Promise<SignInRecoveryOutcome> | null;
  /**
   * Gives the next attempt its own refresh: asked when a spent recovery
   * answers transient for a refusal not judged rejected. The allowance is one
   * attempt's, not the host process's for ever.
   */
  readonly releaseSignInRefresh: () => void;
}

type HostTokenRevalidatorDeps = {
  readonly remote?: RemoteTokenBinding;
  readonly tokens: Pick<HostTokenAccess, "current" | "obtain">;
  /** Whose mints these are: the host's instance when a recovery starts. */
  readonly hosts: HostInstanceOwners;
  /** Who is signed in now; read for their id, never their credential. */
  readonly currentUserId: () => string | null;
  readonly hostId: string;
  readonly signInRecovery: SignInRecovery | null;
  readonly onState: HostTokenStateSink;
  readonly now: () => number;
};

/** The CLI's: its tracker identifies each refusal, and its lease names the sign-in a mint would present. */
type IdentifyingRevalidatorDeps = Omit<HostTokenRevalidatorDeps, "tokens"> & {
  readonly tokens: Pick<
    TrackedHostTokens,
    "current" | "obtain" | "obtainIdentified"
  >;
  /** The sign-in key a mint started now would present. */
  readonly signInKey: () => string | null;
};

/** How a revalidator mints: identified, and with the sign-in a mint would present. */
interface RevalidatorMints {
  readonly obtainIdentified: (
    userId: string,
    hostId: string,
    ask: HostTokenAsk & { readonly owner: HostInstance },
  ) => Promise<IdentifiedHostTokenMint>;
  readonly signInKey: () => string | null;
  /**
   * Whether the sign-in a mint would present has moved from `presented`, so
   * another pass is no repeat of one nothing changed.
   */
  readonly moved: (presented: string | null) => boolean;
}

// Tokens that identify no refusal (the app's, desktop main's, a relay's): an
// outcome stands for nothing beyond itself, on the process asked for.
function unidentifiedMints(
  tokens: Pick<HostTokenAccess, "obtain">,
): RevalidatorMints {
  return {
    obtainIdentified: async (userId, hostId, ask) => ({
      outcome: await tokens.obtain(userId, hostId, true, ask),
      signIn: null,
      order: null,
      owner: ask.owner,
    }),
    signInKey: () => null,
    // Nothing here names a sign-in to compare: the recovery's own rotation is
    // its answer, as it always was.
    moved: () => true,
  };
}

function identifiedMints(deps: IdentifyingRevalidatorDeps): RevalidatorMints {
  return {
    obtainIdentified: (userId, hostId, ask) =>
      deps.tokens.obtainIdentified(userId, hostId, true, ask),
    signInKey: deps.signInKey,
    moved: (presented) => deps.signInKey() !== presented,
  };
}

/** A session's entry points over one recovery, each asked with the transport's `stillWanted`. */
function sessionRevalidator(
  deps: HostTokenRevalidatorDeps,
  mints: RevalidatorMints,
): CliHostTokenSessionRevalidator {
  const recovery = boundedRecovery(deps, mints);
  return {
    revalidateForReconnect: (stillWanted) =>
      recovery.forCaller(stillWanted, "session").revalidateForReconnect(),
    revalidateRefused: (refusal, stillWanted) =>
      recovery.forCaller(stillWanted, "session").revalidateRefused(refusal),
    admitted: recovery.admitted,
  };
}

const NOTHING_TO_RELEASE: DoorAdmissionRelease = () => undefined;

/** A remote session's: its door is `deps.hostId`'s. */
export function hostTokenSessionAuth(
  deps: HostTokenRevalidatorDeps,
  door: HostDoorObserver | null,
): {
  readonly auth: HostTokenSessionRevalidator;
  readonly door: HostDoorObserver;
} {
  const recovery = sessionRevalidator(deps, unidentifiedMints(deps.tokens));
  const auth: HostTokenSessionRevalidator = {
    revalidateForReconnect: (stillWanted) =>
      recovery.revalidateForReconnect(stillWanted).then(transportOutcome),
    revalidateRefused: (refusal, stillWanted) =>
      recovery.revalidateRefused(refusal, stillWanted).then(transportOutcome),
    admitted: recovery.admitted,
  };
  return {
    auth,
    door: {
      refused: (details) => {
        door?.refused(details);
      },
      admitted: () => {
        auth.admitted();
        return door?.admitted() ?? NOTHING_TO_RELEASE;
      },
    },
  };
}

/**
 * A local stream's: its door hears which host process each answer came from,
 * and only the admission of the process a sequence recovers resets it: a late
 * admission of a replaced process leaves its replacement's bounds. Its
 * recovery is built per stream session, the caller of every mint it starts;
 * every session of the client shares one set of bounds.
 */
export function hostTokenStreamAuth(
  deps: HostTokenRevalidatorDeps,
  door: StreamDoorObserver | null,
): {
  readonly auth: (caller: MintCaller) => HostTokenRevalidator;
  readonly door: StreamDoorObserver;
} {
  const recovery = boundedRecovery(deps, unidentifiedMints(deps.tokens));
  return {
    auth: (caller) => transportRevalidator(recovery.forCaller(caller, "call")),
    door: {
      refused: (details, instance) => {
        door?.refused(details, instance);
      },
      admitted: (instance) => {
        recovery.admittedBy(instance);
        return door?.admitted(instance) ?? NOTHING_TO_RELEASE;
      },
    },
  };
}

// Keyed on `doorReason`, never on its code; a host's refusal never starts sign-in
// recovery (only authn's 401 on the mint reaches `signInRecovery`). Build it through
// `hostTokenSessionAuth`, or its bounds never reset. Its reports go to
// `deps.onState` whoever is still waiting: its owner fences them itself.
export function hostTokenRevalidator(
  deps: IdentifyingRevalidatorDeps,
): CliHostTokenSessionRevalidator {
  return sessionRevalidator(deps, identifiedMints(deps));
}

// A session's recovery sequence for one host process: its bounds and its
// sign-in refresh, until an admission or another process replaces it. A
// recovery writes only to the sequence it started in, so a late refresh never
// spends a newer sequence, and a newer sequence never joins it: its own
// refresh joins at the sign-in's revalidator.
interface RecoverySequence extends ReplacementBounds {
  readonly owner: HostInstance;
}

function recoverySequence(owner: HostInstance): RecoverySequence {
  let spent = false;
  let running: Promise<SignInRecoveryOutcome> | null = null;
  return {
    owner,
    expiry: untilAdmittedBound(),
    notAdmitted: untilAdmittedBound(),
    refreshSignIn: (recovery, asked, refusal, stillWanted) => {
      if (running !== null) return running;
      if (spent) return null;
      const refresh = recovery
        .revalidateForReconnect(asked, refusal, stillWanted)
        .then((outcome) => {
          // Only a refresh authn answered spends: one that never reached
          // it, a sibling's rotation adopted from the store, or one declined
          // for a replaced process, does not.
          if (
            outcome !== "network-error" &&
            outcome !== "adopted" &&
            outcome !== "process-replaced"
          )
            spent = true;
          return outcome;
        })
        .finally(() => {
          if (running === refresh) running = null;
        });
      running = refresh;
      return refresh;
    },
    releaseSignInRefresh: () => {
      if (running === null) spent = false;
    },
  };
}

function boundedRecovery(
  deps: HostTokenRevalidatorDeps,
  mints: RevalidatorMints,
): {
  readonly forCaller: (
    caller: MintCaller,
    scope: "session" | "call",
  ) => RecoveringRevalidator;
  readonly admitted: () => void;
  /** `instance`'s admission: it ends only the sequence recovering `instance`. */
  readonly admittedBy: (instance: HostInstance) => void;
} {
  // `null` until the next recovery starts one for the process it recovers.
  let sequence: RecoverySequence | null = null;
  const sequenceOf = (owner: HostInstance): ReplacementBounds => {
    if (sequence?.owner !== owner) sequence = recoverySequence(owner);
    return sequence;
  };
  return {
    forCaller: (caller, scope) =>
      revalidatorWithBounds(deps, mints, sequenceOf, caller, scope),
    admitted: () => {
      sequence = null;
    },
    admittedBy: (instance) => {
      if (sequence?.owner === instance) sequence = null;
    },
  };
}

// Each recovery takes the host's current instance as its mints' owner and that
// owner's bounds; every state it reports is for `caller` and that owner, and
// dropped once either is gone.
function revalidatorWithBounds(
  deps: HostTokenRevalidatorDeps,
  mints: RevalidatorMints,
  boundsOf: (owner: HostInstance) => ReplacementBounds,
  caller: MintCaller,
  scope: "session" | "call",
): RecoveringRevalidator {
  const mintFresh = async (
    userId: string,
    signInRetried: boolean,
    eraRetried: boolean,
    bounds: ReplacementBounds,
    owner: HostInstance,
    report: HostTokenStateSink,
    heldWhenAsked: HostToken | null,
  ): Promise<HostTokenRecoveryOutcome> => {
    // A call's liveness controls reporting. A session also owns the right
    // to mint and publish, including on a retry after a sign-in refresh.
    const sessionCurrent =
      scope === "session"
        ? Object.assign(() => caller() && deps.currentUserId() === userId, {
            remote: deps.remote,
          })
        : undefined;
    if (sessionCurrent?.() === false) return "rejected";
    const held = deps.tokens.current(userId, deps.hostId);
    const presented = mints.signInKey();
    const answered = await mints.obtainIdentified(userId, deps.hostId, {
      signal: null,
      owner,
      observedNow: () => deps.hosts.currentInstance(deps.hostId).observed,
      sessionCurrent,
    });
    if (sessionCurrent?.() === false) return "rejected";
    // Recorded for another process (the mint was re-owned): nothing here acts
    // on it, and the redial reads the current process. Lost to the
    // replacement, never to an outage.
    if (answered.owner !== owner) return "process-replaced";
    const outcome = answered.outcome;
    if (outcome.kind === "ok") return "rotated";
    // No mint for a replaced process: the redial reads the current one.
    if (outcome.kind === "process-replaced") return "process-replaced";
    if (outcome.kind === "no-sign-in") return "network-error";
    // The era ended: only the same person, signed in again, gets one more ask.
    if (outcome.kind === "superseded")
      return !eraRetried && deps.currentUserId() === userId
        ? mintFresh(
            userId,
            signInRetried,
            true,
            bounds,
            owner,
            report,
            heldWhenAsked,
          )
        : "rejected";
    if (outcome.kind === "sign-in-rejected") {
      const recovery = deps.signInRecovery;
      // Nothing can judge or recover the refusal: it ends here, as ever.
      if (recovery === null) return "rejected";
      const refusal: SignInRefusal | null =
        answered.signIn === null
          ? null
          : { signIn: answered.signIn, order: answered.order };
      // A spent recovery ends terminally only on the recovery's own judgement,
      // which adopts the stored sign-in first and is read after every await;
      // otherwise it reports and writes nothing, and the next attempt gets
      // its own refresh. Only the CLI judges a sign-in: every other recovery
      // keeps the terminal answer it gave before the judgement existed.
      const spent = async (): Promise<HostTokenRecoveryOutcome> => {
        const judged =
          recovery.signInRejectedFor === undefined
            ? true
            : await recovery.signInRejectedFor(refusal);
        if (judged) return "sign-in-rejected";
        bounds.releaseSignInRefresh();
        return "network-error";
      };
      if (signInRetried) return spent();
      const refresh = bounds.refreshSignIn(recovery, owner, refusal, caller);
      if (refresh === null) return spent();
      const recovered = await refresh;
      // A rotation, adopted or the recovery's own, mints again only once the
      // sign-in a mint presents has moved, so no pass repeats with nothing
      // changed. An adopted one leaves the refresh to the next refusal.
      if (recovered === "adopted" || recovered === "rotated")
        return mints.moved(presented)
          ? mintFresh(
              userId,
              recovered === "rotated",
              eraRetried,
              bounds,
              owner,
              report,
              heldWhenAsked,
            )
          : spent();
      // The refresh refused, or the recovery judged the sign-in rejected: the
      // sign-in is the reason.
      if (recovered === "rejected" || typeof recovered === "object")
        return "sign-in-rejected";
      // A refresh declined for a replaced process answers as a mint lost to
      // it does.
      return recovered;
    }
    const state = stateOfFailedMint(
      outcome,
      held !== null && !isUsableHostToken(held, deps.now()),
    );
    const overtaken =
      outcome.kind === "unavailable" &&
      heldSinceAsked(
        deps.tokens,
        userId,
        deps.hostId,
        heldWhenAsked,
        deps.now(),
      );
    if (state !== null && !overtaken) report(deps.hostId, state);
    return outcome.kind === "unavailable" ? "network-error" : "rejected";
  };

  const recover = async (
    userId: string,
    refusal: FatalErrorDetails | null,
  ): Promise<HostTokenRecoveryOutcome> => {
    const owner = deps.hosts.currentInstance(deps.hostId);
    const bounds = boundsOf(owner);
    const report = mintReport(deps.onState, deps.hosts, owner, caller);
    const mint = (): Promise<HostTokenRecoveryOutcome> =>
      mintFresh(
        userId,
        false,
        false,
        bounds,
        owner,
        report,
        deps.tokens.current(userId, deps.hostId),
      );
    if (refusal === null) return mint();
    const reason = readDoorReason(refusal.doorReason);
    if (reason === "token_expired") {
      // Refused as expired while this clock calls the token usable: another mint would be too.
      const held = deps.tokens.current(userId, deps.hostId);
      if (
        held !== null &&
        isUsableHostToken(held, deps.now()) &&
        bounds.expiry.final(userId, held.token)
      )
        return "rejected";
      const outcome = await mint();
      // Only a minted token replaces the held one; after a failed mint the old one stays.
      if (outcome === "rotated")
        bounds.expiry.retried(
          userId,
          deps.tokens.current(userId, deps.hostId)?.token ?? null,
        );
      return outcome;
    }
    if (reason === "not_admitted") {
      const held = deps.tokens.current(userId, deps.hostId)?.token ?? null;
      if (bounds.notAdmitted.final(userId, held)) {
        // The host refused a freshly minted token too. Its sink decides
        // whether that shows: the app's raises nothing while a connection to
        // that host is admitted.
        report(deps.hostId, "not-admitted");
        return "rejected";
      }
      const outcome = await mint();
      if (outcome === "rotated")
        bounds.notAdmitted.retried(
          userId,
          deps.tokens.current(userId, deps.hostId)?.token ?? null,
        );
      return outcome;
    }
    // No refusal in hand: the recovery reads, for this process, what it holds.
    if (reason === "session_revoked" && deps.signInRecovery !== null)
      await deps.signInRecovery.revalidateForReconnect(owner, null, caller);
    return "rejected";
  };

  const recoverFor = async (
    refusal: FatalErrorDetails | null,
  ): Promise<HostTokenRecoveryOutcome> => {
    const userId = deps.currentUserId();
    return userId === null ? "rejected" : recover(userId, refusal);
  };
  return {
    revalidateForReconnect: () => recoverFor(null),
    revalidateRefused: (refusal) => recoverFor(refusal),
  };
}

// A refusal in a call's own answer (no fatal details) recovers nothing: each call's
// token was checked unexpired just before it was sent.
export function hostTokenUnaryRevalidator(deps: {
  readonly tokens: Pick<HostTokenAccess, "current" | "obtain">;
  readonly hosts: HostInstanceOwners;
  readonly currentUserId: () => string | null;
  readonly signInRecovery: SignInRecovery | null;
  readonly onState: HostTokenStateSink;
  readonly now: () => number;
}): Required<
  Pick<RefusalAwareAuthRevalidator, "revalidateRefusedBearer" | "admissionOf">
> {
  interface ProcessBounds {
    readonly expiry: SameTokenBound;
    readonly notAdmitted: SameTokenBound;
    readonly bounds: ReplacementBounds;
  }
  // Each host process's own bounds, so nothing a replaced process refused
  // counts against the process that replaced it.
  const boundsByOwner = new WeakMap<HostInstance, ProcessBounds>();
  const boundsOf = (owner: HostInstance): ReplacementBounds => {
    let own = boundsByOwner.get(owner);
    if (own === undefined) {
      const expiry = sameTokenBound();
      const notAdmitted = sameTokenBound();
      // A unary recovery is one call's: `signInRetried` bounds it to one.
      own = {
        expiry,
        notAdmitted,
        bounds: {
          expiry,
          notAdmitted,
          refreshSignIn: (signInRecovery, asked, refusal, stillWanted) =>
            signInRecovery.revalidateForReconnect(asked, refusal, stillWanted),
          // `signInRetried` bounds a call; there is no sequence to release.
          releaseSignInRefresh: () => undefined,
        },
      };
      boundsByOwner.set(owner, own);
    }
    return own.bounds;
  };
  return {
    revalidateRefusedBearer: async (expected, hostId, refusal, callSignal) => {
      const userId = deps.currentUserId();
      if (userId === null) return "rejected";
      if (userId !== expected.identity.userId) return "superseded";
      if (refusal === null) return "rejected";
      // The call whose refusal it recovers is the caller of every mint it starts.
      return transportOutcome(
        await revalidatorWithBounds(
          { ...deps, hostId },
          unidentifiedMints(deps.tokens),
          boundsOf,
          () => !callSignal.aborted,
          "call",
        ).revalidateRefused(refusal),
      );
    },
    // Read as the call starts, with the host process the call is for: a token
    // minted while it ran is cleared only by a call that starts with it.
    admissionOf: (expected, hostId) => {
      const userId = expected.identity.userId;
      const held = deps.tokens.current(userId, hostId)?.token ?? null;
      const owner = deps.hosts.currentInstance(hostId);
      return () => {
        if (held === null) return;
        const own = boundsByOwner.get(owner);
        own?.expiry.admitted(userId, held);
        own?.notAdmitted.admitted(userId, held);
      };
    },
  };
}
