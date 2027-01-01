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
  useAuthSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useKeepSave } from "@/hooks/environment/use-kept-saves";
import { keptProviderSaves } from "@/lib/environment/kept-saves";
import { profileNameChange } from "@/hooks/providers/kept-provider-changes";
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
  const keep = useKeepSave(keptProviderSaves);
  const press = useAuthSavePress(auth);
  return usePressCapturedMutation<
    string,
    Error,
    RenameProviderProfileRequest,
    PressedCloudSave
  >(press, {
    meta: { keepWhileHidden: true },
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
            hostId === null ||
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
          if (result.kind !== "ok") {
            void reader.rereadList();
            throw new Error(result.message);
          }
          keep(
            { client: pinnedClient, hostId, environmentId, pressed },
            profileNameChange(
              variables.providerId,
              variables.profileId,
              result.name,
            ),
          );
          return result.name;
        },
      ),
  });
}
