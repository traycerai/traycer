import { useMemo, useSyncExternalStore } from "react";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostBusyBreakdown } from "@traycer/protocol/host/status/index";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostListRowItem } from "@/components/settings/hosts/hosts-page-model";
import {
  liveBusyBreakdown,
  liveBusySessionCount,
  liveHostBusy,
  settledBusyBreakdown,
  settledBusySessionCount,
  settledHostBusy,
} from "@/components/settings/panels/my-hosts-model";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import type { ComputerClient } from "../../../../client";
import type { Remote } from "../../controls";
import { useSettings } from "../../frame";
import { useConnection, type HostTarget } from "../access";
import { useCell, type CellReading } from "../cell";
import { useFleet, useInventory } from "../inventory";
import {
  resolveHostPolicyWriteRoute,
  type HostPolicyWriteRoute,
} from "../reference/host-policy-write-route";
import { liveOf, type Answer, type HostLive } from "./live";

const STATUS_STALE_MS = 30_000;
const EDITING_ROLES = new Set(["owner", "admin", "editor"]);

export type HostPhase = "connecting" | "usable" | "offline";

/** One computer or sandbox as its own page shows it. */
export interface HostState {
  readonly hostId: string;
  /** What the computer calls itself, or the account's name for it. */
  readonly name: string;
  readonly phase: HostPhase;
  readonly target: HostTarget;
  readonly option: HostScopeOption | null;
  /** Its row in the environment shown, or null outside it. */
  readonly row: HostListRowItem | null;
  readonly item: HostListItem | null;
  /** How many of the account's hosts share its name, itself included. */
  readonly namesakes: number;
  /** Null unless the computer answers now. */
  readonly remote: Remote | null;
  /** The same connection as the rest of the app takes it. */
  readonly computer: ComputerClient | null;
  readonly live: HostLive | null;
  /** This person may change what the environment shown runs. */
  readonly canEdit: boolean;
  readonly route: HostPolicyWriteRoute;
  readonly status: CellReading<Answer<"host.status">>;
  readonly identity: CellReading<Answer<"host.identity.get">>;
  readonly busy: HostBusy;
  /** False only once the computer has said it does not serve `method`. */
  supports(method: keyof HostRpcRegistry & string): boolean;
  retry(): void;
  refresh(): Promise<unknown>;
}

export interface HostBusy {
  readonly busy: boolean;
  readonly sessions: number | null;
  readonly breakdown: HostBusyBreakdown | null;
  /** From a read that has settled, so a confirmation can state it. */
  readonly settled: {
    readonly busy: boolean;
    readonly sessions: number | null;
    readonly breakdown: HostBusyBreakdown | null;
  };
}

const quiet = () => () => undefined;
const idle = () => null;

function useLink(remote: Remote | null) {
  return useSyncExternalStore(
    remote?.connection.subscribe ?? quiet,
    remote === null ? idle : () => remote.connection.get().state,
  );
}

function busyOf(
  status: CellReading<Answer<"host.status">>,
  live: boolean,
): HostBusy {
  const { data } = status;
  const source = {
    reportedCount: data?.busySessionCount ?? null,
    isError: status.failed,
    fetchStatus: status.loading ? ("fetching" as const) : ("idle" as const),
    isStale: status.at === null || Date.now() - status.at > STATUS_STALE_MS,
    hasLiveSource: live,
  };
  const reportedBusy = data?.busy ?? false;
  const reportedBreakdown = data?.busyBreakdown ?? null;
  return {
    busy: liveHostBusy({ ...source, reportedBusy }),
    sessions: liveBusySessionCount(source),
    breakdown: liveBusyBreakdown({ ...source, reportedBreakdown }),
    settled: {
      busy: settledHostBusy({ ...source, reportedBusy }),
      sessions: settledBusySessionCount(source),
      breakdown: settledBusyBreakdown({ ...source, reportedBreakdown }),
    },
  };
}

export function useHost(hostId: string, name: string): HostState {
  const { environments } = useSettings();
  const fleet = useFleet();
  const inventory = useInventory(environments.pick);
  const sandboxes = useCell(fleet.sandboxes);
  const option =
    inventory.scopeHosts.find((host) => host.hostId === hostId) ?? null;
  const row =
    inventory.envHosts.find((host) => host.hostId === hostId) ??
    inventory.stillLocalHosts.find((host) => host.hostId === hostId) ??
    null;
  const target = useMemo(
    () => ({ hostId, name, away: option !== null && !option.connectable }),
    [hostId, name, option],
  );
  const connection = useConnection(target);
  const opened = connection?.phase === "ready" ? connection.remote : null;
  const link = useLink(opened);
  const remote = link === "connected" ? opened : null;
  const phase: HostPhase =
    remote !== null
      ? "usable"
      : target.away || connection?.phase === "failed" || link === "lost"
        ? "offline"
        : "connecting";
  const live = opened === null ? null : liveOf(opened);
  const watched = remote === null ? null : live;
  const status = useCell(watched?.status ?? null);
  const supports = (method: keyof HostRpcRegistry & string) =>
    remote === null || remote.unaryVersion(method) !== null;
  const identity = useCell(
    watched !== null && supports("host.identity.get") ? watched.identity : null,
  );
  const environment = environments.selected;
  const shown = identity.data?.effectiveName ?? option?.name ?? name;
  const same = shown.trim().toLowerCase();
  return {
    hostId,
    name: shown,
    namesakes: inventory.scopeHosts.filter(
      (host) => host.name.trim().toLowerCase() === same,
    ).length,
    phase,
    target,
    option,
    row,
    item: option?.item ?? null,
    remote,
    computer:
      remote !== null && connection?.phase === "ready"
        ? connection.computer
        : null,
    live,
    canEdit:
      environment === null ||
      environment.kind !== "team" ||
      (environment.role !== null && EDITING_ROLES.has(environment.role)),
    route:
      row?.policyRoute ??
      resolveHostPolicyWriteRoute({
        hostId,
        isTeamSandbox: option?.sandbox?.teamOwned === true,
        listedSandboxes:
          sandboxes.data === null
            ? null
            : listedSandboxRows({ sandboxes: sandboxes.data }),
      }),
    status,
    identity,
    busy: busyOf(status, remote !== null),
    supports,
    retry() {
      if (opened !== null && link !== null) opened.connection.retry();
      else fleet.connections.open(hostId).catch(() => undefined);
      void fleet.hosts.refresh();
    },
    refresh: () =>
      Promise.all([
        inventory.refresh(),
        watched?.status.refresh(),
        watched?.identity.refresh(),
      ]),
  };
}
