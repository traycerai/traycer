import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  TeamChatAutoArchiveRecord,
  TeamChatAutoArchiveSetRequest,
} from "@traycer-clients/shared/host-client/team-chat-auto-archive";
import { useHostBinding } from "@/lib/host";
import {
  SupersededAuthEraError,
  type ChosenSignIn,
} from "@/lib/auth/auth-service";
import { chosenSignInCurrent } from "@/lib/auth/press-sign-in";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useSaveNotice } from "@/hooks/environment/use-save-notice";
import {
  SettingsSaveSignInEndedError,
  type SaveNotice,
} from "@/lib/environment/settings-save-follow";
import { toastFromHostError } from "@/lib/host-error-toast";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  authQueryKeys,
  chatAutoArchiveMutationKeys,
  teamChatAutoArchiveWriteScope,
} from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/** `null` data: the team never saved one, so off. */
export function useTeamChatAutoArchiveQuery(
  teamId: string | null,
): UseQueryResult<TeamChatAutoArchiveRecord | null> {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  return useQuery(
    queryOptions({
      queryKey: authQueryKeys.teamChatAutoArchive(auth, userId, teamId ?? ""),
      meta: signInReadMeta(userId, null),
      queryFn: async () => {
        if (auth === null || teamId === null) throw new Error();
        const era = auth.currentAuthEra();
        if (era.identity !== userId) throw new Error();
        const result = await auth.getTeamChatAutoArchive(teamId, era);
        if (result.kind !== "ok") throw new Error();
        return result.record;
      },
      enabled: auth !== null && userId !== null && teamId !== null,
    }),
  );
}

/** Saves queue, so a later send still goes as the person who chose. */
export interface TeamChatAutoArchiveSave {
  readonly request: TeamChatAutoArchiveSetRequest;
  readonly chosenBy: ChosenSignIn;
}

/**
 * Last write wins on the server, so saves queue in order; one whose sign-in is gone
 * by its turn is not sent.
 */
export function useTeamChatAutoArchiveSetMutation(
  teamId: string,
): UseMutationResult<
  TeamChatAutoArchiveRecord,
  Error,
  TeamChatAutoArchiveSave,
  { readonly notice: SaveNotice }
> {
  const auth = useHostBinding()?.auth ?? null;
  const queryClient = useQueryClient();
  const notice = useSaveNotice();
  return useMutation({
    mutationKey: chatAutoArchiveMutationKeys.setTeam(teamId),
    scope: teamChatAutoArchiveWriteScope(teamId),
    onMutate: () => ({ notice: notice() }),
    mutationFn: async (save) => {
      if (auth === null) throw new Error();
      const result = await auth.setTeamChatAutoArchive(
        teamId,
        save.request,
        save.chosenBy,
      );
      if (result.kind !== "ok") throw new Error();
      return result.record;
    },
    onSuccess: async (record, save) => {
      const queryKey = authQueryKeys.teamChatAutoArchive(
        auth,
        save.chosenBy.userId,
        teamId,
      );
      // An older read still in flight must not land after this save.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, record);
    },
    onError: (error, save, ctx) => {
      if (
        error instanceof SupersededAuthEraError ||
        (auth !== null && !chosenSignInCurrent(auth, save.chosenBy))
      ) {
        // Failed, sent or not, once the sign-in it was chosen on ended. Said
        // only where its notice shows.
        if (ctx !== undefined)
          toastFromHostError(
            new SettingsSaveSignInEndedError(
              "teamChatAutoArchive.set",
              ctx.notice,
              null,
            ),
            "Couldn't save the auto-archive setting.",
          );
        return;
      }
      toastFromAuthError(error, "Couldn't save the auto-archive setting.");
    },
  });
}
