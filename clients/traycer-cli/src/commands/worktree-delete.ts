import { isReleasedSignInRefusal } from "@traycer-clients/shared/host-transport/released-sign-on";
import {
  localTeamAdmissionCliError,
  namedTeamAdmissionCliError,
  waitedOutBeforeOpen,
} from "../internal/local-open-auth";
import {
  requireCliHostSession,
  type CliHostSession,
} from "../internal/cli-host-tokens";
import { runLocalStream, type LocalStreamDial } from "../internal/local-stream";
import {
  hostDoorRefusalCliError,
  refusalEndingCliError,
  signedOutCliError,
} from "../internal/host-door-words";
import type { HostTransportEndpoint } from "../../../shared/host-transport/host-messenger";
import { randomUUID } from "node:crypto";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  worktreeDeleteByPathServerFrameSchemaV13,
  type WorktreeDeleteOutputChannel,
} from "@traycer/protocol/host/worktree-delete-stream";
import type { WorktreeBusyHolders } from "@traycer/protocol/framework/worktree-busy-holders";
import type {
  WorktreeDeleteBatchOutputChannel,
  WorktreeDeleteBatchPhase,
  WorktreeDeleteDeclinedKind,
} from "@traycer/protocol/host/worktree-delete-batch-stream";
import { readDoorReason } from "@traycer/protocol/framework/door-reason";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { StreamSignInVerdict } from "@traycer/protocol/host-transport/stream-session";
import { readLeaseBearer } from "../../../shared/auth/bearer-source";
import { hostSignInKey } from "../../../shared/auth/host-token-source";
import { WsStreamClient } from "../../../shared/host-transport/ws-stream-client";
import { WorktreeDeleteBatchStreamClient } from "../../../shared/host-transport/worktree-delete-batch-stream-client";
import { createCliLocalStreamWebSocketFactory } from "../internal/cli-websocket";
import { DEFAULT_DIAL_TIMEOUT_MS } from "../../../shared/host-transport/transport-config";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
} from "../../../shared/host-transport/i-stream-session";
import { createCliHostCredentialMintFlow } from "../auth/host-credential-mint";
import { resolveHostAuth } from "../internal/host-auth";
import { FRAME_TIMEOUT_MS, resolveEndpoint } from "../internal/host-rpc";
import {
  isManagedSignIn,
  managedHostStopped,
  managedUnavailable,
  managedWaiting,
  readManagedHostCredential,
} from "../internal/managed-host-auth";
import {
  PROCESS_AGENT_ENVIRONMENT,
  readAgentCommandCredential,
} from "../internal/agent-session-capability";
import { isValidLocalHostWebsocketUrl } from "../host/pid-metadata";
import {
  encodeManagedCliOpen,
  MANAGED_CLI_NOT_AVAILABLE,
  MANAGED_CLI_RETRY,
  MANAGED_CLI_RPC_PATH,
  MANAGED_CLI_WAITING,
} from "@traycer/protocol/host/managed-cli-auth";
import { cliError, CLI_ERROR_CODES, type CliError } from "../runner/errors";
import type { CommandContext, CommandFn } from "../runner/runner";
import { writeStderr } from "../runner/std-write";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { worktreeDeleteDeclineMessage } from "@traycer-clients/shared/worktree/worktree-delete-decline-copy";
import { CLI_CLIENT_IDENTITY } from "../cli-version";
import {
  clientCompatibilityRecoveryHint,
  hostFloorRefusal,
} from "../host/compat-recovery";

// Stream timing knobs. A worktree delete is a one-shot: it runs a teardown script (which can be slow) then removes the
// worktree, so the ping/pong keepalive must outlast a quiet teardown. A fatal
// close ends the command - there is no forever-reconnect loop and no
// auth-refresh recovery (`auth: null`); a short-lived delete runs
// on the host-only token it holds, minted first when none usable is held
// (`runLocalStream`), or the probe with none. The exceptions come before any
// open is admitted: a sign-in verdict the gate withdraws
// (`deleteWithHostToken`), and a held token refused as expired
// (`runLocalStream`).
const OPEN_ACK_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 60_000;
const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;

/** How a delete ended: removed, or left in place (with the host's reason when it gave one). */
interface WorktreeDeleteOutcome {
  readonly deleted: boolean;
  readonly declined: WorktreeDeleteDeclinedKind | null;
}

export interface WorktreeDeleteCommandOpts {
  readonly worktreePath: string;
}

/**
 * `traycer worktree delete --path <p>` - drives the host's deletion pipeline
 * (busy-check -> teardown script -> `git worktree remove`). Teardown/remove
 * output is relayed live as it streams; the terminal frame carries the final
 * `deleted` flag, and a failure (busy path, unexpected host error) surfaces as
 * a clean non-zero CliError.
 *
 * On a host that has `worktree.deleteBatchByPath` this runs as a ONE-TARGET
 * command, so the CLI's delete queues on the same host-wide scheduler as every
 * other deletion and leaves the same completion notification behind. Older
 * hosts fall back to the released single-target stream.
 */
export function buildWorktreeDeleteCommand(
  opts: WorktreeDeleteCommandOpts,
): CommandFn {
  return async (ctx) => {
    // Sent as written: a folder name may end in whitespace, so only a blank
    // value is refused here and nothing is trimmed off a real one.
    const worktreePath = opts.worktreePath;
    if (worktreePath.trim().length === 0) {
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message: "traycer: worktree delete requires --path <worktree path>.",
        details: null,
        exitCode: 1,
      });
    }
    const { deleted, declined } = await runWorktreeDelete(worktreePath, ctx);
    return {
      // `declined` rides along only when the host named a reason, so the
      // shape every caller already reads is unchanged otherwise.
      data:
        declined === null
          ? { worktreePath, deleted }
          : { worktreePath, deleted, declined },
      // Output already streamed; add a confirmation for the human path
      // (dropped in JSON mode, where `data` carries the outcome). A worktree
      // left in place says why on the next line, in the approved wording the
      // GUI uses; one path per invocation, so the singular form is right.
      human: deleted
        ? `Removed worktree ${worktreePath}.`
        : `Host reported the worktree was not removed: ${worktreePath}.\n${worktreeDeleteDeclineMessage(declined, 1)}`,
      exitCode: deleted ? 0 : 1,
    };
  };
}

/**
 * Attempt the command stream first; fall back to the released single-target
 * stream only when the host proves it has no such method.
 *
 * The fallback is safe for a DESTRUCTIVE operation precisely because that
 * proof arrives from the openAck compatibility check, which runs before the
 * subscribe frame is sent - the host was never asked to delete anything, so
 * re-issuing the work on the older method cannot double it. Any other failure
 * mode (a drop, a fatal close, a host-side rejection) is reported, never
 * retried on the other method.
 *
 * Both attempts share one `WsStreamClient`: each session dials its own socket,
 * and an unsupported method disposes only that session.
 */
async function runWorktreeDelete(
  worktreePath: string,
  ctx: CommandContext,
): Promise<WorktreeDeleteOutcome> {
  if (isManagedSignIn()) return runManagedWorktreeDelete(worktreePath, ctx);
  const auth = await resolveHostAuth("required");
  if (auth === null) throw signedOutCliError();
  const endpoint = await resolveEndpoint();
  const session = await requireCliHostSession(auth, endpoint.hostId, null);
  try {
    return await deleteWithHostToken(
      worktreePath,
      ctx,
      endpoint,
      session,
      auth.authnBaseUrl,
    );
  } finally {
    session.dispose();
  }
}

/** The transport's user label for the managed open; it names no account. */
const MANAGED_CLI_STREAM_USER = "managed-cli";

/**
 * The same delete from this machine's own command line where sign-in is
 * managed (a sandbox's): the one-target command on the host's managed stream
 * door, opened with the host's own credential, as `/rpc` calls are. There is
 * no sign-in to mint, rotate or judge, so it dials once. A host without the
 * batch method has no managed stream door either, so nothing falls back to
 * the released stream.
 */
async function runManagedWorktreeDelete(
  worktreePath: string,
  ctx: CommandContext,
): Promise<WorktreeDeleteOutcome> {
  const endpoint = await resolveEndpoint();
  if (
    endpoint.websocketUrl === null ||
    !isValidLocalHostWebsocketUrl(endpoint.websocketUrl)
  )
    throw managedHostStopped();
  const stored = await readManagedHostCredential(endpoint, null);
  // On a team's machine the host acts for no person: the calling agent's own
  // chat is named by its session capability, as on the managed `/rpc` door.
  const agent =
    stored.identity.kind === "team"
      ? readAgentCommandCredential(PROCESS_AGENT_ENVIRONMENT)
      : null;
  const open = encodeManagedCliOpen({
    token: stored.token,
    taskCapability:
      agent?.kind === "capability"
        ? agent.capability.bearer.getBearerToken()
        : null,
  });
  const url = new URL(endpoint.websocketUrl);
  url.pathname = MANAGED_CLI_RPC_PATH;
  const managedEndpoint = { ...endpoint, websocketUrl: url.href };
  const door: {
    admitted: boolean;
    refusal: FatalErrorDetails | null;
  } = { admitted: false, refusal: null };
  const client = new WsStreamClient<HostStreamRpcRegistry>({
    registry: hostStreamRpcRegistry,
    hostId: endpoint.hostId,
    userId: MANAGED_CLI_STREAM_USER,
    endpoint: () => managedEndpoint,
    bearer: (hostId) =>
      hostId === endpoint.hostId
        ? {
            identity: { userId: MANAGED_CLI_STREAM_USER },
            getBearerToken: () => open,
          }
        : null,
    door: {
      admitted: () => {
        door.admitted = true;
        return () => {};
      },
      refused: (details) => {
        door.refusal = details;
      },
    },
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: createCliLocalStreamWebSocketFactory(),
    dialTimeoutMs: DEFAULT_DIAL_TIMEOUT_MS,
    openAckTimeoutMs: OPEN_ACK_TIMEOUT_MS,
    pingIntervalMs: PING_INTERVAL_MS,
    pongTimeoutMs: PONG_TIMEOUT_MS,
    initialBackoffMs: INITIAL_BACKOFF_MS,
    maxBackoffMs: MAX_BACKOFF_MS,
    clientIdentity: CLI_CLIENT_IDENTITY,
  });
  const managedClose = (details: FatalErrorDetails): CliError => {
    if (details.code === "VERB_NOT_ALLOWED")
      return managedNotAvailableCliError();
    const refusal = managedRefusalCliError(details);
    if (refusal === null)
      return fatalCloseToCliError(details, endpoint.hostVersion);
    // After an admitted open the delete may be running: the door's later
    // refusal of the credential says nothing about it.
    return door.admitted ? streamDroppedCliError() : refusal;
  };
  try {
    const attempt = await runDeleteCommand(
      worktreePath,
      ctx,
      client,
      (details) => Promise.resolve(managedClose(details)),
      managedClose,
      null,
    );
    if (attempt.kind !== "settled") throw managedDeleteUnreachableCliError();
    if (attempt.error === null)
      return { deleted: attempt.deleted, declined: attempt.declined };
    // No open was admitted, so the host started nothing: the worktree is
    // still there, and the door's last answer says why.
    if (!door.admitted)
      throw door.refusal === null
        ? managedDeleteUnreachableCliError()
        : managedClose(door.refusal);
    throw attempt.error;
  } finally {
    client.close("worktree-delete-settled");
  }
}

/** The managed door's refusals of the credential, in this machine's managed sign-in lines. */
function managedRefusalCliError(details: FatalErrorDetails): CliError | null {
  if (details.reason === MANAGED_CLI_WAITING) return managedWaiting();
  if (details.reason === MANAGED_CLI_RETRY) return managedUnavailable(true);
  if (details.code === "UNAUTHORIZED") return managedUnavailable(false);
  return null;
}

/** The host's policy refused the delete before it started. */
function managedNotAvailableCliError(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.AUTH_REJECTED,
    message: MANAGED_CLI_NOT_AVAILABLE,
    details: null,
    exitCode: 1,
  });
}

/** The managed stream door never answered: nothing was started. */
function managedDeleteUnreachableCliError(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_UNREACHABLE,
    message:
      "traycer: worktree delete could not reach Traycer on this machine - the worktree was not removed. Update Traycer on this machine if it is out of date, then retry.",
    details: null,
    exitCode: 1,
  });
}

/**
 * A stream's fatal close that names a judged sign-in ends nothing until the
 * gate has judged it again after the close, reading the stored sign-in first.
 * Still the stored one and still rejected: the command ends with the close's
 * own words. Another sign-in stored, one this run has not had judged, and no
 * open of this run admitted: nothing was sent, so the delete is dialed again
 * on that sign-in. The redials are bounded by the distinct sign-ins stored,
 * never by a count or a delay.
 */
async function deleteWithHostToken(
  worktreePath: string,
  ctx: CommandContext,
  endpoint: HostTransportEndpoint,
  session: CliHostSession,
  authnBaseUrl: string,
): Promise<WorktreeDeleteOutcome> {
  const judged = new Set<string>();
  for (;;) {
    const outcome = await deleteOnStoredSignIn(
      worktreePath,
      ctx,
      endpoint,
      session,
      authnBaseUrl,
      judged,
    );
    if (outcome !== null) return outcome;
  }
}

/** One dial of the delete; `null` when a withdrawn sign-in verdict asks for another. */
function deleteOnStoredSignIn(
  worktreePath: string,
  ctx: CommandContext,
  endpoint: HostTransportEndpoint,
  session: CliHostSession,
  authnBaseUrl: string,
  judged: Set<string>,
): Promise<WorktreeDeleteOutcome | null> {
  const lease = session.signInLease;
  const tokens = session.tokens;
  const hostId = endpoint.hostId;
  const provisioning = new AbortController();
  return runLocalStream({
    tokens,
    // The host this endpoint already resolves to. Safe even where `endpoint` is
    // re-resolved later in the run: the seed is consulted only before this
    // client's first handshake, which is while this id is still the current
    // one, and the latch closes it for good after that.
    hostId,
    options: {
      registry: hostStreamRpcRegistry,
      endpoint: () => endpoint,
      releasedSignOn: session.releasedSignOn,
      userId: session.bearer.identity.userId,
      clock: null,
      // Provisioning rides along here too. It used to be opted out because a
      // one-shot command must not interrupt with an email-OTP challenge; now that
      // the mint is silent there is nothing to interrupt, and only a host that
      // reports `missing` triggers it - a host that already holds a credential is
      // left alone.
      hostCredentialMint: createCliHostCredentialMintFlow({
        authnBaseUrl,
        // Read through the lease each time rather than capturing `auth.token`: a
        // rotation during the delete must not leave the mint on a dead bearer.
        bearer: () => readLeaseBearer(lease),
        diag: (message) => relayStatus(ctx, message),
        signal: provisioning.signal,
        unavailableNote:
          "continuing without a host credential — it will stop working when this connection ends.",
        onUnauthorized: null,
      }),
      // Provisioning here is opportunistic; adoption is never verified.
      onHostCredentialState: null,
      // The CLI has no selection authority to feed: it holds no lease
      // state and never fails a window over.
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: createCliLocalStreamWebSocketFactory(),
      dialTimeoutMs: DEFAULT_DIAL_TIMEOUT_MS,
      openAckTimeoutMs: OPEN_ACK_TIMEOUT_MS,
      pingIntervalMs: PING_INTERVAL_MS,
      pongTimeoutMs: PONG_TIMEOUT_MS,
      initialBackoffMs: INITIAL_BACKOFF_MS,
      maxBackoffMs: MAX_BACKOFF_MS,
      clientIdentity: CLI_CLIENT_IDENTITY,
    },
    // The command's pre-open limit, from the first dial: past it, nothing new
    // is started, and the dial ends as a wait before the first open does.
    limit: {
      span: { kind: "from-first-dial", ms: FRAME_TIMEOUT_MS },
      ended: (refusal) => Promise.reject(preOpenWaitExpiredCliError(refusal)),
    },
    refused: (ending) => Promise.reject(refusalEndingCliError(ending)),
    run: (client, dial) =>
      deleteOnClient(
        worktreePath,
        ctx,
        client,
        dial,
        endpoint,
        session,
        judged,
      ),
  }).finally(() => provisioning.abort());
}

/** The delete on one dial's client: the batch command, else the legacy stream. */
async function deleteOnClient(
  worktreePath: string,
  ctx: CommandContext,
  client: WsStreamClient<HostStreamRpcRegistry>,
  dial: LocalStreamDial,
  endpoint: HostTransportEndpoint,
  session: CliHostSession,
  judged: Set<string>,
): Promise<WorktreeDeleteOutcome | null> {
  const { hostId, hostVersion } = endpoint;
  const lease = session.signInLease;
  const tokens = session.tokens;
  let admitted = false;
  // Once an open is admitted the delete may be running: the gate's line and
  // a withdrawn verdict no longer end it or dial it again.
  dial.onAdmitted(() => {
    admitted = true;
  });
  const ended: { error: CliError | null } = { error: null };
  // After an admitted open the delete may be running: the host-only token's
  // end says nothing about it, nor about the sign-in.
  const fatalClose = (details: FatalErrorDetails): CliError =>
    admitted && readDoorReason(details.doorReason) === "token_expired"
      ? streamDroppedCliError()
      : fatalCloseToCliError(details, hostVersion);

  // A mint refusal that ends the command ends it with the gate's line, decided
  // in the same turn as the close, while the host has admitted no open of it.
  // Once one was, the delete may be running, and its own answer ends the
  // command.
  const stopRefusals = tokens.onRefusalEndingCommand((evidence) => {
    if (evidence.hostId !== hostId || admitted || ended.error !== null) return;
    void tokens.refusalEndingCommandNow(hostId).then((ending) => {
      if (ending === null || admitted || ended.error !== null) return;
      ended.error = refusalEndingCliError(ending);
      client.close("host-token-refused");
    });
  });
  // A verdict is named only by a close that ends a refused open, so no open
  // of this dial was admitted when it arrives: after an admission a refused
  // open needs a redial, and a reconnect already ended the command as a drop.
  // The `admitted` read keeps that a precondition of dialing again, so a
  // delete the host may be running is never sent twice.
  const judgeClose = async (
    details: FatalErrorDetails,
    verdict: StreamSignInVerdict,
  ): Promise<CliError | "redial"> => {
    judged.add(verdict.signIn);
    // A read that fails leaves the verdict standing, as the close gave it.
    const rejection = await tokens
      .signInRejectionNow({ signIn: verdict.signIn, order: null })
      .catch(() => "unread" as const);
    if (rejection !== null) return fatalCloseToCliError(details, hostVersion);
    const stored = hostSignInKey(readLeaseBearer(lease));
    if (stored === null) return signedOutCliError();
    return !admitted && !judged.has(stored)
      ? "redial"
      : streamDroppedCliError();
  };
  try {
    const attempt = await runDeleteCommand(
      worktreePath,
      ctx,
      client,
      judgeClose,
      fatalClose,
      dial.redial ? dial.endsAt : null,
    );
    if (ended.error !== null) throw ended.error;
    if (attempt.kind === "redial") {
      client.close("worktree-delete-redial");
      return null;
    }
    if (attempt.kind === "settled") {
      client.close("worktree-delete-settled");
      if (attempt.error !== null) throw attempt.error;
      return { deleted: attempt.deleted, declined: attempt.declined };
    }
    // The batch probe's open was admitted, but that host has no batch method
    // and ran nothing. The legacy stream dials its own open, and only that
    // open's admission can have started its delete. On a second dial, a limit
    // that has passed starts no delete; the first keeps its own timers.
    admitted = false;
    if (dial.redial && Date.now() >= dial.endsAt) {
      client.close("worktree-delete-settled");
      throw preOpenWaitExpiredCliError(null);
    }
    const deleted = await runLegacyDeleteStream(
      worktreePath,
      ctx,
      client,
      judgeClose,
      fatalClose,
      dial.redial ? dial.endsAt : null,
    )
      .catch((error: unknown) => {
        throw ended.error ?? error;
      })
      .finally(() => {
        client.close("worktree-delete-settled");
      });
    if (deleted === "redial") return null;
    // The released single-target stream cannot say why.
    return { deleted, declined: null };
  } finally {
    stopRefusals();
  }
}

/**
 * Before a stream's first `open`, a `reconnecting` is the stream finding its
 * credential: a released host's bare refusal before the sign-in, the probe, an
 * owner's invitation, a host-only token still being minted, or a retryable
 * refusal the stream redials (`waitedOutBeforeOpen`). Nothing was sent, so
 * nothing can be sent twice, and it is waited out for at most the CLI's
 * response deadline; past it, `expired` ends the command with the last retry
 * cause, or as a drop when there was none. After the first `open` nothing is
 * waited out. A second dial after a refused expired token is bounded from its
 * start by the end of the command's limit (`endsAt`).
 */
function preOpenCredentialWait(
  expired: (lastRetryCause: FatalErrorDetails | null) => void,
  endsAt: number | null,
): {
  /** Every status the stream reports, so the first `open` is seen. */
  readonly saw: (status: StreamConnectionStatus) => void;
  /** Whether this status is waited out rather than ending the command. */
  readonly waits: (
    status: StreamConnectionStatus,
    retryCause: FatalErrorDetails | null,
  ) => boolean;
  readonly end: () => void;
} {
  let opened = false;
  let lastRetryCause: FatalErrorDetails | null = null;
  let bound: NodeJS.Timeout | null =
    endsAt === null
      ? null
      : setTimeout(
          () => expired(lastRetryCause),
          Math.max(0, endsAt - Date.now()),
        );
  const end = (): void => {
    if (bound !== null) clearTimeout(bound);
    bound = null;
  };
  return {
    saw: (status) => {
      if (status !== "open") return;
      opened = true;
      end();
    },
    waits: (status, retryCause) => {
      if (
        opened ||
        status !== "reconnecting" ||
        !waitedOutBeforeOpen(retryCause)
      )
        return false;
      if (retryCause !== null) lastRetryCause = retryCause;
      bound ??= setTimeout(() => expired(lastRetryCause), FRAME_TIMEOUT_MS);
      return true;
    },
    end,
  };
}

/** The end of a wait before the first open: the last retry cause's line, else a drop. */
function preOpenWaitExpiredCliError(
  lastRetryCause: FatalErrorDetails | null,
): CliError {
  return (
    (lastRetryCause === null
      ? null
      : localTeamAdmissionCliError(lastRetryCause)) ?? streamDroppedCliError()
  );
}

type DeleteAttempt =
  | {
      readonly kind: "settled";
      readonly deleted: boolean;
      readonly declined: WorktreeDeleteDeclinedKind | null;
      readonly error: CliError | null;
    }
  /** This host has no `worktree.deleteBatchByPath`, and ran nothing. */
  | { readonly kind: "unsupported" }
  /** A sign-in verdict withdrawn before any open was admitted: dial again. */
  | { readonly kind: "redial" };

/** The gate's judgement of a fatal close's sign-in verdict, after the close. */
type CloseVerdictJudge = (
  details: FatalErrorDetails,
  verdict: StreamSignInVerdict,
) => Promise<CliError | "redial">;

/**
 * Run the delete as a one-target `worktree.deleteBatchByPath` command.
 *
 * The command id is minted here, once per invocation. `WorktreeDeleteBatchStreamClient`
 * turns that into the replay-safe pair: it subscribes in `start` mode and, if
 * that session drops after reaching the host, re-opens in `observe` mode - so
 * the transport's automatic re-subscription can never re-execute the delete.
 *
 * This CLI then goes further and refuses to wait through a reconnect at all. A
 * one-shot command that silently blocks while a host comes back is the wrong
 * shape for a script, and the honest answer to a drop is the same as it always
 * was: the worktree may or may not be gone, go look. Nothing is replayed
 * either way.
 */
function runDeleteCommand(
  worktreePath: string,
  ctx: CommandContext,
  client: WsStreamClient<HostStreamRpcRegistry>,
  judgeClose: CloseVerdictJudge,
  fatalClose: (details: FatalErrorDetails) => CliError,
  endsAt: number | null,
): Promise<DeleteAttempt> {
  return new Promise<DeleteAttempt>((resolve) => {
    let settled = false;
    const holder: { command: WorktreeDeleteBatchStreamClient | null } = {
      command: null,
    };
    const finish = (attempt: DeleteAttempt): void => {
      if (settled) return;
      settled = true;
      preOpen.end();
      holder.command?.close();
      resolve(attempt);
    };
    const preOpen = preOpenCredentialWait(
      (lastRetryCause) =>
        finish({
          kind: "settled",
          deleted: false,
          declined: null,
          error: preOpenWaitExpiredCliError(lastRetryCause),
        }),
      endsAt,
    );
    const command = new WorktreeDeleteBatchStreamClient({
      wsStreamClient: client,
      commandId: randomUUID(),
      source: "cli",
      epicId: undefined,
      targets: [{ worktreePath, scripts: null }],
      callbacks: {
        onTargetStarted: (_worktreePath, hasTeardown) =>
          relayStatus(
            ctx,
            hasTeardown
              ? "starting delete (running teardown script)"
              : "starting delete",
          ),
        onTargetPhase: (_worktreePath, phase: WorktreeDeleteBatchPhase) =>
          relayStatus(ctx, `phase: ${phase}`),
        onTargetOutput: (
          _worktreePath,
          channel: WorktreeDeleteBatchOutputChannel,
          chunk,
        ) => relayOutput(ctx, channel, chunk),
        onTargetComplete: (_worktreePath, deleted, declined) =>
          finish({
            kind: "settled",
            deleted,
            declined: declined ?? null,
            error: null,
          }),
        onTargetFailed: (_worktreePath, reason, { holders, code }) =>
          finish({
            kind: "settled",
            deleted: false,
            declined: null,
            error: deleteFailedCliError(reason, holders ?? null, code),
          }),
        // With one target this normally arrives after its terminal frame and
        // is a no-op under the settled guard. It matters when it does NOT: an
        // observer that attached to an already-settled command is told only
        // how the COMMAND ended, and the counts are then the whole answer.
        onCommandComplete: (counts) =>
          finish({
            kind: "settled",
            deleted: counts.deletedCount === 1,
            declined: null,
            error: null,
          }),
        onCommandFailed: (reason) =>
          finish({
            kind: "settled",
            deleted: false,
            declined: null,
            error: deleteFailedCliError(reason, null, undefined),
          }),
        onUnsupported: () => finish({ kind: "unsupported" }),
        // Statuses decide; backoff adds nothing here.
        onBackoffEntered: () => {},
        onConnectionStatus: ({ status, reason, retryCause }) => {
          preOpen.saw(status);
          if (status === "connecting" || status === "open") return;
          if (preOpen.waits(status, retryCause)) return;
          const admissionError = retryCause
            ? localTeamAdmissionCliError(retryCause)
            : null;
          if (admissionError !== null) {
            finish({
              kind: "settled",
              deleted: false,
              declined: null,
              error: admissionError,
            });
            return;
          }
          if (
            status === "closed" &&
            reason !== null &&
            reason.kind === "fatalError"
          ) {
            const verdict = reason.signInVerdict;
            if (verdict !== null) {
              void judgeClose(reason.details, verdict).then((answer) =>
                finish(
                  answer === "redial"
                    ? { kind: "redial" }
                    : {
                        kind: "settled",
                        deleted: false,
                        declined: null,
                        error: answer,
                      },
                ),
              );
              return;
            }
            finish({
              kind: "settled",
              deleted: false,
              declined: null,
              error: fatalClose(reason.details),
            });
            return;
          }
          finish({
            kind: "settled",
            deleted: false,
            declined: null,
            error: streamDroppedCliError(),
          });
        },
      },
    });
    holder.command = command;
    // A callback can settle DURING construction (the compatibility check is
    // not contractually async), which would leave the transport open with
    // nobody holding it.
    if (settled) command.close();
  });
}

/**
 * Older-host path: the released single-target `worktree.deleteByPath@1.0`
 * stream, unchanged. Resolves with the final `deleted` flag on the terminal
 * `complete` frame; rejects with a CliError on a `failed` frame (the host's
 * reason is preserved) or a fatal stream close.
 */
async function runLegacyDeleteStream(
  worktreePath: string,
  ctx: CommandContext,
  client: WsStreamClient<HostStreamRpcRegistry>,
  judgeClose: CloseVerdictJudge,
  fatalClose: (details: FatalErrorDetails) => CliError,
  endsAt: number | null,
): Promise<boolean | "redial"> {
  return new Promise<boolean | "redial">((resolve, reject) => {
    let settled = false;
    const session = client.subscribe("worktree.deleteByPath", {
      worktreePath,
      scripts: null,
    });
    // Tear the session down on any terminal outcome; the caller closes the
    // client (an open socket keeps the event loop alive).
    const finish = (act: () => void): void => {
      if (settled) return;
      settled = true;
      preOpen.end();
      session.close();
      act();
    };
    const preOpen = preOpenCredentialWait(
      (lastRetryCause) =>
        finish(() => reject(preOpenWaitExpiredCliError(lastRetryCause))),
      endsAt,
    );
    session.onServerFrame((envelope) => {
      // The CANONICAL v1.3 frame, not a frozen earlier schema. v1.1 added
      // `holders` to the `failed` arm; v1.2 added optional `code` and
      // `holdersRevision`; v1.3 lets a chat-turn holder carry `chatTier`.
      // Those fields are optional-with-catch so an older envelope still
      // parses, and a stale earlier decode would silently drop the newer
      // fields instead of failing.
      const parsed =
        worktreeDeleteByPathServerFrameSchemaV13.safeParse(envelope);
      if (!parsed.success) return;
      const frame = parsed.data;
      switch (frame.kind) {
        case "started":
          relayStatus(
            ctx,
            frame.hasTeardown
              ? "starting delete (running teardown script)"
              : "starting delete",
          );
          return;
        case "phase":
          relayStatus(ctx, `phase: ${frame.phase}`);
          return;
        case "output":
          relayOutput(ctx, frame.channel, frame.chunk);
          return;
        case "complete":
          finish(() => resolve(frame.deleted));
          return;
        case "failed":
          finish(() =>
            reject(
              deleteFailedCliError(
                frame.reason,
                frame.holders ?? null,
                frame.code === "WORKTREE_BUSY" ? frame.code : undefined,
              ),
            ),
          );
          return;
        case "pong":
          return;
      }
    });
    session.onStatusChange(
      (
        status: StreamConnectionStatus,
        reason: StreamCloseReason | null,
        retryCause: FatalErrorDetails | null,
      ) => {
        // The initial dial (`connecting`) and a healthy connection (`open`) are
        // normal, and so is a `reconnecting` before the first `open`: nothing
        // was sent yet (see `preOpenCredentialWait`). Everything else is a
        // drop. For this one-shot DESTRUCTIVE command a drop before an
        // application terminal frame (`complete` / `failed`) must be terminal:
        // the shared client would otherwise reconnect and RE-SEND
        // `worktree.deleteByPath`, re-entering the host's delete pipeline. So
        // any other `reconnecting`/`closed` transition (before `finish` has
        // run) fails the command with no resubscribe.
        preOpen.saw(status);
        if (status === "connecting" || status === "open") {
          return;
        }
        if (preOpen.waits(status, retryCause)) return;
        const admissionError = retryCause
          ? localTeamAdmissionCliError(retryCause)
          : null;
        if (admissionError !== null) {
          finish(() => reject(admissionError));
          return;
        }
        if (
          status === "closed" &&
          reason !== null &&
          reason.kind === "fatalError"
        ) {
          const verdict = reason.signInVerdict;
          if (verdict !== null) {
            void judgeClose(reason.details, verdict).then((answer) =>
              finish(() =>
                answer === "redial" ? resolve("redial") : reject(answer),
              ),
            );
            return;
          }
          finish(() => reject(fatalClose(reason.details)));
          return;
        }
        // `reconnecting`, or a non-fatal `closed` that isn't our own
        // `finish()`-driven caller close (the latter is a no-op under the
        // `settled` guard).
        finish(() => reject(streamDroppedCliError()));
      },
    );
  });
}

/**
 * Relay a lifecycle line (started / phase). In JSON mode it rides the NDJSON
 * `progress` channel so stdout stays parseable; in human mode it goes to
 * stderr, keeping stdout for the teardown output itself.
 */
/**
 * Reads the lease without letting a signed-out lease throw. Only the released
 * signal maps to null - any other lease failure is a real bug and must not be
 * masked into "no credential, carry on".
 */

function relayStatus(ctx: CommandContext, message: string): void {
  if (ctx.runtime.json) {
    ctx.progress({
      stage: "worktree-delete",
      message,
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    return;
  }
  writeStderr(`[traycer worktree delete] ${message}\n`);
}

/**
 * Relay a teardown/remove output chunk as it streams. In JSON mode each chunk
 * becomes a `progress` event (stdout must stay newline-delimited JSON); in
 * human mode the raw chunk is written straight through on its own channel.
 */
function relayOutput(
  ctx: CommandContext,
  channel: WorktreeDeleteOutputChannel | WorktreeDeleteBatchOutputChannel,
  chunk: string,
): void {
  if (ctx.runtime.json) {
    ctx.progress({
      stage: `worktree-delete:${channel}`,
      message: chunk,
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    return;
  }
  const sink = channel === "stderr" ? process.stderr : process.stdout;
  sink.write(chunk);
}

/** The host reported this delete as failed, with a displayable reason. */
/**
 * `holders` is the host's typed inventory of what still holds the worktree,
 * present only on a busy refusal from a v1.1+ host (`null` otherwise). It rides
 * `details` so `--json` callers get the structured list, and the human message
 * names the holders rather than leaving "worktree is busy" for the user to
 * investigate by hand.
 *
 * `code` is the host's typed `WORKTREE_BUSY` refusal when it sent one. It, not
 * the prose `reason` (which carries the person's absolute worktree path),
 * decides that this is the expected busy outcome rather than a failure.
 */
function deleteFailedCliError(
  reason: string,
  holders: Readonly<WorktreeBusyHolders> | null,
  code: "WORKTREE_BUSY" | undefined,
): CliError {
  const named =
    holders === null || holders.length === 0
      ? ""
      : ` Held by ${holders.map((holder) => holder.label).join(", ")}.`;
  return cliError({
    code:
      code === "WORKTREE_BUSY"
        ? CLI_ERROR_CODES.WORKTREE_BUSY
        : CLI_ERROR_CODES.UNEXPECTED,
    message: `traycer: worktree delete failed - ${reason}${named}`,
    details: holders === null ? null : { holders },
    exitCode: 1,
  });
}

/**
 * A recoverable transport drop (socket close, dial/openAck timeout, missed
 * pong, malformed frame) arrived before the host sent a terminal frame. We
 * stop here rather than waiting the host out. The message is deliberately
 * honest about the destructive uncertainty: the worktree may or may not have
 * been removed, and nothing is replayed to find out.
 */
function streamDroppedCliError(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.UNEXPECTED,
    message:
      "traycer: worktree delete stream dropped before the host reported a result - the worktree may or may not have been removed. Run `traycer worktree list` to check, then retry if needed.",
    details: null,
    exitCode: 1,
  });
}

/**
 * Map a fatal stream close to a stable CliError. A released host's refusal of
 * this person's sign-in keeps the released CLI's line (the `UNAUTHORIZED` arm
 * below), and a current team host's refusal naming its reason keeps the team
 * sentence. Then a refusal by the host's door decides, by its reason
 * (`hostDoorRefusalCliError`). No sign-in is
 * refreshed while this one-shot runs (`auth: null`), so nothing here knows the
 * machine to be signed out, and no arm gives sign-in advice. Then, by code: a
 * credential rejected, a protocol skew (`HOST_INCOMPATIBLE`), and anything
 * else unexpected.
 *
 * A host that simply lacks the newer method never reaches here - that is an
 * `onUnsupported` hand-off to the released stream, not a failure.
 *
 * Exported for its own suite: the message this builds is the ONLY thing a CLI
 * user sees when a worktree-delete stream is fatally closed, and its epoch arm
 * is a sentence that has to not contradict the host's own reason. Driving that
 * through the whole stream harness would test the harness.
 */
export function fatalCloseToCliError(
  details: FatalErrorDetails,
  hostVersion: string | null | undefined,
): CliError {
  const floorError = hostFloorRefusal(details.code, hostVersion);
  if (floorError !== null) return floorError;
  if (isReleasedSignInRefusal(details)) return fatalCloseByCode(details);
  return (
    namedTeamAdmissionCliError(details) ??
    hostDoorRefusalCliError(details, null, () => fatalCloseByCode(details)) ??
    localTeamAdmissionCliError(details) ??
    fatalCloseByCode(details)
  );
}

function fatalCloseByCode(details: FatalErrorDetails): CliError {
  if (details.code === "UNAUTHORIZED") {
    return cliError({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message:
        "traycer: host rejected the credential for worktree delete - run `traycer login` and retry.",
      details: null,
      exitCode: 1,
    });
  }
  if (
    details.code === "INCOMPATIBLE" ||
    details.code === "DOWNGRADE_UNSUPPORTED"
  ) {
    // AN EPOCH REJECTION MUST NOT GET THE GENERIC TAIL. The host's own reason
    // on that path says, verbatim, "Updating the host again will not help" -
    // and the generic tail then says "update the host or CLI", in the same
    // sentence. The user is told two opposite things and the wrong one is
    // actionable.
    //
    // The structured hint replaces the tail rather than adding to it: it
    // already names the observed version, the required generation and the
    // build to install, which is strictly more than "the versions do not
    // match". The generic tail stays for every OTHER incompatibility, where
    // either side genuinely may be the stale one.
    const epochHint = clientCompatibilityRecoveryHint(
      details.clientCompatibilityRequirement ?? null,
    );
    return cliError({
      code: CLI_ERROR_CODES.HOST_INCOMPATIBLE,
      message:
        epochHint === null
          ? `traycer: ${details.reason} - update the host or CLI so their worktree delete versions match.`
          : `traycer: ${details.reason} - ${epochHint}.`,
      details: null,
      exitCode: 1,
    });
  }
  return cliError({
    code: CLI_ERROR_CODES.UNEXPECTED,
    message: `traycer: worktree delete stream closed - ${details.reason}`,
    details: null,
    exitCode: 1,
  });
}
