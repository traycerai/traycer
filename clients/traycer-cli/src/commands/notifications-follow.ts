import { setTimeout as sleep } from "node:timers/promises";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { backoffFor } from "@traycer/protocol/host-transport/backoff";
import {
  HOST_NOTIFICATION_CATEGORIES,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV114,
  hostNotificationSeveritySchema,
  type HostNotificationsCloudFeedRowV114,
} from "@traycer/protocol/host/notifications/contracts";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { readLeaseBearer } from "../../../shared/auth/bearer-source";
import type { StreamCloseReason } from "../../../shared/host-transport/i-stream-session";
import { DEFAULT_DIAL_TIMEOUT_MS } from "../../../shared/host-transport/transport-config";
import type { WsStreamClient } from "../../../shared/host-transport/ws-stream-client";
import { createCliHostCredentialMintFlow } from "../auth/host-credential-mint";
import { CLI_CLIENT_IDENTITY } from "../cli-version";
import { config } from "../config";
import {
  clientCompatibilityRecoveryHint,
  hostFloorRefusal,
} from "../host/compat-recovery";
import { readHostPidMetadata } from "../host/pid-metadata";
import {
  readEpicId,
  readShellEpicId,
  readShellId,
} from "../internal/agent-context";
import {
  PROCESS_AGENT_ENVIRONMENT,
  readAgentCommandCredential,
} from "../internal/agent-session-capability";
import {
  observeHostInstance,
  requireCliHostSession,
  type CliHostTokens,
} from "../internal/cli-host-tokens";
import { createCliLocalStreamWebSocketFactory } from "../internal/cli-websocket";
import { resolveHostAuth, type HostAuth } from "../internal/host-auth";
import {
  hostDoorRefusalCliError,
  hostDoorRefusalKind,
  refusalEndingCliError,
  signedOutCliError,
  signInRejectedCliError,
} from "../internal/host-door-words";
import { FRAME_TIMEOUT_MS, resolveEndpoint } from "../internal/host-rpc";
import {
  isNamedTeamMembershipRefusal,
  localTeamAdmissionCliError,
  waitedOutBeforeOpen,
} from "../internal/local-open-auth";
import { runLocalStream, type LocalStreamDial } from "../internal/local-stream";
import { isManagedSignIn } from "../internal/managed-host-auth";
import {
  notificationLines,
  type NotificationFilter,
} from "../internal/notification-lines";
import { errorFromUnknown, type ILogger } from "../logger";
import {
  CliError,
  cliError,
  CLI_ERROR_CODES,
  type CliErrorCode,
} from "../runner/errors";
import { keepConsoleInLog } from "../runner/output";
import type { CommandFn } from "../runner/runner";
import {
  flushStdio,
  stdoutReaderClosed,
  writeStdoutDelivered,
} from "../runner/std-write";
import {
  notificationCursorPath,
  readNotificationCursor,
  writeNotificationCursor,
  type NotificationCursorKey,
} from "../store/notification-cursors";
import { cliNotificationCursorsDir } from "../store/paths";

const FEED_METHOD = "host.notifications.cloudFeed.subscribe";

type FeedClose = Extract<StreamCloseReason, { readonly kind: "fatalError" }>;

const OPEN_ACK_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 60_000;
/** Between two dials, and between the transport's own tries within one. */
const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;

export interface NotificationsFollowOpts {
  /** As typed: each value may name several, separated by commas. */
  readonly kinds: readonly string[];
  readonly categories: readonly string[];
  readonly unread: boolean;
  readonly includeOwnTask: boolean;
  readonly cursor: string | null;
}

/**
 * `traycer notifications follow` - prints the signed-in person's notifications
 * as they arrive, one JSON line each, until it is stopped. Made for a watched
 * shell, where every line on stdout or stderr reaches the agent, so a dropped
 * connection is dialed again without a word.
 */
export function buildNotificationsFollowCommand(
  opts: NotificationsFollowOpts,
): CommandFn {
  return async (ctx) => {
    const filter: NotificationFilter = {
      kinds: namedValues(
        "--kind",
        opts.kinds,
        hostNotificationSeveritySchema.options,
      ),
      categories: namedValues(
        "--category",
        opts.categories,
        HOST_NOTIFICATION_CATEGORIES,
      ),
      unreadOnly: opts.unread,
      excludedTaskId: opts.includeOwnTask ? null : readShellEpicId(),
    };
    const cursor = cursorKey(opts.cursor);
    refuseInAgentSession();
    if (isManagedSignIn()) throw notServedCliError();

    const { logger } = ctx.runtime;
    keepConsoleInLog(logger);
    const interrupted = new AbortController();
    const interrupt = (): void => interrupted.abort();
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    const undelivered = new AbortController();
    // The failed write itself ends the watch; unclaimed, the stream's own
    // error would be reported as a crash.
    const claimed = (): void => undefined;
    process.stdout.on("error", claimed);
    try {
      await followFeed({
        filter,
        cursor,
        logger,
        undelivered,
        stop: AbortSignal.any([
          interrupted.signal,
          stdoutReaderClosed(),
          undelivered.signal,
        ]),
      });
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
      process.stdout.off("error", claimed);
    }
    undelivered.signal.throwIfAborted();
    return { data: null, human: null, exitCode: 0 };
  };
}

function namedValues<Name extends string>(
  flag: string,
  typed: readonly string[],
  names: readonly Name[],
): ReadonlySet<Name> | null {
  if (typed.length === 0) return null;
  return new Set(
    typed
      .flatMap((value) => value.split(","))
      .map((value) => {
        const name = names.find((candidate) => candidate === value.trim());
        if (name === undefined)
          throw failure(
            CLI_ERROR_CODES.INVALID_ARGUMENT,
            `notifications follow: ${flag} takes ${names.join(", ")}, not "${value.trim()}".`,
          );
        return name;
      }),
  );
}

/** `--cursor` as typed, else the Traycer shell this runs in, which keeps its own place. */
function cursorKey(name: string | null): NotificationCursorKey | null {
  if (name === null) {
    const shellId = readShellId();
    return shellId === null ? null : { kind: "shell", value: shellId };
  }
  if (name.trim().length === 0)
    throw failure(
      CLI_ERROR_CODES.INVALID_ARGUMENT,
      "notifications follow: --cursor needs a name.",
    );
  return { kind: "name", value: name };
}

/** The feed is the person's: an agent's session must not reach for their sign-in. */
function refuseInAgentSession(): void {
  if (
    readEpicId(null) === null &&
    readAgentCommandCredential(PROCESS_AGENT_ENVIRONMENT).kind ===
      "outside-agent-session"
  )
    return;
  throw failure(
    CLI_ERROR_CODES.INVALID_ARGUMENT,
    "notifications follow does not run inside an agent session. Start it with the traycer_run_shell tool.",
  );
}

interface FeedWatch {
  readonly filter: NotificationFilter;
  readonly cursor: NotificationCursorKey | null;
  readonly logger: ILogger;
  /** Aborted, with the error to end on, when stdout could not take a line. */
  readonly undelivered: AbortController;
  readonly stop: AbortSignal;
}

/** Dials the feed again after every drop, until `stop` or an error no dial can clear. */
async function followFeed(watch: FeedWatch): Promise<void> {
  const { logger, stop } = watch;
  let account: {
    readonly userId: string;
    readonly printer: FeedPrinter;
  } | null = null;
  // A shell the host relaunches can dial before the host answers. Anyone else's
  // first dial reports why it failed instead of waiting in silence.
  let patient = readShellId() !== null;
  let failures = 0;
  try {
    while (!stop.aborted) {
      const auth = await resolveHostAuth("required");
      if (auth === null) throw signedOutCliError();
      account ??= {
        userId: auth.userId,
        printer: await openFeedPrinter(auth.userId, watch),
      };
      if (account.userId !== auth.userId)
        throw failure(
          CLI_ERROR_CODES.AUTH_REJECTED,
          "another account signed in on this computer. Run notifications follow again to follow its notifications.",
        );
      const { printer } = account;
      const dropped = await dialFeed(auth, watch, (rows) => {
        patient = true;
        failures = 0;
        printer.take(rows);
      });
      if (stop.aborted) break;
      if (!patient) throw dropped;
      logger.info("Notification feed dropped; dialing again", {
        reason: dropped.message,
        failures,
      });
      // An aborted wait is the stop, which the loop reads next.
      await sleep(
        backoffFor(failures, INITIAL_BACKOFF_MS, MAX_BACKOFF_MS),
        undefined,
        { signal: stop },
      ).catch(() => undefined);
      failures += 1;
    }
  } catch (error) {
    if (!stop.aborted) throw error;
  } finally {
    await account?.printer.settled();
  }
}

interface FeedPrinter {
  /** Prints what `rows`, the whole feed as it stands, has that was not there before. */
  readonly take: (rows: readonly HostNotificationsCloudFeedRowV114[]) => void;
  /** Once all that was taken is out and recorded, or its reader stopped taking it. */
  readonly settled: () => Promise<void>;
}

/**
 * The record is written only after its lines have left the process, so a watch
 * that dies in between prints them again rather than losing them.
 */
async function openFeedPrinter(
  userId: string,
  { cursor, filter, logger, undelivered, stop }: FeedWatch,
): Promise<FeedPrinter> {
  const path =
    cursor === null
      ? null
      : notificationCursorPath(
          cliNotificationCursorsDir(config.environment),
          userId,
          cursor,
        );
  let seen = path === null ? null : await readNotificationCursor(path);
  // The last save failed, so the next frame saves even if it adds nothing.
  let unsaved = false;
  let writing = false;
  let tail = Promise.resolve();

  const deliver = async (
    lines: string,
    visible: ReadonlySet<string>,
  ): Promise<void> => {
    if (stop.aborted) return;
    if (lines.length > 0) {
      writing = true;
      const error = await writeStdoutDelivered(lines);
      writing = false;
      if (error !== null) {
        if (!stdoutReaderClosed().aborted)
          undelivered.abort(
            failure(
              CLI_ERROR_CODES.UNEXPECTED,
              `could not print your notifications - ${error.message}`,
            ),
          );
        return;
      }
    }
    if (path === null) return;
    try {
      await writeNotificationCursor(path, visible);
      unsaved = false;
    } catch (error) {
      unsaved = true;
      logger.warn("Notification cursor not saved", {
        reason: errorFromUnknown(error).message,
      });
    }
  };

  return {
    take: (rows) => {
      const before = seen;
      const visible = new Set(rows.map((row) => row.entryId));
      const added =
        before === null ? [] : rows.filter((row) => !before.has(row.entryId));
      seen = visible;
      if (
        !unsaved &&
        before !== null &&
        added.length === 0 &&
        visible.size === before.size
      )
        return;
      const lines = notificationLines(added, filter);
      tail = tail.then(() => deliver(lines, visible));
    },
    settled: async () => {
      await flushStdio();
      if (!writing) await tail;
    },
  };
}

/**
 * One connection to the feed, on the endpoint and the sign-in as they are now:
 * a restarted host listens elsewhere. Answers why it dropped, which another
 * dial may clear, and rejects with what none can.
 */
async function dialFeed(
  auth: HostAuth,
  { logger, stop }: FeedWatch,
  onRows: (rows: readonly HostNotificationsCloudFeedRowV114[]) => void,
): Promise<CliError> {
  const endpoint = await resolveEndpoint().catch((error: unknown) => {
    if (
      error instanceof CliError &&
      error.code === CLI_ERROR_CODES.HOST_NOT_RUNNING
    )
      return error;
    throw error;
  });
  if (endpoint instanceof CliError) return endpoint;
  const published = await readHostPidMetadata(config.environment);
  if (published?.websocketUrl === endpoint.websocketUrl)
    observeHostInstance(published);

  const ended = new AbortController();
  const signal = AbortSignal.any([stop, ended.signal]);
  const session = await requireCliHostSession(auth, endpoint.hostId, signal);
  try {
    return await runLocalStream({
      tokens: session.tokens,
      hostId: endpoint.hostId,
      options: {
        registry: hostStreamRpcRegistry,
        endpoint: () => endpoint,
        releasedSignOn: session.releasedSignOn,
        userId: session.bearer.identity.userId,
        clock: null,
        hostCredentialMint: createCliHostCredentialMintFlow({
          authnBaseUrl: auth.authnBaseUrl,
          bearer: () => readLeaseBearer(session.signInLease),
          diag: (message) => logger.info(message, {}),
          signal,
          unavailableNote: "continuing without a host credential.",
          onUnauthorized: null,
        }),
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
      },
      limit: {
        span: { kind: "from-first-dial", ms: FRAME_TIMEOUT_MS },
        ended: () => Promise.resolve(feedUnreachableCliError()),
      },
      refused: (ending) => Promise.reject(refusalEndingCliError(ending)),
      run: (client, dial) =>
        readFeed(client, dial, {
          tokens: session.tokens,
          hostId: endpoint.hostId,
          hostVersion: endpoint.hostVersion,
          signal,
          onRows,
        }),
    });
  } finally {
    ended.abort();
    session.dispose();
  }
}

/** The feed on one client, until it drops; settles as {@link dialFeed} does. */
function readFeed(
  client: WsStreamClient<HostStreamRpcRegistry>,
  dial: LocalStreamDial,
  input: {
    readonly tokens: CliHostTokens;
    readonly hostId: string;
    readonly hostVersion: string | null | undefined;
    readonly signal: AbortSignal;
    readonly onRows: (
      rows: readonly HostNotificationsCloudFeedRowV114[],
    ) => void;
  },
): Promise<CliError> {
  const { tokens, hostId, signal } = input;
  const { promise, resolve, reject } = Promise.withResolvers<CliError>();
  let open = false;
  let drop = feedUnreachableCliError();
  const dropped = (): void => resolve(drop);
  signal.addEventListener("abort", dropped, { once: true });
  if (signal.aborted) dropped();
  // Until its first open the stream is finding its credential and tries again
  // by itself; past the limit, another dial reads the endpoint again.
  const openBy = setTimeout(dropped, Math.max(0, dial.endsAt - Date.now()));
  const stopRefusals = tokens.onRefusalEndingCommand((evidence) => {
    if (evidence.hostId !== hostId || open) return;
    void tokens.refusalEndingCommandNow(hostId).then(
      (ending) => {
        if (ending !== null && !open) reject(refusalEndingCliError(ending));
      },
      // Nothing was judged: the next dial asks again.
      () => undefined,
    );
  });

  const feed = client.subscribe(FEED_METHOD, {});
  feed.onServerFrame((envelope) => {
    const frame =
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV114.safeParse(
        envelope,
      );
    if (!frame.success)
      reject(
        failure(
          CLI_ERROR_CODES.HOST_INCOMPATIBLE,
          "could not read the notifications this computer's host sent. Update the host and the CLI.",
        ),
      );
    else if (
      frame.data.kind === "snapshot" ||
      frame.data.kind === "partitionSnapshot"
    )
      input.onRows(frame.data.rows);
  });
  feed.onStatusChange((status, reason, retryCause) => {
    switch (status) {
      case "connecting":
        return;
      case "open":
        open = true;
        clearTimeout(openBy);
        return;
      case "reconnecting": {
        const refusal =
          retryCause === null ? null : localTeamAdmissionCliError(retryCause);
        if (refusal !== null) {
          if (!waitedOutBeforeOpen(retryCause)) reject(refusal);
          drop = refusal;
        }
        if (open) dropped();
        return;
      }
      case "closed":
        if (reason?.kind === "fatalError")
          void judgeClose(reason, tokens, input.hostVersion).then(
            resolve,
            reject,
          );
        else dropped();
    }
  });

  return promise.finally(() => {
    clearTimeout(openBy);
    signal.removeEventListener("abort", dropped);
    stopRefusals();
    feed.close();
  });
}

/** Why a closed feed dropped, or a rejection when dialing again cannot help. */
async function judgeClose(
  { details, signInVerdict }: FeedClose,
  tokens: CliHostTokens,
  hostVersion: string | null | undefined,
): Promise<CliError> {
  if (signInVerdict !== null) {
    // Another sign-in may be stored by now, which the next dial presents.
    const rejection = await tokens
      .signInRejectionNow({ signIn: signInVerdict.signIn, order: null })
      .catch(() => null);
    if (rejection !== null) throw signInRejectedCliError(rejection);
    return feedUnreachableCliError();
  }
  const refusal = lastingRefusalCliError(details, hostVersion);
  if (refusal !== null) throw refusal;
  return feedClosedCliError(details);
}

/** The refusals this host would give every dial, or `null` for any other. */
function lastingRefusalCliError(
  details: FatalErrorDetails,
  hostVersion: string | null | undefined,
): CliError | null {
  const outdated = hostFloorRefusal(details.code, hostVersion);
  if (outdated !== null) return outdated;
  // A computer that does not serve a person's notifications leaves the method
  // out of what it offers, or refuses it by name.
  if (
    details.code === "STREAM_METHOD_NOT_FOUND" ||
    details.incompatibleMethods?.some(
      ({ method, blocking }) =>
        method === FEED_METHOD && blocking === "host-missing-method",
    ) === true
  )
    return notServedCliError();
  if (
    details.code === "INCOMPATIBLE" ||
    details.code === "DOWNGRADE_UNSUPPORTED"
  ) {
    const hint =
      clientCompatibilityRecoveryHint(
        details.clientCompatibilityRequirement ?? null,
      ) ?? "update the host or CLI so their versions match";
    return failure(
      CLI_ERROR_CODES.HOST_INCOMPATIBLE,
      `${details.reason} - ${hint}.`,
    );
  }
  if (isNamedTeamMembershipRefusal(details))
    return localTeamAdmissionCliError(details);
  const door = hostDoorRefusalKind(details, null);
  return door === "older-host" || door === "not-provisioned"
    ? hostDoorRefusalCliError(details, null, () => feedClosedCliError(details))
    : null;
}

function failure(code: CliErrorCode, message: string): CliError {
  return cliError({
    code,
    message: `traycer: ${message}`,
    details: null,
    exitCode: 1,
  });
}

function notServedCliError(): CliError {
  return failure(
    CLI_ERROR_CODES.HOST_UNSUPPORTED,
    "your notifications are not available on this computer. Run notifications follow on your own computer, where you are signed in.",
  );
}

function feedUnreachableCliError(): CliError {
  return failure(
    CLI_ERROR_CODES.HOST_UNREACHABLE,
    "could not connect to your notifications. Check that Traycer is running on this computer, then try again.",
  );
}

function feedClosedCliError(details: FatalErrorDetails): CliError {
  return failure(
    CLI_ERROR_CODES.UNEXPECTED,
    `your notifications could not be followed - ${details.reason}`,
  );
}
