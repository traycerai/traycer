import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { QueryClient } from "@tanstack/react-query";
import {
  isUnconfirmedWriteExpiry,
  type EpicWriteCommandIntent,
} from "@/stores/epics/open-epic/runtime/epic-write-command";
import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
  poolReplacementWriteFailureDetail,
} from "@/lib/local-epic-write-outcome";
import {
  EpicSessionEndedError,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { noticeWriteEndedWithReplacedSession } from "@/lib/registries/notice-write-ended-with-replaced-session";
import { rereadEpicTitlesFromHost } from "@/lib/cloud-epic-tasks-query/cache";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { appLogger } from "@/lib/logger";

export function settleUnknownEpicTitleWrite(
  error: HostRpcError,
  queryClient: QueryClient,
  hostId: string | null,
  userId: string | null,
): boolean {
  if (
    hostId !== POOL_HOST_ID ||
    hostWriteFailureOutcome(error, hostId) !== "unknown"
  )
    return false;
  if (userId !== null) {
    void rereadEpicTitlesFromHost(queryClient, { hostId, userId });
  }
  return true;
}

/**
 * Title surfaces share settlement. Each caller handles its own commit
 * work through `onCommitted`, including mobile analytics and success toast.
 * Report refusals, supersession and abandoned pool writes. Handle session
 * replacement separately, ignore expired outcomes and rethrow other faults.
 */
export function settleEpicTitleWrite(
  settled: Promise<CommandRecord<EpicWriteCommandIntent>>,
  options: {
    readonly onCommitted: () => void;
    /** `source` on the failure toast, so the report names the surface. */
    readonly source: string;
    /** The session the rename was issued on. */
    readonly handle: OpenEpicStoreHandle;
  },
): void {
  void settled.then(
    (command) => {
      if (command.state === "committed") {
        options.onCommitted();
        return;
      }
      if (isUnconfirmedWriteExpiry(command.resolution)) return;
      const message =
        command.resolution?.kind === "rejected"
          ? command.resolution.reason
          : "A newer authoritative title superseded this rename.";
      reportableErrorToast("Couldn't rename task.", undefined, {
        title: "Could not rename task",
        message,
        code: null,
        source: options.source,
      });
    },
    (cause: unknown) => {
      if (cause instanceof PoolReplacementAbandonedWriteError) {
        const detail = poolReplacementWriteFailureDetail();
        reportableErrorToast(
          "Couldn't rename task.",
          detail === null ? undefined : { description: detail },
          {
            title: "Could not rename task",
            message: detail,
            code: null,
            source: options.source,
          },
        );
        return;
      }
      if (cause instanceof EpicSessionEndedError) {
        noticeWriteEndedWithReplacedSession(options.handle);
        return;
      }
      if (cause instanceof ExpiredEpicWriteOutcomeError) return;
      throw cause;
    },
  );
}

/**
 * Terminal handler for the DETACHED half of a direct epic-title rename.
 *
 * Callers do not await `onCommit`. The bridge returns null on teardown but
 * rethrows worker and decode faults. Report detached failures here so the
 * rename cannot fail silently. Session cancellation needs no toast. The
 * separate settlement handler rethrows unexpected faults.
 */
export function settleDetachedEpicTitleCommit(
  commit: Promise<void>,
  source: string,
): void {
  void commit.catch((cause: unknown) => {
    // Cancellation: the session ending is the answer, and not one the person
    // renaming can act on. A rename already waiting on a session that was
    // replaced is told by the tail above.
    if (cause instanceof EpicSessionEndedError) return;
    appLogger.warn("epic title rename failed before dispatch", {
      source,
      error: cause instanceof Error ? cause.message : String(cause),
    });
    reportableErrorToast("Couldn't rename task.", undefined, {
      title: "Could not rename task",
      message: null,
      code: null,
      source,
    });
  });
}
