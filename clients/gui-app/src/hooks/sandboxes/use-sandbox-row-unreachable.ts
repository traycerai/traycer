import { withListTrigger } from "@/lib/list-reads";
import { useQueryClient } from "@tanstack/react-query";
import { useEffectEvent, useEffect, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  sandboxListReadSequence,
  useSandboxListAnswerWhile,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";

interface ReachabilityObservation {
  readonly sandboxId: string;
  readonly hostId: string;
  readonly userId: string | null;
  readonly unavailable: boolean;
  readonly sequenceAtEdge: number;
}

/**
 * A missing host may have been destroyed by another member. Check lifecycle
 * before calling it unreachable, keeping the lifecycle line during the read.
 * One read per outage; refetch joins the list's existing in-flight request,
 * including across directory flaps and other rows checking at the same time.
 * The row reads the list only while its host is unavailable, so a list read
 * re-renders no other row.
 */
export function useSandboxRowUnreachable(
  summary: SandboxSummary,
  statusFailed: boolean,
  refetchList: UseQueryResult<SandboxListResponse | null>["refetch"],
): boolean {
  const entry = useHostDirectoryEntry(summary.hostId);
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const unavailable =
    summary.state === "awake" &&
    !summary.frozen &&
    summary.guestConfigured !== false &&
    (statusFailed || entry === null || hostUnavailability(entry) === "offline");
  const listData = useSandboxListAnswerWhile(unavailable);
  const sequence = listData ? (sandboxListReadSequence(listData) ?? 0) : 0;
  const current: ReachabilityObservation = {
    sandboxId: summary.id,
    hostId: summary.hostId,
    userId,
    unavailable,
    sequenceAtEdge: sequence,
  };
  const [observation, setObservation] = useState(current);
  if (
    observation.sandboxId !== summary.id ||
    observation.hostId !== summary.hostId ||
    observation.userId !== userId ||
    observation.unavailable !== unavailable
  ) {
    setObservation(current);
  }

  const client = useQueryClient();
  const reread = useEffectEvent((start: () => Promise<unknown>) =>
    withListTrigger(client, "sandbox-query:reconcile", start),
  );
  useEffect(() => {
    if (observation.unavailable && observation.userId !== null) {
      void reread(() => refetchList({ cancelRefetch: false }));
    }
  }, [observation, refetchList]);

  // A verb can replace the cached list while retaining its read sequence.
  // Only a newer list answer can confirm this host is still running.
  return (
    userId !== null &&
    unavailable &&
    sequence > observation.sequenceAtEdge &&
    listsAwakePair(listData, summary)
  );
}

function listsAwakePair(
  list: SandboxListResponse | null | undefined,
  summary: SandboxSummary,
): boolean {
  return (
    list?.sandboxes.some(
      (row) =>
        row.id === summary.id &&
        row.hostId === summary.hostId &&
        row.state === "awake" &&
        !row.frozen,
    ) ?? false
  );
}
