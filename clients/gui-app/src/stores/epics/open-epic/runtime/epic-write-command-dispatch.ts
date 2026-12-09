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
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  EpicWriteCommandIntent,
  EpicWriteCommandSendReceipt,
} from "./epic-write-command";
import {
  EpicWriteCommandTransportUnavailableError,
  RelayedWriteCommandFailureError,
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
  return send(options.epicId, requester, commandId, intent).then(
    (deleted) => (deleted === undefined ? { hostId } : { hostId, deleted }),
    (error: unknown) => {
      if (hostId === POOL_HOST_ID && error instanceof HostRpcError) {
        const outcome = hostWriteFailureOutcome(error, hostId);
        if (outcome === "not-sent") {
          if (error instanceof RetryableTransportError) throw error;
          throw new EpicWriteCommandTransportUnavailableError();
        }
        if (outcome === "unknown") {
          throw new RelayedWriteCommandFailureError({
            kind: "unknown-outcome",
            reason: error.message,
          });
        }
        if (error instanceof HostTransportFailureError) {
          throw new RelayedWriteCommandFailureError({
            kind: "rejected",
            resolution: {
              kind: "rejected",
              code: error.code,
              reason: error.message,
              retryable: false,
            },
          });
        }
      }
      throw error;
    },
  );
}

async function send(
  epicId: string,
  requester: HostRequester<HostRpcRegistry>,
  commandId: string,
  intent: EpicWriteCommandIntent,
): Promise<boolean | undefined> {
  switch (intent.kind) {
    case "rename-artifact":
      await requester.requestWithIdempotencyKey(
        "epic.renameArtifact",
        { epicId, artifactId: intent.artifactId, title: intent.title },
        commandId,
      );
      return;
    case "delete-artifact": {
      const receipt = await requester.requestWithIdempotencyKey(
        "epic.deleteArtifact",
        { epicId, artifactId: intent.artifactId },
        commandId,
      );
      return receipt.deleted;
    }
    case "reparent-artifact":
      await requester.requestWithIdempotencyKey(
        "epic.reparentArtifact",
        {
          epicId,
          artifactId: intent.artifactId,
          newParentId: intent.parentId,
        },
        commandId,
      );
      return;
    case "update-artifact-status":
      await requester.requestWithIdempotencyKey(
        "epic.updateArtifactStatus",
        {
          epicId,
          artifactId: intent.artifactId,
          artifactType: intent.artifactType,
          status: intent.status,
        },
        commandId,
      );
      return;
    case "update-epic-title":
      await requester.requestWithIdempotencyKey(
        "epic.updateTitle",
        {
          epicDelta: {
            id: epicId,
            title: intent.title,
            updatedAt: intent.updatedAt,
          },
        },
        commandId,
      );
      return;
  }
}
