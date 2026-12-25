import { useEffect } from "react";
import { ResourcesStreamClient } from "@traycer-clients/shared/host-transport/resources-stream-client";
import { useNavigatorResourceMetrics } from "@/hooks/resources/use-navigator-resource-metrics";
import {
  formatCpuPercent,
  formatMemoryBytes,
  formatProcessCount,
} from "@/lib/resources/format-resource-usage";
import { hostCpuSharePercent } from "@/lib/resources/headline-resource-summary";
import { UNAVAILABLE_DASH } from "@/lib/resources/memory-metric";
import {
  resourcesRegistry,
  useEpicAppResourceUsage,
  useOwnerResourceUsage,
} from "@/stores/resources/resources-registry";
import { createResourcesStore } from "@/stores/resources/resources-store";
import type { Remote, TerminalRow } from "./authority";

/**
 * Holds a task's readings while the calling list is in front. Off until the
 * person turns on "Readings on agent rows".
 */
export function useUsageStream(
  { streamClient, hostId }: Remote,
  taskId: string | null,
  inFront: boolean,
) {
  const wanted = useNavigatorResourceMetrics().length > 0 && inFront;
  useEffect(() => {
    if (!wanted || taskId === null) return;
    resourcesRegistry.acquire(taskId, streamClient, hostId, () =>
      createResourcesStore({
        scope: { kind: "epic", epicId: taskId },
        streamClientFactory: (scope, callbacks) =>
          new ResourcesStreamClient({
            wsStreamClient: streamClient,
            scope,
            callbacks,
          }),
      }),
    );
    return () => resourcesRegistry.release(taskId);
  }, [wanted, taskId, streamClient, hostId]);
}

/** What a terminal uses now, in the readings the person chose. */
export function useUsage(taskId: string | null, row: TerminalRow) {
  const metrics = useNavigatorResourceMetrics();
  const usage = useOwnerResourceUsage(
    taskId ?? "",
    "terminal",
    row.session.sessionId,
    row.hostId,
  );
  const app = useEpicAppResourceUsage(taskId ?? "");
  if (usage === null || metrics.length === 0) return undefined;
  const share = hostCpuSharePercent(usage.cpuPercent, app);
  const memory = usage.pssBytes ?? usage.rssBytes;
  const readings = {
    cpu: share === null ? UNAVAILABLE_DASH : formatCpuPercent(share),
    memory:
      memory === null
        ? UNAVAILABLE_DASH
        : `${formatMemoryBytes(memory)} ${usage.pssBytes === null ? "RSS" : "PSS"}`,
    processes: `${formatProcessCount(usage.processCount)} ${usage.processCount === 1 ? "proc" : "procs"}`,
  };
  return metrics.map((metric) => readings[metric]).join(" · ");
}
