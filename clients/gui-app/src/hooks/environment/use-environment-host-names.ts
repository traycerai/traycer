import { useState } from "react";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";

/**
 * The name a host reported to an environment it is bound to, if any. A label
 * that is blank or the id itself names nothing, so the search goes on.
 */
function environmentHostName(
  hostsByEnvironmentId: ReadonlyMap<
    string,
    ReadonlyArray<EnvironmentHostSummary>
  >,
  hostId: string,
): string | null {
  for (const hosts of hostsByEnvironmentId.values()) {
    const label = hosts.find((host) => host.hostId === hostId)?.hostLabel;
    const name = hostNameFromLabel(label ?? null, hostId);
    if (name !== UNNAMED_HOST_LABEL) return name;
  }
  return null;
}

/**
 * Names for hosts this device's directory cannot name: the label each reported
 * to an environment of the account (`environment.host.list`). `enabled` only
 * while there is such a host, since it reads every environment's list.
 *
 * Every environment is asked, Personal and each team: a personal machine
 * bound to a team is listed there, to the member who bound it, and not in
 * Personal's list. The reads are the app's own, from authn, so no host has to
 * be online for them.
 */
export function useEnvironmentHostNames(
  enabled: boolean,
): (hostId: string) => string | null {
  // Keep the list enabled once requested while mounted, so a host that comes
  // and goes does not toggle it off and on and bypass its mount-retry pause.
  const [keepsList, setKeepsList] = useState(enabled);
  if (enabled && !keepsList) setKeepsList(true);
  const environments = useEnvironmentListQuery(enabled || keepsList);
  // Fresh each render is fine: the lists key their requests by the ids' text.
  const environmentIds = enabled
    ? (environments.data?.environments ?? []).map(
        (environment) => environment.environmentId,
      )
    : [];
  const { hostsByEnvironmentId } = useEnvironmentHostLists(
    environmentIds,
    enabled,
    "listed",
  );
  return (hostId) => environmentHostName(hostsByEnvironmentId, hostId);
}
