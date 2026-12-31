/**
 * `main/lane-unary` dispatches workspace refresh and migration requests
 * through the session's requester. Main supplies `epicId` so the worker cannot
 * target another task. Send a reason string because structured cloning can
 * lose error details. This dispatcher has no retry queue. The next workspace
 * refresh trigger can retry a failed read. The runtime marks a failed epic
 * migration retry as refused and settles chat retries either way.
 */
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { hostErrorSummary } from "@traycer-clients/shared/platform/host-error-report";
import type { LaneUnaryOutcome } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { LaneUnaryRequest } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { HostRpcRegistry } from "@/lib/host";

export interface EpicLaneUnaryDispatchOptions {
  readonly epicId: string;
  /**
   * Read LIVE, never captured - the same rule the write dispatcher states: the
   * session's requester can be replaced when the window re-points, and a
   * captured one would ask a host that no longer owns the stream.
   */
  readonly requester: () => HostRequester<HostRpcRegistry> | null;
}

export async function dispatchEpicLaneUnary(
  options: EpicLaneUnaryDispatchOptions,
  request: LaneUnaryRequest,
): Promise<LaneUnaryOutcome> {
  const requester = options.requester();
  if (requester === null) {
    return { ok: false, reason: "no host requester is attached" };
  }
  try {
    return await send(options.epicId, requester, request);
  } catch (cause: unknown) {
    // A host's error crosses as its code, method, request id and length, never
    // its text: the worker makes an ordinary `Error` of the reason, and a
    // crash report could no longer tell the host's words from the app's.
    // `E_HOST_UNSUPPORTED` from a host that predates these methods still reads
    // as one.
    return { ok: false, reason: reasonOf(cause) };
  }
}

function reasonOf(cause: unknown): string {
  if (!(cause instanceof Error)) return String(cause);
  return hostErrorSummary(cause) ?? cause.message;
}

// Omit the default so new request kinds require a dispatch case.
async function send(
  epicId: string,
  requester: HostRequester<HostRpcRegistry>,
  request: LaneUnaryRequest,
): Promise<LaneUnaryOutcome> {
  switch (request.kind) {
    case "workspace-context": {
      const answer = await requester.request("epic.getWorkspaceContext", {
        epicId,
      });
      return { ok: true, kind: "workspace-context", context: answer.context };
    }
    case "retry-migration": {
      await requester.request("epic.retryMigration", { epicId });
      return { ok: true, kind: "retry-migration" };
    }
    case "retry-chat-migration": {
      const response = await requester.request("epic.retryChatMigration", {
        epicId,
      });
      return { ok: true, kind: "retry-chat-migration", response };
    }
  }
}
