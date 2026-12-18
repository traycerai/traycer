import { useCallback, useMemo, useSyncExternalStore } from "react";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  hasBorrowableRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  hostOsOfPlatform,
  type HostOs,
} from "@traycer/protocol/host/environment/host-os";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { useEnvironmentHostInventoryQuery } from "@/hooks/environment/use-environment-host-inventory-query";
import { usePickedTeamLabel } from "@/components/settings/environment/team-pick-label";
import { formatHostLabelWithDisambiguator } from "@/components/settings/environment/environment-host-controls-model";
import type { HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { servesOverLocalSocket } from "@/lib/host/host-messenger";
import { useHostBinding } from "@/lib/host/runtime";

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

  const record = hostList.data?.hosts.find(
    (row) => row.hostId === args.hostId,
  );
  const inv = inventory.data?.find((row) => row.hostId === args.hostId);
  const isSandbox = record?.kind === "sandbox";
  const sandboxState = inv?.sandboxState ?? null;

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
      offlineNote: "Host is offline. Live host settings load when online.",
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
      offlineNote: "Host is offline. Live host settings load when online.",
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
  /** `hostName` or `${hostName} (${shortId})` when another host shares the name. */
  readonly hostDisplayName: string;
  readonly hostOs: HostOs | null;
  readonly environmentName: string;
}

export function useHostTabMeta(args: {
  readonly environmentId: string | null;
  readonly hostId: string;
}): HostTabMeta {
  const hostList = useConfigurationHostListQuery({
    environmentId: args.environmentId ?? "",
    enabled: args.environmentId !== null,
    poll: false,
  });
  const envLabel = usePickedTeamLabel(args.environmentId ?? "");
  return useMemo(() => {
    const hosts = hostList.data?.hosts ?? [];
    const record = hosts.find((row) => row.hostId === args.hostId);
    const hostName = hostNameFromLabel(record?.hostLabel ?? null, args.hostId);
    const allNamed = hosts.map((row) => ({
      hostId: row.hostId,
      name: hostNameFromLabel(row.hostLabel, row.hostId),
    }));
    const hostDisplayName = formatHostLabelWithDisambiguator(
      args.hostId,
      hostName,
      allNamed,
    );
    return {
      hostName,
      hostDisplayName,
      hostOs: hostOsOfPlatform(record?.hostPlatform ?? null),
      environmentName: envLabel ?? "Personal",
    };
  }, [args.hostId, envLabel, hostList.data]);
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
