import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  PROFILE_RECORD_FAILURE_COPY,
  type ProfileRecordActionSuccess,
} from "@traycer-clients/shared/host-client/profile-record-actions";
import {
  onPressedSignIn,
  pressedSignInEnded,
  useAuthSavePress,
  useHandOverFromClient,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useKeepSave } from "@/hooks/environment/use-kept-saves";
import { keptProviderSaves } from "@/lib/environment/kept-saves";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useAuthService, useHostClient } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { expectedHostOf } from "@/lib/host/expected-host";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { retireProfileUsageForRecord } from "@/lib/rate-limits/retire-profile-usage";
import { PROVIDER_INVALIDATIONS } from "./invalidations";
import { profileRemovedChange } from "./kept-provider-changes";
import {
  HOST_UNSUPPORTED_MESSAGE,
  toastFromHostError,
} from "@/lib/host-error-toast";

interface ProfileRecordPersonActionRequest {
  readonly providerId: ProviderId;
  readonly profileId: string;
}

export function useProfileRecordPersonAction(
  action: "sign-out" | "remove",
  environmentId: string | undefined,
): UseMutationResult<
  ProfileRecordActionSuccess,
  Error,
  ProfileRecordPersonActionRequest,
  { readonly hostId: string | null }
> {
  const auth = useAuthService();
  const client = useHostClient();
  const queryClient = useQueryClient();
  const hostId = useRequesterHostId(client);
  const handOver = useHandOverFromClient();
  const keep = useKeepSave(keptProviderSaves);
  const fallback = PROFILE_RECORD_FAILURE_COPY.action[action];
  const press = useAuthSavePress(auth);
  return usePressCapturedMutation<
    ProfileRecordActionSuccess,
    Error,
    ProfileRecordPersonActionRequest,
    PressedCloudSave,
    { readonly hostId: string | null }
  >(press, {
    mutationKey: providersMutationKeys.profileRecordAction(action, hostId),
    mutationFn: (request, pressed) =>
      onPressedSignIn(
        pressed,
        `profile-records.${action}`,
        fallback,
        async () => {
          if (environmentId === undefined) {
            throw new HostRpcError({
              code: "E_HOST_UNSUPPORTED",
              method: "providers.list",
              requestId: "profile-person-action",
              message: HOST_UNSUPPORTED_MESSAGE,
              fatalDetails: null,
            });
          }
          const target = {
            environmentId,
            expectedHost: expectedHostOf(client, hostId, queryClient),
          };
          const result =
            action === "sign-out"
              ? await auth.signOutProfileRecord(
                  target,
                  request.providerId,
                  request.profileId,
                  null,
                )
              : await auth.removeProfileRecord(
                  target,
                  request.providerId,
                  request.profileId,
                  null,
                );
          if (result.kind !== "ok") throw new Error(result.message);
          const computer =
            hostId === null
              ? null
              : resolveNamedHostClient({ hostClient: client }, hostId);
          if (hostId === null || computer === null) return result;
          if (action === "remove")
            keep(
              { client: computer, hostId, environmentId, pressed },
              profileRemovedChange(request.providerId, request.profileId),
            );
          // How a signed-out account shows, and the sign-in that comes next,
          // are the computer's: the list re-read on success has it only once
          // the computer has read the cloud's list again.
          else if (!pressedSignInEnded(pressed))
            await handOver(computer, environmentId);
          return result;
        },
      ),
    onMutate: () => ({ hostId: client.getActiveHostId() }),
    onSuccess: (_data, request, context) => {
      if (context.hostId === null) return;
      retireProfileUsageForRecord(
        queryClient,
        context.hostId,
        request.providerId,
        request.profileId,
      );
      // A removal's lists are read once the computer has it.
      if (action === "remove") return;
      for (const method of PROVIDER_INVALIDATIONS) {
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(context.hostId, method),
        });
      }
    },
    onError: (error) =>
      error instanceof HostRpcError
        ? toastFromHostError(error, fallback)
        : toastFromAuthError(error, fallback),
  });
}
