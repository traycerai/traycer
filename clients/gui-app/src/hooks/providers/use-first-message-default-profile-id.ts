import type { RefetchOptions } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { negotiatedVersionMeetsRequirement } from "@traycer-clients/shared/host-transport/host-messenger";
import { providersListV1023 } from "@traycer/protocol/host/registry";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  useDeferredDefaultProfileId,
  type DeferredDefaultProfileInput,
  type DeferredDefaultProfileResult,
} from "@/hooks/providers/use-signed-out-terminal-default-account";
import type { HostRpcRegistry } from "@/lib/host";
import { providerCliIdForHarness } from "@/lib/provider-ordering";

const ONLY_PROVIDER_REQUIREMENT = {
  method: providersListV1023.method,
  version: providersListV1023.schemaVersion,
};

/**
 * Ask alongside the catalog at handoff. Only the account decision can use
 * this answer. The caller still decides when launch is ready to start the
 * message's wait, using the full list and the catalog as before.
 */
export function useFirstMessageDefaultProfileId(
  input: DeferredDefaultProfileInput & {
    readonly client: HostClient<HostRpcRegistry> | null;
  },
): DeferredDefaultProfileResult & {
  readonly refetchScopedProvider:
    | ((options: RefetchOptions) => Promise<unknown>)
    | null;
} {
  const { client, hostId, requestId, harnessId, providers } = input;
  const version = useHostMethodSchemaVersion(hostId, "providers.list");
  const onlyProvider =
    client !== null &&
    requestId !== null &&
    input.accountFollowsDefault &&
    providers === undefined &&
    negotiatedVersionMeetsRequirement(
      version ?? undefined,
      ONLY_PROVIDER_REQUIREMENT,
    )
      ? providerCliIdForHarness(harnessId)
      : null;
  const scoped = useHostQuery<HostRpcRegistry, "providers.list">({
    client: onlyProvider === null ? null : client,
    method: "providers.list",
    params:
      onlyProvider === null ? { native: null } : { native: null, onlyProvider },
    cacheKeyIdentity: [
      "first-message",
      onlyProvider === null ? null : requestId,
    ],
    requiredHostMethodVersion: () => ONLY_PROVIDER_REQUIREMENT,
    options: {
      enabled: onlyProvider !== null,
      subscribed: onlyProvider !== null,
      gcTime: 0,
      // The caller's wait poll also covers account folders still arriving.
      poll: false,
    },
  });
  // A missing row in a partial answer says nothing about the carried account.
  const matched =
    scoped.isEnabled &&
    scoped.data?.providers.some((row) => row.providerId === onlyProvider);
  const account = useDeferredDefaultProfileId({
    ...input,
    providers: matched ? scoped.data : providers,
    providerUpdatedAt: matched ? scoped.dataUpdatedAt : input.providerUpdatedAt,
  });
  return {
    ...account,
    refetchScopedProvider:
      account.waiting && scoped.isEnabled ? scoped.refetch : null,
  };
}
