import { useSettingsDefaultHostId } from "@/components/settings/settings-default-host";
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

/**
 * The Environment dropdown's model and the `environment.status` of each
 * computer it reads (`isEnvironmentComputer`).
 */
export function useEnvironmentStatusModel(scope: HostScope): {
  readonly picker: EnvironmentPickerModel;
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
  const statuses = useRegisteredHostEnvironmentStatuses(hosts);
  const versions = useHostNegotiatedMethodVersions(
    hostIds,
    "environment.status",
  );
  const pageHostId = useSettingsDefaultHostId(scope.activeHostId);
  const windowHost = scope.hosts.find((host) => host.hostId === pageHostId);
  // A listed sandbox has no own-settings row; an unlisted host is still unknown.
  const windowHostId =
    windowHost !== undefined && windowHost.sandbox !== null ? null : pageHostId;
  const picker = useMemo(
    () =>
      environmentPickerModel({
        hosts: computers,
        statuses,
        versions,
        windowHostId,
      }),
    [computers, statuses, versions, windowHostId],
  );
  return { picker, statuses };
}
