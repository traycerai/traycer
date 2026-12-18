import { useMemo } from "react";
import type {
  HostOverrideKind,
  HostOverrideSummaryEntryRead,
  HostOverrideSummaryHostRead,
} from "@traycer-clients/shared/environment/host-overrides";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import {
  hostOsOfPlatform,
  type HostOs,
} from "@traycer/protocol/host/environment/host-os";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { useEnvironmentHostInventoryQuery } from "@/hooks/environment/use-environment-host-inventory-query";
import {
  useConfigurationEnvironmentId,
  useConfigurationSource,
} from "./configuration-source";
import { useHostsRunningConfiguration } from "./use-hosts-running-configuration";

export const OS_LABEL: Readonly<Record<HostOs, string>> = {
  linux: "Linux",
  macos: "macOS",
  windows: "Windows",
};

/** Only Claude Code currently provides its own built-in command classifier. */
export function providerHasNativeAutoJudge(providerId: ProviderId): boolean {
  return providerId === "claude-code";
}

export interface EnvironmentOverrideHost {
  readonly hostId: string;
  readonly name: string;
  readonly shortId: string;
  readonly duplicateName: boolean;
  /** `name` when unique, or `${name} (${shortId})` when two hosts share a name. */
  readonly displayName: string;
  readonly kind: "computer" | "sandbox";
  readonly isThisComputer: boolean;
  readonly os: HostOs | null;
  readonly statusLabel: string;
}

export interface OverrideScopeMatch {
  readonly kinds: readonly HostOverrideKind[];
  readonly exactKey: string | null;
  readonly keyPrefix: string | null;
  readonly keys: ReadonlySet<string> | null;
  /**
   * For per-OS items (`variable`, `shell`, `env_override`), the exact OS tab
   * row this link sits on. Matches ONLY entries whose `effectiveEnvOs` equals
   * `envOs`, so a Linux override attaches to the Linux row when one exists and
   * to the `any` row otherwise. Pass `null` for non-OS-scoped items.
   */
  readonly envOs: EnvironmentOs | null;
}

export function entryMatchesScope(
  entry: HostOverrideSummaryEntryRead,
  scope: OverrideScopeMatch,
): boolean {
  if (!scope.kinds.includes(entry.kind)) return false;
  if (scope.exactKey !== null && entry.key !== scope.exactKey) return false;
  if (scope.keyPrefix !== null && !entry.key.startsWith(scope.keyPrefix)) {
    return false;
  }
  if (scope.keys !== null && !scope.keys.has(entry.key)) return false;
  return scope.envOs === null || entry.effectiveEnvOs === scope.envOs;
}

/** Host IDs from authn's summary that differ in `scope`. */
export function diffingHostIdsFor(
  summary: readonly HostOverrideSummaryHostRead[] | undefined,
  scope: OverrideScopeMatch,
): readonly string[] {
  if (summary === undefined) return [];
  const ids: string[] = [];
  for (const host of summary) {
    if (host.entries.some((entry) => entryMatchesScope(entry, scope))) {
      ids.push(host.hostId);
    }
  }
  return ids;
}

/**
 * Host IDs from authn's summary that differ on any provider's override whose
 * key ends with `keySuffix` (e.g. `:<mcpServerId>` or `:store:<skillId>`).
 */
export function diffingHostIdsForKeySuffix(
  summary: readonly HostOverrideSummaryHostRead[] | undefined,
  kinds: readonly HostOverrideKind[],
  keySuffix: string,
): readonly string[] {
  if (summary === undefined) return [];
  const ids: string[] = [];
  for (const host of summary) {
    if (
      host.entries.some(
        (entry) => kinds.includes(entry.kind) && entry.key.endsWith(keySuffix),
      )
    ) {
      ids.push(host.hostId);
    }
  }
  return ids;
}

/** Formats `"Differs on Linux VM"` or `"Differs on 11 hosts"` (short ID on duplicate names). */
export function formatDiffersLabel(
  hosts: readonly Pick<EnvironmentOverrideHost, "hostId" | "displayName">[],
  diffingIds: readonly string[],
): string {
  if (diffingIds.length === 1) {
    const soleId = diffingIds[0];
    const match = hosts.find((host) => host.hostId === soleId);
    if (match !== undefined) return `Differs on ${match.displayName}`;
    return "Differs on 1 host";
  }
  return `Differs on ${diffingIds.length} hosts`;
}

/** Format `<Host>` with short ID when two hosts in the environment share a name. */
export function formatHostLabelWithDisambiguator(
  hostId: string,
  hostName: string,
  allHosts: readonly { readonly hostId: string; readonly name: string }[],
): string {
  const duplicate = allHosts.some(
    (other) => other.hostId !== hostId && other.name === hostName,
  );
  return duplicate ? `${hostName} (${hostId.slice(0, 8)})` : hostName;
}

function hostStatusLabel(args: {
  readonly isThisComputer: boolean;
  readonly kind: "computer" | "sandbox";
  readonly reachable: boolean;
  readonly sandboxState: string | null;
}): string {
  if (args.isThisComputer) return "This Mac";
  if (args.kind === "sandbox") {
    if (args.sandboxState === null || args.sandboxState === "awake") return "";
    return (
      args.sandboxState.slice(0, 1).toUpperCase() + args.sandboxState.slice(1)
    );
  }
  return args.reachable ? "" : "Offline";
}

function buildOverrideHostEntries(args: {
  readonly membershipHosts: readonly {
    readonly hostId: string;
    readonly hostName: string;
    readonly kind: string;
    readonly isThisComputer: boolean;
  }[];
  readonly hostRecords: readonly {
    readonly hostId: string;
    readonly hostPlatform: string | null;
    readonly reachable: boolean;
  }[];
  readonly inventoryRows: readonly {
    readonly hostId: string;
    readonly sandboxState: string | null;
  }[];
}): readonly EnvironmentOverrideHost[] {
  const byId = new Map(args.hostRecords.map((row) => [row.hostId, row]));
  const invById = new Map(args.inventoryRows.map((row) => [row.hostId, row]));
  const nameCounts = new Map<string, number>();
  for (const host of args.membershipHosts) {
    nameCounts.set(host.hostName, (nameCounts.get(host.hostName) ?? 0) + 1);
  }
  return args.membershipHosts.map((host) => {
    const record = byId.get(host.hostId);
    const inv = invById.get(host.hostId);
    const shortId = host.hostId.slice(0, 8);
    const duplicateName = (nameCounts.get(host.hostName) ?? 0) > 1;
    const kind = host.kind === "sandbox" ? "sandbox" : "computer";
    return {
      hostId: host.hostId,
      name: host.hostName,
      shortId,
      duplicateName,
      displayName: duplicateName
        ? `${host.hostName} (${shortId})`
        : host.hostName,
      kind,
      isThisComputer: host.isThisComputer,
      os: hostOsOfPlatform(record?.hostPlatform ?? null),
      statusLabel: hostStatusLabel({
        isThisComputer: host.isThisComputer,
        kind,
        reachable: record?.reachable ?? false,
        sandboxState: inv?.sandboxState ?? null,
      }),
    };
  });
}

/**
 * The hosts of the current cloud environment, enriched with OS and status from
 * authn only (zero host dials, zero sandbox wakes).
 */
export function useEnvironmentOverrideHosts(): readonly EnvironmentOverrideHost[] {
  const source = useConfigurationSource();
  const environmentId = useConfigurationEnvironmentId();
  const isPool = source.kind === "pool" && environmentId !== null;
  const target =
    source.kind === "pool" && source.configuration === "team"
      ? ({ kind: "team", environmentId: source.environmentId } as const)
      : ({ kind: "personal" } as const);
  const membership = useHostsRunningConfiguration(target, isPool);
  const hostList = useConfigurationHostListQuery({
    environmentId: environmentId ?? "",
    enabled: isPool,
    poll: false,
  });
  const inventory = useEnvironmentHostInventoryQuery({
    environmentId,
    enabled: isPool,
  });
  return useMemo(() => {
    if (!isPool) return [];
    return buildOverrideHostEntries({
      membershipHosts: membership.hosts,
      hostRecords: hostList.data?.hosts ?? [],
      inventoryRows: inventory.data ?? [],
    });
  }, [inventory.data, hostList.data, isPool, membership.hosts]);
}
