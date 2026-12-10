import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { PROFILE_RECORD_FAILURE_COPY } from "@traycer-clients/shared/host-client/profile-record-actions";
import { useAuthService, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { expectedHostOf } from "@/lib/host/expected-host";
import { providersMutationKeys } from "@/lib/query-keys";
import {
  onPressedSignIn,
  pressedSignInEnded,
  useAuthSavePress,
  useHandOverFromClient,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useCachedProviderProfilesReader } from "./use-cached-providers-list";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import type { RenameProviderProfileRequest } from "./use-rename-provider-profile-mutation";

/** Errors stay inline in the edit and naming dialogs, using the action's refusal table. */
export function useNameProfileRecordForClient(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string,
  environmentId: string | undefined,
) {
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
  const handOver = useHandOverFromClient();
  const press = useAuthSavePress(auth);
  return usePressCapturedMutation<
    string,
    Error,
    RenameProviderProfileRequest,
    PressedCloudSave
  >(press, {
    mutationKey: providersMutationKeys.renameProfile(),
    retry: false,
    mutationFn: (variables, pressed) =>
      onPressedSignIn(
        pressed,
        "profile-records.name",
        PROFILE_RECORD_FAILURE_COPY.action.name,
        async () => {
          if (environmentId === undefined)
            throw new Error(HOST_UNSUPPORTED_MESSAGE);
          const context = pinnedClient?.getRequestContext() ?? null;
          if (
            pinnedClient === null ||
            context === null ||
            context.abortSignal.aborted
          ) {
            throw new Error(PROFILE_RECORD_FAILURE_COPY.action.name);
          }
          const result = await auth.nameProfileRecord(
            {
              environmentId,
              expectedHost: expectedHostOf(pinnedClient, hostId, queryClient),
            },
            variables.providerId,
            { profileId: variables.profileId, name: variables.label },
            context.abortSignal,
          );
          // The list re-read below comes from the computer's own copy, which
          // has this write only once the computer has read the cloud's list
          // again.
          if (result.kind === "ok" && !pressedSignInEnded(pressed))
            await handOver(pinnedClient, environmentId);
          await reader.rereadList();
          if (result.kind !== "ok") throw new Error(result.message);
          return result.name;
        },
      ),
  });
}
