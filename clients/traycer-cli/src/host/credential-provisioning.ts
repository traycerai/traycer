import { localTeamAdmissionCliError } from "../internal/local-open-auth";
import { hostTokenFailureCliError } from "../internal/host-door-words";
import {
  acquireCliSignIn,
  cliReleasedSignOn,
  observeHostInstance,
  replacedAsNetworkError,
  type CliHostRefusal,
  type CliRefusalEvidence,
  type CliSignInHandle,
} from "../internal/cli-host-tokens";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { HostCredentialState } from "@traycer/protocol/framework/stream-ws-protocol";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  processReleasedHosts,
  type HostInstance,
  type ReleasedSignOn,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import { readLeaseBearer } from "../../../shared/auth/bearer-source";
import type {
  RevalidateOutcome,
  StreamAuthRevalidator,
} from "../../../shared/auth/bearer-revalidator";
import type {
  CliHostTokenSessionRevalidator,
  HostTokenRecoveryOutcome,
} from "../../../shared/auth/host-token-lease";
import type { HostCredentialMintOutcome } from "../../../shared/host-transport/host-credential-mint-flow";
import { createWhatwgStreamWebSocketFactory } from "../../../shared/host-transport/whatwg-stream-ws-factory";
import type {
  IStreamSession,
  StreamCloseReason,
} from "../../../shared/host-transport/i-stream-session";
import type { HostTransportEndpoint } from "../../../shared/host-transport/ws-rpc-client";
import { WsStreamClient } from "../../../shared/host-transport/ws-stream-client";
import { DEFAULT_DIAL_TIMEOUT_MS } from "../../../shared/host-transport/transport-config";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { createCliHostCredentialMintFlow } from "../auth/host-credential-mint";
import type { HostAuth } from "../internal/host-auth";
import { errorFromUnknown, type ILogger } from "../logger";
import type { Environment } from "../runner/environment";
import { readCredentials } from "../store/credentials";
import {
  isValidLocalHostWebsocketUrl,
  readHostPidMetadata,
  samePublishedHostProcess,
  type HostPidMetadata,
} from "./pid-metadata";
import { CLI_CLIENT_IDENTITY } from "../cli-version";
import {
  hostFloorRefusal,
  isHostBelowCompatibilityFloor,
} from "./compat-recovery";

// Post-install host-credential provisioning: the short-lived stream
// connection that leaves a freshly-installed host holding its own
// `aud: "host"` credential instead of waiting for the first client with a
// mint flow (the GUI) to happen to connect.
//
// Why a stream connection and not an RPC: the delegated-credential handoff is
// a stream-protocol capability. The host reports `hostCredentialState` on
// every `openAck`, the client mints off its own bearer and pushes the
// credential as a `hostCredentialProvision` control frame - and that frame
// deliberately has NO receipt. Adoption is only observable as the NEXT
// connection's ack reporting `active` (see stream-ws-protocol.ts), so this
// module verifies by reconnecting rather than trusting the push.
//
// The probe subscribes to `host.notifications.subscribe` purely as transport:
// it is host-scoped (no ids to invent), read-only, and stays quietly open,
// which keeps the session alive across the mint's HTTP round trip so the push
// lands on a live socket.
//
// The credential STATE rides the handshake and is observed before this
// method's version is even checked, so a host this build cannot subscribe to
// still reports whether it holds a credential. The HANDOVER does not: pushing
// a provision frame needs a live session, and this method's compatibility is
// what grants one. A mismatch is therefore reported as `unsupported` - we
// reached the host and learned its state, but this CLI build cannot carry the
// credential to it - rather than as an unreachable host. The signal for that
// is a WITHHELD mint: a non-active state after which the client never invoked
// the mint hook, which happens exactly when the client decided it cannot
// deliver (version mismatch tore the session down first, or the host's id
// predates the UUID format authn requires). Both are deterministic for this
// client, so a withheld mint also ends the laps - re-dialing cannot change
// the answer.
//
// Every outcome here is advisory: the calling command (`host install`,
// `host service install`, `host ensure`, `login`) already did its own work,
// so callers render failures as warnings, never as a failed command. An
// unprovisioned host is credentialed by the next client that connects with a
// mint flow (Desktop) or by a later `traycer login` - but on a
// machine without Desktop nothing connects on its own, so the warnings point
// at `traycer host doctor` rather than promising a self-heal.

export type HostCredentialProvisionOutcome =
  // Verified: an `openAck` reported `active`. `minted` says whether this run
  // provisioned it or the host already held one (a re-install keeps the
  // host's own credential store).
  | { readonly kind: "active"; readonly minted: boolean }
  | { readonly kind: "team-unavailable" }
  // No `openAck` arrived inside the deadline - the host never came up (or
  // never became reachable) while we watched.
  | { readonly kind: "unreachable" }
  // The host was reached but this client cannot credential it: it never
  // reported a credential state (an older host without the provision
  // capability), the probe's method failed version negotiation (the state
  // rides the handshake, but the handover needs a live session), or the
  // host's id predates the UUID format authn requires - no client can mint
  // for that last one.
  | { readonly kind: "unsupported" }
  | { readonly kind: "host-update-required" }
  // The host asked, this run did not hand it a credential - authn
  // unreachable, mint rejected, another client superseded us, or the mint
  // simply never settled inside the budget - AND no later ack reported
  // `active`. A supersede alone does not land here: the winner's credential
  // usually verifies on the next lap and reports `active`.
  | { readonly kind: "mint-unavailable" }
  // A credential definitively WAS minted (and pushed, or held for delivery),
  // but no subsequent ack reported `active` inside the deadline. Never
  // claimed for a mint whose outcome is unknown - that is `mint-unavailable`.
  | { readonly kind: "not-adopted" }
  // The stored sign-in is dead: the host rejected the bearer and refreshing
  // it was terminally rejected too (revoked or expired refresh family).
  // Distinct from every kind above because no later client can mint on a
  // dead credential either, so the human line has to say `traycer login`. Also produced by the CALLER when the stored sign-in
  // disappeared between its pre-flight and this probe (a concurrent sign-out
  // or an unreadable credentials file) - same remedy, same line.
  | { readonly kind: "unauthorized" }
  // Unexpected throw; the message is diagnostic only.
  | { readonly kind: "error"; readonly message: string };

export interface ClaimedHostHandoff {
  readonly endpoint: HostTransportEndpoint;
  readonly beforeRelease: HostPidMetadata | null;
  readonly claimantUserId: string;
  /** The ownership the claim ended, `null` when the computer cannot name it. */
  readonly endedGeneration: number | null;
}

export interface ProvisionHostCredentialOptions {
  readonly environment: Environment;
  readonly auth: HostAuth;
  // Overall budget covering host boot, mint, and verification together.
  readonly deadlineMs: number;
  // Human-facing phase lines; the caller routes them to its progress channel.
  readonly progress: (message: string) => void;
  readonly logger: ILogger;
  /** Verify the claimant's next process. Enrollment belongs to the host. */
  readonly afterClaim?: ClaimedHostHandoff;
}

const ENDPOINT_POLL_MS = 300;
const OPEN_ACK_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 60_000;
// Fast reconnect cadence: the usual dial failure here is "host still
// booting", where waiting long between attempts only stretches the install.
const INITIAL_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 2_000;
// How long a session is held open after the mint settles so the provision
// frame flushes before the verify reconnect. Not correctness-bearing - the
// verify ack is the real signal - just avoids closing under the write.
const PUSH_DRAIN_MS = 750;
// The ack's credential state is reported BEFORE the transport reaches `open`:
// `handleOpenAckFrame` reports the state first (ahead of even the version
// check) and only then completes the subscribe and transitions. So by the
// time the status listener sees `open`, a state-carrying ack has already
// settled the lap, and this grace only ever runs out on an ack that
// genuinely carried no state - an older host without the provision
// capability. It stays a timer (not an instant call) as a belt against the
// ordering changing again.
const SILENT_ACK_GRACE_MS = 100;
// Verification laps run until the DEADLINE, not to a lap count. A fixed cap
// bounded the wrong axis: four laps of a fast-acking host is a few seconds,
// so a host that needed longer than that to persist and advertise its
// credential got `not-adopted` - "did not adopt it in time" - with most of
// the 30s budget still unspent, and a supersede whose winner was still
// handing off got `mint-unavailable` the same way. Both reports blame a host
// for missing a deadline we never actually gave it.
//
// What the cap was really protecting is reconnect CHURN, which this paces
// directly: each lap waits before re-dialing, doubling to a ceiling. That
// bounds dial rate without capping how long we are willing to keep watching,
// and the deadline (checked every lap, and passed to each ack wait) remains
// the single stop condition.
const VERIFY_BACKOFF_INITIAL_MS = 250;
const VERIFY_BACKOFF_MAX_MS = 2_000;
// ...with one exception, because the deadline is only the right bound for a
// question whose answer can still CHANGE. Waiting for a host to adopt a
// credential is such a question. A connection that opens without the ack
// ever carrying a credential state is not: that is a property of the host's
// build, and re-dialing cannot alter it - the same reasoning that already
// ends the laps on a withheld mint. A single silent open is not conclusive
// (a state-carrying ack can lose the race with the grace timer), so this
// takes consecutive ones - reset by any ack that does carry a state - and
// then stops rather than spending the rest of the budget re-confirming a
// constant. Without it, `host install` against an older host would sit for
// the full deadline before printing that it cannot be credentialed.
const SILENT_OPEN_CONFIRMATIONS = 3;

type AckObservation =
  | {
      readonly kind: "state";
      readonly state: HostCredentialState;
      readonly invitedOwner: HostInstance | null;
    }
  | { readonly kind: "opened-silent" }
  | { readonly kind: "fatal"; readonly reason: StreamCloseReason | null }
  | { readonly kind: "timeout" }
  // authn refused this host's token for good: no open can be made.
  | { readonly kind: "token-refused" };

export async function provisionInstalledHostCredential(
  options: ProvisionHostCredentialOptions,
): Promise<HostCredentialProvisionOutcome> {
  const deadlineAt = Date.now() + options.deadlineMs;
  // Cancels the probe's own remote work - the mint's HTTP request and the
  // locked credential rotation - when the budget runs out. Bounding the
  // AWAITS alone is not enough: the CLI exits by draining the event loop
  // (`runner/exit.ts` sets `process.exitCode`), so an abandoned fetch or a
  // lock poll left running keeps `host install` visibly sitting at the
  // prompt for up to tens of seconds after it printed its result. Abort maps
  // to TRANSIENT outcomes everywhere it lands (lock wait -> `lock-busy`,
  // refresh fetch -> `refresh-network`, mint fetch -> `network-error`), so
  // cancelling can never fabricate a "rejected"/unauthorized report.
  const probeAbort = new AbortController();

  // Everything acquirable is declared here and ACQUIRED INSIDE the `try`, so
  // no setup failure can escape this module. The caller runs after the bytes
  // are swapped and the service started, so a throw out of a best-effort
  // probe would report a completed install as a failed one - and a throw
  // between two acquisitions would leak the earlier one. `finally` releases
  // whatever was actually obtained.
  let poll: NodeJS.Timeout | null = null;
  let signIn: CliSignInHandle | null = null;
  let client: WsStreamClient<HostStreamRpcRegistry> | null = null;
  // The most recent revalidation, awaited (bounded) before returning so a
  // refresh this probe started does not outlive the call.
  let inFlightRevalidation: Promise<unknown> | null = null;

  // The endpoint provider is synchronous, so a poller keeps a mutable slot
  // fresh: the freshly-started host writes its pid
  // metadata some time after the service start, and dials retry through
  // `null` until it appears. A good endpoint is never overwritten with null -
  // a momentarily-absent pid file keeps the last-known URL.
  let endpoint: HostTransportEndpoint | null = null;
  const afterClaim = options.afterClaim;
  let claimProcess: HostPidMetadata | null = null;
  const hostVersions = new WeakMap<HostInstance, string>();
  let acknowledgedHost: HostInstance | null = null;
  const acknowledgedHostVersion = (): string | undefined =>
    acknowledgedHost === null ||
    !processReleasedHosts.isCurrent(acknowledgedHost)
      ? undefined
      : hostVersions.get(acknowledgedHost);
  let pollInFlight = false;
  const refreshEndpoint = async (): Promise<void> => {
    if (pollInFlight) return;
    pollInFlight = true;
    try {
      const metadata = await readHostPidMetadata(options.environment);
      // A row whose URL is refused names no process this command dials: it is
      // neither observed nor accepted, so the endpoint and the observed
      // process always come from one validated row.
      if (
        metadata === null ||
        !isValidLocalHostWebsocketUrl(metadata.websocketUrl)
      )
        return;
      if (afterClaim !== undefined) {
        if (metadata.hostId !== afterClaim.endpoint.hostId) return;
        const previous = afterClaim.beforeRelease;
        if (
          previous === null
            ? metadata.websocketUrl === afterClaim.endpoint.websocketUrl
            : samePublishedHostProcess(previous, metadata)
        )
          return;
        claimProcess = metadata;
      }
      observeHostInstance(metadata);
      hostVersions.set(
        processReleasedHosts.currentInstance(metadata.hostId),
        metadata.version,
      );
      endpoint = {
        hostId: metadata.hostId,
        websocketUrl: metadata.websocketUrl,
      };
    } catch (err) {
      options.logger.warn("Host credential provisioning endpoint poll failed", {
        kind: "error",
      });
      options.logger.debug(
        "Host credential provisioning endpoint poll failed",
        {
          errorName: errorFromUnknown(err).name,
          errorMessage: errorFromUnknown(err).message,
        },
      );
    } finally {
      pollInFlight = false;
    }
  };
  // Routes each session's ack observation to the attempt currently waiting on
  // it; the client-level observer outlives individual sessions.
  let observeState:
    | ((state: HostCredentialState, invitedOwner: HostInstance | null) => void)
    | null = null;
  let mintInvoked = false;
  let mintSettled: Promise<HostCredentialMintOutcome> | null = null;
  // Our mint definitively returned a credential / definitively did not
  // (rejected, superseded, network). A mint abandoned at the deadline is
  // NEITHER until its promise actually settles - `recordMintOutcome` below
  // keeps listening so `minted` and the mint-unavailable report track what
  // actually happened rather than what the deadline happened to see.
  let mintProvisioned = false;
  let mintUnavailable = false;
  // A non-active state after which the client never invoked the mint hook:
  // it decided it cannot deliver (version-incompatible ack, or a non-UUID
  // host id). Deterministic per client - ends the laps.
  let mintWithheld = false;
  // Authn answered the mint with 401/403. Unlike every other mint failure
  // this one is NOT client-local - the same stored bearer fails for every
  // client - so it is confirmed via a rotation below before the probe
  // decides between "a later client will heal this" and "sign in again".
  let mintUnauthorized = false;
  // The sign-in the mint flow last read to send, and the one authn refused:
  // the confirm below rotates only that sign-in, never one the lease took
  // after the refused mint was sent.
  let mintSentWith: string | null = null;
  let mintRefusedSignIn: string | null = null;
  // The mint-401 confirmation ROTATES a single-use refresh family, so it may
  // run at most once per probe. `mintUnauthorized` never clears (the 401 is
  // a fact about this run), so without this the confirm branch would re-fire
  // on every later non-active lap, spending a fresh refresh family each time
  // and racing whatever other signed-in client holds the same one. One
  // rotation is all the branch ever needed: it asks a single question - is
  // this sign-in dead? - and that answer does not change lap to lap.
  let mintUnauthorizedConfirmed = false;
  // The host demonstrably ANSWERED us, even though no ack ever carried a
  // credential state: a reconnect revalidation only fires because the host
  // rejected our bearer, which is itself proof it was listening. Tracked
  // because the terminal fallback is `unreachable`, whose copy says the host
  // never came up - false on its face once the host has spoken to us.
  let hostAnswered = false;
  // The door refused with its reason, retryably, and has admitted no open
  // since. Cleared by an admitted open; set again by the next such refusal.
  let doorRetried = false;
  // CONSECUTIVE silent opens - reset by any ack that carries a state, so an
  // occasional ack losing the race with the grace timer cannot accumulate
  // into a false "this host has no credential capability" verdict.
  let consecutiveSilentOpens = 0;
  // Evidence of a mint refusal that may end the command
  // (`CliHostTokens.onRefusalEndingCommand`), never its verdict: the lap that
  // sees it asks the gate. And the wake-up of the lap waiting on an ack that
  // may now never come.
  let reportedRefusal: CliRefusalEvidence | null = null;
  let wakeOnMintRefusal: (() => void) | null = null;
  let stopMintRefusals: () => void = () => undefined;
  const remaining = (): number => Math.max(0, deadlineAt - Date.now());
  // A CANCELABLE deadline, not `sleep()`: an uncleared
  // `setTimeout` keeps the Node event loop alive, and the CLI exits by
  // draining it rather than calling `process.exit`, so a plain race would
  // hold `host install` open for the whole remaining budget every time the
  // recovery won.
  const waitForInFlightRevalidation = async (): Promise<void> => {
    if (inFlightRevalidation === null) return;
    const pending: Promise<unknown> = inFlightRevalidation;
    const bound = cancelableDelay(remaining());
    try {
      await Promise.race([pending.catch(() => undefined), bound.promise]);
    } finally {
      bound.cancel();
    }
  };

  try {
    await refreshEndpoint();
    poll = setInterval(() => {
      void refreshEndpoint();
    }, ENDPOINT_POLL_MS);
    // The person's one sign-in and token instance in this process; this
    // probe's asks end with its abort. The tokens on disk are read by then,
    // so the first dial presents the held one.
    signIn = await acquireCliSignIn(options.auth, probeAbort.signal);
    const { lease, revalidator, tokens } = signIn;

    const innerMint =
      afterClaim === undefined
        ? createCliHostCredentialMintFlow({
            authnBaseUrl: options.auth.authnBaseUrl,
            // The LIVE lease, not the token this call was handed: a revalidation
            // below can rotate the bearer mid-probe, and minting on the snapshot
            // would spend a token authn has already retired.
            bearer: () => {
              mintSentWith = readLeaseBearer(lease);
              return mintSentWith;
            },
            diag: (message) => options.progress(message),
            signal: probeAbort.signal,
            // The install's consequence, not the connection-lease one: this probe
            // closes its connection on purpose, and the install already succeeded.
            unavailableNote: "continuing - the host is not authorized yet.",
            onUnauthorized: () => {
              mintUnauthorized = true;
              mintRefusedSignIn = mintSentWith;
            },
          })
        : null;
    // The stored sign-in is spent at authn; the host sees this CLI's host-only
    // token, or the sign-in only as `cliReleasedSignOn` allows.
    const scopedSignOn = cliReleasedSignOn(lease, tokens);
    const noteCredentialState = (
      hostId: string,
      state: HostCredentialState,
      invitedOwner: HostInstance | null,
    ): void => {
      options.logger.debug("Host credential provisioning observed ack state", {
        environment: options.environment,
        hostId,
        state,
      });
      observeState?.(state, invitedOwner);
    };
    const releasedSignOn: ReleasedSignOn =
      afterClaim === undefined
        ? scopedSignOn
        : {
            ...scopedSignOn,
            ownerInvitation: { onCredentialState: noteCredentialState },
            hostTokenUnobtainable: (hostId: string) =>
              hostId === afterClaim.endpoint.hostId,
            ownerSignInEligible: (hostId: string) =>
              hostId === afterClaim.endpoint.hostId,
            heldTokenRefused: () => false,
            forgetHeldRefusal: () => undefined,
          };
    // A refusal no token or sign-in can follow ends the probe at once rather
    // than waiting out its budget. A `not-admitted` (a computer with no row
    // answers a bare 404) a sign-in may still follow is left to the stream,
    // and explains the end only if that does not provision the host.
    if (afterClaim === undefined) {
      stopMintRefusals = tokens.onRefusalEndingCommand((evidence) => {
        if (endpoint?.hostId !== evidence.hostId) return;
        options.logger.warn("Host credential provisioning token mint refused", {
          environment: options.environment,
          failure: evidence.failure.kind,
        });
        reportedRefusal = evidence;
        if (wakeOnMintRefusal !== null) wakeOnMintRefusal();
      });
    }
    const deferredNotAdmitted = (): CliHostRefusal | null =>
      endpoint === null || afterClaim !== undefined
        ? null
        : tokens.deferredNotAdmitted(endpoint.hostId);
    // Recovery of a refused token, as on every other CLI open: one fresh
    // token and one more open, and a second refusal is final. A refusal is
    // read by the recovery of the host process the door named for that very
    // refusal, never an earlier attempt's. Once that process is replaced, or
    // the endpoint has moved to another host, its rejection is not the
    // replacement's: the stream reconnects on its backoff and asks the one
    // there now. A `rotated` still counts and is paced by the stream as any
    // other, and a signed-out person ends the run wherever it is. A token
    // found expired before its dial belongs to the host that dial selected,
    // the current endpoint while it runs.
    const refusedBy = new WeakMap<FatalErrorDetails, HostInstance>();
    // The probe still wants a recovery while it runs and its deadline can
    // still cover a rotation; read by the recovery after its last await.
    const probeWanted = (): boolean =>
      !probeAbort.signal.aborted && remaining() > 0;
    // The stored access token has a ~4h TTL, so an ordinary "already signed
    // in" install routinely starts this probe on an EXPIRED bearer - the
    // common case, not an edge one. `auth: null` (correct only for a client
    // that has no revalidator) would make that first UNAUTHORIZED terminal,
    // and the host would never be minted for at all. Route reconnect recovery
    // through the person's one locked, single-flight `rotate`, so a
    // probe refresh and a concurrent desktop refresh cannot double-spend the
    // refresh token.
    const streamAuth: StreamAuthRevalidator = {
      revalidateForReconnect: () =>
        recoverHostToken(endpoint?.hostId ?? null, (recovery) =>
          recovery.revalidateForReconnect(probeWanted),
        ),
      revalidateRefused: async (refusal) => {
        const owner = refusedBy.get(refusal);
        const outcome = await recoverHostToken(
          owner?.hostId ?? null,
          (recovery) => recovery.revalidateRefused(refusal, probeWanted),
        );
        const left =
          owner !== undefined &&
          (!processReleasedHosts.isCurrent(owner) ||
            endpoint?.hostId !== owner.hostId);
        return left &&
          outcome === "rejected" &&
          (await tokens.signInRejectionNow(null)) === null
          ? "network-error"
          : outcome;
      },
    };
    const recoverHostToken = (
      hostId: string | null,
      recover: (
        recovery: CliHostTokenSessionRevalidator,
      ) => Promise<HostTokenRecoveryOutcome>,
    ): Promise<RevalidateOutcome> => {
      // Reaching this callback at all means the host answered and refused
      // the token we presented - it was up and talking, whatever happens to
      // the recovery below. Recorded before the early return so even a
      // recovery the deadline cannot cover still counts as contact.
      hostAnswered = true;
      // Never START a rotation the deadline cannot cover. The CLI sets
      // `process.exitCode` rather than calling `process.exit` (see
      // `runner/exit.ts`), so the process waits for the event loop to
      // drain: a mint or refresh begun as the budget ran out would keep
      // `host install` alive past its advertised bound.
      if (remaining() <= 0 || hostId === null) {
        return Promise.resolve<RevalidateOutcome>("rejected");
      }
      // A mint lost to a host process replacement is a transient answer
      // here: the probe redials and asks the process current then.
      const settled = recover(tokens.streamRecovery(hostId)).then(
        replacedAsNetworkError,
      );
      inFlightRevalidation = settled;
      return settled;
    };

    const activeClient = new WsStreamClient<HostStreamRpcRegistry>({
      onClientClosed: (message) => options.logger.debug(message, {}),
      registry: hostStreamRpcRegistry,
      // `null`, and not a stale read of the slot below: `endpoint` is declared
      // `null` here and filled in by the poller, so at CONSTRUCTION this run
      // genuinely does not know its host yet. Declining the seed is the honest
      // answer - and it costs nothing, because a one-shot provisioning probe
      // has no earlier handshake in this process to seed from anyway.
      hostId: null,
      endpoint: () => endpoint,
      // `null` while no host-only token can be presented for the host the
      // socket was selected for: the stream then probes while authn has not
      // answered. Never the token of whatever `endpoint` names by then.
      bearer: (hostId) =>
        afterClaim === undefined
          ? tokens.streamBearerForOwnRecovery(hostId)()
          : null,
      userId: lease.identity.userId,
      releasedSignOn,
      auth: afterClaim === undefined ? streamAuth : null,
      // Each admitted open resets the host's recovery, so the one fresh token
      // is earned again after a good open, and fences off a `not-admitted` of
      // a mint begun before it.
      door: {
        refused: (details, instance) => {
          refusedBy.set(details, instance);
        },
        admitted: (instance) => {
          acknowledgedHost = instance;
          doorRetried = false;
          return afterClaim === undefined
            ? tokens.admitted(instance)
            : () => undefined;
        },
      },
      // No tracker wired yet on the CLI side: this is a short-lived
      // provisioning probe, not a long-lived session a user could rescue by
      // fixing their clock mid-run, and nothing here yet feeds server-time
      // samples. `null` keeps the pre-existing behaviour exactly.
      clock: null,
      hostCredentialMint:
        innerMint === null
          ? null
          : (request) => {
              mintInvoked = true;
              const settled = innerMint(request);
              mintSettled = settled;
              return settled;
            },
      onHostCredentialState:
        afterClaim === undefined
          ? (hostId, state) => noteCredentialState(hostId, state, null)
          : null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: createWhatwgStreamWebSocketFactory(),
      dialTimeoutMs: DEFAULT_DIAL_TIMEOUT_MS,
      openAckTimeoutMs: OPEN_ACK_TIMEOUT_MS,
      pingIntervalMs: PING_INTERVAL_MS,
      pongTimeoutMs: PONG_TIMEOUT_MS,
      initialBackoffMs: INITIAL_BACKOFF_MS,
      maxBackoffMs: MAX_BACKOFF_MS,
      clientIdentity: CLI_CLIENT_IDENTITY,
    });
    client = activeClient;

    let sawSilentOpen = false;
    // Records what OUR mint actually returned, whenever that happens - at the
    // bounded wait below, or after the deadline abandoned it. `unavailable`
    // covers the 409 supersede too (another client won the race and ITS
    // credential is on the way), so adoption is still verified before
    // anything is called a failure; only an unverified run reports it.
    const recordMintOutcome = (
      mint: Promise<HostCredentialMintOutcome>,
    ): void =>
      void mint.then(
        (outcome) => {
          if (outcome.kind === "provisioned") {
            mintProvisioned = true;
          } else {
            mintUnavailable = true;
          }
        },
        (err: unknown) => {
          options.logger.warn("Host credential provisioning mint flow threw", {
            kind: "error",
          });
          options.logger.debug("Host credential provisioning mint flow threw", {
            errorName: errorFromUnknown(err).name,
            errorMessage: errorFromUnknown(err).message,
          });
          mintUnavailable = true;
        },
      );
    // What ends the probe now, judged once and returned in the same turn. First:
    // a dead sign-in explains every other symptom (the stream never opens,
    // nothing is ever minted) and is the only one that does not self-heal, so it
    // must not be reported as "unreachable". The sign-in judged is the one
    // stored when this reads the file, so a confirmation's refused sign-in
    // counts only while it is still stored. Then the gate's ending for a
    // reported mint refusal; `null` when nothing ends the probe.
    const endingOutcomeNow =
      async (): Promise<HostCredentialProvisionOutcome | null> => {
        if ((await tokens.signInRejectionNow(null)) !== null)
          return { kind: "unauthorized" };
        if (afterClaim !== undefined) return null;
        const ending =
          endpoint === null
            ? null
            : await tokens.refusalEndingCommandNow(endpoint.hostId);
        if (ending === null) return null;
        return ending.kind === "sign-in-rejected"
          ? { kind: "unauthorized" }
          : mintRefusalOutcome(ending.failure);
      };
    // One place decides every non-`active` exit, so the loop end, the bound,
    // and a fatal close can never drift apart on what they report. A fatal
    // close that nothing observed this run accounts for (no dead sign-in, no
    // mint history, no capability gap) is reported for what it is: the host
    // answered, so "the host did not come up" would be false on its face.
    // `hostAnswered` is deliberately not consulted there: contact alone
    // explains nothing.
    const settledOutcome = async (
      closedFatally: boolean,
    ): Promise<HostCredentialProvisionOutcome> => {
      const ended = await endingOutcomeNow();
      if (ended !== null) return ended;
      if (
        endpoint !== null &&
        releasedSignOn.hosts
          .currentInstance(endpoint.hostId)
          .registrationFor?.(lease.identity.userId)?.pending === true
      ) {
        return { kind: "mint-unavailable" };
      }
      const deferred = deferredNotAdmitted();
      if (deferred !== null) return mintRefusalOutcome(deferred);
      if (
        closedFatally &&
        !mintUnavailable &&
        !mintProvisioned &&
        !mintInvoked &&
        !mintWithheld &&
        !sawSilentOpen
      ) {
        return {
          kind: "error",
          message:
            "the host closed the connection before authorization was confirmed",
        };
      }
      if (mintUnavailable) {
        return { kind: "mint-unavailable" };
      }
      // `not-adopted` claims a credential existed and was pushed (or held for
      // delivery), so it needs the mint to have definitively PROVISIONED. A
      // mint still pending at the deadline proved neither - "the handoff did
      // not complete" is all that is known, which is `mint-unavailable`'s
      // line, not an adoption failure the host can be blamed for.
      if (mintProvisioned) {
        return { kind: "not-adopted" };
      }
      if (mintInvoked) {
        return { kind: "mint-unavailable" };
      }
      // Both mean the host WAS reached and cannot be credentialed by this
      // client: it opened without ever reporting a state, or it reported a
      // non-active state whose mint the client withheld (version mismatch or
      // a non-UUID host id).
      if (mintWithheld || sawSilentOpen) {
        return { kind: "unsupported" };
      }
      // The door refused with its reason (a claimed host that has not read
      // its owner yet) and has admitted no open since: the host answered and
      // did not take the credential in time.
      if (doorRetried) {
        return { kind: "not-adopted" };
      }
      // The host spoke to us but never got as far as reporting a credential
      // state - the shape of an expired stored bearer whose refresh could
      // not complete (authn unreachable), where the host answers
      // UNAUTHORIZED, the revalidation returns a transient failure, and the
      // stream just reconnects until the budget runs out. `unreachable`
      // would say "the host did not respond in time" about a host that
      // answered every single dial; what actually failed is the handoff, and
      // that is `mint-unavailable`'s line - a later client with a live token
      // mints for it normally.
      if (hostAnswered) {
        return { kind: "mint-unavailable" };
      }
      return { kind: "unreachable" };
    };
    // Read once an in-flight recovery has answered or the bound passed, so a sign-in
    // refused inside the bound reads as refused. One after the bound is not seen.
    const settleAfterRecovery =
      async (): Promise<HostCredentialProvisionOutcome> => {
        await waitForInFlightRevalidation();
        return await settledOutcome(false);
      };
    const confirmClaimEnrollment = async (
      invitedOwner: HostInstance | null,
    ): Promise<HostCredentialProvisionOutcome | null> => {
      const observed = claimProcess;
      if (
        afterClaim === undefined ||
        invitedOwner === null ||
        invitedOwner.hostId !== afterClaim.endpoint.hostId ||
        !processReleasedHosts.isCurrent(invitedOwner) ||
        observed === null
      )
        return null;
      // A separate CLI can sign out or switch accounts while the ack is in
      // flight or the process is read. The live lease only knows which account
      // this process admitted.
      const claimantUserId = afterClaim.claimantUserId;
      const claimantStored = async (): Promise<boolean> => {
        const stored = await readCredentials();
        return (
          stored !== null &&
          stored.user.id === claimantUserId &&
          stored.token.length > 0
        );
      };
      if (!(await claimantStored())) return { kind: "unauthorized" };
      // The owner invite is tied to the /stream open. Check the process again
      // after its ack, including a restart the endpoint poll has not seen yet.
      const current = await readHostPidMetadata(options.environment);
      if (
        current === null ||
        !samePublishedHostProcess(observed, current) ||
        !processReleasedHosts.isCurrent(invitedOwner) ||
        remaining() <= 0 ||
        !releasedSignOn.mayPresentSignIn()
      )
        return null;
      return (await claimantStored())
        ? { kind: "active", minted: false }
        : { kind: "unauthorized" };
    };
    let verifyBackoffMs = VERIFY_BACKOFF_INITIAL_MS;
    for (;;) {
      const remainingMs = remaining();
      if (remainingMs <= 0) {
        break;
      }
      // A reported refusal ends the probe only if the gate still says so once
      // the recovery has answered; withdrawn, the probe goes on.
      if (reportedRefusal !== null) {
        reportedRefusal = null;
        await waitForInFlightRevalidation();
        const ended = await endingOutcomeNow();
        if (ended !== null) return ended;
        continue;
      }
      acknowledgedHost = null;
      const { observation, session } = await observeNextAck(
        activeClient,
        (resolver) => {
          observeState = resolver;
        },
        (wake) => {
          wakeOnMintRefusal = wake;
        },
        () => {
          doorRetried = true;
        },
        remainingMs,
      );
      observeState = null;
      wakeOnMintRefusal = null;
      switch (observation.kind) {
        case "token-refused":
          continue;
        case "state": {
          // This ack carried a state, so any silent-open streak was a race
          // with the grace timer, not a capability gap - start it over.
          consecutiveSilentOpens = 0;
          if (afterClaim !== undefined) {
            hostAnswered = true;
            session.close();
            if (observation.state === "active") {
              const confirmed = await confirmClaimEnrollment(
                observation.invitedOwner,
              );
              if (confirmed !== null) return confirmed;
            }
            break;
          }
          if (observation.state === "active") {
            session.close();
            // `minted` claims THIS run provisioned it, so only a mint that
            // definitively returned a credential counts - under a supersede
            // the host goes active on the winner's credential, and announcing
            // it as ours would be a lie the human line then prints. A mint
            // that outlived its bounded wait still counts once it lands:
            // `recordMintOutcome` kept listening, and a held credential the
            // client flushed on a later ack is ours.
            return {
              kind: "active",
              minted: mintProvisioned,
            };
          }
          if (observation.state === "team-unavailable") {
            session.close();
            return { kind: "team-unavailable" };
          }
          // Non-active with the mint hook never invoked: the client decided
          // it cannot deliver - the ack failed this method's version check
          // (the session is already torn down by the time this continuation
          // runs; the fatal close raced this state observation and lost), or
          // the host's id predates the UUID format. Both are deterministic
          // for this client, so further laps cannot change the answer - stop
          // burning the budget on them. (On a lap AFTER a mint,
          // `mintInvoked` is true and a quiet ack is the normal
          // re-verification path, not a withheld mint.)
          if (!mintInvoked) {
            session.close();
            if (isHostBelowCompatibilityFloor(acknowledgedHostVersion())) {
              return { kind: "host-update-required" };
            }
            mintWithheld = true;
            break;
          }
          // Non-active: the client is minting (first time) or re-delivering a
          // held credential. Wait for the mint to settle so the push happens
          // on the session we just held open, then close it and verify on the
          // next lap - stacking a second live session onto the handoff one
          // would route the verify ack ambiguously.
          if (mintSettled !== null) {
            // Annotated: `mintSettled` is only ever assigned inside the
            // `hostCredentialMint` callback, so TS's linear flow analysis
            // narrows the declared `| null` down to `null` here and the
            // non-null branch to `never`.
            const pendingMint: Promise<HostCredentialMintOutcome> = mintSettled;
            mintSettled = null;
            recordMintOutcome(pendingMint);
            const mintBoundMs = remaining();
            if (mintBoundMs > 0) {
              // Fall through to the verification lap either way once the
              // mint settles or the bound fires. A supersede reads as
              // `unavailable` (via `recordMintOutcome`), and the winner's
              // credential is exactly what the next ack will report as
              // `active`. A `deadline` here deliberately records NOTHING -
              // the mint's own settlement does, whenever it lands - so a
              // tight bound can neither manufacture a `mint-unavailable`
              // report nor suppress a truthful `minted`.
              await settleMint(pendingMint, options.logger, mintBoundMs);
            }
          }
          // A 401 from AUTHN on the mint (fired synchronously before the
          // flow resolved, so the flag is settled here whenever the mint is)
          // reaches this probe as a plain `unavailable` - but it is the one
          // mint failure that is not client-local: the host still accepted
          // the very same bearer to open this stream, which is the shape of
          // a token authn has revoked out from under an unexpired JWS. The
          // stream's own revalidator never fires in that shape (the host
          // keeps saying yes), so confirm here with one rotation: a terminal
          // rejection means the sign-in is dead and every client's mint
          // would 401 the same way - report `unauthorized`, because only a
          // fresh sign-in helps - while a successful rotation
          // means a later client CAN mint, and `mint-unavailable` stands.
          // A lease that no longer holds the refused sign-in was already
          // rotated: authn never refused what it holds now, so nothing is
          // spent and `mint-unavailable` stands as after a rotation. The lease
          // first adopts the credentials file's sign-in, which is the stored
          // one; every condition is read again after that read.
          const confirmDue = (): boolean =>
            mintUnauthorized && !mintUnauthorizedConfirmed && remaining() > 0;
          if (confirmDue()) await revalidator.adoptStoredSignIn();
          if (confirmDue() && readLeaseBearer(lease) === mintRefusedSignIn) {
            // Latched BEFORE awaiting: the rotation is the side effect being
            // guarded, so a second lap must not slip past this branch while
            // the first is still settling.
            mintUnauthorizedConfirmed = true;
            // Through the one writer of the rotation's facts, so a refused
            // refresh is the sign-in's verdict at the exit (read there, about
            // the sign-in stored then) and an accepted one is its provenance.
            // The exit waits on it inside the bound.
            const confirm = tokens.refreshSignIn();
            inFlightRevalidation = confirm;
            const confirmBound = cancelableDelay(remaining());
            try {
              await Promise.race([confirm, confirmBound.promise]);
            } finally {
              confirmBound.cancel();
            }
          }
          await sleep(Math.min(PUSH_DRAIN_MS, remaining()));
          session.close();
          break;
        }
        case "opened-silent":
          // Keep looping rather than returning: an ack that races the grace
          // window resolves on the next lap. A genuinely older host instead
          // keeps opening silently, and `SILENT_OPEN_CONFIRMATIONS` decides
          // when that has been established (checked below, with the other
          // determinism exit).
          sawSilentOpen = true;
          consecutiveSilentOpens += 1;
          if (
            consecutiveSilentOpens >= SILENT_OPEN_CONFIRMATIONS &&
            isHostBelowCompatibilityFloor(acknowledgedHostVersion())
          ) {
            return { kind: "host-update-required" };
          }
          break;
        case "fatal": {
          options.logger.warn(
            "Host credential provisioning stream closed fatally",
            {
              environment: options.environment,
              reasonKind: observation.reason?.kind ?? null,
              fatalCode:
                observation.reason?.kind === "fatalError"
                  ? observation.reason.details.code
                  : null,
            },
          );
          // A version mismatch on the probe's own transport method is NOT an
          // unreachable host - we reached it, and it may well advertise the
          // credential capability. Retrying cannot help (the mismatch is a
          // property of this CLI build against this host), so report it as
          // the capability gap it is. (This
          // arm only fires for an ack that carried NO state - a state-carrying
          // incompatible ack settles the lap as `state` first, and lands in
          // `unsupported` through the withheld-mint path instead.)
          const reason = observation.reason;
          if (reason !== null && reason.kind === "fatalError") {
            const owner = refusedBy.get(reason.details);
            if (
              hostFloorRefusal(
                reason.details.code,
                owner === undefined
                  ? acknowledgedHostVersion()
                  : hostVersions.get(owner),
              ) !== null
            ) {
              return { kind: "host-update-required" };
            }
            const admissionError = localTeamAdmissionCliError(reason.details);
            if (admissionError !== null)
              return { kind: "error", message: admissionError.message };
            if (reason.details.code === "INCOMPATIBLE") {
              return { kind: "unsupported" };
            }
            // Any other terminal fatal still PROVES the host answered - a
            // frame carried it; `settledOutcome` reports the close when nothing
            // else explains it. Its code stays in the structured diagnostic
            // above.
            await waitForInFlightRevalidation();
            return await settledOutcome(true);
          }
          return await settleAfterRecovery();
        }
        case "timeout":
          return await settleAfterRecovery();
      }
      // Both exits here are the same idea: the answer is a constant for this
      // client, so the remaining laps would spend the budget re-measuring it.
      // A withheld mint is deterministic on the first observation (the
      // version mismatch and the id format do not change between dials); a
      // silent open needs a few consecutive ones to rule out an ack that
      // simply lost the race with the grace timer.
      if (mintWithheld || consecutiveSilentOpens >= SILENT_OPEN_CONFIRMATIONS) {
        break;
      }
      // Pace the re-dial. Without this the loop is bounded only by the
      // deadline, so a host that opens silently (no state, ~100ms grace per
      // lap) would be re-dialed hundreds of times across the budget. The
      // wait is clamped to the remaining budget so pacing can never push the
      // probe past its own deadline, and `sleep(0)` simply falls through to
      // the `remainingMs <= 0` break at the top.
      await sleep(Math.min(verifyBackoffMs, remaining()));
      verifyBackoffMs = Math.min(verifyBackoffMs * 2, VERIFY_BACKOFF_MAX_MS);
    }
    return await settleAfterRecovery();
  } catch (err) {
    const error = errorFromUnknown(err);
    options.logger.warn("Host credential provisioning failed unexpectedly", {
      kind: "error",
    });
    options.logger.debug("Host credential provisioning failed unexpectedly", {
      errorName: error.name,
      errorMessage: error.message,
    });
    return { kind: "error", message: error.message };
  } finally {
    stopMintRefusals();
    // Null-checked because setup now happens inside the `try`: a throw part
    // way through it must still release whatever was already acquired.
    if (poll !== null) {
      clearInterval(poll);
    }
    // A revalidation only ever STARTS with budget left, so the remainder is
    // the most a started rotation gets to land cleanly (a landed rotation
    // leaves the credentials file consistent; an interrupted one leaves its
    // spent-base marker armed for the next process to resolve). Whatever is
    // still pending when the bound fires is cancelled just below.
    await waitForInFlightRevalidation();
    if (client !== null) {
      client.close("host-install-credential-provisioning-settled");
    }
    // Waiting is over; now cancel the WORK. Anything still in flight - a
    // rotation the bounded wait above gave up on, a mint the deadline
    // abandoned - has no session left to deliver to, and left running it
    // keeps the drain-to-exit CLI sitting at the prompt for up to its own
    // HTTP timeout. Abort maps to transient outcomes everywhere (see the
    // controller's declaration), so this cannot rewrite what the probe
    // already decided to report.
    probeAbort.abort();
    // Ends this probe's asks and listeners; the last holder's release stops
    // any `commit-failed` continuation timer a revalidation armed.
    signIn?.dispose();
  }
}

/**
 * A rejected or missing sign-in needs `traycer login`; a non-member reads the door's
 * membership refusal; anything else is a handoff that did not complete.
 */
function mintRefusalOutcome(
  failure: CliHostRefusal,
): HostCredentialProvisionOutcome {
  if (failure.kind === "no-sign-in") return { kind: "unauthorized" };
  if (failure.kind === "not-a-member")
    return {
      kind: "error",
      message: hostTokenFailureCliError(failure).message,
    };
  return { kind: "mint-unavailable" };
}

/**
 * Opens one probe session and resolves on the first credential-state ack, a
 * silent open (state never reported), a fatal close, or the bound. The session
 * is closed here on every path EXCEPT `state`: a non-active state needs the
 * session alive for the mint handoff, so it is returned for the caller's lap
 * to close once the handoff has drained.
 */
function observeNextAck(
  client: WsStreamClient<HostStreamRpcRegistry>,
  bindObserver: (
    resolver: (
      state: HostCredentialState,
      invitedOwner: HostInstance | null,
    ) => void,
  ) => void,
  bindMintRefusal: (wake: () => void) => void,
  onDoorRetry: () => void,
  timeoutMs: number,
): Promise<{
  readonly observation: AckObservation;
  readonly session: IStreamSession;
}> {
  return new Promise<{
    readonly observation: AckObservation;
    readonly session: IStreamSession;
  }>((resolve) => {
    let settled = false;
    let silentTimer: NodeJS.Timeout | null = null;
    const session = client.subscribe("host.notifications.subscribe", {
      filter: "unread",
      initialLimit: 1,
    });
    const finish = (
      observation: AckObservation,
      closeSession: boolean,
    ): void => {
      if (settled) return;
      settled = true;
      if (silentTimer !== null) clearTimeout(silentTimer);
      clearTimeout(bound);
      if (closeSession) session.close();
      resolve({ observation, session });
    };
    const bound = setTimeout(() => {
      finish({ kind: "timeout" }, true);
    }, timeoutMs);
    bindObserver((state, invitedOwner) => {
      // Leave the session open: a non-active state is followed by the mint
      // handoff on this very session.
      finish({ kind: "state", state, invitedOwner }, false);
    });
    bindMintRefusal(() => {
      finish({ kind: "token-refused" }, true);
    });
    session.onStatusChange((status, reason, retryCause) => {
      if (
        retryCause?.doorReason === "registering" ||
        (reason?.kind === "fatalError" &&
          reason.details.doorReason === "registering")
      )
        return;
      if (retryCause && retryCause.doorReason !== undefined) onDoorRetry();
      // A retryable refusal that carries the door's reason (a claimed host
      // that has not read its owner yet answers `not_admitted`) is retried
      // quietly inside the bound, whatever code carries it.
      if (
        retryCause &&
        retryCause.doorReason === undefined &&
        localTeamAdmissionCliError(retryCause) !== null
      ) {
        finish(
          {
            kind: "fatal",
            // A retry cause judges no sign-in.
            reason: {
              kind: "fatalError",
              details: retryCause,
              signInVerdict: null,
            },
          },
          true,
        );
        return;
      }
      if (status === "open") {
        // A state-carrying ack settles this promise BEFORE `open` fires
        // (`handleOpenAckFrame` reports the credential state first, ahead
        // of the version check), so arming the grace here only matters for
        // an ack that carried no state - it resolves `opened-silent` once
        // the grace passes without one.
        if (silentTimer === null && !settled) {
          silentTimer = setTimeout(() => {
            finish({ kind: "opened-silent" }, true);
          }, SILENT_ACK_GRACE_MS);
        }
        return;
      }
      if (
        status === "closed" &&
        reason !== null &&
        reason.kind === "fatalError"
      ) {
        finish({ kind: "fatal", reason }, true);
      }
      // `connecting` / `reconnecting` / a non-fatal close: the client keeps
      // retrying through the deadline - the host is likely still booting.
    });
  });
}

/**
 * Awaits the mint, but never past `boundMs`.
 *
 * The overall deadline has to bind this too: a host that acks `missing` near
 * the end of the budget would otherwise let the mint's own HTTP timeout run
 * `host install` well past the deadline this module advertises.
 *
 * Purely a pacing bound: outcome recording is `recordMintOutcome`'s job
 * (attached to the same promise before this is called), so a deadline here
 * abandons the WAIT, never the bookkeeping - and the abandoned request itself
 * is cancelled by the probe's abort on the way out.
 */
async function settleMint(
  mint: Promise<HostCredentialMintOutcome>,
  logger: ILogger,
  boundMs: number,
): Promise<void> {
  let timer: NodeJS.Timeout | null = null;
  const bound = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), boundMs);
  });
  try {
    // Handling the rejection inside the race (rather than around it) is what
    // keeps an abandoned mint's later failure from surfacing as an unhandled
    // rejection once we have stopped waiting on it.
    const settled = await Promise.race([
      mint.then(
        (): "settled" => "settled",
        (): "settled" => "settled",
      ),
      bound,
    ]);
    if (settled === "deadline") {
      logger.warn(
        "Host credential provisioning mint did not settle within the deadline",
        { boundMs },
      );
    }
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A delay whose timer can be cleared when it loses a race.
 *
 * `sleep()` is fine where the wait is always awaited to completion (the push
 * drain), but a losing arm of a `Promise.race` leaves its `setTimeout`
 * pending, and a pending timer keeps the Node event loop alive. The CLI sets
 * `process.exitCode` rather than calling `process.exit` (`runner/exit.ts`), so
 * that leak becomes a visible hang: the command sits there until the timer
 * fires.
 */
function cancelableDelay(ms: number): {
  readonly promise: Promise<void>;
  readonly cancel: () => void;
} {
  let handle: NodeJS.Timeout | null = null;
  const promise = new Promise<void>((resolve) => {
    handle = setTimeout(resolve, ms);
  });
  return {
    promise,
    cancel: (): void => {
      if (handle !== null) {
        clearTimeout(handle);
        handle = null;
      }
    },
  };
}
