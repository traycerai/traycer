import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  ProviderId,
  ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  onPressedSignIn,
  pressedSignInEnded,
  useAuthSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { useAuthService } from "@/lib/host";
import { toastSaveFailure } from "@/lib/host-error-toast";
import { environmentMutationKeys } from "@/lib/query-keys";
import { answersShown } from "@/lib/query/answers-shown";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentHandOver } from "@/hooks/environment/use-environment-cloud";

const SAVE_FAILED = "Couldn't save these settings.";

export function useTeamProfileColor(
  onOutcome: (result: EnvironmentConfigurationItemWriteResponse) => void,
) {
  const auth = useAuthService();
  const press = useAuthSavePress(auth);
  const handOver = useEnvironmentHandOver();
  const queries = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const write = useMutation({
    mutationKey: environmentMutationKeys.providersSetColor(),
    retry: false,
    mutationFn: async (request: {
      readonly environmentId: string;
      readonly providerId: ProviderId;
      readonly profileId: string;
      readonly color: ProviderProfileAccentColor;
      readonly pressed: PressedCloudSave;
    }) =>
      onPressedSignIn(
        request.pressed,
        "profile-records.color",
        SAVE_FAILED,
        async () => {
          const result = await auth.setProfileRecordColor(
            // A team page names its environment; no computer's placement chose it.
            { environmentId: request.environmentId, expectedHost: null },
            providerIdToGuiHarnessId(request.providerId),
            { profileId: request.profileId, color: request.color },
            null,
          );
          // This page reads the cloud's list; a computer runs from its own copy.
          if (result.kind === "ok" && !pressedSignInEnded(request.pressed))
            handOver(request.environmentId);
          if (result.kind === "failed" && result.mayHaveLanded)
            throw new Error("Couldn't confirm this change was saved.");
          if (
            result.kind === "failed" ||
            (result.kind !== "ok" && pressedSignInEnded(request.pressed))
          )
            throw new Error(SAVE_FAILED);
          return result;
        },
      ),
    onError: (error) => toastSaveFailure(error, error.message),
    onSettled: async (_data, _error, request) => {
      await queries.invalidateQueries({
        queryKey: cloudProviderKeyKeys.records(
          viewerId,
          auth.getIdentityGeneration(),
          request.environmentId,
        ),
      });
      await answersShown();
    },
  });
  return {
    pending: write.isPending,
    press,
    /** Saved on `pressed`, the sign-in of the press that asked for it. */
    save: async (
      target: {
        readonly environmentId: string;
        readonly providerId: ProviderId;
        readonly profileId: string;
        readonly color: ProviderProfileAccentColor;
      },
      pressed: PressedCloudSave,
    ): Promise<boolean> => {
      try {
        const result = await write.mutateAsync({ ...target, pressed });
        if (result.kind === "ok")
          onOutcome({ outcome: "saved", revision: null });
        else if (result.kind === "forbidden")
          onOutcome({ outcome: "forbidden" });
        else onOutcome({ outcome: "conflict", current: null });
        return result.kind === "ok";
      } catch {
        return false;
      }
    },
  };
}
