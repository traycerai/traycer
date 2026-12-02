import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useEffect } from "react";
import type {
  TeamChatAutoArchiveRecord,
  TeamChatAutoArchiveSetRequest,
} from "@traycer-clients/shared/host-client/team-chat-auto-archive";
import { useHostBinding } from "@/lib/host";
import {
  SupersededAuthEraError,
  type ChosenSignIn,
} from "@/lib/auth/auth-service";
import { toastFromAuthError } from "@/lib/auth-error-toast";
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
  const queryKey = authQueryKeys.teamChatAutoArchive(
    auth,
    userId,
    teamId ?? "",
  );
  const queryClient = useQueryClient();
  // A failed read holds the switch disabled, and its row offers no retry: one
  // that failed under a sign-in since refreshed, replaced or confirmed is read
  // again under the new one.
  useEffect(() => {
    if (auth === null) return;
    const key = authQueryKeys.teamChatAutoArchive(auth, userId, teamId ?? "");
    const rereadIfFailed = (): void => {
      if (queryClient.getQueryState(key)?.status !== "error") return;
      // Joins a read already asked again: that read follows the sign-in
      // itself, so a second change during it sends nothing more.
      void queryClient.refetchQueries(
        { queryKey: key, exact: true },
        { cancelRefetch: false },
      );
    };
    const provider = auth.getRequestContextProvider();
    const subscriptions = [
      provider.onChange(rereadIfFailed),
      provider.onBearerRotated(rereadIfFailed),
      provider.onSessionVerified(rereadIfFailed),
    ];
    return () => {
      for (const unsubscribe of subscriptions) unsubscribe();
    };
  }, [auth, queryClient, teamId, userId]);
  return useQuery(
    queryOptions({
      queryKey,
      queryFn: async () => {
        if (auth === null || teamId === null) throw new Error();
        // A read the sign-in moved under, whatever it ended in, is asked again
        // under the new one; it repeats only after a credential change.
        for (;;) {
          const era = auth.currentAuthEra();
          if (era.identity !== userId) throw new Error();
          try {
            const result = await auth.getTeamChatAutoArchive(teamId, era);
            if (result.kind !== "ok") throw new Error();
            return result.record;
          } catch (error) {
            const live = auth.currentAuthEra();
            if (
              live.identity === era.identity &&
              live.credentialGeneration === era.credentialGeneration
            )
              throw error;
          }
        }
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
  TeamChatAutoArchiveSave
> {
  const auth = useHostBinding()?.auth ?? null;
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: chatAutoArchiveMutationKeys.setTeam(teamId),
    scope: teamChatAutoArchiveWriteScope(teamId),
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
    onError: (error) => {
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, "Couldn't save the auto-archive setting.");
    },
  });
}
