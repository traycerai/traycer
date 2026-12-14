import { useMemo } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useRemoteSessionPollReadiness } from "@/hooks/agent/use-host-reachability";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { listedHostOffline } from "@/lib/host/listed-host-offline";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { sandboxAsReported } from "@traycer-clients/shared/sandboxes/sandbox-as-reported";

export function useSandboxHostReport(hostId: string | null) {
  const entry = useHostDirectoryEntry(hostId);
  const lease = useHostLease(hostId);
  const ready = useRemoteSessionPollReadiness(hostId ?? "");
  return { entry, offline: listedHostOffline(entry, lease, ready) };
}

export function useSandboxAsReported(summary: SandboxSummary): SandboxSummary;
export function useSandboxAsReported(
  summary: SandboxSummary | null,
): SandboxSummary | null;
export function useSandboxAsReported(
  summary: SandboxSummary | null,
): SandboxSummary | null {
  const { offline } = useSandboxHostReport(summary?.hostId ?? null);
  return useMemo(
    () => (summary === null ? null : sandboxAsReported(summary, offline)),
    [summary, offline],
  );
}
