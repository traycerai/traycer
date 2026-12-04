import {
  MutableBearerLease,
  readLeaseBearer,
  type BearerLease,
  type BearerSourceProvider,
  type OpenFrameBearerSource,
} from "@traycer-clients/shared/auth/bearer-source";
import type {
  RefusalAwareAuthRevalidator,
  RevalidateOutcome,
} from "@traycer-clients/shared/auth/bearer-revalidator";
import { drawHostMintOrder } from "@traycer-clients/shared/auth/host-mint-order";
import { createHostTokenFilePersistence } from "@traycer-clients/shared/auth/host-token-file";
import {
  heldWhileAuthnUnreachable,
  hostTokenRevalidator,
  trackHostTokenMints,
  type CliHostTokenSessionRevalidator,
  type HostTokenRecoveryOutcome,
  type TrackedHostTokens,
} from "@traycer-clients/shared/auth/host-token-lease";
import {
  createHostTokenSource,
  hostSignInKey,
  signInOutlivesHostToken,
  type HostTokenAsk,
  type HostTokenSource,
  type HostTokenMintOutcome,
  type IdentifiedMintOutcome,
  type IdentifyingHostTokenSource,
  type HostTokenPersistence,
  type MintPurchase,
  type OrderedMintAnswer,
} from "@traycer-clients/shared/auth/host-token-source";
import { isUsableHostToken } from "@traycer-clients/shared/auth/host-token-store";
import {
  hostTokenNamesTeam,
  readHostTokenOrderClaims,
} from "@traycer-clients/shared/auth/jwt-exp";
import type { DoorAdmissionRelease } from "@traycer-clients/shared/host-transport/host-door-state";
import { mintHostTokenViaHttp } from "@traycer-clients/shared/host-transport/remote/grant-client";
import {
  heldTokenRefused,
  hostTokenUnobtainable,
  ownerSignInEligible,
  type HostInstance,
  type ReleasedSignOn,
  type SignInRecovery,
  type SignInRecoveryOutcome,
  type SignInRefusal,
  processReleasedHosts,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import { readCredentialsFile } from "@traycer/protocol/config/credentials";
import type { CredentialsMutationStore } from "@traycer/protocol/config/credentials-mutation";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { config } from "../config";
import {
  CREDENTIALS_LOCK_WAIT_MS,
  createCliCredentialsStore,
  createStoreBackedRevalidator,
  type SignInRotation,
  type SignInRotationResult,
} from "../store/credentials-store";
import type { HostAuth } from "./host-auth";

const LOCK_POLL_INTERVAL_MS = 50;

/**
 * The held host-only token each person had refused by a host, for this
 * process: one call's refusal must keep every later call from presenting that
 * token. Kept on the host process that refused it, so a restarted host is
 * asked afresh.
 */
const heldRefusals = new WeakMap<HostInstance, Map<string, string>>();
function processHeldRefusals(instance: HostInstance): Map<string, string> {
  let refusals = heldRefusals.get(instance);
  if (refusals === undefined) {
    refusals = new Map();
    heldRefusals.set(instance, refusals);
  }
  return refusals;
}

/**
 * The held host-only token each person's renewal was waited on for, per host
 * process, for this process: at most one call waits on a renewal of a token.
 */
const renewalWaits = new WeakMap<HostInstance, Map<string, string>>();
function processRenewalWaits(instance: HostInstance): Map<string, string> {
  let waits = renewalWaits.get(instance);
  if (waits === undefined) {
    waits = new Map();
    renewalWaits.set(instance, waits);
  }
  return waits;
}

/**
 * One mint request per host process and sign-in at a time for this process:
 * every handle's asks share the person's one source, and the request is
 * shared further by sign-in. The request ends when the person's last ask for
 * its host id stops waiting (see `waitForMint`), or on its own timeout. Kept
 * on the host process observed when the mint starts, so a replacement never
 * joins its predecessor's.
 */
interface MintFlight {
  readonly answer: Promise<HostTokenMintOutcome>;
  /** The order drawn as this flight's request was sent; every joiner gets it. */
  readonly order: number;
  /** Aborts the request, and no later ask joins it. */
  readonly abort: (reason: unknown) => void;
}

/**
 * The one count of asks waiting on a person's mints for one host id in this
 * process, and the requests running for them. Every ask enters in `askFor`,
 * above the source's join, so a joiner the source answers from another's
 * request counts as its starter does. Each leaves exactly once: on its
 * answer, or on its own exit (see `askSignal`: its own signal, else its
 * caller's, else, with none, its handle's dispose; never another handle's).
 * A signal outlives its call only where the command means it to (a give's
 * budget, which its next try joins). When the count reaches zero, for any
 * reason, every request still running for that person and host id is
 * aborted, on every sign-in and every host process: no request outlives
 * every ask that wants it. Keyed by host id, not sign-in, since the source
 * reads the sign-in it sends with only after its table load: a request sent
 * with an earlier sign-in runs on while an ask on a later one still waits.
 */
interface MintWaiters {
  count: number;
  readonly running: Set<MintFlight>;
}
const mintWaiters = new Map<string, MintWaiters>();
const waitersKey = (userId: string, hostId: string): string =>
  `${userId}\u0000${hostId}`;

/** Enters one ask; the returned leave counts only its first call. */
function waitForMint(
  userId: string,
  hostId: string,
): (exit: AbortSignal | null) => void {
  const key = waitersKey(userId, hostId);
  let waiting = mintWaiters.get(key);
  if (waiting === undefined) {
    waiting = { count: 0, running: new Set() };
    mintWaiters.set(key, waiting);
  }
  const entered = waiting;
  entered.count += 1;
  let left = false;
  return (exit) => {
    if (left) return;
    left = true;
    entered.count -= 1;
    if (entered.count > 0) return;
    if (mintWaiters.get(key) === entered) mintWaiters.delete(key);
    for (const flight of Array.from(entered.running))
      flight.abort(exit?.reason);
  };
}
const mintFlightsByProcess = new WeakMap<
  HostInstance,
  Map<string, MintFlight>
>();
function processMintFlights(instance: HostInstance): Map<string, MintFlight> {
  let flights = mintFlightsByProcess.get(instance);
  if (flights === undefined) {
    flights = new Map();
    mintFlightsByProcess.set(instance, flights);
  }
  return flights;
}

/**
 * The request order of the newest purchase for each host process: a token a
 * live asker's own write kept, for a current owner. Kept on the host process,
 * so every handle reads one watermark. It only moves forward, and an answer to
 * an earlier request is outlived by it.
 */
const purchaseOrderByProcess = new WeakMap<HostInstance, number>();
const outlived = (owner: HostInstance, order: number): boolean =>
  (purchaseOrderByProcess.get(owner) ?? 0) > order;

/**
 * What this process has learned of each of a person's sign-ins, by sign-in
 * key ({@link hostSignInKey}). Every set only grows, so every order of the
 * same facts gives the same judgement, and a late fact counts whenever it
 * arrives. Kept for the process, as `processMintFlights` is, so every
 * handle in it reads one judge; held in memory only.
 * - `refused`: a mint refusal of it counted (see the tracker).
 * - `rotatedIn`: authn accepted this process's own refresh, which installed it.
 * - `bought`: authn answered a token to a mint request sent with it.
 * - `refreshRefused`: authn refused this process's refresh of it.
 */
interface SignInFacts {
  readonly refused: Set<string>;
  readonly rotatedIn: Set<string>;
  readonly bought: Set<string>;
  readonly refreshRefused: Set<string>;
}
const signInFactsByUser = new Map<string, SignInFacts>();
function processSignInFacts(userId: string): SignInFacts {
  let facts = signInFactsByUser.get(userId);
  if (facts === undefined) {
    facts = {
      refused: new Set(),
      rotatedIn: new Set(),
      bought: new Set(),
      refreshRefused: new Set(),
    };
    signInFactsByUser.set(userId, facts);
  }
  return facts;
}
// People this process has found the credentials file no longer holds. Never
// cleared: from then on nothing asks authn or sends the sign-in for them.
const leftTheFile = new Set<string>();

const noteSignIn = (facts: Set<string>, signInToken: string): void => {
  const key = hostSignInKey(signInToken);
  if (key !== null) facts.add(key);
};
// Refused after this process's own refresh installed it, with nothing bought
// on it since: no further refresh can answer it.
const finalFor = (facts: SignInFacts, signIn: string): boolean =>
  facts.refused.has(signIn) &&
  facts.rotatedIn.has(signIn) &&
  !facts.bought.has(signIn);
// The one terminal predicate: its refresh refused, or final.
const rejectedFor = (facts: SignInFacts, signIn: string): boolean =>
  facts.refreshRefused.has(signIn) || finalFor(facts, signIn);

// What an asker whose signal ended was told when the request was its own.
const abandonedMint = (signal: AbortSignal): HostTokenMintOutcome => ({
  kind: "unavailable",
  detail: `the mint request never completed (${
    signal.reason instanceof Error ? signal.reason.name : "a non-Error throw"
  })`,
});

// An ask that sends no request: no order of ours, and nothing bought.
const unsentMint = (exit: AbortSignal): OrderedMintAnswer => ({
  outcome: abandonedMint(exit),
  order: null,
});

/**
 * Each ask's exit (see `askSignal`), mapped to its handle's stop: a NEW
 * request starts only while its asker's exit and its handle are both live; a
 * running one may still be joined, by a handle that has ended too.
 */
const startGates = new WeakMap<AbortSignal, AbortSignal>();

// `signal` is the ask's exit. Its asker counts in `waitForMint`, which alone
// ends the request; an exit that has ended neither joins nor starts one.
function sharedMint(
  userId: string,
  hostId: string,
  signInToken: string,
  signal: AbortSignal | null,
): Promise<OrderedMintAnswer> {
  if (signal?.aborted === true) return Promise.resolve(unsentMint(signal));
  const mintFlights = processMintFlights(
    processReleasedHosts.currentInstance(hostId),
  );
  const key = `${hostId}\u0000${signInToken}`;
  let flight = mintFlights.get(key);
  if (flight === undefined) {
    const gate = signal === null ? undefined : startGates.get(signal);
    if (gate?.aborted === true) return Promise.resolve(unsentMint(gate));
    const waiting = mintWaiters.get(waitersKey(userId, hostId));
    const controller = new AbortController();
    const started: MintFlight = {
      order: drawHostMintOrder(),
      answer: mintHostTokenViaHttp(
        config.authnBaseUrl,
        hostId,
        signInToken,
        controller.signal,
      )
        .then((outcome) => {
          // Bought, in the turn authn's answer arrives: before any asker's
          // write of it, and whether or not any asker is still waiting. It
          // can only spare a sign-in a final verdict, never make one.
          if (outcome.kind === "ok")
            noteSignIn(processSignInFacts(userId).bought, signInToken);
          return outcome;
        })
        .finally(() => {
          if (mintFlights.get(key) === started) mintFlights.delete(key);
          waiting?.running.delete(started);
        }),
      abort: (reason) => {
        if (mintFlights.get(key) === started) mintFlights.delete(key);
        controller.abort(reason);
      },
    };
    // Settled for nobody once every asker has left.
    started.answer.catch(() => undefined);
    mintFlights.set(key, started);
    waiting?.running.add(started);
    flight = started;
  }
  const running = flight;
  return running.answer.then((outcome) => ({
    outcome,
    order: running.order,
  }));
}

export interface SignInRevalidator {
  revalidateCurrentContext(): Promise<RevalidateOutcome>;
  rotateSignIn(): Promise<SignInRotationResult>;
  adoptStoredSignIn(): Promise<void>;
}

/** Why no host-only token could be had: authn's answer, after any one refresh. */
export type CliHostTokenFailure = Exclude<
  HostTokenMintOutcome,
  { readonly kind: "ok" }
>;

/**
 * Evidence of a refusal that may end a command: what the refused request
 * carried, whose process refused it, and its request order. Evidence may wait;
 * it is never a verdict. A command turns it into an effect only through
 * `refusalEndingCommandNow`.
 */
export interface CliRefusalEvidence {
  readonly hostId: string;
  /** The host process the refusal was recorded on (the one observed after a replacement). */
  readonly owner: HostInstance;
  /**
   * The key ({@link hostSignInKey}) of the sign-in a refused sign-in was
   * sent with; `null` for every other failure, which concerns the host.
   */
  readonly signIn: string | null;
  /** The refused request's order on the process clock; `null` when no request was sent. */
  readonly order: number | null;
  readonly failure: CliHostTokenFailure;
}

/**
 * Told of a mint refusal that may end a command dialing this machine's host
 * (see `CliHostTokens.onRefusalEndingCommand`).
 */
export type CliMintRefusalListener = (evidence: CliRefusalEvidence) => void;

/** authn's answers about the host that a later mint would repeat. */
function isHostRefusal(
  outcome: HostTokenMintOutcome,
): outcome is Extract<
  CliHostTokenFailure,
  { readonly kind: "not-a-member" | "not-admitted" | "sandbox-frozen" }
> {
  return (
    outcome.kind === "not-a-member" ||
    outcome.kind === "not-admitted" ||
    outcome.kind === "sandbox-frozen"
  );
}

// Made only here, by a judgement after its adopting read: its private field
// keeps any other module from building one.
class SignInRejectionJudged {
  readonly #signIn: string;
  constructor(signIn: string) {
    this.#signIn = signIn;
  }
  /** The key ({@link hostSignInKey}) of the sign-in judged rejected. */
  get signIn(): string {
    return this.#signIn;
  }
}
/** A judged rejection of the stored sign-in. Only this module can make one. */
export type SignInRejection = SignInRejectionJudged;

/** The failures other than a sign-in verdict that a command may end with. */
export type CliHostRefusal = Exclude<
  CliHostTokenFailure,
  { readonly kind: "sign-in-rejected" }
>;

/** The one judgement of a terminal effect on a host, made after its adopting read. */
export type CliRefusalEnding =
  | { readonly kind: "sign-in-rejected"; readonly rejection: SignInRejection }
  | { readonly kind: "host-refusal"; readonly failure: CliHostRefusal };

/** The CLI's recovery always judges a spent refusal by its sign-in's facts. */
export type JudgedSignInRecovery = SignInRecovery & {
  readonly signInRejectedFor: (
    refusal: SignInRefusal | null,
  ) => Promise<boolean>;
};

/**
 * The CLI's one mapping of the lease's two internal values: a recovery lost to a host process replacement answers as
 * an unreachable authn does, and a sign-in verdict as any rejection does.
 */
export const replacedAsNetworkError = (
  outcome: HostTokenRecoveryOutcome,
): RevalidateOutcome =>
  outcome === "process-replaced"
    ? "network-error"
    : outcome === "sign-in-rejected"
      ? "rejected"
      : outcome;

/**
 * How long before its end a held host-only token is renewed: longer than any
 * bounded call on it (a unary attempt or bot read 35 s, a delete 60 s).
 */
export const HOST_TOKEN_RENEWAL_LEAD_MS = 120_000;

export type CliHostBearer =
  | { readonly kind: "ok"; readonly bearer: OpenFrameBearerSource }
  | { readonly kind: "failed"; readonly failure: CliHostTokenFailure };

/** See {@link CliHostTokens.localStreamCredential}. */
export interface LocalStreamCredential {
  /** {@link CliHostTokens.mintBeforeWork} for this host. */
  readonly prepare: () => Promise<CliHostBearer | null>;
  /**
   * A usable token the host has not refused, or a held one of any age while
   * authn has not answered and the host has not refused it; else `null`, and
   * the transport probes. It starts no mint: `runLocalStream` starts one
   * through {@link prepare}.
   */
  readonly bearer: BearerSourceProvider;
  /**
   * The one answer, on the dial after the host refused a token as expired, to
   * "which host-only token may this dial present": a usable one the host has
   * not refused, else none, and the transport probes. The shared transport
   * marks the exact token each refused open presented.
   */
  readonly redialBearer: BearerSourceProvider;
}

/**
 * The only credential this CLI presents to a host. Kept in `host-tokens` beside the
 * credentials file, under its lock, shared with the desktop. authn is asked only when
 * none is held or it ran out, at `traycer login`, and once after a sign-in refresh.
 * A one-shot command with no usable token waits for that mint before its work
 * ({@link mintBeforeWork}); no other dial waits for one. One instance per person per
 * process, reached through a handle (see {@link acquireCliSignIn}).
 */
export interface CliHostTokens {
  readonly remoteSource: HostTokenSource;
  /** Settles once the tokens on disk are read; nothing is minted. Await it before the first dial. */
  whenLoaded(): Promise<void>;
  /** A fresh token whatever is on disk: `traycer login`'s. */
  mintFresh(hostId: string, signal: AbortSignal | null): Promise<CliHostBearer>;
  /**
   * `WsRpcClientOptions.hostBearerFor` for `hostId`: a usable token the host
   * has not refused, at once.
   * With `waitForMint` false, a held one of any age while authn has not
   * answered, else `null` (the call probes), at once; it starts no mint (the
   * call starts one through {@link mintBeforeWork}). With
   * `true` (asked only after a current host named its reason for the probe),
   * only a token the awaited mint bought.
   */
  hostBearerFor(
    hostId: string,
    waitForMint: boolean,
  ): Promise<OpenFrameBearerSource | null>;
  /** One lease per host, reading the held token on every frame: empty while none is held. */
  lease(hostId: string): OpenFrameBearerSource;
  /**
   * Before a one-shot command's work: with no usable token held (none, past
   * its end, or refused), one mint and its settled answer, the one running or
   * else a new one, bounded by that mint's own timeouts. With a usable one
   * that ends within {@link HOST_TOKEN_RENEWAL_LEAD_MS}, {@link renew} first,
   * then this rule on the token held after it: `ok` while that one is usable,
   * whatever the renewal met. `null` at once otherwise. Whatever it answers,
   * the work then presents what the token rules give: the fresh token, else
   * the held one while authn has not answered, else none.
   */
  mintBeforeWork(hostId: string): Promise<CliHostBearer | null>;
  /** `WsRpcClientOptions.runningHostMintFor`: this handle's mint for the current host process. */
  runningMint(hostId: string): Promise<OpenFrameBearerSource | null> | null;
  /** The end (epoch ms) of the token presented as is: usable and not refused; else `null`. */
  heldTokenEnd(hostId: string): number | null;
  /**
   * Renews a usable held token that ends within
   * {@link HOST_TOKEN_RENEWAL_LEAD_MS}. A sign-in that does not outlive the
   * held token by that lead is refreshed first, and the host minted once
   * with the refreshed one (none when the refresh neither rotates nor
   * adopts); one that does is minted with at once. One whose end is unknown
   * is minted with, and when the token bought still ends that soon, refreshed
   * once and minted with once more. One per host process at a time
   * for this handle. Its asks tell this handle's listeners nothing, so it
   * ends no command: one that fails leaves the held token in force to its
   * end. Answers {@link heldTokenEnd} after it.
   */
  renew(hostId: string): Promise<number | null>;
  /** Unary recovery for calls to `hostId`, read from the host's refusal. */
  unaryRecovery(hostId: string): RefusalAwareAuthRevalidator;
  /** Recovery of a stream's refused token; {@link admitted} resets its bounds. */
  streamRecovery(hostId: string): CliHostTokenSessionRevalidator;
  /**
   * `instance` admitted an open: a second refusal is final only between two
   * of its admissions, and a `not-admitted` ends nothing while that
   * connection is admitted, nor when its mint began before now. Another
   * process's bounds and counts are its own. Call the release when the
   * admitted connection leaves.
   */
  admitted(instance: HostInstance): DoorAdmissionRelease;
  /**
   * A local stream's credential for `hostId`. A held token past its end is
   * admitted by a host that cannot reach authn and refused `token_expired` by
   * one that can, so its bearer is never handed out without the recovery of
   * that refusal: only `runLocalStream` (local-stream.ts) reads it, and a
   * source scan holds every other caller off.
   */
  localStreamCredential(hostId: string): LocalStreamCredential;
  /**
   * For a stream that recovers a refused token itself (credential
   * provisioning; a source scan keeps it to that one): a usable
   * token the host has not refused, or a held one of any age while authn has
   * not answered and the host has not refused it; else `null`, and the
   * transport probes. Every other ask starts a mint in the background.
   */
  streamBearerForOwnRecovery(hostId: string): BearerSourceProvider;
  /**
   * Tells `listener` the evidence of every mint refusal this handle's asks
   * met that may end the command, until the returned stop is called. It is
   * evidence, never a verdict: the command acts only on
   * {@link refusalEndingCommandNow}'s judgement. One rule for every command:
   * `not-a-member`, `sandbox-frozen`, a `sign-in-rejected` its refresh could
   * not answer, and `no-sign-in` are told at once. `not-admitted` (authn has
   * no row) is told only when no sign-in can follow: the host named a reason
   * in this process and no sign-in it invited is on the wire unanswered, or
   * it declined this person's probe. It is told nothing while an open of that
   * host is admitted, or once one was admitted after that mint started, and
   * otherwise waits in {@link deferredNotAdmitted}; the next mint is judged
   * again.
   */
  onRefusalEndingCommand(listener: CliMintRefusalListener): () => void;
  /**
   * The ending a command makes now for `hostId`, or `null` when nothing ends
   * it: judged after its adopting read of the credentials file, so the
   * caller makes its effect in the same synchronous turn as the resolution,
   * with no await between.
   */
  refusalEndingCommandNow(hostId: string): Promise<CliRefusalEnding | null>;
  /** The `not-admitted` the command went on past, while no open was admitted after its mint started. */
  deferredNotAdmitted(hostId: string): CliHostRefusal | null;
  /**
   * The stored sign-in (the credentials file is read first) judged rejected
   * now: its refresh was refused, or a mint refused it after this process's
   * own refresh installed it with nothing bought on it since. With a
   * refusal, only while the refused sign-in is the stored one. The hostless
   * gate, for an effect with no host-token refusal behind it; the same rule:
   * the effect in the same synchronous turn.
   */
  signInRejectionNow(
    refusal: SignInRefusal | null,
  ): Promise<SignInRejection | null>;
  /**
   * The one sign-in recovery for every refusal these tokens recover: the
   * host-only token's, and a released host's refusal of the sign-in.
   */
  readonly signInRecovery: JudgedSignInRecovery;
  /**
   * The stored sign-in's refresh, judged as above: "adopted" when it took a
   * sibling's rotation from the store, which authn did not answer for this
   * caller, so it spends none of any budget.
   */
  refreshSignIn(): Promise<SignInRotation>;
  /** Adopts into the lease the sign-in the credentials file holds now, when it is newer. */
  adoptStoredSignIn(): Promise<void>;
  /** `true` when one was minted; its refusal is judged like any other mint's. */
  renewAfterSignInRefresh(hostId: string): Promise<boolean>;
  /** See `hostTokenUnobtainable`. */
  hostTokenUnobtainable(hostId: string): boolean;
  /** See `ownerSignInEligible`. */
  ownerSignInEligible(hostId: string): boolean;
  /** See `ReleasedSignOn.heldTokenRefused`. */
  heldTokenRefused(instance: HostInstance, presented: string): boolean;
  /** See `ReleasedSignOn.forgetHeldRefusal`. */
  forgetHeldRefusal(hostId: string): void;
}

const hostTokenFile = (
  beforeChange: (() => Promise<void>) | undefined,
  lockWaitMs: number,
): HostTokenPersistence =>
  createHostTokenFilePersistence({
    environment: config.environment,
    lockWaitMs,
    lockPollIntervalMs: LOCK_POLL_INTERVAL_MS,
    beforeChange,
  });

// An identified mint's answer, as the tracker reads it.
type Answered = Pick<
  IdentifiedMintOutcome,
  "outcome" | "signIn" | "order" | "purchase"
>;
type SignInRefused = Extract<
  HostTokenMintOutcome,
  { readonly kind: "sign-in-rejected" }
>;
// The tracker's answer to an ask: the owner it was recorded on (the process
// observed after a replacement), when the ask started among this person's
// events, and the request order it is judged by. A refusal leaves only when
// it counted, with its sign-in key and request order.
interface AskedAt {
  readonly owner: HostInstance;
  readonly startedAt: number;
  /** The order of the request behind the answer; `null` when none was sent. */
  readonly order: number | null;
}
type Asked = AskedAt &
  (
    | { readonly refusal: null; readonly outcome: HostTokenMintOutcome }
    | { readonly refusal: SignInRefusal; readonly outcome: SignInRefused }
  );
type RefusedAsk = Extract<Asked, { readonly refusal: SignInRefusal }>;

// What one caller holds of the person's instance: when its asks stop (its
// own signal, or its dispose), where the evidence its asks meet is told, and
// the revalidator its refreshes run on (built with its own signal, so its
// abort cancels its own refresh's lock wait and fetch).
interface TokensHandle {
  /** Its caller's signal (`null`: as long as the command), or its dispose. */
  readonly stop: AbortSignal;
  /** Its caller's own signal; `null` lives as long as the command. */
  readonly signal: AbortSignal | null;
  /** Its dispose. */
  readonly ended: AbortSignal;
  readonly listeners: Set<CliMintRefusalListener>;
  readonly revalidator: SignInRevalidator;
}

// The person's one source, tracker and event order in this process.
interface PersonTokens {
  whenLoaded(): Promise<void>;
  /** The instance as `handle` reaches it. */
  handle(handle: TokensHandle): CliHostTokens;
  /** `handle` has ended: the person's file reads no longer go through it. */
  release(handle: TokensHandle): void;
  /** Hides every token of the person at once, in every handle, and removes them from the file. */
  forgetUser(): Promise<void>;
}

// An ask's exit, the signal it leaves a shared request on: its own signal,
// else its handle's caller's, else its handle's dispose. A dispose pulls off a
// request only the asks with no signal of their own, and stops a disposed
// handle starting a new one (`startGates`). Each exit is the ask's own object.
const askSignal = (
  handle: TokensHandle,
  signal: AbortSignal | null,
): AbortSignal => {
  const exit = AbortSignal.any([signal ?? handle.signal ?? handle.ended]);
  startGates.set(exit, handle.stop);
  return exit;
};

function createPersonTokens(
  lease: MutableBearerLease,
  store: CredentialsMutationStore,
): PersonTokens {
  const userId = lease.identity.userId;
  const hosts = processReleasedHosts;
  const facts = processSignInFacts(userId);
  // Every handle's revalidator reads the file into this one lease, so any
  // live one reads it for the person.
  const live = new Set<TokensHandle>();
  const renewalCopies = new WeakSet<TokensHandle>();
  const adoptStored = async (): Promise<void> => {
    const reader = live.values().next();
    if (reader.done !== true)
      await reader.value.revalidator.adoptStoredSignIn();
  };
  // When each host process last admitted an open, how many of its admitted
  // connections have not left, and the `not-admitted` the command went on past
  // with when its mint started. "When" is this person's order of admissions
  // and mint starts in this process, not the clock: two in one millisecond
  // must still be ordered. Kept on the host process, so a replacement starts
  // with none.
  let events = 0;
  const nextEvent = (): number => ++events;
  const admittedAt = new WeakMap<HostInstance, number>();
  const admittedOpen = new WeakMap<HostInstance, number>();
  const deferred = new WeakMap<
    HostInstance,
    {
      readonly failure: CliHostRefusal;
      readonly startedAt: number;
      readonly order: number | null;
    }
  >();
  const admittedSince = (owner: HostInstance, startedAt: number): boolean =>
    (admittedOpen.get(owner) ?? 0) > 0 ||
    (admittedAt.get(owner) ?? 0) > startedAt;
  // Each host process's latest counting refusal, by sign-in key and request
  // order: what its door's revocation, with no refusal in hand, recovers.
  const held = new WeakMap<HostInstance, SignInRefusal>();
  // Each host process's latest failure told as ending a command, other than a
  // sign-in verdict: what `refusalEndingCommandNow` judges again.
  const ending = new WeakMap<
    HostInstance,
    {
      readonly failure: CliHostRefusal;
      readonly startedAt: number;
      readonly order: number | null;
    }
  >();
  // The one judgement of whether a mint's failure ends a command, made as it
  // is told and again at the gate. A refusal concerns the host process it
  // started for: once another is observed, or a purchase for it on a later
  // request, it ends nothing and waits for nothing (an answer with no request
  // behind it has no order to be outlived). `not-admitted` ends nothing once an
  // open of that process was admitted after its mint started. A registering
  // probe defers the 404 until enrollment settles, then only a fresh 404 can
  // end. Without either intervening answer, the 404 ends only
  // when no sign-in can follow (the host named a reason and no sign-in it
  // invited is on the wire unanswered, or it declined this person's probe),
  // and otherwise waits for the next mint. Every other failure ends.
  const endingNow = (
    owner: HostInstance,
    failure: CliHostTokenFailure,
    startedAt: number,
    order: number | null,
  ): "ends" | "waits" | "none" => {
    if (!hosts.isCurrent(owner) || (order !== null && outlived(owner, order)))
      return "none";
    if (failure.kind !== "not-admitted") return "ends";
    if (admittedSince(owner, startedAt)) return "none";
    const registration = owner.registrationFor?.(userId) ?? null;
    if (registration?.pending === true) return "waits";
    if (registration !== null && order !== null && order < registration.order)
      return "none";
    return (hosts.namedReason(owner.hostId) &&
      !hosts.invitedSignInPending(owner.hostId)) ||
      hosts.probeDeclined(userId, owner.hostId)
      ? "ends"
      : "waits";
  };
  // The evidence goes to the handle whose ask met it.
  const report = (
    handle: TokensHandle | null,
    owner: HostInstance,
    failure: CliHostTokenFailure,
    startedAt: number,
    order: number | null,
    signIn: string | null,
  ): void => {
    const judged = endingNow(owner, failure, startedAt, order);
    if (judged === "waits" && failure.kind === "not-admitted")
      deferred.set(owner, { failure, startedAt, order });
    if (judged !== "ends") return;
    if (failure.kind !== "sign-in-rejected")
      ending.set(owner, { failure, startedAt, order });
    if (handle === null) return;
    const evidence: CliRefusalEvidence = {
      hostId: owner.hostId,
      owner,
      signIn,
      order,
      failure,
    };
    for (const listener of Array.from(handle.listeners)) listener(evidence);
  };
  // Stored only for the person (by id) the locked credentials file holds now.
  let fileHolds:
    | { readonly kind: "read"; readonly userId: string | null }
    | { readonly kind: "unreadable"; readonly cause: unknown } = {
    kind: "read",
    userId: null,
  };
  const stored = createHostTokenSource({
    persistence: hostTokenFile(async () => {
      const path = cliCredentialsPath(config.environment);
      try {
        const held = await readCredentialsFile(path);
        fileHolds = { kind: "read", userId: held?.user.id ?? null };
      } catch (cause) {
        fileHolds = { kind: "unreadable", cause };
      }
    }, CREDENTIALS_LOCK_WAIT_MS),
    mint: (hostId, signInToken, signal) =>
      sharedMint(userId, hostId, signInToken, signal),
    signIn: (id) =>
      id === userId && !leftTheFile.has(id) ? readLeaseBearer(lease) : null,
    now: Date.now,
    // Thrown at the write, not the read: a forget reads the file too, and
    // must still go through.
    mayStore: (id) => {
      if (fileHolds.kind === "unreadable") throw fileHolds.cause;
      if (id !== fileHolds.userId) leftTheFile.add(id);
      return !leftTheFile.has(id);
    },
  });
  // The source syncs with the credentials file before it compares and records
  // a refused mint, so a refusal of a sign-in replaced on disk is dropped
  // there and never recorded against the stored one.
  stored.bindSignInSync(adoptStored);
  // The key of the sign-in stored now: the lease's, which follows the file.
  const storedKey = (): string | null => hostSignInKey(readLeaseBearer(lease));
  // The host process an ask observes now. An ask whose exit has ended (the
  // one it leaves its count on, see `waitForMint`) observes none, so the
  // source's own check declines its write and its purchase. An ask whose
  // process is not yet observed has no such check: it writes.
  const observedFor =
    (hostId: string, exit: AbortSignal | null) => (): string | null =>
      exit?.aborted === true ? null : hosts.currentInstance(hostId).observed;
  // The source kept this ask's own write of the token its request bought:
  // that token is stored, so the purchase outlives every earlier request for
  // the asker's process while it is current, whether or not the ask is still
  // live (an abandoned one, a disposed handle's).
  const markPurchase = (
    asker: HostInstance,
    purchase: MintPurchase | null,
  ): void => {
    if (
      purchase === null ||
      purchase.owner !== asker ||
      !hosts.isCurrent(asker)
    )
      return;
    if ((purchaseOrderByProcess.get(asker) ?? 0) < purchase.order)
      purchaseOrderByProcess.set(asker, purchase.order);
  };
  // The exit that ended an ask, or its handle's stop: an ask whose handle has
  // ended is answered as abandoned, though its request runs on for others.
  const endedExit = (
    handle: TokensHandle | null,
    signal: AbortSignal | null,
  ): AbortSignal | null =>
    signal?.aborted === true
      ? signal
      : handle?.stop.aborted === true
        ? handle.stop
        : null;
  // One refresh of the stored sign-in at a time for the person: a caller
  // while one runs for the same stored sign-in joins it, and every caller is
  // answered with its one result. The refresh runs on its own controller,
  // aborted only once every caller has left (as a mint request is):
  // no caller's stop cancels another's refresh, and a lone caller's stop
  // still cancels its lock wait and fetch at once. A caller whose stop ends
  // leaves as a refresh that never started answers, "network-error"; its
  // dispose does not pull it off, as a caller's dispose never cancelled its
  // refresh. No refresh starts for a handle that has stopped.
  interface RefreshFlight {
    readonly signIn: string | null;
    readonly outcome: Promise<SignInRotation>;
    readonly controller: AbortController;
    callers: number;
  }
  let refreshing: RefreshFlight | null = null;
  const refreshSignIn = (handle: TokensHandle): Promise<SignInRotation> => {
    if (handle.stop.aborted) return Promise.resolve("network-error");
    const signIn = storedKey();
    let flight = refreshing;
    if (flight === null || flight.signIn !== signIn) {
      const controller = new AbortController();
      const revalidator: SignInRevalidator = createStoreBackedRevalidator({
        store,
        lease,
        signal: controller.signal,
      });
      const started: RefreshFlight = {
        signIn,
        controller,
        callers: 0,
        outcome: revalidator
          .rotateSignIn()
          .then((rotation) => {
            // What authn answered this process's own refresh, whatever its
            // save and its retries then reported: the sign-in it issued, or
            // the one it refused. A sibling's rotation only adopted is
            // neither.
            if (rotation.accepted !== null)
              noteSignIn(facts.rotatedIn, rotation.accepted);
            if (rotation.outcome === "rejected")
              noteSignIn(facts.refreshRefused, rotation.refused);
            return rotation.outcome;
          })
          .finally(() => {
            if (refreshing === started) refreshing = null;
          }),
      };
      refreshing = started;
      flight = started;
    }
    const running = flight;
    running.callers += 1;
    const exit = handle.signal;
    return new Promise<SignInRotation>((resolve) => {
      const leave = (): void => {
        running.callers -= 1;
        if (running.callers === 0) {
          if (refreshing === running) refreshing = null;
          running.controller.abort(exit?.reason);
        }
        resolve("network-error");
      };
      exit?.addEventListener("abort", leave, { once: true });
      void running.outcome.then((outcome) => {
        exit?.removeEventListener("abort", leave);
        resolve(outcome);
      });
    });
  };

  // What may have moved while a refusal was out: another pass of an ask needs
  // one of them advanced, so no loop repeats a request nothing changed.
  interface Progress {
    readonly signIn: string | null;
    readonly process: HostInstance;
    readonly bearer: string | null;
    readonly minted: number;
  }
  const progressOf = (owner: HostInstance, hostId: string): Progress => ({
    signIn: storedKey(),
    process: hosts.currentInstance(hostId),
    bearer: stored.current(userId, hostId)?.token ?? null,
    minted: purchaseOrderByProcess.get(owner) ?? 0,
  });
  const advanced = (before: Progress, after: Progress): boolean =>
    before.signIn !== after.signIn ||
    before.process !== after.process ||
    before.bearer !== after.bearer ||
    before.minted !== after.minted;
  // Nothing moved since a refusal that counts for nobody: the current
  // process's usable held token is the answer, else a transient one.
  const unmoved = (hostId: string): HostTokenMintOutcome => {
    const token = stored.current(userId, hostId);
    const refused = processHeldRefusals(hosts.currentInstance(hostId)).get(
      userId,
    );
    return token !== null &&
      token.token !== refused &&
      isUsableHostToken(token, Date.now())
      ? { kind: "ok", token }
      : {
          kind: "unavailable",
          detail: "the sign-in was refused and nothing has changed since",
        };
  };

  // Every mint passes here, so a refusal for good is reported wherever asked.
  // A token that could not be saved is transient like an unreachable authn,
  // never a rejected sign-in. A mint belongs to the host process its asker
  // named, or to the one current when it started, and is carried to the
  // process observed after a replacement. A refusal leaves only when it
  // counts (see below), carrying its sign-in and request order; any other
  // outcome leaves with no refusal. `signal` already carries the handle's stop.
  const answerAsked = async (
    handle: TokensHandle | null,
    id: string,
    hostId: string,
    fresh: boolean,
    signal: AbortSignal | null,
    askedOwner: HostInstance | null,
  ): Promise<Asked> => {
    let owner = askedOwner ?? hosts.currentInstance(hostId);
    // Counted from here, above the source's join, and left on its answer or
    // its own exit, whichever comes first: an ask whose exit ends is
    // answered as abandoned at once, whoever started the request it rides.
    const askFor = (
      asker: HostInstance,
      freshAsk: boolean,
    ): Promise<Answered> => {
      const leave = waitForMint(id, hostId);
      const answered = stored
        .obtainIdentified(id, hostId, freshAsk, {
          signal,
          owner: asker,
          observedNow: observedFor(hostId, signal),
        })
        .then(
          (result): Answered => {
            markPurchase(asker, result.purchase);
            return result;
          },
          (): Answered => ({
            outcome: {
              kind: "unavailable",
              detail: "host-only token not saved",
            },
            signIn: null,
            order: null,
            purchase: null,
          }),
        );
      if (signal === null) return answered.finally(() => leave(null));
      const exit = signal;
      return new Promise<Answered>((resolve) => {
        const ended = (): void => {
          leave(exit);
          resolve({
            outcome: abandonedMint(exit),
            signIn: null,
            order: null,
            purchase: null,
          });
        };
        if (exit.aborted) ended();
        else exit.addEventListener("abort", ended, { once: true });
        void answered.then((result) => {
          exit.removeEventListener("abort", ended);
          leave(null);
          resolve(result);
        });
      });
    };
    let freshAsk = fresh;
    let replaced = false;
    for (;;) {
      const before = progressOf(owner, hostId);
      const startedAt = nextEvent();
      const answered = await askFor(owner, freshAsk);
      const { outcome } = answered;
      const settled = (settledOutcome: HostTokenMintOutcome): Asked => ({
        outcome: settledOutcome,
        refusal: null,
        owner,
        startedAt,
        order: answered.order,
      });
      // A token for a process since retired is never progress, nor the
      // replacement's bearer: it answers as a replaced process does, and the
      // redial reads the process current now.
      if (outcome.kind === "ok" && !hosts.isCurrent(owner))
        return settled({ kind: "process-replaced" });
      // The process was replaced before the mint could start: once more, for
      // the process observed now.
      if (outcome.kind === "process-replaced") {
        const exit = endedExit(handle, signal);
        if (exit !== null) return settled(abandonedMint(exit));
        if (replaced)
          return settled({
            kind: "unavailable",
            detail: "the host process was replaced",
          });
        replaced = true;
        owner = hosts.currentInstance(hostId);
        continue;
      }
      if (outcome.kind === "ok") {
        // A usable answer, and the held refusal its purchase ends, are a live
        // asker's; the purchase mark moved as the answer arrived (`askFor`).
        const exit = endedExit(handle, signal);
        if (exit !== null) return settled(abandonedMint(exit));
        const { purchase } = answered;
        // The source kept this asker's own write of the token the request
        // bought, for this owner; the owner is current (checked above, with
        // no await since) and the asker live.
        if (
          purchase !== null &&
          purchase.owner === owner &&
          purchase.signIn === storedKey()
        )
          held.delete(owner);
        return settled(outcome);
      }
      if (outcome.kind !== "sign-in-rejected") {
        if (isHostRefusal(outcome))
          report(handle, owner, outcome, startedAt, answered.order, null);
        return settled(outcome);
      }
      // The stored sign-in is the credentials file's: read it first,
      // adopting one a sibling or the desktop saved.
      await adoptStored();
      const refused = answered.signIn;
      const order = answered.order;
      // A refusal counts only when, after the read, it was sent with the
      // stored sign-in, no purchase for this process on a later request has
      // outlived it, and its process is current. Liveness is last, with no
      // await between it and the write.
      const counts =
        refused !== null &&
        refused === storedKey() &&
        (order === null || !outlived(owner, order)) &&
        hosts.isCurrent(owner);
      const exit = endedExit(handle, signal);
      if (exit !== null) return settled(abandonedMint(exit));
      if (counts) {
        facts.refused.add(refused);
        const refusal: SignInRefusal = { signIn: refused, order };
        held.set(owner, refusal);
        return {
          outcome,
          refusal,
          owner,
          startedAt,
          order,
        };
      }
      // A refusal that does not count records, judges, refreshes and
      // reports nothing. The mint is asked again on the stored sign-in for
      // the process current now, only once something moved.
      if (!advanced(before, progressOf(owner, hostId)))
        return settled(unmoved(hostId));
      // Outlived, the token a later purchase bought answers: it is newer
      // than this ask, so a fresh ask is satisfied by it.
      if (order !== null && outlived(owner, order)) freshAsk = false;
      if (!hosts.isCurrent(owner)) owner = hosts.currentInstance(hostId);
    }
  };
  // An ask made through a handle goes through the tracker as every ask does,
  // and its own frame reads the tracker's full answer back, keyed by the ask
  // object it made, deleting it as it reads: nothing holds it past that call.
  // Every ask names the handle it came through, so its evidence and its stop
  // are that handle's.
  const ownAsks = new WeakSet<HostTokenAsk>();
  const askedBy = new WeakMap<HostTokenAsk, Asked>();
  const askHandles = new WeakMap<HostTokenAsk, TokensHandle>();
  const tracked = trackHostTokenMints(
    {
      current: (id, hostId) => stored.current(id, hostId),
      loaded: () => stored.loaded(),
      whenLoaded: () => stored.whenLoaded(),
      lastFailureOf: (id, owner) => stored.lastFailureOf(id, owner),
      obtain: async (id, hostId, fresh, ask) => {
        const handle = askHandles.get(ask) ?? null;
        const asked = await answerAsked(
          handle,
          id,
          hostId,
          fresh,
          handle === null || (ask.signal !== null && startGates.has(ask.signal))
            ? ask.signal
            : askSignal(handle, ask.signal),
          ask.owner,
        );
        if (ownAsks.has(ask)) askedBy.set(ask, asked);
        return asked.outcome;
      },
    },
    hosts,
  );
  const askTracked = async (
    handle: TokensHandle,
    id: string,
    hostId: string,
    fresh: boolean,
    signal: AbortSignal,
    owner: HostInstance | null,
  ): Promise<Asked> => {
    const ask: HostTokenAsk =
      owner === null
        ? { signal, owner: null }
        : {
            signal,
            owner,
            observedNow: observedFor(hostId, signal),
          };
    ownAsks.add(ask);
    askHandles.set(ask, handle);
    const outcome = await tracked.obtain(id, hostId, fresh, ask);
    const asked = askedBy.get(ask);
    askedBy.delete(ask);
    if (leftTheFile.has(userId))
      return {
        outcome: { kind: "no-sign-in" },
        refusal: null,
        owner: hosts.currentInstance(hostId),
        startedAt: nextEvent(),
        order: null,
      };
    // Answered short of the tracker: nothing counted, nothing carried.
    return (
      asked ?? {
        outcome,
        refusal: null,
        owner: owner ?? hosts.currentInstance(hostId),
        startedAt: nextEvent(),
        order: null,
      }
    );
  };
  // The one read of "is the sign-in rejected" for anything outside the judge:
  // the stored sign-in is the file's, so the file is read first. With a
  // refusal, only while its sign-in is the stored one.
  const signInRejectionNow = async (
    refusal: SignInRefusal | null,
  ): Promise<SignInRejection | null> => {
    await adoptStored();
    const current = storedKey();
    return current !== null &&
      (refusal === null || refusal.signIn === current) &&
      rejectedFor(facts, current)
      ? new SignInRejectionJudged(current)
      : null;
  };
  // The one gate for a terminal effect on a host: after its adopting read,
  // the current process's counting refusal of the stored sign-in, still
  // rejected and outlived by no later purchase, or the failure last told as
  // ending a command, judged again by `endingNow` as it was told. Nothing is
  // awaited after the read.
  const refusalEndingCommandNow = async (
    hostId: string,
  ): Promise<CliRefusalEnding | null> => {
    await adoptStored();
    const owner = hosts.currentInstance(hostId);
    const current = storedKey();
    const refusal = held.get(owner);
    if (
      refusal !== undefined &&
      current !== null &&
      refusal.signIn === current &&
      (refusal.order === null || !outlived(owner, refusal.order)) &&
      rejectedFor(facts, current)
    )
      return {
        kind: "sign-in-rejected",
        rejection: new SignInRejectionJudged(current),
      };
    const told = ending.get(owner);
    if (
      told === undefined ||
      endingNow(owner, told.failure, told.startedAt, told.order) !== "ends"
    )
      return null;
    return { kind: "host-refusal", failure: told.failure };
  };
  // A refused refresh is answered terminally only if, after an adopting
  // read, the sign-in it tried is still the stored one and still rejected:
  // then with authn's verdict on it. One a sibling replaced meanwhile is
  // answered "adopted", and asked again.
  const rotateStored = async (
    handle: TokensHandle,
  ): Promise<SignInRecoveryOutcome> => {
    const tried = storedKey();
    const outcome = await refreshSignIn(handle);
    if (outcome !== "rejected") return outcome;
    await adoptStored();
    return tried !== null && tried === storedKey() && rejectedFor(facts, tried)
      ? { kind: "sign-in-rejected", signIn: tried }
      : "adopted";
  };
  // The one sign-in recovery, for every refusal this process recovers. Its
  // owner and refusal are its caller's, never captured. What is stored, which
  // process is current, whether the owner still wants it and whether the
  // sign-in is final are all read after its last await, at the rotation. A
  // known refusal is the question asked: only the door's revocation, with
  // none in hand, reads the refusal this process holds for its owner. A
  // refusal of a host's open carries no request order, so no purchase
  // outlives it. A replaced owner is the one reason it answers
  // "process-replaced": every other declined recovery is "network-error".
  const recoverSignIn = async (
    handle: TokensHandle,
    owner: HostInstance,
    refusal: SignInRefusal | null,
    stillWanted: () => boolean,
  ): Promise<SignInRecoveryOutcome> => {
    // None in hand and none held: the stored sign-in is rotated as it always
    // was, and the store's locked rotate adopts a newer file without
    // spending. Nothing is awaited before the action.
    if (refusal === null && !held.has(owner)) {
      if (!hosts.isCurrent(owner)) return "process-replaced";
      if (!stillWanted() || handle.stop.aborted) return "network-error";
      return rotateStored(handle);
    }
    await adoptStored();
    const known = refusal ?? held.get(owner) ?? null;
    if (known !== null && known.signIn !== storedKey()) return "adopted";
    if (known !== null && known.order !== null && outlived(owner, known.order))
      return "network-error";
    if (!hosts.isCurrent(owner)) return "process-replaced";
    if (!stillWanted() || handle.stop.aborted) return "network-error";
    if (known !== null && finalFor(facts, known.signIn))
      return { kind: "sign-in-rejected", signIn: known.signIn };
    return rotateStored(handle);
  };

  return {
    whenLoaded: () => stored.whenLoaded(),
    release: (handle) => {
      live.delete(handle);
    },
    forgetUser: () => stored.forgetUser(userId),
    handle: function tokensFor(handle: TokensHandle): CliHostTokens {
      // A renewal's copy of a handle (see `renew`) reads no file for the person.
      if (!renewalCopies.has(handle)) live.add(handle);
      // The host's refusal of a held token is the process's (see
      // `processHeldRefusals`), and is kept on the host process that
      // refused; a read asks the one observed now. A refusal reaches the
      // lease with the sign-in and order it counted for and the owner it was
      // recorded on; one that counted for nobody never reaches it. Every ask
      // the lease makes through it is this handle's.
      const source: TrackedHostTokens = {
        ...tracked,
        obtain: (id, hostId, fresh, ask) => {
          askHandles.set(ask, handle);
          return tracked.obtain(id, hostId, fresh, ask);
        },
        obtainIdentified: async (id, hostId, fresh, { signal, owner }) => {
          const asked = await askTracked(
            handle,
            id,
            hostId,
            fresh,
            askSignal(handle, signal),
            owner,
          );
          return {
            outcome: asked.outcome,
            signIn: asked.refusal?.signIn ?? null,
            order: asked.refusal?.order ?? null,
            owner: asked.owner,
          };
        },
        noteHeldRefused: (instance, id, presented) => {
          processHeldRefusals(instance).set(id, presented);
        },
        forgetHeldRefused: (id, hostId) => {
          processHeldRefusals(hosts.currentInstance(hostId)).delete(id);
        },
        heldRefused: (id, hostId) => {
          const refused = processHeldRefusals(
            hosts.currentInstance(hostId),
          ).get(id);
          return (
            refused !== undefined &&
            tracked.current(id, hostId)?.token === refused
          );
        },
      };
      const signInRecovery: JudgedSignInRecovery = {
        revalidateForReconnect: (owner, refusal, stillWanted) =>
          recoverSignIn(handle, owner, refusal, stillWanted),
        signInRejectedFor: async (refusal) =>
          (await signInRejectionNow(refusal)) !== null,
      };
      const bearerOf = (hostId: string): OpenFrameBearerSource => ({
        identity: { userId },
        getBearerToken: () => source.current(userId, hostId)?.token ?? "",
      });
      const presentsHeld = (hostId: string): boolean =>
        heldWhileAuthnUnreachable(source, userId, hostId) !== null;
      // A held token the host refused is no token held, however usable it reads.
      const presentsAsIs = (hostId: string): boolean =>
        !source.heldRefused(userId, hostId) &&
        isUsableHostToken(source.current(userId, hostId), Date.now());
      const answer = (
        hostId: string,
        outcome: HostTokenMintOutcome,
      ): CliHostBearer =>
        // The bearer carries no minted token: bearerOf reads the one held when it presents.
        outcome.kind === "ok"
          ? { kind: "ok", bearer: bearerOf(hostId) }
          : { kind: "failed", failure: outcome };
      // A command presents whatever this process may hold, and keeps no state
      // of the door's: it ends with the refusal it was given.
      const onState = (): void => undefined;
      // One per host process instance, for this handle: each keeps its
      // bounds, which make a second refusal final. A restarted host starts
      // with a recovery of its own, never one an earlier instance spent; the
      // process a recovery acts for is the owner it is handed.
      const recoveries = new WeakMap<
        HostInstance,
        CliHostTokenSessionRevalidator
      >();
      const recoveryOf = (
        instance: HostInstance,
      ): CliHostTokenSessionRevalidator => {
        let recovery = recoveries.get(instance);
        if (recovery === undefined) {
          recovery = hostTokenRevalidator({
            tokens: source,
            hosts,
            currentUserId: () => userId,
            hostId: instance.hostId,
            signInRecovery,
            signInKey: storedKey,
            onState,
            now: Date.now,
          });
          recoveries.set(instance, recovery);
        }
        return recovery;
      };
      const streamRecovery = (hostId: string): CliHostTokenSessionRevalidator =>
        recoveryOf(hosts.currentInstance(hostId));

      // One lease object per host, read afresh on every frame.
      const leases = new Map<string, OpenFrameBearerSource>();
      const leaseOf = (hostId: string): OpenFrameBearerSource => {
        let hostLease = leases.get(hostId);
        if (hostLease === undefined) {
          hostLease = bearerOf(hostId);
          leases.set(hostId, hostLease);
        }
        return hostLease;
      };
      const streamBearers = new Map<string, BearerSourceProvider>();

      // A counting refusal is told as evidence, and handed to its caller,
      // only if it still is after the verdict read: its sign-in still the
      // stored one and rejected, its process current, no later purchase for
      // that process outliving it, and its asker live. Otherwise there is no
      // terminal effect at all: an outlived refusal is answered by the later
      // purchase's held token, and any other is asked again on the stored
      // sign-in for the current process.
      const reportRejected = async (
        refused: RefusedAsk,
        signal: AbortSignal,
      ): Promise<CliHostBearer> => {
        const { owner, refusal, outcome } = refused;
        const rejectedNow = (await signInRejectionNow(refusal)) !== null;
        const exit = endedExit(handle, signal);
        if (exit !== null) return answer(owner.hostId, abandonedMint(exit));
        const current = hosts.isCurrent(owner);
        const overtaken =
          refusal.order !== null && outlived(owner, refusal.order);
        if (rejectedNow && current && !overtaken) {
          report(
            handle,
            owner,
            outcome,
            refused.startedAt,
            refused.order,
            refusal.signIn,
          );
          return answer(owner.hostId, outcome);
        }
        return current && overtaken
          ? obtain(owner, false, signal)
          : obtain(hosts.currentInstance(owner.hostId), true, signal);
      };

      // One recovery, then one more ask. A counting refusal of a final
      // sign-in, judged at the rotation, rotates nothing and is told; any
      // other earns one recovery. The retry's own counting refusal earns
      // another only when the stored sign-in moved past the one refused. The
      // recovery is its asker's: once that call or its handle has ended, it
      // starts no rotation.
      const recoverRefusedSignIn = async (
        refused: RefusedAsk,
        signal: AbortSignal,
      ): Promise<CliHostBearer> => {
        const { owner, refusal } = refused;
        const hostId = owner.hostId;
        if (signal.aborted || handle.stop.aborted)
          return answer(hostId, {
            kind: "unavailable",
            detail: "sign-in refresh not started: its caller ended",
          });
        const recovered = await recoverSignIn(
          handle,
          owner,
          refusal,
          () => !signal.aborted,
        );
        // Declined because a later purchase for this process outlived the
        // refusal: that purchase's held token answers.
        if (
          recovered === "network-error" &&
          refusal.order !== null &&
          outlived(owner, refusal.order) &&
          hosts.isCurrent(owner)
        )
          return obtain(owner, false, signal);
        // Its one mapping: a recovery its owner's replacement declined is as
        // transient here as an unreachable refresh.
        if (recovered === "network-error" || recovered === "process-replaced")
          return answer(hostId, {
            kind: "unavailable",
            detail: "sign-in refresh unavailable",
          });
        if (typeof recovered === "object" || recovered === "rejected")
          return reportRejected(refused, signal);
        // "rotated" or "adopted": the retry is sent only once the stored
        // sign-in is shown to have moved past the refused one. Unmoved after
        // one more read, nothing is sent and the held token or a transient
        // answers.
        if (storedKey() === refusal.signIn) {
          await adoptStored();
          if (storedKey() === refusal.signIn)
            return answer(hostId, unmoved(hostId));
        }
        const retried = await askTracked(
          handle,
          userId,
          hostId,
          true,
          signal,
          owner,
        );
        if (retried.refusal === null) {
          if (retried.outcome.kind === "no-sign-in")
            report(
              handle,
              retried.owner,
              retried.outcome,
              retried.startedAt,
              retried.order,
              null,
            );
          return answer(hostId, retried.outcome);
        }
        // The same sign-in refused again: final if it is final now (the
        // recovery's gate tells it); otherwise nothing moved, and no further
        // recovery starts.
        if (
          retried.refusal.signIn === refusal.signIn &&
          !finalFor(facts, refusal.signIn)
        )
          return answer(hostId, {
            kind: "unavailable",
            detail:
              "the sign-in was refused again and nothing has changed since",
          });
        return recoverRefusedSignIn(retried, signal);
      };

      // `signal` carries this handle's stop.
      const obtain = async (
        owner: HostInstance,
        fresh: boolean,
        signal: AbortSignal,
      ): Promise<CliHostBearer> => {
        const asked = await askTracked(
          handle,
          userId,
          owner.hostId,
          fresh,
          signal,
          owner,
        );
        if (asked.refusal !== null) return recoverRefusedSignIn(asked, signal);
        if (asked.outcome.kind === "no-sign-in")
          report(
            handle,
            asked.owner,
            asked.outcome,
            asked.startedAt,
            asked.order,
            null,
          );
        return answer(owner.hostId, asked.outcome);
      };

      // One mint per host process at a time for this handle, for the stream
      // and the unary asks alike; a replacement never joins its predecessor's.
      // Only a one-shot command's work (`mintBeforeWork`) and a host that named
      // its reason for the probe await it. Fresh while the host has refused
      // the held token: a mint that is not would hand that token back.
      const minting = new WeakMap<HostInstance, Promise<CliHostBearer>>();
      const mintInBackground = (hostId: string): Promise<CliHostBearer> => {
        const owner = hosts.currentInstance(hostId);
        const running = minting.get(owner);
        if (running !== undefined) return running;
        const started = obtain(
          owner,
          source.heldRefused(userId, hostId),
          askSignal(handle, null),
        )
          .catch((): CliHostBearer => ({
            kind: "failed",
            failure: {
              kind: "unavailable",
              detail: "host-only token mint failed",
            },
          }))
          .finally(() => minting.delete(owner));
        minting.set(owner, started);
        return started;
      };

      const heldTokenEnd = (hostId: string): number | null =>
        presentsAsIs(hostId)
          ? (source.current(userId, hostId)?.expiresAtMs ?? null)
          : null;
      const dueForRenewal = (hostId: string): boolean => {
        const end = heldTokenEnd(hostId);
        return end !== null && end - Date.now() < HOST_TOKEN_RENEWAL_LEAD_MS;
      };
      // A renewal asks through a copy of this handle with no listeners, so a
      // refusal it meets ends nothing this handle runs.
      let quiet: CliHostTokens | null = null;
      const quietly = (): CliHostTokens => {
        if (quiet === null) {
          const copy: TokensHandle = { ...handle, listeners: new Set() };
          renewalCopies.add(copy);
          quiet = tokensFor(copy);
        }
        return quiet;
      };
      const renewing = new WeakMap<HostInstance, Promise<number | null>>();
      const renew = (hostId: string): Promise<number | null> => {
        const owner = hosts.currentInstance(hostId);
        const running = renewing.get(owner);
        if (running !== undefined) return running;
        const renewal = async (): Promise<number | null> => {
          if (!dueForRenewal(hostId)) return heldTokenEnd(hostId);
          const renewer = quietly();
          // A mint with a sign-in that does not outlive the held token by the
          // lead buys one due at once: the sign-in is refreshed first, and the
          // host minted once, never with the sign-in being replaced. A
          // sign-in whose end is unknown is found out by the mint.
          const held = source.current(userId, hostId);
          const signInEnding =
            held !== null &&
            !signInOutlivesHostToken(
              stored.signInEndsAt(userId),
              held,
              HOST_TOKEN_RENEWAL_LEAD_MS,
            );
          const minted = signInEnding
            ? null
            : await renewer.mintFresh(hostId, null);
          if (
            minted === null ||
            (minted.kind === "ok" && dueForRenewal(hostId))
          ) {
            const rotation = await refreshSignIn(handle);
            if (rotation === "rotated" || rotation === "adopted")
              await renewer.mintFresh(hostId, null);
          }
          // A token that is still due was bought on a sign-in ending as soon:
          // no call waits on a renewal of it.
          const after = source.current(userId, hostId);
          if (after !== null && dueForRenewal(hostId))
            processRenewalWaits(owner).set(userId, after.token);
          return heldTokenEnd(hostId);
        };
        const started = renewal()
          .catch(() => heldTokenEnd(hostId))
          .finally(() => renewing.delete(owner));
        renewing.set(owner, started);
        return started;
      };

      const mintBeforeWork = (
        hostId: string,
      ): Promise<CliHostBearer | null> => {
        if (!presentsAsIs(hostId)) return mintInBackground(hostId);
        // One call waits on a renewal of the held token; every later call
        // goes at once on it, as with no renewal.
        const held = source.current(userId, hostId);
        const waits = processRenewalWaits(hosts.currentInstance(hostId));
        if (
          held === null ||
          !dueForRenewal(hostId) ||
          waits.get(userId) === held.token
        )
          return Promise.resolve(null);
        waits.set(userId, held.token);
        // Today's rule, on the token held once the renewal has answered.
        return renew(hostId).then((): Promise<CliHostBearer> | CliHostBearer =>
          presentsAsIs(hostId)
            ? { kind: "ok", bearer: bearerOf(hostId) }
            : mintInBackground(hostId),
        );
      };

      // The handle's own: a unary call's recovery starts no rotation once its
      // handle has ended.
      const sessionWanted = (): boolean => !handle.stop.aborted;

      return {
        remoteSource: { ...stored, obtain: source.obtain },
        whenLoaded: () => stored.whenLoaded(),
        lease: leaseOf,
        mintFresh: (hostId, signal) =>
          obtain(
            hosts.currentInstance(hostId),
            true,
            askSignal(handle, signal),
          ),
        mintBeforeWork,
        runningMint: (hostId) =>
          minting
            .get(hosts.currentInstance(hostId))
            ?.then((minted) =>
              minted.kind === "ok" ? leaseOf(hostId) : null,
            ) ?? null,
        heldTokenEnd,
        renew,
        hostBearerFor: async (hostId, waitForMint) => {
          if (presentsAsIs(hostId)) return leaseOf(hostId);
          if (!waitForMint)
            return presentsHeld(hostId) ? leaseOf(hostId) : null;
          return (await mintInBackground(hostId)).kind === "ok"
            ? leaseOf(hostId)
            : null;
        },
        unaryRecovery: (hostId) => {
          const recovery = streamRecovery(hostId);
          return {
            // The messenger asks this only when no refusal reached it: a token
            // already known to have run out.
            revalidateExpectedBearer: async (expected) =>
              expected.identity.userId === userId
                ? replacedAsNetworkError(
                    await recovery.revalidateForReconnect(sessionWanted),
                  )
                : "superseded",
            revalidateRefusedBearer: async (expected, _hostId, refusal) => {
              if (expected.identity.userId !== userId) return "superseded";
              // A refusal of this one call rather than at the door recovers
              // nothing: the call carried a token checked unexpired just before.
              if (refusal === null) return "rejected";
              return replacedAsNetworkError(
                await recovery.revalidateRefused(refusal, sessionWanted),
              );
            },
          };
        },
        streamRecovery,
        // The process the door heard admit; its release leaves that process's
        // count alone.
        admitted: (owner) => {
          admittedAt.set(owner, nextEvent());
          admittedOpen.set(owner, (admittedOpen.get(owner) ?? 0) + 1);
          recoveryOf(owner).admitted();
          let left = false;
          return () => {
            if (left) return;
            left = true;
            admittedOpen.set(owner, (admittedOpen.get(owner) ?? 1) - 1);
          };
        },
        localStreamCredential: (hostId) => {
          const hostLease = leaseOf(hostId);
          return {
            prepare: () => mintBeforeWork(hostId),
            bearer: () =>
              presentsAsIs(hostId) || presentsHeld(hostId) ? hostLease : null,
            redialBearer: () => (presentsAsIs(hostId) ? hostLease : null),
          };
        },
        streamBearerForOwnRecovery: (hostId) => {
          let provider = streamBearers.get(hostId);
          if (provider === undefined) {
            const hostLease = leaseOf(hostId);
            provider = () => {
              if (presentsAsIs(hostId)) return hostLease;
              void mintInBackground(hostId);
              return presentsHeld(hostId) ? hostLease : null;
            };
            streamBearers.set(hostId, provider);
          }
          return provider;
        },
        signInRejectionNow,
        refusalEndingCommandNow,
        signInRecovery,
        refreshSignIn: () => refreshSignIn(handle),
        adoptStoredSignIn: () => handle.revalidator.adoptStoredSignIn(),
        hostTokenUnobtainable: (hostId) =>
          !leftTheFile.has(userId) &&
          hostTokenUnobtainable(source, userId, hostId),
        ownerSignInEligible: (hostId) =>
          !leftTheFile.has(userId) &&
          ownerSignInEligible(source, userId, hostId),
        heldTokenRefused: (instance, presented) =>
          heldTokenRefused(source, userId, instance, presented),
        forgetHeldRefusal: (hostId) => source.forgetHeldRefused(userId, hostId),
        onRefusalEndingCommand: (listener) => {
          handle.listeners.add(listener);
          return () => {
            handle.listeners.delete(listener);
          };
        },
        deferredNotAdmitted: (hostId) => {
          const owner = hosts.currentInstance(hostId);
          const waiting = deferred.get(owner);
          return waiting === undefined ||
            endingNow(
              owner,
              waiting.failure,
              waiting.startedAt,
              waiting.order,
            ) === "none"
            ? null
            : waiting.failure;
        },
        // Once per refresh. A counting refusal of the sign-in this process's
        // own refresh installed, with nothing bought on it, is final at the
        // recovery's gate; any other recovers as any refusal does.
        renewAfterSignInRefresh: async (hostId) => {
          const owner = hosts.currentInstance(hostId);
          const exit = askSignal(handle, null);
          const renewed = await askTracked(
            handle,
            userId,
            hostId,
            true,
            exit,
            owner,
          );
          if (renewed.refusal === null) {
            if (renewed.outcome.kind === "no-sign-in")
              report(
                handle,
                renewed.owner,
                renewed.outcome,
                renewed.startedAt,
                renewed.order,
                null,
              );
            return renewed.outcome.kind === "ok";
          }
          return (await recoverRefusedSignIn(renewed, exit)).kind === "ok";
        },
      };
    },
  };
}

/**
 * This process's one sign-in and one token instance for a person, through a
 * handle of its own. Refcounted by handle: the last `dispose()` drops the
 * person's entry and disposes its store.
 */
export interface CliSignInHandle {
  /** The person's one in-memory sign-in in this process: every handle reads the same lease. */
  readonly lease: BearerLease;
  /** The one token instance, through this handle: its listeners and asks are this handle's. */
  readonly tokens: CliHostTokens;
  /**
   * This handle's revalidator over the person's one lease and one credentials
   * store, built with this handle's `signal`: its abort cancels this
   * handle's refresh's lock wait and fetch, as the caller's own did.
   */
  readonly revalidator: SignInRevalidator;
  /** Ends only this handle's asks and removes only its listeners; the last handle drops the entry. */
  dispose(): void;
}

interface PersonEntry {
  readonly lease: MutableBearerLease;
  readonly store: CredentialsMutationStore;
  readonly tokens: PersonTokens;
  handles: number;
}
// One entry per person signed in through this process, while any handle on
// it is live. Two callers in this process never hold two sign-ins, two token
// tables or two event orders for one person. Two holders of a sign-in are
// kept apart on purpose: `cli-environment-cloud`'s own lease and store, whose
// contract is to stop on any rotation it did not make (a shared lease would
// hide an in-process one from that check), and which holds no host-token
// state; and `runWithCliStore`'s one-shot store (login, whoami, logout),
// which writes the credentials file and holds no in-memory sign-in, so the
// next acquire reads what it wrote.
const persons = new Map<string, PersonEntry>();

/**
 * Takes (or joins) the person's entry. `signal` is this handle's stop (`null`
 * lives as long as the command): it and the handle's dispose end only this
 * handle's asks; a request another live handle still waits on is not cut
 * short. `auth.token` is adopted only when the credentials file holds it as
 * newer. Settles once the tokens on disk are read.
 */
export async function acquireCliSignIn(
  auth: HostAuth,
  signal: AbortSignal | null,
): Promise<CliSignInHandle> {
  let entry = persons.get(auth.userId);
  if (entry === undefined) {
    const lease = new MutableBearerLease(auth.token, auth.userId);
    const store = createCliCredentialsStore();
    entry = {
      lease,
      store,
      tokens: createPersonTokens(lease, store),
      handles: 0,
    };
    persons.set(auth.userId, entry);
  }
  const person = entry;
  person.handles += 1;
  // Typed to its own refresh: the shared `AuthRevalidator` it also satisfies
  // declares the same method as `Promise<unknown>`.
  const revalidator: SignInRevalidator = createStoreBackedRevalidator({
    store: person.store,
    lease: person.lease,
    signal,
  });
  const ended = new AbortController();
  const handle: TokensHandle = {
    stop:
      signal === null ? ended.signal : AbortSignal.any([signal, ended.signal]),
    signal,
    ended: ended.signal,
    listeners: new Set(),
    revalidator,
  };
  const tokens = person.tokens.handle(handle);
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    ended.abort();
    person.tokens.release(handle);
    person.handles -= 1;
    if (person.handles > 0) return;
    if (persons.get(auth.userId) === person) persons.delete(auth.userId);
    person.store.dispose();
  };
  try {
    if (readLeaseBearer(person.lease) !== auth.token)
      await revalidator.adoptStoredSignIn();
    await tokens.whenLoaded();
  } catch (cause) {
    dispose();
    throw cause;
  }
  return { lease: person.lease, tokens, revalidator, dispose };
}

export interface CliHostSession {
  /** `tokens.lease` of this session's host. */
  readonly bearer: OpenFrameBearerSource;
  /**
   * The stored sign-in, for authn, and for a released host on this person's own
   * personal computer through {@link releasedSignOn}.
   */
  readonly signInLease: BearerLease;
  readonly tokens: CliHostTokens;
  /** This session's host's answer to a released host's refusal of the host-only token. */
  readonly releasedSignOn: ReleasedSignOn;
  dispose(): void;
}

/**
 * The stored sign-in, refreshed under the credentials lock, for this machine's
 * host. The CLI holds no row, and none is read: the sign-in goes only to a host
 * whose refusal in the same dial sequence showed the released level. Each
 * question is asked about the host the transport's socket was selected for.
 */
export function cliReleasedSignOn(
  lease: BearerLease,
  tokens: Pick<
    CliHostTokens,
    | "signInRecovery"
    | "hostTokenUnobtainable"
    | "ownerSignInEligible"
    | "heldTokenRefused"
    | "forgetHeldRefusal"
  >,
): ReleasedSignOn {
  return {
    signIn: () =>
      leftTheFile.has(lease.identity.userId) || readLeaseBearer(lease) === null
        ? null
        : lease,
    // No row is held, so none refuses it, as `opensReleasedWayOnThisMachine`
    // reads a missing row.
    mayPresentSignIn: () => !leftTheFile.has(lease.identity.userId),
    // The tokens' one recovery: a refusal of a sign-in the person no longer
    // holds refreshes nothing ("adopted"), and the redial presents the
    // stored one.
    recovery: tokens.signInRecovery,
    hostTokenUnobtainable: (hostId) => tokens.hostTokenUnobtainable(hostId),
    ownerSignInEligible: (hostId) => tokens.ownerSignInEligible(hostId),
    heldTokenRefused: (instance, presented) =>
      tokens.heldTokenRefused(instance, presented),
    forgetHeldRefusal: (hostId) => tokens.forgetHeldRefusal(hostId),
    hosts: processReleasedHosts,
  };
}

/** A host's process as its pid.json names it: a restart writes another. */
export interface HostProcess {
  readonly hostId: string;
  readonly pid: number;
  readonly startedAt: string;
}

/**
 * For a command that re-reads pid.json while it runs. A host whose process
 * changed may be another release, so what its earlier process named no longer
 * says what it will answer: the memory starts a new instance, and every
 * attempt carrying the old one marks and plans nothing. A refusal never
 * starts one, or a team's computer could then be handed the sign-in.
 *
 * Observed before the endpoint it came with is published, so a dial that
 * reads the new endpoint carries the new instance.
 */
export function observeHostInstance(hostProcess: HostProcess): void {
  processReleasedHosts.observeInstance(
    hostProcess.hostId,
    `${hostProcess.pid}\u0000${hostProcess.startedAt}`,
  );
}

export type CliHostSessionResult =
  | { readonly kind: "ok"; readonly session: CliHostSession }
  | { readonly kind: "failed"; readonly failure: CliHostTokenFailure };

/**
 * Disposed when its command ends, so a refresh's timer never outlives it. `signal`
 * ends every mint and the refresh's lock wait and request; an aborted refresh writes
 * nothing, and the armed marker settles a refresh token it may have spent.
 *
 * Opened once the tokens on disk are read, and nothing is minted first: its
 * dials present the held token at once, or probe with none, while the mint
 * runs in the background. A refusal that ends the command reaches
 * `tokens.onRefusalEndingCommand`, which every caller watches.
 */
export async function requireCliHostSession(
  auth: HostAuth,
  hostId: string,
  signal: AbortSignal | null,
): Promise<CliHostSession> {
  const handle = await acquireCliSignIn(auth, signal);
  const { tokens } = handle;
  return {
    bearer: tokens.lease(hostId),
    signInLease: handle.lease,
    tokens,
    releasedSignOn: cliReleasedSignOn(handle.lease, tokens),
    dispose: handle.dispose,
  };
}

/**
 * Like {@link requireCliHostSession}; `fresh` (`traycer login`'s) also awaits a
 * fresh token, and fails with its refusal.
 */
export async function openCliHostSession(
  auth: HostAuth,
  hostId: string,
  fresh: boolean,
  signal: AbortSignal | null,
): Promise<CliHostSessionResult> {
  const session = await requireCliHostSession(auth, hostId, signal);
  if (!fresh) return { kind: "ok", session };
  const minted = await session.tokens
    .mintFresh(hostId, signal)
    .catch((error: unknown) => {
      session.dispose();
      throw error;
    });
  if (minted.kind === "ok") return { kind: "ok", session };
  session.dispose();
  return { kind: "failed", failure: minted.failure };
}

export async function forgetCliHostTokens(userId: string): Promise<void> {
  // A live entry hides the person's tokens in every handle at once. With none,
  // nothing in this process holds them: the file's go through a source kept
  // for this one forget, which mints nothing.
  const person = persons.get(userId);
  if (person !== undefined) return person.tokens.forgetUser();
  await tokenCleanupSource(undefined).forgetUser(userId);
}

export async function forgetOtherCliHostTokens(
  currentUserId: string,
): Promise<void> {
  const source = tokenCleanupSource(async () => {
    const held = await readCredentialsFile(
      cliCredentialsPath(config.environment),
    );
    if (held?.user.id !== currentUserId)
      throw new Error("The stored sign-in changed before token cleanup");
  });
  await source.forgetOtherUsers(() => currentUserId);
}

/**
 * The token saved for a computer its person has taken back from a team,
 * discarded under the lock a sign-out's removal takes. Only one that names a
 * team goes: authn names none once the computer is the person's, so a token
 * any process bought since stays, whichever order the two are written in. One
 * of a later ownership than `endedGeneration` stays too: the computer has been
 * given to a team again.
 */
export async function forgetCliTeamHostToken(
  userId: string,
  hostId: string,
  endedGeneration: number | null,
  lockWaitMs: number,
): Promise<void> {
  await hostTokenFile(undefined, lockWaitMs).update((latest) => {
    const held = latest.get(userId);
    const saved = held?.get(hostId);
    if (
      held === undefined ||
      saved === undefined ||
      !hostTokenNamesTeam(saved.token) ||
      (endedGeneration !== null &&
        (readHostTokenOrderClaims(saved.token)?.sharingGeneration ??
          endedGeneration) > endedGeneration)
    )
      return latest;
    const kept = new Map(held);
    kept.delete(hostId);
    return new Map(latest).set(userId, kept);
  });
}

function tokenCleanupSource(
  beforeChange: (() => Promise<void>) | undefined,
): IdentifyingHostTokenSource {
  return createHostTokenSource({
    persistence: hostTokenFile(beforeChange, CREDENTIALS_LOCK_WAIT_MS),
    mint: async () => ({ kind: "no-sign-in" }),
    signIn: null,
    now: Date.now,
  });
}
