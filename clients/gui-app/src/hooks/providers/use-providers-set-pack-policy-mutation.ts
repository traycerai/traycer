import type { UseMutationResult } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostClient } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import { useSettingsSave } from "@/hooks/environment/use-settings-save";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";

const PACK_SAVE_KINDS = ["pack_policy"] as const;

type SetPackPolicyMutationResult = UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.setPackPolicy">,
  HostRpcError,
  RequestOfMethod<HostRpcRegistry, "providers.setPackPolicy">,
  SetPackPolicyMutationContext
>;

interface SetPackPolicyMutationContext {
  readonly hostId: string | null;
}

/**
 * Set per-pack auto-download policy. Echoes the durable value on success.
 * Policy write failures have no typed-refusal arm — toast a host error.
 */
export function useProvidersSetPackPolicy(): SetPackPolicyMutationResult {
  return useProvidersSetPackPolicyForClient(useHostClient());
}

export function useProvidersSetPackPolicyForClient(
  client: HostClient<HostRpcRegistry> | null,
): SetPackPolicyMutationResult {
  const queryClient = useQueryClient();
  const prepareSave = useSettingsSave(client, PACK_SAVE_KINDS);
  const cloudSource = useEnvironmentCloud();
  return useHostMutation<
    HostRpcRegistry,
    "providers.setPackPolicy",
    SetPackPolicyMutationContext
  >({
    client,
    method: "providers.setPackPolicy",
    mapVariables: (variables) => variables,
    followSettingsSave: {
      source: cloudSource,
      follow: (request, sentOn, pressedOn) =>
        prepareSave(
          { method: "providers.setPackPolicy", request },
          sentOn.getActiveHostId(),
          pressedOn,
        ),
      answerSaved: ({ request }) =>
        Promise.resolve({ autoDownload: request.autoDownload }),
    },
    options: {
      mutationKey: providersMutationKeys.setPackPolicy(),
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (_result, _variables, context) => {
        if (context.hostId === null) return undefined;
        // Returned, so the save stays pending until the list is read again:
        // the panel sends both halves of the pack's policy from that list, and
        // its next save must not carry the value this one replaced.
        return queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(context.hostId, "providers.list"),
        });
      },
      onError: (error) => {
        toastFromHostError(error, "Couldn't update auto-download.");
      },
    },
  });
}
