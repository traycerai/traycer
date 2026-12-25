import { useMemo, useSyncExternalStore } from "react";
import {
  environmentPickerModel,
  isEnvironmentComputer,
  teamOwnsHost,
  type LocalPickerRow,
} from "@/components/settings/environment/environment-picker-model";
import {
  hostsRunningConfiguration,
  type FirsthandHost,
  type HostsRunningConfiguration,
} from "@/components/settings/environment/hosts-running-configuration-model";
import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  buildHostsPageRows,
  type BuildHostsPageRowsInput,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import {
  harnessIdOfOverride,
  overrideKeyName,
} from "@traycer-clients/shared/environment/host-overrides";
import {
  hostDirectoryEntryNeedsUpdate,
  MINIMUM_HOST_VERSION,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useSettings } from "../frame";
import { useCell } from "./cell";
import { fleetOf, type Connection, type Fleet } from "./fleet";

export function useFleet(): Fleet {
  return fleetOf(useSettings().computer);
}

export function useConnections(): ReadonlyMap<string, Connection> {
  const { connections } = useFleet();
  return useSyncExternalStore(connections.subscribe, connections.getSnapshot);
}

/** The computers this app cannot talk to until their Traycer is updated. */
function tooOldLeases(
  directory: readonly RemoteHostDirectoryEntry[],
  connections: ReadonlyMap<string, Connection>,
): readonly HostLeaseSnapshot[] {
  return directory.flatMap((entry): readonly HostLeaseSnapshot[] => {
    const { hostId } = entry;
    const held = connections.get(hostId);
    return hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION) ||
      (held?.phase === "failed" && held.tooOld)
      ? [
          {
            hostId,
            status: "dead",
            dead: {
              reason: "incompatible",
              detail: {
                code: "older-host",
                hostVersion: entry.remoteStatus.appVersion,
                minSupportedVersion: MINIMUM_HOST_VERSION,
                clientCompatibility: null,
              },
            },
          },
        ]
      : [];
  });
}

/** The account's computers and sandboxes as every settings page names them. */
export function useScopeHosts(): {
  readonly hosts: readonly HostScopeOption[];
  readonly state: "loading" | "failed" | "ready";
  readonly refresh: () => Promise<void>;
} {
  const fleet = useFleet();
  const { remote } = useSettings();
  const registry = useCell(fleet.hosts);
  const readAt = registry.at ?? 0;
  const sandboxes = useCell(fleet.sandboxes);
  const connections = useConnections();
  const activeHostId = remote?.hostId ?? null;
  const hosts = useMemo(() => {
    if (registry.data === null) return [];
    // A route is only ever built by the connection itself, so the relay
    // address says here just that there is one.
    const directory = registry.data.map((row) =>
      hostListItemToDirectoryEntry(row, "relay"),
    );
    return buildHostScopeOptions({
      directory,
      registry: registry.data,
      localHostId: null,
      activeHostId,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: (hostId) => {
        const held = connections.get(hostId);
        return held?.phase === "ready" && !held.remote.signal.aborted;
      },
      leases: tooOldLeases(directory, connections),
      authorityAttached: true,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: sandboxes.data,
      sandboxListFailed: sandboxes.failed,
      nowMs: readAt,
    });
  }, [
    registry.data,
    readAt,
    sandboxes.data,
    sandboxes.failed,
    connections,
    activeHostId,
  ]);
  return {
    hosts,
    state:
      registry.data !== null ? "ready" : registry.failed ? "failed" : "loading",
    refresh: registry.refresh,
  };
}

function firsthand(host: HostScopeOption): FirsthandHost {
  return {
    hostId: host.hostId,
    name: host.name,
    isLocalMachine: host.isLocalMachine,
    sandbox: host.sandbox !== null,
  };
}

/** Personal's hosts, and the computers whose settings have not moved there. */
export interface Personal {
  readonly environmentId: string | null;
  readonly running: HostsRunningConfiguration["hosts"];
  readonly localRows: readonly LocalPickerRow[];
  readonly rows: readonly EnvironmentHostSummary[];
  readonly state: "loading" | "failed" | "ready";
  readonly failed: boolean;
}

export function usePersonal(hosts: readonly HostScopeOption[]): Personal {
  const fleet = useFleet();
  const connections = useConnections();
  const environments = useCell(fleet.environments);
  const environmentId =
    environments.data?.find((row) => row.kind === "personal")?.environmentId ??
    null;
  const listed = useCell(
    environmentId === null ? null : fleet.summaries.of(environmentId),
  );
  const placements = useCell(fleet.placements);
  return useMemo(() => {
    const rows = listed.data ?? [];
    const statuses = new Map(
      [...(placements.data ?? [])].map(([id, { status }]) => [id, status]),
    );
    const failedHostIds = new Set(
      [...(placements.data ?? [])].flatMap(([id, { failed }]) =>
        failed ? [id] : [],
      ),
    );
    const versions = new Map(
      [...connections].flatMap(([id, held]) =>
        held.phase === "ready"
          ? [[id, held.remote.unaryVersion("environment.status")] as const]
          : [],
      ),
    );
    const state =
      listed.data !== null
        ? "ready"
        : listed.failed || environments.failed
          ? "failed"
          : "loading";
    const running = hostsRunningConfiguration({
      rows,
      personal: true,
      localHostIds: new Set(),
      unreadHostIds: new Set(),
      runningByStatus: hosts
        .filter(
          (host) => statuses.get(host.hostId)?.principal?.kind === "personal",
        )
        .map(firsthand),
      firsthand: hosts.map(firsthand),
    }).hosts;
    const { localRows } = environmentPickerModel({
      hosts: hosts.filter(isEnvironmentComputer).map((host) => ({
        hostId: host.hostId,
        name: host.name,
        teamOwned: teamOwnsHost(host),
      })),
      statuses,
      versions,
      windowHostId: null,
      running: { state, hosts: running, unreadListedHostId: null },
      accountHosts: hosts,
      leases: [],
      failedHostIds,
    });
    const local = new Set(localRows.map((row) => row.hostId));
    return {
      environmentId,
      running: running.filter((host) => !local.has(host.hostId)),
      localRows,
      rows,
      state,
      failed: listed.failed,
    };
  }, [
    hosts,
    connections,
    environmentId,
    listed.data,
    listed.failed,
    environments.failed,
    placements.data,
  ]);
}

export interface Inventory {
  readonly state: "loading" | "failed" | "ready";
  /** The list's newest read failed; the rows are from an earlier one. */
  readonly stale: boolean;
  readonly environmentId: string | null;
  readonly envHosts: readonly HostListRowItem[];
  readonly stillLocalHosts: readonly HostListRowItem[];
  readonly latestVersion: string | null;
  /** Each host's own overrides by its id, or null before they are read. */
  readonly summaryByHostId: BuildHostsPageRowsInput["summaryByHostId"];
  readonly scopeHosts: readonly HostScopeOption[];
  /** False while the sandbox service has not answered. */
  readonly sandboxesKnown: boolean;
  readonly refresh: () => Promise<unknown>;
}

/** Every computer and sandbox of one environment, as the Hosts page lists it. */
export function useInventory(pick: EnvironmentPick): Inventory {
  const fleet = useFleet();
  const scope = useScopeHosts();
  const personal = usePersonal(scope.hosts);
  const sandboxes = useCell(fleet.sandboxes);
  const environmentId =
    pick.kind === "team"
      ? pick.environmentId
      : pick.kind === "personal"
        ? personal.environmentId
        : null;
  const listed = useCell(
    environmentId === null ? null : fleet.summaries.of(environmentId),
  );
  const overrides = useCell(
    environmentId === null ? null : fleet.overrides.of(environmentId),
  );
  const isPersonal = pick.kind === "personal";
  const summaryByHostId = useMemo<BuildHostsPageRowsInput["summaryByHostId"]>(
    () =>
      overrides.data === null
        ? null
        : new Map(
            overrides.data.map((row) => [
              row.hostId,
              row.entries.map(({ kind, key }) => ({
                kind,
                key: overrideKeyName(kind, key),
                harnessId: harnessIdOfOverride(kind, key),
              })),
            ]),
          ),
    [overrides.data],
  );
  const rows = useMemo(() => {
    if (pick.kind === "local" || pick.kind === "unresolved")
      return { envHosts: [], stillLocalHosts: [], latestVersion: null };
    return buildHostsPageRows({
      isTeamEnvironment: pick.kind === "team",
      envRecords: listed.data ?? [],
      fallbackMembers: isPersonal
        ? personal.running.map((host) => ({
            hostId: host.hostId,
            name: host.name,
            isThisComputer: host.isThisComputer,
            kind: host.kind,
          }))
        : [],
      stillLocalRows: isPersonal ? personal.localRows : [],
      scopeHosts: scope.hosts,
      listedSandboxes:
        sandboxes.data === null
          ? null
          : listedSandboxRows({ sandboxes: sandboxes.data }),
      summaryByHostId,
    });
  }, [
    pick.kind,
    isPersonal,
    listed.data,
    personal.running,
    personal.localRows,
    scope.hosts,
    sandboxes.data,
    summaryByHostId,
  ]);
  const { hosts, placements, environments } = fleet;
  const refreshListed = listed.refresh;
  const refreshOverrides = overrides.refresh;
  const refreshSandboxes = sandboxes.refresh;
  return useMemo(
    () => ({
      ...rows,
      state:
        listed.data !== null && scope.state === "ready"
          ? "ready"
          : listed.failed ||
              scope.state === "failed" ||
              personal.state === "failed"
            ? "failed"
            : "loading",
      stale: listed.failed,
      environmentId,
      summaryByHostId,
      scopeHosts: scope.hosts,
      sandboxesKnown: sandboxes.data !== null,
      refresh: () =>
        Promise.all([
          hosts.refresh(),
          environments.refresh(),
          refreshListed(),
          refreshOverrides(),
          refreshSandboxes(),
        ]).then(() => placements.refresh()),
    }),
    [
      rows,
      listed.data,
      listed.failed,
      scope.state,
      scope.hosts,
      personal.state,
      environmentId,
      summaryByHostId,
      sandboxes.data,
      hosts,
      environments,
      placements,
      refreshListed,
      refreshOverrides,
      refreshSandboxes,
    ],
  );
}
