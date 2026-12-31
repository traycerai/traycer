import { useEffect, useEffectEvent, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostWorkAgentsResponse } from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import { dashboardFigureReads } from "@/hooks/factory-dashboard/use-dashboard-tab-metrics";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";

/** `host.work.agents`: the task's bots and threads with their work and usage. */
export function useWorkAgentsQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly range: DashboardPeriodRange;
  readonly enabled: boolean;
}): SingleHostQueryResult<HostWorkAgentsResponse> {
  const viewerId = useCloudChatViewerId();
  const { epicId } = input;
  const { windowDays, wholeTask } = input.range;
  const params = useMemo(
    () => ({
      epicId,
      timezone: getViewerTimeZone(),
      windowDays,
      window: wholeTask ? ("epic" as const) : null,
    }),
    [epicId, windowDays, wholeTask],
  );
  return useHostQuery<HostRpcRegistry, "host.work.agents">({
    cacheKeyIdentity: [viewerId],
    client: input.client,
    method: "host.work.agents",
    params,
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    options: { enabled: input.enabled, poll: false },
  });
}

/**
 * Reads the agents again whenever a figure beside them is, so both are as of
 * the same moment: the answer itself never says that its counts lag. `reread`
 * joins a read already on its way, so figures read together ask for one. It
 * waits until every read that starts with the figure's has: a new period's
 * figures start before the agents have moved to that period.
 */
export function useAgentsFollowFigures(input: {
  readonly epicId: string;
  readonly enabled: boolean;
  readonly reread: () => void;
}): void {
  const { epicId, enabled } = input;
  const queryClient = useQueryClient();
  const reread = useEffectEvent(input.reread);
  useEffect(() => {
    if (!enabled) return;
    const figures = dashboardFigureReads(epicId);
    let following = true;
    const follow = (): void =>
      queueMicrotask(() => {
        if (following) reread();
      });
    if (queryClient.isFetching(figures) > 0) follow();
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "fetch") return;
      if (figures.predicate(event.query)) follow();
    });
    return () => {
      following = false;
      unsubscribe();
    };
  }, [enabled, epicId, queryClient]);
}
