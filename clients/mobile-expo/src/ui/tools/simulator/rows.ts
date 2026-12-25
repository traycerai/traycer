import type {
  SimulatorCatalogRecord,
  SimulatorSessionEndReason,
} from "@traycer/protocol/host/simulator/catalog-contracts";
import type { SimulatorPlatform } from "@traycer/protocol/host/simulator/schemas";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { isBrowserDeviceOffline } from "@/components/epic-canvas/sidebar/browser-device-availability";
import { hostNameFromLabel } from "@/lib/host/host-name";
import type { SimulatorPendingOpen } from "@/stores/epics/simulator-pending-opens-store";

// The rules of the reference's `use-simulator-list-model.ts`, whose module
// also draws.

interface Named {
  readonly key: string;
  readonly hostId: string;
  readonly name: string;
  readonly platform: SimulatorPlatform;
  readonly version: string;
}

/** One copy this task holds, however many sessions hold it. */
export interface LiveRow extends Named {
  readonly kind: "live";
  readonly instanceKey: string;
  readonly simulatorId: string;
  readonly drivenByAgent: boolean;
  readonly idleUntil: number | null;
  /** Every session in the row; closing it ends each. */
  readonly records: readonly SimulatorCatalogRecord[];
}

/** One session that ended without its owner closing it, until dismissed. */
export interface EndedRow extends Named {
  readonly kind: "ended";
  readonly reason: SimulatorSessionEndReason;
  readonly records: readonly SimulatorCatalogRecord[];
}

/** An open the catalog does not list yet. */
export interface PendingRow extends Named {
  readonly kind: "pending";
  readonly requestId: string;
  /** It joins a running copy, so nothing boots. */
  readonly attaching: boolean;
}

export type SimulatorRow = LiveRow | EndedRow | PendingRow;

export interface SimulatorGroup {
  readonly hostId: string;
  readonly name: string;
  readonly offline: boolean;
  readonly data: readonly SimulatorRow[];
}

const id = (...parts: readonly (string | null)[]) => JSON.stringify(parts);

function liveRow(records: readonly SimulatorCatalogRecord[]): LiveRow {
  const sorted = [...records].sort(
    (a, b) => b.lastActivityAt - a.lastActivityAt,
  );
  const [newest] = sorted;
  const { hostId, instanceKey, simulatorId, name, platform, version } = newest;
  return {
    kind: "live",
    key: id("live", hostId, instanceKey),
    hostId,
    instanceKey,
    simulatorId,
    name,
    platform,
    version,
    drivenByAgent: sorted.some((record) => record.drivenByAgent),
    idleUntil:
      sorted.find((record) => record.idleUntil !== null)?.idleUntil ?? null,
    records: sorted,
  };
}

/** Keyed by what it named, so a second press of the same Boot adds no row. */
function pendingRow(open: SimulatorPendingOpen): PendingRow {
  const { hostId, simulatorId, instanceKey, name, platform, version } = open;
  return {
    kind: "pending",
    key: id("pending", hostId, simulatorId, instanceKey),
    hostId,
    name,
    platform,
    version,
    requestId: open.requestId,
    attaching: instanceKey !== null,
  };
}

export function simulatorGroups({
  records,
  pending,
  hosts,
}: {
  readonly records: readonly SimulatorCatalogRecord[];
  readonly pending: readonly SimulatorPendingOpen[];
  readonly hosts: readonly HostScopeOption[];
}): readonly SimulatorGroup[] {
  const sessions = new Set<string>();
  const copies = new Map<string, SimulatorCatalogRecord[]>();
  const ended: EndedRow[] = [];
  for (const record of records) {
    const { hostId, sessionId, endedReason, name, platform, version } = record;
    sessions.add(id(hostId, sessionId));
    if (endedReason !== null) {
      ended.push({
        kind: "ended",
        key: id("ended", hostId, sessionId),
        hostId,
        name,
        platform,
        version,
        reason: endedReason,
        records: [record],
      });
      continue;
    }
    const copy = id(hostId, record.instanceKey);
    const held = copies.get(copy);
    if (held === undefined) copies.set(copy, [record]);
    else held.push(record);
  }
  const waiting = new Map<string, PendingRow>();
  for (const open of pending) {
    const { hostId, sessionId, instanceKey } = open;
    if (sessionId !== null && sessions.has(id(hostId, sessionId))) continue;
    if (instanceKey !== null && copies.has(id(hostId, instanceKey))) continue;
    const row = pendingRow(open);
    if (!waiting.has(row.key)) waiting.set(row.key, row);
  }

  const byHost = new Map<string, SimulatorRow[]>();
  for (const row of [
    ...[...copies.values()].map(liveRow),
    ...ended,
    ...waiting.values(),
  ]) {
    const rows = byHost.get(row.hostId);
    if (rows === undefined) byHost.set(row.hostId, [row]);
    else rows.push(row);
  }
  const known = new Map(hosts.map((host) => [host.hostId, host]));
  return [...byHost]
    .filter(([hostId]) => known.get(hostId)?.health.state !== "removed")
    .map(([hostId, rows]) => ({
      hostId,
      name: hostNameFromLabel(known.get(hostId)?.name ?? null, hostId),
      offline: isBrowserDeviceOffline(known.get(hostId)),
      data: rows.sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
