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
 */
export function formatEnvironmentReachLine(args: {
  readonly localHostName: string | null;
  readonly environmentName: string;
  readonly hosts: readonly Pick<RunningHost, "name" | "kind">[] | null;
  readonly canEdit: boolean;
}): string {
  if (args.localHostName !== null) {
    return `on ${args.localHostName}`;
  }
  const viewOnly = args.canEdit ? "" : " · View only";
  if (args.hosts === null) return `in ${args.environmentName}${viewOnly}`;
  const computers = args.hosts.filter((host) => host.kind !== "sandbox");
  const sandboxes = args.hosts.length - computers.length;
  let reach: string;
  if (args.hosts.length === 0) {
    reach = "no hosts yet";
  } else if (computers.length > 0 && computers.length <= 3) {
    const computerList = computers.map((host) => host.name).join(", ");
    const sandboxSuffix =
      sandboxes > 0
        ? ` and ${sandboxes} ${sandboxes === 1 ? "sandbox" : "sandboxes"}`
        : "";
    reach = `${computerList}${sandboxSuffix}`;
  } else {
    reach = `${args.hosts.length} ${args.hosts.length === 1 ? "host" : "hosts"}`;
  }
  return `in ${args.environmentName} · ${reach}${viewOnly}`;
}

/**
 * The reach subtitle under an environment page's title (`in Personal · 283 hosts`).
 * Returns `null` when the current source is a local host without an explicit name.
 */
export function useEnvironmentReachLine(
  localHostName: string | null,
): string | null {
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
          environmentName: "",
          hosts: [],
          canEdit,
        });
  }
  return formatEnvironmentReachLine({
    localHostName: null,
    environmentName,
    hosts:
      membership.state === "ready" && !membership.thisComputerUnread
        ? membership.hosts
        : null,
    canEdit,
  });
}
