import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useEffect, useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useHostOverviewStatusQuery } from "@/components/settings/panels/host-overview-rpc";
import { liveBusySessionCount } from "@/components/settings/panels/my-hosts-model";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  useSandboxOperation,
  type SandboxRowOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  sandboxRowAwake,
  sandboxSessionKinds,
  type SandboxSessionReport,
} from "@/lib/sandboxes/sandbox-row-lines";

interface SandboxSessionObservation {
  readonly report: SandboxSessionReport;
  /** The status read failed while the control plane says awake. */
  readonly failed: boolean;
  /** A host answer exists in this query's lifecycle, even without sessions. */
  readonly hasReported: boolean;
  /** Its answer is in, and no newer one is awaited. */
  readonly answered: boolean;
  /** When the host last answered; 0 before it has. */
  readonly answeredAt: number;
  readonly entryHash: string;
}

interface ObservedResume {
  readonly identity: readonly ["sandbox-wake", "mutation" | "list", number];
  readonly operationAt: number | null;
  /** A sent Resume can precede the list's observation of its operation. */
  readonly awaitingOperation: boolean;
  /** Once a reply arrived, evicting its query must not rearm the Resume. */
  readonly hasReported: boolean;
}

interface ResumeObservationFence {
  readonly sandboxId: string;
  readonly userId: string | null;
  /** A lifecycle change can clear the observation without rearming this ask. */
  readonly consumedMutationAt: number | null;
  readonly resume: ObservedResume | null;
}

/**
 * Only a Resume this client saw start waits for its first host answer. The row
 * asks an awake host while `reading`; once it stops, a read nobody else waits
 * for is withdrawn, and the last answer stays.
 */
export function useSandboxRowSessionReport(
  summary: SandboxSummary,
  reading: boolean,
): {
  readonly report: SandboxSessionReport;
  readonly failed: boolean;
  readonly answered: boolean;
  readonly answeredAt: number;
  readonly resumePending: boolean;
} {
  const operation = useSandboxOperation(summary.id);
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const [observed, setObserved] = useState<ResumeObservationFence>({
    sandboxId: summary.id,
    userId,
    consumedMutationAt: null,
    resume: null,
  });
  let fence = observeResumeFence(summary, operation, userId, observed);
  let resume = fence.resume;
  const awake = sandboxRowAwake(summary);
  const observation = useSessionObservation(
    summary.hostId,
    awake && reading,
    resume?.identity,
  );
  const { entryHash } = observation;
  const cache = useQueryClient().getQueryCache();
  useEffect(() => {
    if (reading) return;
    const query = cache.get(entryHash);
    if (query === undefined || query.isActive()) return;
    void query.cancel({ revert: true, silent: true });
  }, [cache, entryHash, reading]);
  if (resume !== null && !resume.hasReported && observation.hasReported) {
    resume = { ...resume, hasReported: true };
    fence = { ...fence, resume };
  }
  if (fence !== observed) setObserved(fence);
  return {
    report: observation.report,
    failed: observation.failed,
    answered: observation.answered,
    answeredAt: observation.answeredAt,
    resumePending:
      resume !== null &&
      awake &&
      summary.guestConfigured !== false &&
      (summary.state === "resuming" || !resume.hasReported),
  };
}

function observeResumeFence(
  summary: SandboxSummary,
  operation: SandboxRowOperation | null,
  userId: string | null,
  previous: ResumeObservationFence,
): ResumeObservationFence {
  const current =
    previous.sandboxId === summary.id && previous.userId === userId
      ? previous
      : {
          sandboxId: summary.id,
          userId,
          consumedMutationAt: null,
          resume: null,
        };
  const resume = observeResume(
    summary,
    operation,
    current.resume,
    current.consumedMutationAt,
  );
  const consumedMutationAt =
    resume?.identity[1] === "mutation"
      ? resume.identity[2]
      : current.consumedMutationAt;
  if (
    resume === current.resume &&
    consumedMutationAt === current.consumedMutationAt
  )
    return current;
  return { ...current, consumedMutationAt, resume };
}

function observeResume(
  summary: SandboxSummary,
  operation: SandboxRowOperation | null,
  observed: ObservedResume | null,
  consumedMutationAt: number | null,
): ObservedResume | null {
  if (summary.kind === "automation" || summary.frozen) return null;
  if (operation?.kind === "pending") {
    if (operation.verb !== "resume") return null;
    if (consumedMutationAt !== operation.submittedAt) {
      return {
        identity: ["sandbox-wake", "mutation", operation.submittedAt],
        operationAt: summary.operation?.at ?? null,
        awaitingOperation: true,
        hasReported: false,
      };
    }
  }
  if (
    observed?.identity[1] === "mutation" &&
    operation?.kind === "failed" &&
    operation.verb === "resume"
  )
    return null;
  return observeListedResume(summary, observed);
}

function observeListedResume(
  summary: SandboxSummary,
  observed: ObservedResume | null,
): ObservedResume | null {
  const operationAt = summary.operation?.at ?? null;
  if (summary.state === "resuming") {
    return observeResumingRow(summary, observed);
  }
  if (observed === null) return null;
  if (operationAt !== null && observed.operationAt !== operationAt) {
    const operation = summary.operation;
    if (
      observed.awaitingOperation &&
      operation?.cause === "wake" &&
      operation.fromState === "suspended" &&
      operation.outcomeCause !== "failure"
    )
      return { ...observed, operationAt, awaitingOperation: false };
    return null;
  }
  if (
    summary.state !== "awake" &&
    (!observed.awaitingOperation || observed.hasReported)
  )
    return null;
  return observed;
}

/**
 * Keys a host's answers by when the sandbox's last operation started, so a wake
 * never reads what the host said before it.
 */
export function sandboxWakeIdentity(
  summary: SandboxSummary,
): readonly ["sandbox-wake", "list", number] {
  return [
    "sandbox-wake",
    "list",
    summary.operation?.at ?? summary.lastTransitionAt,
  ];
}

/** A listed resuming state starts a wake, or acknowledges the Resume we sent. */
function observeResumingRow(
  summary: SandboxSummary,
  observed: ObservedResume | null,
): ObservedResume {
  const identity = sandboxWakeIdentity(summary);
  const at = identity[2];
  if (observed?.awaitingOperation) {
    return { ...observed, operationAt: at, awaitingOperation: false };
  }
  if (observed === null || observed.operationAt !== at) {
    return {
      identity,
      operationAt: at,
      awaitingOperation: false,
      hasReported: false,
    };
  }
  return observed;
}

/**
 * What a sandbox host last reported about its running sessions, for the
 * Sandboxes row and the confirmations. Settings is not in a task, so the
 * task-scoped agent and terminal lists do not answer it: the host-wide fact
 * is `host.status`'s `sessions`, every running agent and open terminal (idle
 * ones included, which `busySessionCount` leaves out: that count is what an
 * update drain waits for), read as the Overview reads it. A live read is the
 * list; an answer that is no longer live is its count `as of` its age; no
 * list at all, from a host below @1.9, is unknown, never a zero.
 *
 * `enabled` is false on a resting row: a read never wakes a sandbox, and a
 * resting one has no sessions to report.
 */
export function useSandboxSessionReport(
  hostId: string,
  enabled: boolean,
): SandboxSessionObservation {
  return useSessionObservation(hostId, enabled, undefined);
}

function answerIsIn(enabled: boolean, status: UseQueryResult): boolean {
  return (
    enabled &&
    status.isSuccess &&
    !status.isPlaceholderData &&
    status.fetchStatus === "idle"
  );
}

function useSessionObservation(
  hostId: string,
  enabled: boolean,
  cacheKeyIdentity: ReadonlyArray<unknown> | undefined,
): SandboxSessionObservation {
  const client = useHostClientForHostId(hostId);
  const status = useHostOverviewStatusQuery({
    client,
    enabled: enabled && client !== null,
    hostId,
    cacheKeyIdentity,
  });
  const data = status.data ?? null;
  const hasReported = data !== null && !status.isPlaceholderData;
  const sessions = data?.sessions ?? null;
  const kinds = sandboxSessionKinds(sessions);
  const count = kinds === null ? null : kinds.agents + kinds.terminals;
  const live = liveBusySessionCount({
    reportedCount: count,
    isError: status.isError,
    fetchStatus: status.fetchStatus,
    isStale: status.isStale,
    hasLiveSource: enabled && client !== null,
  });
  const read = {
    hasReported,
    answered: answerIsIn(enabled, status),
    answeredAt: status.dataUpdatedAt,
    entryHash: status.entryHash,
  };
  if (data !== null && sessions !== null && kinds !== null && live !== null) {
    return {
      report: {
        kind: "live",
        count: live,
        busy: data.busy,
        kinds,
        shells: data.busyBreakdown?.shells ?? null,
        sessions,
      },
      failed: false,
      ...read,
    };
  }
  // A read that never answered has no time; its count is not "as of" one.
  if (count !== null && status.dataUpdatedAt > 0) {
    return {
      report: { kind: "stale", count, at: status.dataUpdatedAt },
      failed: status.isError,
      ...read,
    };
  }
  return { report: { kind: "unknown" }, failed: status.isError, ...read };
}
