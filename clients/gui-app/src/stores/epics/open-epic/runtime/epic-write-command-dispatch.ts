/**
 * One epic write command, dispatched on this session's unary requester.
 *
 * The worker queue sends `main/write-command` to the session's requester on
 * main. Classify failures there because structured cloning can lose error
 * details. Relay the classified result through
 * `RelayedWriteCommandFailureError` to preserve the queue's `classifyFailure`
 * contract. Keep the intent switch exhaustive so each new intent requires a
 * dispatch case.
 */
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  mayHaveReachedHost,
  RetryableTransportError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  guardHostDispatch,
  onHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { limitArtifactDeleteReplay } from "@/lib/artifacts/artifact-delete-replay";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  EpicWriteCommandIntent,
  EpicWriteCommandSendReceipt,
  LaneWriteStanding,
} from "./epic-write-command";
import {
  EpicWriteCommandTransportUnavailableError,
  LaneWriteHeldError,
  RelayedWriteCommandFailureError,
  stoppedUnsentAs,
} from "./epic-write-command";

export interface EpicWriteCommandDispatchOptions {
  readonly epicId: string;
  /**
   * Read LIVE, never captured: the session's requester can be replaced when
   * the window re-points, and a captured one would send this epic's writes to
   * a host that no longer owns the stream.
   */
  readonly requester: () => HostRequester<HostRpcRegistry> | null;
  /** The account the session was opened for, which queued its writes. */
  readonly owner: string | null;
  /** Absent for every other write, which no index lane answers for. */
  readonly lane?: LaneWriteSend;
  /** Whether a computer Delete still has standing to reach the transport. */
  readonly canDispatchDelete?: (hasHandedOff: boolean) => boolean;
  /** Stop waiting when the original computer Delete's reply window ends. */
  readonly deleteReplyDeadline?: {
    readonly signal: AbortSignal;
    readonly onFirstHandoff: (remainingMs: () => number) => void;
  };
}

/** What one attempt of a lane write asks of, and tells, its session. */
export interface LaneWriteSend {
  /**
   * The write's standing, read as its request leaves the host coordinator's
   * queue and again as each transport attempt is about to be taken, so one
   * that waited on another request, a dial or a retry goes out only while it
   * still may.
   */
  readonly standing: () => LaneWriteStanding;
  /**
   * The transport has taken the request, so the host may run it. A remote
   * session seals it asynchronously before the first socket write, and once a
   * dropped connection resumes it redelivers that same frame from its ledger.
   * Neither is a new dispatch, so neither reads the standing or says this
   * again.
   */
  readonly handedOff: () => void;
}

type SendRequest = <Method extends keyof HostRpcRegistry & string>(
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
) => Promise<ResponseOfMethod<HostRpcRegistry, Method>>;

/** Stops a lane write's request wherever it waits once its standing ends. */
interface StandingFence {
  readonly signal: AbortSignal;
  /** Whether it has stopped the request, rather than something else ending it. */
  readonly hasStopped: () => boolean;
}

function fenceOn(lane: LaneWriteSend): StandingFence {
  let stopped = false;
  const signal = guardHostDispatch(new AbortController().signal, () => {
    const stands = lane.standing() === "send";
    if (!stands) stopped = true;
    return stands;
  });
  onHostHandoff(signal, lane.handedOff);
  return { signal, hasStopped: () => stopped };
}

function keyedRequest(
  requester: HostRequester<HostRpcRegistry>,
  commandId: string,
  dispatchSignal: AbortSignal | undefined,
  signal: AbortSignal | undefined,
): SendRequest {
  if (dispatchSignal === undefined && signal === undefined) {
    return (method, params) =>
      requester.requestWithIdempotencyKey(method, params, commandId);
  }
  return (method, params) =>
    requester.requestWithOptions(method, params, {
      idempotencyKey: commandId,
      responseTimeoutMs: null,
      requiredHostMethodVersion: null,
      signal,
      dispatchSignal,
    });
}

/** What a lane write's attempt fails with, stopped before it was taken. */
export function stoppedUnsent(
  standing: Exclude<LaneWriteStanding, "send">,
): Error {
  return standing !== "hold"
    ? new RelayedWriteCommandFailureError(
        {
          kind: "rejected",
          resolution: stoppedUnsentAs(standing, Date.now()),
        },
        false,
        false,
      )
    : new LaneWriteHeldError();
}

/**
 * A queued write finishes for the account that queued it and never goes out
 * under another (`sendsAsQueueOwner`). Asked here, on every host, because
 * every send of a command, each retry included, comes through here. A
 * mismatch is refused as no transport, which the queue holds as `queued`.
 */
export function dispatchEpicWriteCommand(
  options: EpicWriteCommandDispatchOptions,
  commandId: string,
  intent: EpicWriteCommandIntent,
): Promise<EpicWriteCommandSendReceipt> {
  const requester = options.requester();
  const hostId = requester?.getActiveHostId() ?? null;
  if (
    requester === null ||
    hostId === null ||
    !sendsAsQueueOwner(requester, options.owner)
  ) {
    return Promise.reject(new EpicWriteCommandTransportUnavailableError());
  }
  const { lane, canDispatchDelete, deleteReplyDeadline } = options;
  let refusedUnsentDelete = false;
  const fence = lane === undefined ? null : fenceOn(lane);
  const dispatchSignal =
    hostId !== POOL_HOST_ID &&
    intent.kind === "delete-artifact" &&
    canDispatchDelete !== undefined
      ? limitArtifactDeleteReplay(
          fence?.signal ?? new AbortController().signal,
          (hasHandedOff) => {
            const allowed = canDispatchDelete(hasHandedOff);
            if (!allowed && !hasHandedOff) refusedUnsentDelete = true;
            return allowed;
          },
          deleteReplyDeadline?.onFirstHandoff,
        )
      : fence?.signal;
  return send(
    options.epicId,
    keyedRequest(
      requester,
      commandId,
      dispatchSignal,
      deleteReplyDeadline?.signal,
    ),
    intent,
  ).then(
    ({ deleted, updated, committedSeq }) => ({
      hostId,
      ...(deleted === undefined ? {} : { deleted }),
      ...(hostId === POOL_HOST_ID &&
      committedSeq !== null &&
      updated !== false &&
      deleted !== false
        ? { committedSeq }
        : {}),
    }),
    (error: unknown) => {
      if (
        error instanceof HostRequestAbortedError &&
        !mayHaveReachedHost(error)
      ) {
        if (refusedUnsentDelete) throw stoppedUnsent("refuse");
        if (lane !== undefined && fence?.hasStopped() === true) {
          const standing = lane.standing();
          // One that stands again since it was stopped waits for its next turn.
          throw stoppedUnsent(standing === "send" ? "hold" : standing);
        }
      }
      if (hostId === POOL_HOST_ID && error instanceof HostRpcError) {
        const outcome = hostWriteFailureOutcome(error, hostId);
        if (outcome === "not-sent") {
          if (error instanceof RetryableTransportError) throw error;
          throw new EpicWriteCommandTransportUnavailableError();
        }
        if (outcome === "unknown") {
          throw new RelayedWriteCommandFailureError(
            { kind: "unknown-outcome", reason: error.message },
            true,
            false,
          );
        }
        if (error instanceof HostTransportFailureError) {
          throw new RelayedWriteCommandFailureError(
            {
              kind: "rejected",
              resolution: {
                kind: "rejected",
                code: error.code,
                reason: error.message,
                retryable: false,
              },
            },
            false,
            false,
          );
        }
      }
      throw error;
    },
  );
}

type WriteAnswer = {
  readonly committedSeq: number | null;
  readonly deleted?: boolean;
  readonly updated?: boolean;
};

async function send(
  epicId: string,
  request: SendRequest,
  intent: EpicWriteCommandIntent,
): Promise<WriteAnswer> {
  switch (intent.kind) {
    case "rename-artifact":
      return request("epic.renameArtifact", {
        epicId,
        artifactId: intent.artifactId,
        title: intent.title,
      });
    case "delete-artifact":
      return request("epic.deleteArtifact", {
        epicId,
        artifactId: intent.artifactId,
      });
    case "reparent-artifact":
      return request("epic.reparentArtifact", {
        epicId,
        artifactId: intent.artifactId,
        newParentId: intent.parentId,
      });
    case "update-artifact-status":
      return request("epic.updateArtifactStatus", {
        epicId,
        artifactId: intent.artifactId,
        artifactType: intent.artifactType,
        status: intent.status,
      });
    case "update-epic-title":
      await request("epic.updateTitle", {
        epicDelta: {
          id: epicId,
          title: intent.title,
          updatedAt: intent.updatedAt,
        },
      });
      return { committedSeq: null };
  }
}
