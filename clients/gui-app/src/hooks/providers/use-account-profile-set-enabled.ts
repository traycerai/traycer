import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRpcError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  type ProviderProfile,
  TUI_HARNESS_ID_TO_PROVIDER_ID,
} from "@traycer/protocol/host/provider-schemas";
import { profileUsesRecord } from "@/components/providers/provider-profile-model";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { expectedHostOf } from "@/lib/host/expected-host";
import {
  HOST_UNSUPPORTED_MESSAGE,
  toastFromHostError,
} from "@/lib/host-error-toast";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import {
  onPressedSignIn,
  useAuthSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useProvidersSetProfileEnabledForClient } from "./use-providers-set-profile-enabled-mutation";

type SetEnabledRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.setProfileEnabled"
>;

/**
 * Settings, usage and the composer's Enable profile share the record edit;
 * other consumers keep their local action.
 */
export function useAccountProfileSetEnabledForClient(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string | null,
  source: {
    readonly profiles: readonly ProviderProfile[];
    readonly environmentId: string | undefined;
  },
): { readonly mutate: (variables: SetEnabledRequest) => void } {
  const local = useProvidersSetProfileEnabledForClient(client, providerId);
  const auth = useHostBinding()?.auth ?? null;
  const queryClient = useQueryClient();
  const hostId = useRequesterHostId(client);
  const press = useAuthSavePress(auth);
  const record = usePressCapturedMutation<
    void,
    HostRpcError,
    SetEnabledRequest & { readonly environmentId: string | undefined },
    PressedCloudSave
  >(press, {
    mutationKey: providersMutationKeys.setProfileEnabled(hostId, providerId),
    retry: false,
    mutationFn: (variables, pressed) =>
      onPressedSignIn(
        pressed,
        "profile-records.set-enabled",
        "Couldn't update profile availability.",
        async () => {
          if (variables.environmentId === undefined)
            throw enablementError("E_HOST_UNSUPPORTED");
          if (hostId === null || client === null || auth === null)
            throw enablementError("RPC_ERROR");
          const pinnedClient = resolveNamedHostClient(
            { hostClient: client },
            hostId,
          );
          const context = pinnedClient?.getRequestContext() ?? null;
          if (
            context === null ||
            context.abortSignal.aborted ||
            !context.cloudAuthorized
          )
            throw enablementError("RPC_ERROR");
          const harnessId =
            Object.entries(TUI_HARNESS_ID_TO_PROVIDER_ID).find(
              (entry) => entry[1] === variables.providerId,
            )?.[0] ?? variables.providerId;
          const result = await auth.setProfileRecordEnabled(
            {
              environmentId: variables.environmentId,
              expectedHost: expectedHostOf(pinnedClient, hostId, queryClient),
            },
            harnessId,
            { profileId: variables.profileId, enabled: variables.enabled },
            context.abortSignal,
          );
          if (["ok", "forbidden", "conflict"].includes(result.kind)) {
            await queryClient.invalidateQueries({
              queryKey: hostQueryKeys.method<HostRpcRegistry, "providers.list">(
                hostId,
                "providers.list",
                { native: null },
              ),
              exact: true,
            });
          }
          if (result.kind === "forbidden") throw enablementError("FORBIDDEN");
          if (result.kind === "conflict")
            throw enablementError("binding-changed");
          if (result.kind === "failed") throw enablementError("RPC_ERROR");
        },
      ),
    onError: (error) =>
      toastFromHostError(error, "Couldn't update profile availability."),
  });
  return {
    mutate: (variables) => {
      const profile = source.profiles.find(
        (row) => row.profileId === variables.profileId,
      );
      if (profile !== undefined && profileUsesRecord(profile))
        record.mutate({ ...variables, environmentId: source.environmentId });
      else local.mutate(variables);
    },
  };
}

function enablementError(
  code: "RPC_ERROR" | "FORBIDDEN" | "binding-changed" | "E_HOST_UNSUPPORTED",
): HostRpcError {
  return new HostRpcError({
    code,
    method: "providers.setProfileEnabled",
    requestId: "profile-availability",
    message:
      code === "E_HOST_UNSUPPORTED"
        ? HOST_UNSUPPORTED_MESSAGE
        : "Profile availability update failed",
    fatalDetails: null,
  });
}
