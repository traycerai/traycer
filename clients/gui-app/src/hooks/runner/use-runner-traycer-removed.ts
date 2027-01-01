import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import type {
  IHostManagement,
  TraycerRemoved,
} from "@traycer-clients/shared/platform/runner-host";
import { runnerQueryKeys } from "@/lib/query-keys";
import { useRunnerHost } from "@/providers/use-runner-host";

function traycerRemovedQueryOptions(management: IHostManagement | null) {
  return queryOptions<TraycerRemoved | null>({
    queryKey:
      management === null
        ? runnerQueryKeys.traycerRemovedUnavailable()
        : runnerQueryKeys.traycerRemoved(management),
    queryFn: skipToken,
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

/**
 * What the last "Remove Traycer" of this app session left, also after the
 * page that ran it closed. Never fetched: the removal writes it, and a
 * Reinstall or a host that runs again clears it.
 */
export function useRunnerTraycerRemoved(): TraycerRemoved | null {
  const { hostManagement } = useRunnerHost();
  return useQuery(traycerRemovedQueryOptions(hostManagement)).data ?? null;
}
