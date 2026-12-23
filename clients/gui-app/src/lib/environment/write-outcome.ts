import type { EnvironmentStaleWrite } from "@traycer/protocol/framework/environment-stale-write";
import type { EnvironmentLocalWriteOutcome } from "@traycer/protocol/host/environment-schemas";
import { toast } from "sonner";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { staleWriteMessage } from "@/lib/environment/stale-write";

/**
 * A save that lost to a newer change is not a failure to report: the page has
 * re-read, and the person only needs to know where the change came from.
 */
export function showStaleWriteNotice(staleWrite: EnvironmentStaleWrite): void {
  toast.info(staleWriteMessage(staleWrite), { id: "environment-write-stale" });
}

/**
 * A page edit's outcome arrives as a result, not an error, so the error path's
 * notice never sees it. `stale` gets the same notice; `pending` shows in the
 * frame's status line and `needs_grant` in the "needs you" row, both read by
 * the caller's invalidations. `local_only` was saved on a computer bound to no
 * configuration, and like `applied` needs no notice.
 */
export function noticeWriteOutcome(
  outcome: EnvironmentLocalWriteOutcome,
): void {
  if (outcome.outcome === "stale") {
    showStaleWriteNotice({
      changedBy: outcome.changedBy,
      currentRevision: outcome.currentRevision,
    });
  }
}

/** A put the service saved, read as a host's `saved`: the service answers every put with its revision. */
export function servicePutOutcome(
  revision: number | null,
  method: string,
): EnvironmentLocalWriteOutcome {
  if (revision === null)
    throw toHostRpcError(
      new Error("The save was answered without a revision."),
      method,
    );
  return { outcome: "saved", revision };
}
