import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { profileUsesRecord } from "@/components/providers/provider-profile-model";
import { useAuthService, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { expectedHostOf } from "@/lib/host/expected-host";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { providersMutationKeys } from "@/lib/query-keys";
import {
  onPressedSignIn,
  useAuthSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useKeepSave } from "@/hooks/environment/use-kept-saves";
import { keptProviderSaves } from "@/lib/environment/kept-saves";
import { profileColorChange } from "@/hooks/providers/kept-provider-changes";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useCachedProviderProfilesReader } from "./use-cached-providers-list";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import {
  useRecolorProviderProfileForClient,
  type RecolorProviderProfileRequest,
} from "./use-recolor-provider-profile-mutation";

/** Settings writes a record's colour on the person's session; local rows keep their call. */
export function useAccountProfileRecolorForClient(
  client: HostClient<HostRpcRegistry> | null,
  providerId: RecolorProviderProfileRequest["providerId"],
  profile: ProviderProfile | null,
  environmentId: string | undefined,
) {
  const local = useRecolorProviderProfileForClient(client);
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
  const usesRecord = profileUsesRecord(profile);
  const reader = useCachedProviderProfilesReader(pinnedClient, providerId);
  const keep = useKeepSave(keptProviderSaves);
  const press = useAuthSavePress(auth);
  const record = usePressCapturedMutation<
    void,
    Error,
    RecolorProviderProfileRequest,
    PressedCloudSave
  >(press, {
    meta: { keepWhileHidden: true },
    mutationKey: providersMutationKeys.recolorProfile(),
    retry: false,
    mutationFn: (variables, pressed) =>
      onPressedSignIn(
        pressed,
        "profile-records.color",
        "Couldn't recolor profile.",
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
            throw new Error("Couldn't recolor profile.");
          }
          const result = await auth.setProfileRecordColor(
            {
              environmentId,
              expectedHost: expectedHostOf(pinnedClient, hostId, queryClient),
            },
            providerIdToGuiHarnessId(variables.providerId),
            { profileId: variables.profileId, color: variables.accentColor },
            context.abortSignal,
          );
          if (result.kind !== "ok") void reader.rereadList();
          if (result.kind === "forbidden")
            throw new Error("You don't have permission to do that.");
          if (result.kind === "conflict")
            throw new Error("This connection changed. Refresh and try again.");
          if (result.kind === "failed")
            throw new Error(
              result.mayHaveLanded
                ? "Couldn't confirm this change was saved."
                : "Couldn't recolor profile.",
            );
          keep(
            { client: pinnedClient, hostId, environmentId, pressed },
            profileColorChange(
              variables.providerId,
              variables.profileId,
              variables.accentColor,
            ),
          );
        },
      ),
  });
  return usesRecord ? record : local;
}
