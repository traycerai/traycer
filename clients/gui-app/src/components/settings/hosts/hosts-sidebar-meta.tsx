import { useQueryClient } from "@tanstack/react-query";
import { useUnsettledHosts } from "@/hooks/environment/environment-host-list-key";
import { hostOsOfPlatform } from "@traycer/protocol/host/environment/host-os";
import { thisComputerLabel } from "@/components/settings/host-scope/this-computer-label";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useMemo, useState, type ReactNode } from "react";
import { CircleArrowUp } from "lucide-react";
import { useHostsRunningConfigurationRead } from "@/components/settings/environment/use-hosts-running-configuration";
import { useListedHosts } from "@/components/settings/environment/use-listed-hosts";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { buildHostsPageRows } from "@/components/settings/hosts/hosts-page-model";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import { configurationOf } from "@/lib/settings-environment-pages";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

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
  const {
    membership,
    listed: listedHosts,
    listEntryHash,
  } = useHostsRunningConfigurationRead(
    configuration ?? { kind: "personal" },
    configuration !== null,
  );
  const listedMembers = useListedHosts(membership);
  const sandboxList = useSandboxList().data ?? null;
  const listedSandboxes = useMemo(
    () => (sandboxList === null ? null : listedSandboxRows(sandboxList)),
    [sandboxList],
  );

  const cloudSummary = useMemo(() => {
    if (configuration === null) return null;
    if (membership.state !== "ready") return null;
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

  const count = useSidebarCount(listEntryHash, cloudSummary?.count);
  if (pick.kind === "unresolved") return null;
  if (pick.kind === "local") {
    return renderLocalHostSidebarMeta(
      globalScope.hosts.find((host) => host.hostId === pick.hostId),
    );
  }
  if (count === null) return null;
  const updateCount = cloudSummary?.updateCount ?? 0;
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

// A stale source can lose the arriving row just before the destination is
// shown. Carry only the displayed number across the switch, never its actions.
function useSidebarCount(hash: string | null, count: number | undefined) {
  const viewer = useCloudChatViewerId();
  const client = useQueryClient();
  const [last, setLast] = useState<{ viewer: string; count: number } | null>(
    null,
  );
  const changes = useUnsettledHosts(client, hash);
  if (changes) {
    // The source may already have answered zero after the move. The
    // destination has at least its confirmed arrivals until it answers.
    const arrivals = [...changes.values()].filter(
      (change) => change === "arriving",
    ).length;
    const previous = last?.viewer === viewer ? last.count : null;
    return arrivals ? Math.max(arrivals, previous ?? 0) : previous;
  }
  if (count !== undefined && (last?.viewer !== viewer || last.count !== count))
    setLast({ viewer, count });
  return count ?? null;
}
