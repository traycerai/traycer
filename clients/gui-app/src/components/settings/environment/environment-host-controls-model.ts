import { createContext, useMemo } from "react";
import {
  HOST_OVERRIDE_KINDS,
  harnessIdOfOverride,
  overrideKeyName,
  type HostOverrideKind,
  type HostOverrideSummaryEntryRead,
  type HostOverrideSummaryHostRead,
} from "@traycer-clients/shared/environment/host-overrides";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import { providerIdFromHarnessOrProviderName } from "@traycer-clients/shared/providers/provider-harness-ids";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import {
  hostOsOfPlatform,
  type HostOs,
} from "@traycer/protocol/host/environment/host-os";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import {
  buildShortHostIds,
  formatHostDisplayName,
} from "@/components/settings/environments/environments-page-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import {
  buildHostsPageRows,
  type BuildHostsPageRowsInput,
} from "@/components/settings/hosts/hosts-page-model";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { useEnvironmentHostInventoryQuery } from "@/hooks/environment/use-environment-host-inventory-query";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  providerDisplayName,
  providerOrderRank,
} from "@/lib/provider-ordering";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  useConfigurationEnvironmentId,
  useConfigurationSource,
} from "./configuration-source";
import type { RunningHost } from "./hosts-running-configuration-model";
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
  /** `name` when unique, or `${name} · ${shortId}` when two hosts share a name. */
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

/**
 * Loaded tool-backed connector map (`serverId -> displayName`) supplied by
 * `EnvironmentMcpServers` so service-only connectors are excluded and picker
 * rows show human connector labels with zero extra host requests.
 */
export const EnvironmentConnectorOverridesContext = createContext<ReadonlyMap<
  string,
  string
> | null>(null);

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

export function entryMatchesScopedRules(args: {
  readonly entry: HostOverrideSummaryEntryRead;
  readonly scopes: readonly OverrideScopeMatch[];
  readonly toolBackedConnectors: ReadonlyMap<string, string> | null;
}): boolean {
  const { entry, scopes, toolBackedConnectors } = args;
  if (
    entry.kind === "mcp_server_toggle" &&
    toolBackedConnectors !== null &&
    !toolBackedConnectors.has(overrideKeyName(entry.kind, entry.key))
  ) {
    return false;
  }
  return scopes.some((scope) => entryMatchesScope(entry, scope));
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

/** An environment row set per OS: the row's OS, and the OSes with their own row for the same setting. */
export interface OsRow {
  /** Null is the all-OS row, as authn answers a kind with no per-OS rows. */
  readonly os: EnvironmentOs | null;
  readonly specificOses: ReadonlySet<HostOs>;
}

/** The OSes that have their own row for one setting, beside its `any` row. */
export function specificOsesOf(
  items: readonly {
    readonly kind: string;
    readonly key: string;
    readonly os: EnvironmentOs | null;
  }[],
  kind: string,
  key: string,
): ReadonlySet<HostOs> {
  const oses = new Set<HostOs>();
  for (const item of items) {
    if (item.kind === kind && item.key === key && !isAllOs(item.os)) {
      oses.add(item.os);
    }
  }
  return oses;
}

/**
 * The hosts an environment row reaches. On a host's OS, a row for that OS
 * wins over the `any` row; a host whose OS is unknown is counted under `any`.
 */
export function hostsReachedByRow<
  T extends Pick<EnvironmentOverrideHost, "os">,
>(hosts: readonly T[], row: OsRow | null): readonly T[] {
  if (row === null) return hosts;
  const rowOs = row.os;
  if (!isAllOs(rowOs)) return hosts.filter((host) => host.os === rowOs);
  return hosts.filter(
    (host) => host.os === null || !row.specificOses.has(host.os),
  );
}

/** Formats how many of an environment's hosts use its shared value: `"Used by all 4 hosts"`, `"Used by both hosts"`, `"Used by 3 of 4 hosts"`. */
export function formatUsedByLabel(total: number, differing: number): string {
  const using = Math.max(total - differing, 0);
  if (differing === 0) {
    if (total === 1) return "Used by 1 host";
    if (total === 2) return "Used by both hosts";
    return `Used by all ${total} hosts`;
  }
  return `Used by ${using} of ${total} hosts`;
}

/** Formats `"Differs on Linux VM"` or `"Differs on 11 hosts"` (short ID on duplicate names). */
export function formatDiffersLabel(
  hosts: ReadonlyMap<string, Pick<EnvironmentOverrideHost, "displayName">>,
  diffingIds: readonly string[],
): string {
  if (diffingIds.length === 1) {
    const match = hosts.get(diffingIds[0]);
    if (match !== undefined) return `Differs on ${match.displayName}`;
    return "Differs on 1 host";
  }
  return `Differs on ${diffingIds.length} hosts`;
}

function deduplicateNamedHosts<
  T extends { readonly hostId: string; readonly name: string },
>(hosts: readonly T[]): readonly T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const host of hosts) {
    if (seen.has(host.hostId)) continue;
    seen.add(host.hostId);
    unique.push(host);
  }
  return unique;
}

/** Format `<Host>` with short ID when two hosts in the environment share a name. */
export function formatHostLabelWithDisambiguator(
  hostId: string,
  hostName: string,
  allHosts: readonly { readonly hostId: string; readonly name: string }[],
): string {
  const withSelf = allHosts.some((host) => host.hostId === hostId)
    ? allHosts
    : [...allHosts, { hostId, name: hostName }];
  const shortIds = buildShortHostIds(deduplicateNamedHosts(withSelf));
  const idInfo = shortIds.get(hostId);
  if (idInfo === undefined) return hostName;
  return formatHostDisplayName({
    name: hostName,
    shortId: idInfo.shortId,
    isDuplicateName: idInfo.isDuplicateName,
  });
}

function stripSkillKeyPrefix(raw: string): string {
  if (raw.startsWith("store:")) return raw.slice("store:".length);
  if (raw.startsWith("builtin:")) return raw.slice("builtin:".length);
  return raw;
}

function fieldWordForOverrideEntry(
  entry: HostOverrideSummaryEntryRead,
  toolBackedConnectors: ReadonlyMap<string, string> | null,
): string {
  switch (entry.kind) {
    case "cli_path":
      return "CLI path";
    case "provider_options":
      return "CLI & Args";
    case "provider_auto_judge":
      return "Permissions";
    case "shell":
      return "Shell";
    case "mcp_server_toggle": {
      const serverId = overrideKeyName(entry.kind, entry.key);
      return toolBackedConnectors?.get(serverId) ?? serverId;
    }
    case "skill_provider_toggle":
      return stripSkillKeyPrefix(overrideKeyName(entry.kind, entry.key));
    case "variable":
    case "host_variable":
    case "env_override":
    case "host_env_override":
    case "model_provider_config":
    case "host_mcp_server":
    case "host_skill":
      return overrideKeyName(entry.kind, entry.key);
  }
}

function focusKeyForOverrideEntry(
  entry: HostOverrideSummaryEntryRead,
): string | null {
  switch (entry.kind) {
    case "cli_path":
    case "provider_options":
    case "provider_auto_judge":
      return null;
    case "shell":
      return "shell";
    case "skill_provider_toggle":
      return stripSkillKeyPrefix(overrideKeyName(entry.kind, entry.key));
    case "mcp_server_toggle":
    case "host_mcp_server":
    case "host_skill":
    case "variable":
    case "host_variable":
    case "env_override":
    case "host_env_override":
    case "model_provider_config":
      return overrideKeyName(entry.kind, entry.key);
  }
}

function providerIdForOverrideEntry(
  entry: HostOverrideSummaryEntryRead,
): ProviderId | null {
  const harnessId = harnessIdOfOverride(entry.kind, entry.key);
  return harnessId === null
    ? null
    : providerIdFromHarnessOrProviderName(harnessId);
}

/**
 * Concise field-name summary shown under a differing host in `Set for one host`,
 * never values (`try:964-980`). Cross-provider pages (`groupByProvider: true`)
 * group words under each provider in canonical `ORDERED_PROVIDERS` order.
 */
export function formatHostOverrideFieldSummary(args: {
  readonly entries: readonly HostOverrideSummaryEntryRead[];
  readonly groupByProvider: boolean;
  readonly toolBackedConnectors: ReadonlyMap<string, string> | null;
}): string {
  const { entries, groupByProvider, toolBackedConnectors } = args;
  if (entries.length === 0) return "";
  if (!groupByProvider) {
    const words = new Set<string>();
    for (const entry of entries) {
      words.add(fieldWordForOverrideEntry(entry, toolBackedConnectors));
    }
    return [...words].join(", ");
  }

  const groups = new Map<
    string,
    {
      readonly rank: number;
      readonly label: string;
      readonly words: Set<string>;
    }
  >();
  for (const entry of entries) {
    const providerId = providerIdForOverrideEntry(entry);
    const groupKey = providerId ?? "";
    let group = groups.get(groupKey);
    if (group === undefined) {
      group = {
        rank:
          providerId === null
            ? Number.MAX_SAFE_INTEGER
            : providerOrderRank(providerId),
        label: providerId === null ? "" : providerDisplayName(providerId),
        words: new Set<string>(),
      };
      groups.set(groupKey, group);
    }
    group.words.add(fieldWordForOverrideEntry(entry, toolBackedConnectors));
  }

  return [...groups.values()]
    .toSorted((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      return left.label.localeCompare(right.label);
    })
    .map((group) => {
      const joined = [...group.words].join(", ");
      return group.label.length > 0 ? `${group.label} · ${joined}` : joined;
    })
    .join(", ");
}

export interface ResolvedOverrideLandingTarget {
  readonly providerId: ProviderId | null;
  readonly focusKey: string | null;
}

/**
 * Deterministic `(providerId, focusKey)` landing target for a host's matched
 * override entries, ranked by canonical `ORDERED_PROVIDERS` order, override
 * kind order, and key.
 */
export function resolveOverrideLandingTarget(
  entries: readonly HostOverrideSummaryEntryRead[],
): ResolvedOverrideLandingTarget {
  if (entries.length === 0) {
    return { providerId: null, focusKey: null };
  }
  const ranked = entries
    .map((entry) => {
      const providerId = providerIdForOverrideEntry(entry);
      return {
        entry,
        providerId,
        providerRank:
          providerId === null
            ? Number.MAX_SAFE_INTEGER
            : providerOrderRank(providerId),
        kindRank: HOST_OVERRIDE_KINDS.indexOf(entry.kind),
        focusKey: focusKeyForOverrideEntry(entry),
      };
    })
    .toSorted((left, right) => {
      if (left.providerRank !== right.providerRank) {
        return left.providerRank - right.providerRank;
      }
      if (left.kindRank !== right.kindRank) {
        return left.kindRank - right.kindRank;
      }
      return left.entry.key.localeCompare(right.entry.key);
    });
  const winner = ranked[0];
  return {
    providerId: winner.providerId,
    focusKey: winner.focusKey,
  };
}

export type ConnectorDifference = ReadonlyMap<
  string,
  ResolvedOverrideLandingTarget
>;

/** Keep summary order, ranking each confirmed host's providers independently. */
export function connectorDifferencesByServer(
  summary: readonly HostOverrideSummaryHostRead[] | undefined,
  members: ReadonlyMap<string, EnvironmentOverrideHost>,
): ReadonlyMap<string, ConnectorDifference> {
  const differences = new Map<
    string,
    Map<string, ResolvedOverrideLandingTarget>
  >();
  for (const host of summary ?? []) {
    if (!members.has(host.hostId)) continue;
    const byServer = Map.groupBy(
      host.entries.filter(
        (entry) =>
          entry.kind === "mcp_server_toggle" && entry.key.includes(":"),
      ),
      (entry) => overrideKeyName(entry.kind, entry.key),
    );
    for (const [serverId, entries] of byServer) {
      let targets = differences.get(serverId);
      if (targets === undefined) {
        targets = new Map();
        differences.set(serverId, targets);
      }
      targets.set(host.hostId, resolveOverrideLandingTarget(entries));
    }
  }
  return differences;
}

function hostStatusLabel(args: {
  readonly os: HostOs | null;
  readonly isThisComputer: boolean;
  readonly kind: "computer" | "sandbox";
  readonly reachable: boolean;
  readonly sandboxState: string | null;
}): string {
  if (args.isThisComputer) {
    return args.os === "macos" ? "This Mac" : "This computer";
  }
  if (args.kind === "sandbox") {
    if (args.sandboxState === null || args.sandboxState === "awake") return "";
    return (
      args.sandboxState.slice(0, 1).toUpperCase() + args.sandboxState.slice(1)
    );
  }
  return args.reachable ? "" : "Offline";
}

function resolveFallbackOverrideName(args: {
  readonly host: RunningHost;
  readonly scopeById: ReadonlyMap<string, HostScopeOption>;
  readonly sandboxById: ReadonlyMap<string, SandboxSummary>;
  readonly recordById: ReadonlyMap<
    string,
    BuildHostsPageRowsInput["envRecords"][number]
  >;
}): string {
  const scopeHost = args.scopeById.get(args.host.hostId);
  if (scopeHost !== undefined) return scopeHost.name;
  const sandbox = args.sandboxById.get(args.host.hostId);
  if (sandbox !== undefined) return sandbox.displayName;
  const record = args.recordById.get(args.host.hostId);
  if (record?.hostLabel !== undefined && record.hostLabel !== null) {
    return record.hostLabel;
  }
  return args.host.name;
}

export function firstByHostId<T extends { readonly hostId: string }>(
  rows: readonly T[],
): ReadonlyMap<string, T> {
  const map = new Map<string, T>();
  for (const row of rows) {
    if (!map.has(row.hostId)) map.set(row.hostId, row);
  }
  return map;
}

function buildOverrideHostEntries(args: {
  readonly isTeamEnvironment: boolean;
  readonly membershipHosts: readonly RunningHost[];
  readonly hostRecords: BuildHostsPageRowsInput["envRecords"];
  readonly inventoryRows: readonly {
    readonly hostId: string;
    readonly sandboxState: string | null;
  }[];
  readonly scopeHosts: readonly HostScopeOption[];
  readonly listedSandboxes: readonly SandboxSummary[] | null;
}): readonly EnvironmentOverrideHost[] {
  const uniqueMembers = deduplicateNamedHosts(args.membershipHosts);
  if (uniqueMembers.length === 0) return [];
  const byId = firstByHostId(args.hostRecords);
  const invById = firstByHostId(args.inventoryRows);
  const scopeById = firstByHostId(args.scopeHosts);
  const sandboxById = firstByHostId(args.listedSandboxes ?? []);
  const { envHosts } = buildHostsPageRows({
    isTeamEnvironment: args.isTeamEnvironment,
    envRecords: args.hostRecords,
    fallbackMembers: args.isTeamEnvironment ? [] : uniqueMembers,
    stillLocalRows: [],
    scopeHosts: args.scopeHosts,
    listedSandboxes: args.listedSandboxes,
    summaryByHostId: null,
  });
  const pageRowById = new Map(envHosts.map((row) => [row.hostId, row]));
  const members = uniqueMembers.map((host) => {
    const pageRow = pageRowById.get(host.hostId);
    const name =
      pageRow?.name ??
      resolveFallbackOverrideName({
        host,
        scopeById,
        sandboxById,
        recordById: byId,
      });
    return { hostId: host.hostId, name, host, pageRow };
  });
  // A sandbox can remain a member after it leaves the Hosts page. Its
  // fallback name must participate in the visible rows' collisions too.
  const memberIds = members.some(({ pageRow }) => pageRow === undefined)
    ? buildShortHostIds(
        deduplicateNamedHosts([...envHosts, ...args.scopeHosts, ...members]),
      )
    : null;
  return members.map(({ hostId, name, host, pageRow }) => {
    const record = byId.get(hostId);
    const inv = invById.get(hostId);
    const { shortId, isDuplicateName: duplicateName } = memberIds?.get(
      hostId,
    ) ??
      pageRow ?? {
        shortId: hostId.slice(0, 4),
        isDuplicateName: false,
      };
    const kind = host.kind === "sandbox" ? "sandbox" : "computer";
    const os =
      hostOsOfPlatform(record?.hostPlatform ?? null) ??
      hostOsOfPlatform(scopeById.get(hostId)?.platform ?? null);
    return {
      hostId,
      name,
      shortId,
      duplicateName,
      displayName: formatHostDisplayName({
        name,
        shortId,
        isDuplicateName: duplicateName,
      }),
      kind,
      isThisComputer: host.isThisComputer,
      os,
      statusLabel: hostStatusLabel({
        os,
        isThisComputer: host.isThisComputer,
        kind,
        reachable: record?.reachable ?? false,
        sandboxState: inv?.sandboxState ?? null,
      }),
    };
  });
}

/**
 * The hosts of the current cloud environment, with known OS and status
 * (zero host dials, zero sandbox wakes).
 */
export function useEnvironmentOverrideHosts(): readonly EnvironmentOverrideHost[] {
  return useEnvironmentOverrideHostList().hosts;
}

/** The environment's hosts, and how far its host list has answered. */
export interface EnvironmentOverrideHostList {
  readonly hosts: readonly EnvironmentOverrideHost[];
  readonly state: "loading" | "ready" | "failed";
  /**
   * Every host is known, this computer included: an exact count ("Used by
   * all 4 hosts") waits for this, while confirmed hosts stay usable before it.
   */
  readonly complete: boolean;
  /** A listed host whose own status is still unread: it joins `hosts` once read. */
  readonly pendingHostId: string | null;
}

/**
 * Set by a page that shows "Used by" labels from one read of its host list,
 * so each label does not subscribe to the membership itself.
 */
export const EnvironmentHostsCompleteContext = createContext(false);

export function useEnvironmentOverrideHostList(): EnvironmentOverrideHostList {
  const source = useConfigurationSource();
  const environmentId = useConfigurationEnvironmentId();
  const isPool = source.kind === "pool" && environmentId !== null;
  const isTeamEnvironment =
    source.kind === "pool" && source.configuration === "team";
  const target =
    source.kind === "pool" && source.configuration === "team"
      ? ({ kind: "team", environmentId: source.environmentId } as const)
      : ({ kind: "personal" } as const);
  const membership = useHostsRunningConfiguration(target, isPool);
  const globalScope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const hostList = useConfigurationHostListQuery({
    environmentId: environmentId ?? "",
    enabled: isPool,
    poll: false,
  });
  const inventory = useEnvironmentHostInventoryQuery({
    environmentId,
    enabled: isPool,
  });
  const sandboxList = useSandboxList(false).data ?? null;
  const listedSandboxes = useMemo(
    () => (sandboxList === null ? null : listedSandboxRows(sandboxList)),
    [sandboxList],
  );
  const complete =
    membership.state === "ready" && !membership.thisComputerUnread;
  const hosts = useMemo(() => {
    if (!isPool) return [];
    return buildOverrideHostEntries({
      isTeamEnvironment,
      membershipHosts: membership.hosts,
      hostRecords: hostList.data?.hosts ?? [],
      inventoryRows: inventory.data ?? [],
      scopeHosts: globalScope.hosts,
      listedSandboxes,
    });
  }, [
    globalScope.hosts,
    inventory.data,
    hostList.data,
    isPool,
    isTeamEnvironment,
    listedSandboxes,
    membership.hosts,
  ]);
  return {
    hosts,
    state: membership.state,
    complete,
    pendingHostId: membership.unreadListedHostId,
  };
}
