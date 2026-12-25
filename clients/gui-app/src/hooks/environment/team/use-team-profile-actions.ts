import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PROFILE_RECORD_FAILURE_COPY } from "@traycer-clients/shared/host-client/profile-record-actions";
import { providerIdSchema } from "@traycer/protocol/host/provider-schemas";
import {
  onPressedSignIn,
  pressedSignInEnded,
  useAuthSavePress,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { retireTeamProfileUsage } from "@/lib/rate-limits/retire-profile-usage";
import { useAuthService } from "@/lib/host";
import { toastSaveFailure } from "@/lib/host-error-toast";
import { environmentMutationKeys } from "@/lib/query-keys";
import { answersShown } from "@/lib/query/answers-shown";

interface TeamProfileActionRequest {
  readonly environmentId: string;
  readonly providerId: string;
  readonly profileId: string;
  /** The sign-in its press was made on: a Save's rename and recolour share one. */
  readonly pressed: PressedCloudSave;
}

/**
 * A team page names its environment; no computer's placement chose it, so its
 * writes name no computer. Each accepted write is handed over while its press's
 * sign-in holds: this page reads the cloud's list, and a computer runs from its
 * own copy.
 */
export function useTeamProfileActions(reread: () => Promise<unknown>) {
  const auth = useAuthService();
  const handOver = useEnvironmentHandOver();
  const press = useAuthSavePress(auth);
  const queryClient = useQueryClient();
  const retire = (request: TeamProfileActionRequest): void => {
    const provider = providerIdSchema.safeParse(request.providerId);
    if (provider.success)
      retireTeamProfileUsage(
        queryClient,
        request.environmentId,
        provider.data,
        request.profileId,
      );
  };
  // The editor closes once a write settles, on a page that shows it.
  const rereadShown = async (): Promise<void> => {
    await reread();
    await answersShown();
  };
  const signOut = useMutation({
    mutationKey: environmentMutationKeys.providersSignOut(),
    retry: false,
    mutationFn: (request: TeamProfileActionRequest) =>
      onPressedSignIn(
        request.pressed,
        "profile-records.sign-out",
        PROFILE_RECORD_FAILURE_COPY.action["sign-out"],
        async () => {
          const result = await auth.signOutProfileRecord(
            { environmentId: request.environmentId, expectedHost: null },
            request.providerId,
            request.profileId,
            null,
          );
          if (result.kind !== "ok") throw new Error(result.message);
          if (!pressedSignInEnded(request.pressed))
            handOver(request.environmentId);
        },
      ),
    onSuccess: (_data, request) => retire(request),
    onError: (error: Error) => toastSaveFailure(error, error.message),
    onSettled: rereadShown,
  });
  const remove = useMutation({
    mutationKey: environmentMutationKeys.providersRemove(),
    retry: false,
    mutationFn: (request: TeamProfileActionRequest) =>
      onPressedSignIn(
        request.pressed,
        "profile-records.remove",
        PROFILE_RECORD_FAILURE_COPY.action.remove,
        async () => {
          const result = await auth.removeProfileRecord(
            { environmentId: request.environmentId, expectedHost: null },
            request.providerId,
            request.profileId,
            null,
          );
          if (result.kind !== "ok") throw new Error(result.message);
          if (!pressedSignInEnded(request.pressed))
            handOver(request.environmentId);
        },
      ),
    onSuccess: (_data, request) => retire(request),
    onError: (error: Error) => toastSaveFailure(error, error.message),
    onSettled: rereadShown,
  });
  const rename = useMutation({
    mutationKey: environmentMutationKeys.providersRename(),
    retry: false,
    mutationFn: (
      request: TeamProfileActionRequest & { readonly label: string },
    ) =>
      onPressedSignIn(
        request.pressed,
        "profile-records.name",
        PROFILE_RECORD_FAILURE_COPY.action.name,
        async () => {
          const result = await auth.nameProfileRecord(
            { environmentId: request.environmentId, expectedHost: null },
            request.providerId,
            { profileId: request.profileId, name: request.label },
            null,
          );
          if (result.kind !== "ok") throw new Error(result.message);
          if (!pressedSignInEnded(request.pressed))
            handOver(request.environmentId);
          return result.name;
        },
      ),
    onError: (error: Error) => toastSaveFailure(error, error.message),
    onSettled: rereadShown,
  });
  return { press, signOut, remove, rename };
}
