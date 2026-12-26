import type { ProvidersMcpAuthResponse } from "@traycer/protocol/host/provider-schemas";
import type { UseMutationResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { NativeAuthPollContext } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { providersMutationKeys } from "@/lib/query-keys";

interface McpAuthVariables {
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly context: NativeAuthPollContext;
  readonly action: "login" | "logout" | "forceReauth";
}

export function useProvidersMcpAuth(): UseMutationResult<
  ProvidersMcpAuthResponse,
  HostRpcError,
  McpAuthVariables
> {
  const client = useHostClient();
  return useHostMutation<
    HostRpcRegistry,
    "providers.mcpAuth",
    unknown,
    McpAuthVariables
  >({
    client,
    method: "providers.mcpAuth",
    mapVariables: ({ hostId, providerId, context, action }) => {
      if (hostId !== client.getActiveHostId())
        throw new Error("The selected computer changed.");
      return { providerId, action: { action, ...context } };
    },
    options: {
      mutationKey: providersMutationKeys.mcpAuth(),
      gcTime: 0,
      retry: false,
    },
  });
}
