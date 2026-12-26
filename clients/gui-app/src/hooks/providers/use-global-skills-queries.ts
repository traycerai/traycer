import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type { ProviderNativeAccountSelector } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useHostQueriesWithResponseMap } from "@/hooks/host/use-host-queries";
import {
  mapProvidersListToSkills,
  type SkillsListData,
} from "@/hooks/providers/native-response-map";
import type { HostRpcRegistry } from "@/lib/host";
import { nativeSkillsListParams } from "@/lib/query-keys/providers-native-query-keys";

/** One provider to ask for its skills. */
export interface GlobalSkillsAsk {
  readonly providerId: ProviderId;
  /** Whose skills, for a provider that keeps them by account; else null. */
  readonly account: ProviderNativeAccountSelector | null;
}

/**
 * The skills several providers read outside of projects, on the computer that
 * `client` addresses: an answer for each of `asks`, in their order.
 */
export function useGlobalSkillsQueries(
  client: HostClient<HostRpcRegistry> | null,
  asks: readonly GlobalSkillsAsk[],
): readonly HostQueryResult<SkillsListData>[] {
  return useHostQueriesWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    SkillsListData
  >({
    client,
    cacheKeyIdentity: "global-skills",
    requests: asks.map(({ providerId, account }) => ({
      method: "providers.list",
      params: nativeSkillsListParams({
        providerId,
        scope: "global",
        workspaceRoot: null,
        account,
      }),
    })),
    requiredHostMethodVersion: ({ params }) =>
      params.native?.account === undefined
        ? null
        : ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
    mapResponse: ({ response }) => mapProvidersListToSkills({ response }),
    options: { staleTime: 30_000, poll: false },
  });
}
