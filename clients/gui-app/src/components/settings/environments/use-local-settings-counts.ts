import { useCallback, useSyncExternalStore } from "react";
import {
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { subscribeToQueryFamily } from "@/lib/query/subscribe-to-query-family";
import { hostQueryKeys } from "@/lib/query-keys";
import { CLASSIC_PROVIDERS_LIST_PARAMS } from "@/lib/query-keys/providers-native-query-keys";

type Catalog = ResponseOfMethod<HostRpcRegistry, "providers.list">;
type Variables = ResponseOfMethod<HostRpcRegistry, "config.env.list">;

function cached<T>(client: QueryClient, key: QueryKey): T | undefined {
  const state = client.getQueryState<T>(key);
  return state?.status === "success" && !state.isInvalidated
    ? state.data
    : undefined;
}

function countWord(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function localCounts(client: QueryClient, hostId: string): string {
  const catalog = cached<Catalog>(
    client,
    hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      hostId,
      "providers.list",
      CLASSIC_PROVIDERS_LIST_PARAMS,
    ),
  );
  const variables = cached<Variables>(
    client,
    hostQueryKeys.method<HostRpcRegistry, "config.env.list">(
      hostId,
      "config.env.list",
      {},
    ),
  );
  const counts: string[] = [];
  if (catalog !== undefined) {
    counts.push(
      countWord(
        catalog.providers.filter((provider) => provider.enabled).length,
        "provider",
      ),
    );
  }
  if (variables !== undefined)
    counts.push(countWord(variables.entries.length, "variable"));
  return counts.join(" · ");
}

/** Preview only. Never open a connection or ask a host to list its settings. */
export function useLocalSettingsCounts(hostId: string): string {
  const client = useQueryClient();
  const subscribe = useCallback(
    (notify: () => void) =>
      subscribeToQueryFamily(
        client,
        (key) =>
          key[0] === "host" &&
          key[1] === hostId &&
          (key[2] === "providers.list" || key[2] === "config.env.list"),
        notify,
      ),
    [client, hostId],
  );
  return useSyncExternalStore(subscribe, () => localCounts(client, hostId));
}
