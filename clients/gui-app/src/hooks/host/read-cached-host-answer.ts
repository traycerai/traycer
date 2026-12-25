import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostQueryEntryKey } from "@/hooks/host/use-host-query";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";

/**
 * What a read of `method` through `client` last answered, taken from the query
 * cache: no host is asked, and nothing draws again when the answer changes.
 */
export function readCachedHostAnswer<
  Method extends keyof HostRpcRegistry & string,
>(
  queryClient: QueryClient,
  read: {
    readonly client: HostClient<HostRpcRegistry>;
    readonly method: Method;
    readonly params: RequestOfMethod<HostRpcRegistry, Method>;
    readonly cacheKeyIdentity: ReadonlyArray<unknown> | undefined;
  },
): ResponseOfMethod<HostRpcRegistry, Method> | undefined {
  const { client, ...entry } = read;
  return queryClient.getQueryData(
    hostQueryEntryKey<HostRpcRegistry, Method>({
      ...entry,
      hostId: readHostReadiness(client).hostId,
      effectiveHostId: readEffectiveHostIdSnapshot(),
      serving: readAppServingDecision(),
    }),
  );
}
