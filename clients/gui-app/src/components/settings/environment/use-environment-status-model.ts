import { useSettingsEnvironmentDefaultHost } from "@/components/settings/settings-default-host";
import { useMemo } from "react";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  environmentPickerModel,
  isEnvironmentComputer,
  teamOwnsHost,
  type EnvironmentPickerModel,
} from "@/components/settings/environment/environment-picker-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useRegisteredHostEnvironmentStatuses } from "@/hooks/environment/use-registered-host-environment-statuses";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import {
  useHostsRunningPersonal,
  type LiveConfigurationMembership,
} from "@/components/settings/environment/use-hosts-running-configuration";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useHostLeases } from "@/hooks/host/use-host-lease";

/**
 * The Environment dropdown's model and the `environment.status` of each
 * computer it reads (`isEnvironmentComputer`).
 */
export function useEnvironmentStatusModel(scope: HostScope): {
  readonly picker: EnvironmentPickerModel;
  readonly personalReady: boolean;
  readonly statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>;
} {
  const hosts = useMemo(
    () => scope.hosts.filter(isEnvironmentComputer),
    [scope.hosts],
  );
  const computers = useMemo(
    () =>
      hosts.map((host) => ({
        hostId: host.hostId,
        name: host.name,
        teamOwned: teamOwnsHost(host),
      })),
    [hosts],
  );
  const hostIds = useMemo(() => hosts.map((host) => host.hostId), [hosts]);
  const { statuses, failedHostIds } =
    useRegisteredHostEnvironmentStatuses(hosts);
  const versions = useHostNegotiatedMethodVersions(
    hostIds,
    "environment.status",
  );
  const { hostId: pageHostId } = useSettingsEnvironmentDefaultHost(
    scope,
    scope.activeHostId,
  );
  const windowHost = scope.hosts.find((host) => host.hostId === pageHostId);
  // A listed sandbox has no own-settings row; an unlisted host is still unknown.
  const windowHostId =
    windowHost !== undefined && windowHost.sandbox !== null ? null : pageHostId;
  // Re-derived every render; the model and the default it publishes change
  // only when the list's state or members do.
  const personal = useHostsRunningPersonal(true);
  const running = useStableValue(personal, sameRunningMembers);
  const leases = useHostLeases();
  const picker = useMemo(
    () =>
      environmentPickerModel({
        hosts: computers,
        statuses,
        failedHostIds,
        versions,
        windowHostId,
        running,
        accountHosts: scope.hosts,
        leases,
      }),
    [
      computers,
      statuses,
      failedHostIds,
      versions,
      windowHostId,
      running,
      scope.hosts,
      leases,
    ],
  );
  return {
    picker,
    statuses,
    personalReady: personal.state === "ready" && !personal.readFailed,
  };
}

function sameRunningMembers(
  held: LiveConfigurationMembership,
  next: LiveConfigurationMembership,
): boolean {
  return (
    held.state === next.state &&
    held.unreadListedHostId === next.unreadListedHostId &&
    held.hosts.length === next.hosts.length &&
    held.hosts.every((host, index) => host.hostId === next.hosts[index]?.hostId)
  );
}
