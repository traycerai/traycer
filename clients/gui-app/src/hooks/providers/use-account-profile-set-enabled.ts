import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ProfileRecordEnablementResult } from "@traycer-clients/shared/host-client/provider-profile-enablement";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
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
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { handOverToHost } from "@/hooks/environment/use-environment-cloud";
import { useProvidersSetProfileEnabledForClient } from "./use-providers-set-profile-enabled-mutation";

type SetEnabledRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.setProfileEnabled"
>;

type ProvidersListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
>;

const COMPUTER_NOT_CAUGHT_UP =
  "Saved. This computer hasn't picked up the change yet.";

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
  const record = useMutation<
    boolean,
    HostRpcError,
    SetEnabledRequest & { readonly environmentId: string | undefined }
  >({
    mutationKey: providersMutationKeys.setProfileEnabled(hostId, providerId),
    retry: false,
    mutationFn: async (variables) => {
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
        pinnedClient === null ||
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
      return settleOnComputer(queryClient, pinnedClient, hostId, {
        ...variables,
        environmentId: variables.environmentId,
        result,
      });
    },
    onSuccess: (computerAgrees) => {
      if (!computerAgrees) toast.warning(COMPUTER_NOT_CAUGHT_UP);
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

/**
 * The computer runs and refuses turns from its own copy of the list, and
 * nothing else tells it of the write until the cloud's ring reaches it. It
 * reads the list again before the switch redraws from it, so the switch
 * settles on the cloud's answer instead of snapping back. Resolves whether the
 * computer's row now agrees with the cloud.
 */
async function settleOnComputer(
  queryClient: QueryClient,
  pinnedClient: HostClient<HostRpcRegistry>,
  hostId: string,
  write: SetEnabledRequest & {
    readonly environmentId: string;
    readonly result: ProfileRecordEnablementResult;
  },
): Promise<boolean> {
  const { result } = write;
  if (result.kind === "ok")
    await handOverToHost(pinnedClient, write.environmentId);
  const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
    hostId,
    "providers.list",
    { native: null },
  );
  // Re-read even when nothing shows the list any more (a popover closed while
  // the switch was pending), so the comparison below never reads the old one.
  if (result.kind !== "failed")
    await queryClient.invalidateQueries({
      queryKey: listKey,
      exact: true,
      refetchType: "all",
    });
  if (result.kind === "forbidden") throw enablementError("FORBIDDEN");
  if (result.kind === "conflict") throw enablementError("binding-changed");
  if (result.kind === "failed") throw enablementError("RPC_ERROR");
  const reread = queryClient.getQueryState<ProvidersListResponse>(listKey);
  // A re-read that failed keeps the old list, which says nothing of the write.
  if (reread?.status !== "success") return true;
  const listed = reread.data?.providers
    .find((provider) => provider.providerId === write.providerId)
    ?.profiles.find((profile) => profile.profileId === write.profileId);
  return listed === undefined || listed.enabled === result.enabled;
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
