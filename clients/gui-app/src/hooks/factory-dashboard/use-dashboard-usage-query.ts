import { useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { DashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { useUsageSummarySupported } from "@/hooks/usage-analytics/use-usage-summary-support";
import {
  buildUsageSummaryRequest,
  useUsageSummaryForClient,
  type UsageSummaryResponse,
} from "@/hooks/usage-analytics/use-usage-summary-query";

/**
 * The task's usage over the tab's period, or over it and the one before when
 * `withPrior`. Widgets that ask for the same period share one request.
 */
export function useDashboardUsageQuery(
  scope: Pick<
    DashboardTabScope,
    "client" | "epicId" | "hostId" | "open" | "range"
  >,
  input: { readonly withPrior: boolean; readonly enabled: boolean },
): UseQueryResult<UsageSummaryResponse, HostRpcError> {
  const { epicId } = scope;
  const { wholeTask } = scope.range;
  const windowDays = scope.range.windowDays * (input.withPrior ? 2 : 1);
  const supported = useUsageSummarySupported(scope.hostId);
  const request = useMemo(
    () =>
      buildUsageSummaryRequest({
        windowDays,
        epicId,
        window: wholeTask ? "epic" : undefined,
        plane: null,
        owner: null,
      }),
    [epicId, wholeTask, windowDays],
  );
  return useUsageSummaryForClient(
    scope.client,
    request,
    scope.open && supported && input.enabled,
    false,
  );
}
