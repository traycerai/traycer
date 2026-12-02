import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { useAuthService, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { expectedHostOf } from "@/lib/host/expected-host";
import {
  HOST_UNSUPPORTED_MESSAGE,
  toastFromHostError,
} from "@/lib/host-error-toast";
import { providersMutationKeys } from "@/lib/query-keys";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useCachedProviderProfilesReader } from "./use-cached-providers-list";
import { useProvidersSetProfileEnabledForClient } from "./use-providers-set-profile-enabled-mutation";

type SetEnabledRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.setProfileEnabled"
>;

/** Settings and usage share the record edit; other consumers keep their local action. */
export function useAccountProfileSetEnabledForClient(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string,
  source: {
    readonly profiles: readonly ProviderProfile[];
    readonly environmentId: string | undefined;
  },
): { readonly mutate: (variables: SetEnabledRequest) => void } {
  const local = useProvidersSetProfileEnabledForClient(client, providerId);
  const auth = useAuthService();
  const queryClient = useQueryClient();
  const hostId = useRequesterHostId(client);
  const pinnedClient = useMemo(
    () =>
      hostId === null || client === null
        ? null
        : resolveNamedHostClient({ hostClient: client }, hostId),
    [client, hostId],
  );
  const reader = useCachedProviderProfilesReader(pinnedClient, providerId);
  const record = useMutation<
    void,
    HostRpcError,
    SetEnabledRequest & { readonly environmentId: string | undefined }
  >({
    mutationKey: providersMutationKeys.setProfileEnabled(hostId, providerId),
    retry: false,
    mutationFn: async (variables) => {
      if (variables.environmentId === undefined)
        throw enablementError("E_HOST_UNSUPPORTED");
      const context = pinnedClient?.getRequestContext();
      if (
        context === null ||
        context === undefined ||
        context.abortSignal.aborted ||
        !context.cloudAuthorized
      ) {
        throw enablementError("RPC_ERROR");
      }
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
      if (
        result.kind === "ok" ||
        result.kind === "forbidden" ||
        result.kind === "conflict"
      ) {
        await reader.rereadList();
      }
      if (result.kind === "forbidden") throw enablementError("FORBIDDEN");
      if (result.kind === "conflict") throw enablementError("binding-changed");
      if (result.kind === "failed") throw enablementError("RPC_ERROR");
    },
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
