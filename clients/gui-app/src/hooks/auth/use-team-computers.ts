import { invalidateListAfterMutation } from "@/lib/list-reads";
import { refreshComputerPlacementReads } from "@/hooks/environment/environment-host-list-key";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TeamComputerFailure } from "@traycer-clients/shared/host-client/team-computers";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  isUntoldSaveFailure,
  SettingsSaveSignInEndedError,
} from "@/lib/environment/settings-save-follow";
import { useHostBinding } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  authMutationKeys,
  authQueryKeys,
  environmentQueryKeys,
} from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { noteOwnClaim } from "@/stores/hosts/claimed-computer-notice-store";
import { useRunnerHost } from "@/providers/use-runner-host";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import { noteHostMembershipChanged } from "@/lib/host/local-admission-invalidation";
import { hostEnvironmentBindingQueryKey } from "@/hooks/environment/use-host-environment-bindings-query";

function computerFailure(result: TeamComputerFailure): never {
  switch (result.kind) {
    case "unauthorized":
      throw new Error("Sign in again to manage this team's computers.");
    case "forbidden":
      throw new Error("Ask a team admin for permission to manage computers.");
    case "not-found":
      throw new Error("This computer or team is no longer available.");
    case "conflict":
      throw new Error(
        "The computer changed. Refresh the list before choosing it again.",
      );
    case "network-error":
      throw new Error(
        "Could not reach Traycer. Refresh the list to check what changed.",
      );
  }
}

export function useTeamComputers(environmentId: string) {
  const binding = useHostBinding();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const auth = binding?.auth ?? null;
  const queryKey = authQueryKeys.teamComputers(auth, userId, environmentId);
  const read = useQuery(
    queryOptions({
      queryKey,
      meta: signInReadMeta(userId, null),
      enabled: auth !== null && userId !== null,
      retry: false,
      queryFn: async () => {
        if (auth === null)
          throw new Error("Sign in to view this team's computers.");
        const result = await auth.listTeamComputers(environmentId);
        if (result.kind !== "ok") return computerFailure(result);
        return result.hosts;
      },
    }),
  );
  const claim = useTeamComputerClaim(environmentId, undefined);
  return { read, claim };
}

const CLAIM_METHOD = "teamComputer.claim";

/**
 * What a claim's failure says where it is shown: nothing once its press's
 * sign-in ended and its notice no longer shows, and the claim's own words
 * where it does.
 */
export function claimFailureText(error: Error | null): string | null {
  if (error === null || isUntoldSaveFailure(error)) return null;
  return error instanceof SettingsSaveSignInEndedError
    ? "Couldn't claim this computer."
    : error.message;
}
export function useTeamComputerClaim(
  environmentId: string,
  onClaimed: (() => void) | undefined,
) {
  const binding = useHostBinding();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const runnerHost = useRunnerHost();
  const queryClient = useQueryClient();
  const auth = binding?.auth ?? null;
  const press = useWritePress();
  return usePressCapturedMutation<void, Error, string, WritePress>(press, {
    mutationKey: authMutationKeys.claimTeamComputer(environmentId),
    retry: false,
    mutationFn: (hostId, pressed) =>
      failedOnPress(pressed, CLAIM_METHOD, null, async () => {
        if (auth === null || userId === null)
          throw new Error("Sign in to claim this computer.");
        const result = await sendOnPress(pressed, CLAIM_METHOD, null, () =>
          auth.releaseTeamComputer(hostId, environmentId),
        );
        if (result.kind === "ok") {
          noteHostMembershipChanged(hostId);
          // This person made the claim: it is not a teammate's to tell them.
          noteOwnClaim(userId, { environmentId, hostId });
          return;
        }
        if (result.kind === "not-computer")
          throw new Error("A sandbox cannot be claimed as a computer.");
        if (result.kind === "not-found")
          throw new Error("This computer is no longer available to claim.");
        if (result.kind === "unauthorized")
          throw new Error(
            "Sign in as a member of this team to claim this computer.",
          );
        throw new Error(
          "Could not claim this computer. Refresh the list to check what changed.",
        );
      }),
    onSuccess: onClaimed,
    onSettled: (_data, _error, hostId) => {
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.teamComputers(auth, userId, environmentId),
      });
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnershipAll(),
      });
      if (userId !== null) {
        void queryClient.invalidateQueries({
          queryKey: hostEnvironmentBindingQueryKey(hostId, userId),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: environmentQueryKeys.removalPreviews(environmentId),
      });
      refreshComputerPlacementReads(queryClient, hostId);
      void binding?.directory.refresh();
      requestFleetRefresh(runnerHost);
    },
  });
}
