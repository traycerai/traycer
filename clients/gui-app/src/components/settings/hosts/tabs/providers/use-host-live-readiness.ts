import { OFFLINE_LABEL } from "@/lib/host/lease-unavailability";
import { useHostUnreached } from "@/hooks/host/use-host-unreached";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  hasBorrowableRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  canonicalEnvOverrideKey,
  chooseEnvOverrideRow,
  envOverrideVarNameForHarness,
} from "@traycer/protocol/host/environment/env-override-key";
import {
  hostOsOfPlatform,
  type HostOs,
} from "@traycer/protocol/host/environment/host-os";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { useEnvironmentHostInventoryQuery } from "@/hooks/environment/use-environment-host-inventory-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  useConfigurationSource,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { formatHostLabelWithDisambiguator } from "@/components/settings/environment/environment-host-controls-model";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import { formatHostDisplayName } from "@/components/settings/environments/environments-page-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import {
  useHostOverviewPageContext,
  type HostOverviewPageContextValue,
} from "@/components/settings/hosts/host-overview-page-context";
import {
  buildHostsPageRows,
  type BuildHostsPageRowsInput,
} from "@/components/settings/hosts/hosts-page-model";
import type { HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { servesOverLocalSocket } from "@/lib/host/host-messenger";
import { useHostBinding } from "@/lib/host/runtime";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";

export interface HostLiveReadiness {
  /** True only when the host is already locally served or has an open awake session. */
  readonly liveReadable: boolean;
  /** Non-null only when `liveReadable` is true; never dials or wakes. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly isSandbox: boolean;
  readonly sandboxState: string | null;
  /** Concise inline note shown in host-live sections when `!liveReadable`. */
  readonly offlineNote: string | null;
}

/**
 * Checks whether `hostId` can answer host-live RPCs WITHOUT dialing a new
 * connection or waking a suspended sandbox.
 */
export function useHostLiveReadiness(args: {
  readonly environmentId: string | null;
  readonly hostId: string;
}): HostLiveReadiness {
  const binding = useHostBinding();
  const hostClient = binding?.hostClient ?? null;
  const computerNote = useHostUnreached(args.hostId)
    ? `${OFFLINE_LABEL.unreached}. Live host settings load when online.`
    : "Host is offline. Live host settings load when online.";
  const hostList = useConfigurationHostListQuery({
    environmentId: args.environmentId ?? "",
    enabled: args.environmentId !== null,
    poll: false,
  });
  const inventory = useEnvironmentHostInventoryQuery({
    environmentId: args.environmentId,
    enabled: args.environmentId !== null,
  });

  const subscribe = useCallback((onStoreChange: () => void) => {
    const unsubSessions = subscribeRemoteSessionReadiness(onStoreChange);
    const unsubRows = subscribeAnyHostRowChanged(onStoreChange);
    return () => {
      unsubSessions();
      unsubRows();
    };
  }, []);

  const getDirectReachable = useCallback((): boolean => {
    const entry =
      hostClient === null ? null : hostClient.resolveHostById(args.hostId);
    return (
      (entry !== null && servesOverLocalSocket(entry)) ||
      hasBorrowableRemoteSession(args.hostId)
    );
  }, [hostClient, args.hostId]);

  const directReachable = useSyncExternalStore(
    subscribe,
    getDirectReachable,
    getDirectReachable,
  );

  const record = hostList.data?.hosts.find((row) => row.hostId === args.hostId);
  const inv = inventory.data?.find((row) => row.hostId === args.hostId);
  const sandboxState = inv?.sandboxState ?? null;
  const isSandbox =
    record === undefined ? sandboxState !== null : record.kind === "sandbox";

  if (isSandbox && sandboxState !== "awake") {
    const offlineNote =
      sandboxState === "suspended"
        ? "Sandbox is suspended. Live host settings load when it is awake."
        : "Sandbox is offline. Live host settings load when it is awake.";
    return {
      liveReadable: false,
      client: null,
      isSandbox: true,
      sandboxState,
      offlineNote,
    };
  }

  if (!directReachable) {
    return {
      liveReadable: false,
      client: null,
      isSandbox,
      sandboxState,
      offlineNote: computerNote,
    };
  }

  const client =
    binding === null ? null : resolveNamedHostClient(binding, args.hostId);
  if (client === null) {
    return {
      liveReadable: false,
      client: null,
      isSandbox,
      sandboxState,
      offlineNote: computerNote,
    };
  }

  return {
    liveReadable: true,
    client,
    isSandbox,
    sandboxState,
    offlineNote: null,
  };
}

export interface HostTabMeta {
  readonly hostName: string;
  /** `hostName` or `${hostName} · ${shortId}` when another host shares the name. */
  readonly hostDisplayName: string;
  readonly hostOs: HostOs | null;
  readonly environmentName: string;
  readonly isPersonalEnvironment: boolean;
}

const PERSONAL_MEMBERSHIP_TARGET = { kind: "personal" } as const;

function resolveIsPersonalTabEnvironment(args: {
  readonly environmentId: string | null;
  readonly pageContext: HostOverviewPageContextValue | null;
  readonly envListLoaded: boolean;
  readonly envEntry: EnvironmentDescriptorV11 | undefined;
  readonly source: ConfigurationSource;
}): boolean {
  if (args.environmentId === null) return false;
  if (args.pageContext !== null) {
    return !args.pageContext.isTeamEnvironment;
  }
  if (args.envEntry !== undefined) {
    return args.envEntry.ownerKind === "user";
  }
  if (
    args.source.kind === "pool" &&
    args.source.environmentId === args.environmentId
  ) {
    return args.source.configuration === "personal";
  }
  return !args.envListLoaded;
}

function resolveTabFallbackHostName(args: {
  readonly hostId: string;
  readonly scopeHost: HostScopeOption | undefined;
  readonly listedSandbox: SandboxSummary | undefined;
  readonly hostLabel: string | null;
}): string {
  if (args.scopeHost !== undefined) return args.scopeHost.name;
  if (args.listedSandbox !== undefined) return args.listedSandbox.displayName;
  return hostNameFromLabel(args.hostLabel, args.hostId);
}

function resolveEnvironmentLabel(
  envEntry: EnvironmentDescriptorV11 | undefined,
): string | null {
  if (envEntry === undefined) return null;
  return envEntry.ownerKind === "user" ? "Personal" : envEntry.label;
}

function buildContextOrLocalTabMeta(args: {
  readonly hostId: string;
  readonly fallbackName: string;
  readonly hostOs: HostOs | null;
  readonly envLabel: string | null;
  readonly isPersonalEnvironment: boolean;
  readonly pageContext: HostOverviewPageContextValue | null;
  readonly scopeHosts: readonly HostScopeOption[];
}): HostTabMeta {
  const { pageContext, fallbackName } = args;
  const hostDisplayName =
    pageContext !== null
      ? formatHostDisplayName({
          name: fallbackName,
          shortId: pageContext.duplicateShortId ?? "",
          isDuplicateName: pageContext.duplicateShortId !== null,
        })
      : formatHostLabelWithDisambiguator(
          args.hostId,
          fallbackName,
          args.scopeHosts.map((row) => ({
            hostId: row.hostId,
            name: row.name,
          })),
        );
  return {
    hostName: fallbackName,
    hostDisplayName,
    hostOs: args.hostOs,
    environmentName:
      args.envLabel ?? pageContext?.environmentName ?? "Personal",
    isPersonalEnvironment: args.isPersonalEnvironment,
  };
}

function buildStandaloneTabMeta(args: {
  readonly hostId: string;
  readonly fallbackName: string;
  readonly hostOs: HostOs | null;
  readonly envLabel: string | null;
  readonly isPersonalEnvironment: boolean;
  readonly hosts: readonly EnvironmentHostSummary[];
  readonly personalMembers: BuildHostsPageRowsInput["fallbackMembers"];
  readonly scopeHosts: readonly HostScopeOption[];
  readonly listedSandboxes: readonly SandboxSummary[] | null;
}): HostTabMeta {
  const { envHosts } = buildHostsPageRows({
    isTeamEnvironment: !args.isPersonalEnvironment,
    envRecords: args.hosts,
    fallbackMembers: args.isPersonalEnvironment ? args.personalMembers : [],
    stillLocalRows: [],
    scopeHosts: args.scopeHosts,
    listedSandboxes: args.listedSandboxes,
    summaryByHostId: null,
  });
  const pageRow = envHosts.find((row) => row.hostId === args.hostId);
  const hostName = pageRow?.name ?? args.fallbackName;
  const identityHosts = [
    ...envHosts.map((row) => ({ hostId: row.hostId, name: row.name })),
    ...args.scopeHosts.map((row) => ({ hostId: row.hostId, name: row.name })),
  ];
  const hostDisplayName =
    pageRow?.displayLabel ??
    formatHostLabelWithDisambiguator(args.hostId, hostName, identityHosts);
  return {
    hostName,
    hostDisplayName,
    hostOs: args.hostOs,
    // Named as `useConfigurationName` names it until the list answers.
    environmentName:
      args.envLabel ?? (args.isPersonalEnvironment ? "Personal" : "this team"),
    isPersonalEnvironment: args.isPersonalEnvironment,
  };
}

export function useHostTabMeta(args: {
  readonly environmentId: string | null;
  readonly hostId: string;
}): HostTabMeta {
  const pageContext = useHostOverviewPageContext();
  const source = useConfigurationSource();
  const globalScope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const hostList = useConfigurationHostListQuery({
    environmentId: args.environmentId ?? "",
    enabled: args.environmentId !== null,
    poll: false,
  });
  const envList = useEnvironmentListQuery(true);
  const envEntry =
    args.environmentId === null
      ? undefined
      : envList.data?.environments.find(
          (row) => row.environmentId === args.environmentId,
        );
  const envLabel = resolveEnvironmentLabel(envEntry);
  const isPersonalEnvironment = resolveIsPersonalTabEnvironment({
    environmentId: args.environmentId,
    pageContext,
    envListLoaded: envList.data !== undefined,
    envEntry,
    source,
  });
  const standalonePersonal =
    args.environmentId !== null &&
    isPersonalEnvironment &&
    pageContext === null;
  const personalMembership = useHostsRunningConfiguration(
    PERSONAL_MEMBERSHIP_TARGET,
    standalonePersonal,
  );
  const sandboxList = useSandboxList(false).data ?? null;
  const listedSandboxes = useMemo(
    () => (sandboxList === null ? null : listedSandboxRows(sandboxList)),
    [sandboxList],
  );
  return useMemo(() => {
    const hosts = hostList.data?.hosts ?? [];
    const scopeHost = globalScope.hosts.find(
      (candidate) => candidate.hostId === args.hostId,
    );
    const listedSandbox = listedSandboxes?.find(
      (sandbox) => sandbox.hostId === args.hostId,
    );
    const record = hosts.find((row) => row.hostId === args.hostId);
    const fallbackName = resolveTabFallbackHostName({
      hostId: args.hostId,
      scopeHost,
      listedSandbox,
      hostLabel: record?.hostLabel ?? null,
    });
    const hostOs =
      hostOsOfPlatform(record?.hostPlatform ?? null) ??
      hostOsOfPlatform(scopeHost?.platform ?? null);
    if (pageContext !== null || args.environmentId === null) {
      return buildContextOrLocalTabMeta({
        hostId: args.hostId,
        fallbackName,
        hostOs,
        envLabel,
        isPersonalEnvironment,
        pageContext,
        scopeHosts: globalScope.hosts,
      });
    }
    return buildStandaloneTabMeta({
      hostId: args.hostId,
      fallbackName,
      hostOs,
      envLabel,
      isPersonalEnvironment,
      hosts,
      personalMembers: personalMembership.hosts,
      scopeHosts: globalScope.hosts,
      listedSandboxes,
    });
  }, [
    args.environmentId,
    args.hostId,
    envLabel,
    globalScope.hosts,
    hostList.data,
    isPersonalEnvironment,
    listedSandboxes,
    pageContext,
    personalMembership.hosts,
  ]);
}

function harnessFromKeyPrefix(keyPrefix: string): string {
  return keyPrefix.endsWith(":") ? keyPrefix.slice(0, -1) : keyPrefix;
}

function projectEnvOverrideItemsForHost(
  items: readonly ConfigurationItem[],
  hostOs: HostOs | null,
  keyPrefix: string | null,
): readonly ConfigurationItem[] {
  const targetHarness =
    keyPrefix === null ? null : harnessFromKeyPrefix(keyPrefix);
  const groups = new Map<string, ConfigurationItem[]>();
  for (const item of items) {
    if (item.kind !== "env_override") continue;
    if (
      targetHarness !== null &&
      envOverrideVarNameForHarness(item.key, targetHarness) === null
    ) {
      continue;
    }
    if (!isAllOs(item.os) && item.os !== hostOs) continue;
    const canonical = canonicalEnvOverrideKey(item.key);
    const group = groups.get(canonical) ?? [];
    group.push(item);
    groups.set(canonical, group);
  }
  const chosen: {
    readonly canonicalKey: string;
    readonly item: ConfigurationItem;
  }[] = [];
  for (const [canonicalKey, group] of groups) {
    const winner = chooseEnvOverrideRow(group, hostOs);
    if (winner !== null) chosen.push({ canonicalKey, item: winner });
  }
  chosen.sort((a, b) => a.canonicalKey.localeCompare(b.canonicalKey));
  return chosen.map((entry) => entry.item);
}

/**
 * Projects an environment's OS-scoped items for a single host's OS:
 * `item(key, hostOs) ?? item(key, "any")`.
 */
export function projectEnvItemsForHost(
  items: readonly ConfigurationItem[],
  kind: "variable" | "env_override",
  hostOs: HostOs | null,
  keyPrefix: string | null,
): readonly ConfigurationItem[] {
  if (kind === "env_override") {
    return projectEnvOverrideItemsForHost(items, hostOs, keyPrefix);
  }
  const byKey = new Map<string, ConfigurationItem>();
  for (const item of items) {
    if (item.kind !== kind) continue;
    if (keyPrefix !== null && !item.key.startsWith(keyPrefix)) continue;
    if (!isAllOs(item.os) && item.os !== hostOs) continue;
    const existing = byKey.get(item.key);
    if (existing === undefined || (hostOs !== null && item.os === hostOs)) {
      byKey.set(item.key, item);
    }
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function projectShellItemForHost(
  items: readonly ConfigurationItem[],
  hostOs: HostOs | null,
): ConfigurationItem | null {
  let fallback: ConfigurationItem | null = null;
  for (const item of items) {
    if (item.kind !== "shell" || item.key !== "shell") continue;
    if (hostOs !== null && item.os === hostOs) return item;
    if (isAllOs(item.os)) fallback = item;
  }
  return fallback;
}
