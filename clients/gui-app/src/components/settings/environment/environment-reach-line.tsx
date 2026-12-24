import {
  useCanEditConfiguration,
  useConfigurationSource,
} from "./configuration-source";
import type { RunningHost } from "./hosts-running-configuration-model";
import { useConfigurationName } from "./team-pick-label";
import { useHostsRunningConfiguration } from "./use-hosts-running-configuration";

/**
 * Where an environment page reaches, word for word from the prototype:
 * - Local: `on <host>`
 * - Cloud/Team: `in <Env>` while membership is unknown, then
 *   `in <Env> · no hosts yet` | `in <Env> · Mac, Linux and 2 sandboxes`
 *   (when 1–3 computers) | `in <Env> · 283 hosts`, plus ` · View only` when read-only.
 * - A computer outside the environment that uses what the page shows:
 *   `in <Env> · used on <host>`, or `in <Env> · Mac · also used on <host>`.
 */
export function formatEnvironmentReachLine(args: {
  readonly localHostName: string | null;
  readonly usedOnHostName: string | null;
  readonly environmentName: string;
  readonly hosts: readonly Pick<RunningHost, "name" | "kind">[] | null;
  readonly canEdit: boolean;
}): string {
  if (args.localHostName !== null) {
    return `on ${args.localHostName}`;
  }
  const { hosts, usedOnHostName } = args;
  const parts = [`in ${args.environmentName}`];
  const holdsHosts = hosts !== null && hosts.length > 0;
  if (holdsHosts) parts.push(hostsInWords(hosts));
  if (usedOnHostName !== null)
    parts.push(`${holdsHosts ? "also used" : "used"} on ${usedOnHostName}`);
  else if (hosts?.length === 0) parts.push("no hosts yet");
  if (!args.canEdit) parts.push("View only");
  return parts.join(" · ");
}

function hostsInWords(
  hosts: readonly Pick<RunningHost, "name" | "kind">[],
): string {
  const computers = hosts.filter((host) => host.kind !== "sandbox");
  if (computers.length === 0 || computers.length > 3)
    return `${hosts.length} ${hosts.length === 1 ? "host" : "hosts"}`;
  const computerList = computers.map((host) => host.name).join(", ");
  const sandboxes = hosts.length - computers.length;
  return sandboxes === 0
    ? computerList
    : `${computerList} and ${sandboxes} ${sandboxes === 1 ? "sandbox" : "sandboxes"}`;
}

/**
 * The reach subtitle under an environment page's title (`in Personal · 283 hosts`).
 * Returns `null` when the current source is a local host without an explicit name.
 */
export function useEnvironmentReachLine(args: {
  readonly localHostName: string | null;
  readonly usedOnHostName: string | null;
}): string | null {
  const { localHostName, usedOnHostName } = args;
  const source = useConfigurationSource();
  const environmentName = useConfigurationName();
  const canEdit = useCanEditConfiguration();
  const target =
    source.kind === "pool" && source.configuration === "team"
      ? ({ kind: "team", environmentId: source.environmentId } as const)
      : ({ kind: "personal" } as const);
  const membership = useHostsRunningConfiguration(
    target,
    source.kind === "pool",
  );
  if (source.kind !== "pool") {
    return localHostName === null
      ? null
      : formatEnvironmentReachLine({
          localHostName,
          usedOnHostName,
          environmentName: "",
          hosts: [],
          canEdit,
        });
  }
  return formatEnvironmentReachLine({
    localHostName: null,
    usedOnHostName,
    environmentName,
    hosts:
      membership.state === "ready" && !membership.thisComputerUnread
        ? membership.hosts
        : null,
    canEdit,
  });
}
