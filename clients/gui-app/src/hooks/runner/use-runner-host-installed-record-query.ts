import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  HostInstalledRecord,
  IHostManagement,
} from "@traycer-clients/shared/platform/runner-host";
import { runnerQueryKeys } from "@/lib/query-keys";
import { useRunnerHost } from "@/providers/use-runner-host";

function hostInstalledRecordQueryOptions(
  management: IHostManagement | null,
  enabled: boolean,
) {
  return queryOptions<HostInstalledRecord | null>({
    queryKey:
      management !== null
        ? runnerQueryKeys.hostInstalledRecord(management)
        : runnerQueryKeys.hostInstalledRecordUnavailable(),
    queryFn: () => {
      if (management === null) {
        throw new Error("Host management unavailable on this runner host");
      }
      return management.installedRecord();
    },
    enabled: enabled && management !== null,
    // A terminal can install or remove a host without telling this app.
    staleTime: 0,
  });
}

/** What is installed on this computer, asked again on every mount. */
export function useRunnerHostInstalledRecordQuery(opts: {
  readonly enabled: boolean;
}): UseQueryResult<HostInstalledRecord | null> {
  const { hostManagement } = useRunnerHost();
  return useQuery(
    hostInstalledRecordQueryOptions(hostManagement, opts.enabled),
  );
}
