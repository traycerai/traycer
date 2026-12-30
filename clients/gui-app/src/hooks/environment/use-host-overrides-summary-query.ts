import type { UseQueryResult } from "@tanstack/react-query";
import {
  harnessIdOfOverride,
  isOwnHostSetting,
  overrideKeyName,
  readHostOverridesSummary,
  type HostOverrideSummaryHostRead,
} from "@traycer-clients/shared/environment/host-overrides";
import {
  answerAsIs,
  useHostOverrideCloudRead,
} from "@/hooks/environment/use-host-overrides-query";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";

/** One host setting in the Hosts list. */
export interface HostOverrideSummaryEntry {
  readonly kind: string;
  readonly key: string;
  readonly harnessId: string | null;
}

export interface HostOverrideSummaryHost {
  readonly hostId: string;
  readonly entries: readonly HostOverrideSummaryEntry[];
}

/** authn's summary with each entry's key in its own words and its provider. */
export function hostOverrideSummaryOf(
  hosts: readonly HostOverrideSummaryHostRead[],
): readonly HostOverrideSummaryHost[] {
  return hosts.map((host) => ({
    hostId: host.hostId,
    entries: host.entries.filter(isOwnHostSetting).map((entry) => ({
      kind: entry.kind,
      key: overrideKeyName(entry.kind, entry.key),
      harnessId: harnessIdOfOverride(entry.kind, entry.key),
    })),
  }));
}

/**
 * authn's summary as it answered, with each per-OS entry's `effectiveEnvOs`,
 * for the environment pages' `Used by …` labels and host menus. One read of authn, never a
 * host: zero dials and zero sandbox wakes, whatever the number of hosts.
 */
export function useHostOverridesSummaryReadQuery(args: {
  readonly environmentId: string | null;
  readonly enabled: boolean;
}): UseQueryResult<readonly HostOverrideSummaryHostRead[]> {
  const { environmentId } = args;
  return useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.summary(environmentId ?? "", viewerId),
    read:
      environmentId === null
        ? null
        : (cloud) => readHostOverridesSummary(cloud, environmentId),
    select: answerAsIs,
    enabled: args.enabled,
  });
}

/** Every host that differs from its environment, for the Hosts page. */
export function useHostOverridesSummaryQuery(args: {
  readonly environmentId: string | null;
  readonly enabled: boolean;
}): UseQueryResult<readonly HostOverrideSummaryHost[]> {
  const { environmentId } = args;
  return useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.summary(environmentId ?? "", viewerId),
    read:
      environmentId === null
        ? null
        : (cloud) => readHostOverridesSummary(cloud, environmentId),
    select: hostOverrideSummaryOf,
    enabled: args.enabled,
  });
}
