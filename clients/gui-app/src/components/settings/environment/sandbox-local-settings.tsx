import { useMemo, type ReactNode } from "react";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { useRegisteredHostEnvironmentStatuses } from "@/hooks/environment/use-registered-host-environment-statuses";
import {
  useHostNegotiatedMethodVersions,
  type NegotiatedMethodVersion,
} from "@/hooks/host/use-host-negotiated-method-version";

function personalSandbox(host: HostScopeOption, viewer: string): boolean {
  const { sandbox, item, entry } = host;
  return (
    viewer.length > 0 &&
    host.registered &&
    host.connectable &&
    sandbox?.state === "awake" &&
    !sandbox.frozen &&
    !sandbox.teamOwned &&
    sandbox.ownerKind === "user" &&
    item?.owner?.kind === "user" &&
    item.owner.id === viewer &&
    (!entry?.owner ||
      (entry.owner.kind === "user" && entry.owner.id === viewer))
  );
}

/**
 * Only the viewer's Personal host list proves membership. A Personal
 * descriptor alone is also what an unbound host answers. Ask no guest for
 * status on the strength of that descriptor, or of an old list without a report.
 */
function useReportedLocalSandboxes(
  hosts: readonly HostScopeOption[],
): readonly HostScopeOption[] {
  const viewer = useCloudChatViewerId();
  const candidates = useMemo(
    () => hosts.filter((host) => personalSandbox(host, viewer)),
    [hosts, viewer],
  );
  const { environmentId } = usePersonalEnvironment(candidates.length > 0);
  const list = useConfigurationHostListQuery({
    environmentId: environmentId ?? "",
    enabled: candidates.length > 0 && environmentId !== null,
    poll: true,
  });
  const rows = list.isEnabled && list.isSuccess ? list.data.hosts : null;
  return useMemo(() => {
    if (environmentId === null || rows === null) return [];
    const reported = new Set(
      rows
        .filter(
          (row) =>
            row.kind === "sandbox" &&
            row.hasLocalRow === true &&
            row.lastReportedAt !== null,
        )
        .map((row) => row.hostId),
    );
    return candidates.filter(({ hostId, sandbox }) => {
      const summary = sandbox?.summary;
      return (
        reported.has(hostId) &&
        (!summary ||
          (summary.hostId === hostId &&
            summary.environmentId === environmentId))
      );
    });
  }, [candidates, rows, environmentId]);
}

function localDescription(
  status: EnvironmentStatusResponseV11 | null,
  version: NegotiatedMethodVersion,
): string | null {
  if (
    !version ||
    version.major !== 1 ||
    version.minor < 1 ||
    status?.principal?.kind !== "personal" ||
    status.bindingGeneration === null ||
    status.reachability !== "connected" ||
    localRowCohort(status).kind !== "local"
  )
    return null;
  const planes = Object.values(status.planes);
  if (planes.every((plane) => plane === "stopped"))
    return "Stopped sharing settings";
  if (planes.every((plane) => plane === "local"))
    return "Uses its own settings";
  return "Some settings are local";
}

/** These are reports, never Local picks. A Local pick opens editable pages. */
export function SandboxLocalSettingsRows(props: {
  readonly hosts: readonly HostScopeOption[];
}): ReactNode {
  const hosts = useReportedLocalSandboxes(props.hosts);
  const readers = useMemo(
    () =>
      hosts.map(({ hostId }) => ({
        hostId,
        connectable: true,
        requireCurrent: true,
      })),
    [hosts],
  );
  const statuses = useRegisteredHostEnvironmentStatuses(readers);
  const ids = useMemo(() => readers.map((host) => host.hostId), [readers]);
  const versions = useHostNegotiatedMethodVersions(ids, "environment.status");
  const rows = hosts.flatMap(({ hostId, name }) => {
    const text = localDescription(
      statuses.get(hostId) ?? null,
      versions.get(hostId) ?? null,
    );
    return text === null
      ? []
      : [
          <div
            key={hostId}
            className="flex min-w-0 flex-col px-2 py-1.5 text-ui-sm"
          >
            <span className="truncate">{name}</span>
            <span className="text-ui-xs text-muted-foreground">{text}</span>
          </div>,
        ];
  });
  if (rows.length === 0) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Local settings on sandboxes</DropdownMenuLabel>
      {rows}
    </>
  );
}

export function SandboxLocalSettingsSource(props: {
  readonly host: HostScopeOption;
  readonly status: EnvironmentStatusResponseV11;
  readonly children: (description: string) => ReactNode;
}): ReactNode {
  const hosts = useReportedLocalSandboxes([props.host]);
  const version = useHostNegotiatedMethodVersions(
    [props.host.hostId],
    "environment.status",
  );
  const text = localDescription(
    props.status,
    version.get(props.host.hostId) ?? null,
  );
  return hosts.length === 0 || text === null ? null : props.children(text);
}
