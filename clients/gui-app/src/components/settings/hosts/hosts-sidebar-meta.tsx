import { hostOsOfPlatform } from "@traycer/protocol/host/environment/host-os";
import { thisComputerLabel } from "@/components/settings/host-scope/this-computer-label";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useMemo, type ReactNode } from "react";
import { CircleArrowUp } from "lucide-react";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import { useListedHosts } from "@/components/settings/environment/use-listed-hosts";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { buildHostsPageRows } from "@/components/settings/hosts/hosts-page-model";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import {
  configurationOf,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

function resolveSidebarEnvironmentId(
  pick: EnvironmentPick,
  personalEnvironmentId: string | null,
): string | null {
  if (pick.kind === "team") return pick.environmentId;
  if (pick.kind === "personal") return personalEnvironmentId;
  return null;
}

function SidebarUpdateMark(props: { readonly label: string }): ReactNode {
  return (
    <TooltipWrapper
      label={props.label}
      side="right"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        data-testid="settings-hosts-sidebar-update-mark"
        className="inline-flex text-primary"
      >
        <CircleArrowUp className="size-3.5 shrink-0" aria-hidden />
        <span className="sr-only">{props.label}</span>
      </span>
    </TooltipWrapper>
  );
}

function renderLocalHostSidebarMeta(
  localHost: HostScopeOption | undefined,
): ReactNode {
  if (localHost === undefined) return null;
  const isOnline =
    localHost.health.state === "online" ||
    localHost.health.state === "reported-reachable";
  const canUpdate = isOnline && localHost.updateState === "available";
  const meta = localHost.isLocalMachine
    ? thisComputerLabel(hostOsOfPlatform(localHost.platform))
    : null;
  if (meta === null && !canUpdate) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {meta === null ? null : (
        <span
          data-testid="settings-hosts-sidebar-meta"
          className="text-ui-xs font-medium text-muted-foreground"
        >
          {meta}
        </span>
      )}
      {canUpdate ? <SidebarUpdateMark label="Update available" /> : null}
    </span>
  );
}

/**
 * Trailing count, local computer tag, and update mark on the sidebar's `Hosts` /
 * `Host` row. Causes zero host dials (reads only `authn-v3` host inventory and
 * already-known scope state).
 */
export function HostsSidebarMeta(): ReactNode {
  const pick = useEnvironmentPick();
  const globalScope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const configuration = configurationOf(pick);
  const personal = usePersonalEnvironment(pick.kind === "personal");
  const environmentId = resolveSidebarEnvironmentId(
    pick,
    personal.environmentId,
  );
  const membership = useHostsRunningConfiguration(
    configuration ?? { kind: "personal" },
    configuration !== null,
  );
  const listedMembers = useListedHosts(membership);
  const hostListQuery = useConfigurationHostListQuery({
    environmentId: environmentId ?? "",
    enabled: environmentId !== null,
    poll: false,
  });
  const listedHosts = environmentReadData(hostListQuery);
  const sandboxList = useSandboxList().data ?? null;
  const listedSandboxes = useMemo(
    () => (sandboxList === null ? null : listedSandboxRows(sandboxList)),
    [sandboxList],
  );

  const cloudSummary = useMemo(() => {
    if (configuration === null) return null;
    const ready = membership.state === "ready" || listedHosts !== undefined;
    if (!ready) return null;
    const { envHosts } = buildHostsPageRows({
      isTeamEnvironment: configuration.kind === "team",
      envRecords: listedHosts?.hosts ?? [],
      fallbackMembers: configuration.kind === "personal" ? listedMembers : [],
      stillLocalRows: [],
      scopeHosts: globalScope.hosts,
      listedSandboxes,
      summaryByHostId: null,
    });
    const updatable = envHosts.filter((host) => host.canUpdate);
    return {
      count: envHosts.length,
      updateCount: updatable.length,
    };
  }, [
    configuration,
    globalScope.hosts,
    listedHosts,
    listedMembers,
    listedSandboxes,
    membership.state,
  ]);

  if (pick.kind === "unresolved") return null;
  if (pick.kind === "local") {
    return renderLocalHostSidebarMeta(
      globalScope.hosts.find((host) => host.hostId === pick.hostId),
    );
  }
  if (cloudSummary === null) return null;

  const { count, updateCount } = cloudSummary;
  const tip = `${updateCount} ${updateCount === 1 ? "host" : "hosts"} can update`;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span
        data-testid="settings-hosts-sidebar-count"
        className="text-ui-xs font-medium text-muted-foreground tabular-nums"
      >
        {count}
      </span>
      {updateCount > 0 ? <SidebarUpdateMark label={tip} /> : null}
    </span>
  );
}
