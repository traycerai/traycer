/**
 * One epic write command, dispatched on this session's unary requester.
 *
 * Extracted from `createOpenEpicStore` because after the relocation the two
 * ends of this call are on different threads: the command QUEUE is worker-side
 * (it is part of the runtime), and the requester is main-side (it is the
 * session's host binding). What crosses is `main/write-command`, and this is
 * what answers it.
 *
 * **The classification stays here, on main, and that is the whole reason the
 * call goes this direction.** An `Error` does not survive structured clone, so
 * the worker must receive the classifier's own union rather than a thrown
 * object it would have to reconstruct - see `RelayedWriteCommandFailureError`,
 * which carries a classified failure back INTO a throw so the queue's
 * `classifyFailure` contract is untouched.
 *
 * `intent.kind` is switched exhaustively with no default: an intent added to
 * `EpicWriteCommandIntent` without a dispatch here fails to compile rather
 * than silently resolving as if it had been sent.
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
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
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
  /**
   * A lane write's standing, read as its request leaves the host coordinator's
   * queue and again as each attempt is handed to the transport, so one that
   * waited on another request, a dial or a retry goes out only while it still
   * may. Absent for every other write, which no index lane answers for.
   *
   * Handed over is sent. A remote session seals the request asynchronously
   * before the first socket write, and once a dropped connection resumes it
   * redelivers that same frame from its ledger. Neither is a new dispatch, so
   * neither reads the standing again: the host may already have the write.
   */
  readonly standing?: () => LaneWriteStanding;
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

function fenceOn(standing: () => LaneWriteStanding): StandingFence {
  let stopped = false;
  const signal = guardHostDispatch(new AbortController().signal, () => {
    const stands = standing() === "send";
    if (!stands) stopped = true;
    return stands;
  });
  return { signal, hasStopped: () => stopped };
}

function keyedRequest(
  requester: HostRequester<HostRpcRegistry>,
  commandId: string,
  fence: StandingFence | null,
): SendRequest {
  if (fence === null) {
    return (method, params) =>
      requester.requestWithIdempotencyKey(method, params, commandId);
  }
  return (method, params) =>
    requester.requestWithOptions(method, params, {
      idempotencyKey: commandId,
      responseTimeoutMs: null,
      requiredHostMethodVersion: null,
      signal: undefined,
      dispatchSignal: fence.signal,
    });
}

/**
 * What a lane write's attempt ends as when its fence stopped it unsent. An
 * earlier attempt of the same send that may have reached the host leaves it
 * in doubt instead.
 */
function stoppedUnsent(standing: LaneWriteStanding): Error {
  return standing === "refuse" || standing === "superseded"
    ? new RelayedWriteCommandFailureError(
        {
          kind: "rejected",
          resolution: stoppedUnsentAs(standing, Date.now()),
        },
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
  const { standing } = options;
  const fence = standing === undefined ? null : fenceOn(standing);
  return send(
    options.epicId,
    keyedRequest(requester, commandId, fence),
    intent,
  ).then(
    (deleted) => (deleted === undefined ? { hostId } : { hostId, deleted }),
    (error: unknown) => {
      if (
        standing !== undefined &&
        fence?.hasStopped() === true &&
        error instanceof HostRequestAbortedError &&
        !mayHaveReachedHost(error)
      ) {
        throw stoppedUnsent(standing());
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
          );
        }
      }
      throw error;
    },
  );
}

async function send(
  epicId: string,
  request: SendRequest,
  intent: EpicWriteCommandIntent,
): Promise<boolean | undefined> {
  switch (intent.kind) {
    case "rename-artifact":
      await request("epic.renameArtifact", {
        epicId,
        artifactId: intent.artifactId,
        title: intent.title,
      });
      return;
    case "delete-artifact": {
      const receipt = await request("epic.deleteArtifact", {
        epicId,
        artifactId: intent.artifactId,
      });
      return receipt.deleted;
    }
    case "reparent-artifact":
      await request("epic.reparentArtifact", {
        epicId,
        artifactId: intent.artifactId,
        newParentId: intent.parentId,
      });
      return;
    case "update-artifact-status":
      await request("epic.updateArtifactStatus", {
        epicId,
        artifactId: intent.artifactId,
        artifactType: intent.artifactType,
        status: intent.status,
      });
      return;
    case "update-epic-title":
      await request("epic.updateTitle", {
        epicDelta: {
          id: epicId,
          title: intent.title,
          updatedAt: intent.updatedAt,
        },
      });
      return;
  }
}
