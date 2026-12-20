import { useEffect, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useSandboxListAnswerWhile } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";

interface ReachabilityObservation {
  readonly sandboxId: string;
  readonly userId: string | null;
  readonly unavailable: boolean;
  readonly listAtEdge: SandboxListResponse | null | undefined;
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
  const [observation, setObservation] = useState<ReachabilityObservation>({
    sandboxId: summary.id,
    userId,
    unavailable,
    listAtEdge: listData,
  });
  if (
    observation.sandboxId !== summary.id ||
    observation.userId !== userId ||
    observation.unavailable !== unavailable
  ) {
    setObservation({
      sandboxId: summary.id,
      userId,
      unavailable,
      listAtEdge: listData,
    });
  }

  useEffect(() => {
    if (observation.unavailable && observation.userId !== null) {
      void refetchList({ cancelRefetch: false });
    }
  }, [observation, refetchList]);

  // Each successful list read has its own response identity, even for an
  // identical answer. A failed refresh cannot validate the old awake row;
  // a later cadence read can.
  return (
    userId !== null &&
    unavailable &&
    listData !== observation.listAtEdge &&
    (listData?.sandboxes.some(
      (row) =>
        row.id === summary.id &&
        row.hostId === summary.hostId &&
        row.state === "awake" &&
        !row.frozen,
    ) ??
      false)
  );
}
