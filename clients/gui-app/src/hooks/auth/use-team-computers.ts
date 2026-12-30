import { invalidateListAfterMutation } from "@/lib/list-reads";
import { useEffect, useSyncExternalStore } from "react";
import {
  currentConfirmedMove,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { refreshComputerPlacementReads } from "@/hooks/environment/environment-host-list-key";
import {
  type QueryKey,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ClaimPlacement,
  claimForPersonal,
  personalClaimOffer,
  claimPlacement,
} from "@traycer-clients/shared/environment/team-computer-claim";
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
import { type HostRpcRegistry, useHostBinding } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  authMutationKeys,
  authQueryKeys,
  environmentQueryKeys,
  hostQueryKeys,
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

export type ClaimChoice =
  | string
  | {
      readonly hostId: string;
      readonly personalAt: number;
    };

export function useClaimOffer(hostId: string | null, environmentId: string) {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return useQuery(
    queryOptions({
      queryKey: authQueryKeys.claimOffer(auth, userId, hostId, environmentId),
      meta: signInReadMeta(userId, null),
      enabled: hostId !== null && auth !== null && userId !== null,
      gcTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      queryFn: () =>
        auth === null || hostId === null
          ? null
          : personalClaimOffer(auth.environmentCloud(), hostId, environmentId),
    }),
  );
}

// A move can outlive its Overview. Remember the generation without
// presenting a team move as a Local or Personal claim.
type PlacementRead =
  | ClaimPlacement
  | { readonly state: "superseded"; readonly generation: number }
  | null;

function newerPlacement(
  previous: PlacementRead | undefined,
  answer: ClaimPlacement | null,
): PlacementRead {
  if (!previous) return answer;
  if (!answer || previous.generation > answer.generation) return previous;
  if (
    previous.generation === answer.generation &&
    previous.state !== "superseded" &&
    answer.state === "wanted"
  )
    return previous;
  return answer;
}

// Follow the existing ownership and status reads without changing their fetch policy.
function useSharingGeneration(key: QueryKey): number {
  const client = useQueryClient();
  return useSyncExternalStore(
    useQueryEntrySubscribe(key),
    () =>
      client.getQueryData<{ readonly sharingGeneration: number | null }>(key)
        ?.sharingGeneration ?? 0,
  );
}

export function useClaimPlacementRead(hostId: string, enabled: boolean) {
  const binding = useHostBinding();
  const auth = binding?.auth ?? null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const queryClient = useQueryClient();
  const queryKey = authQueryKeys.claimPlacement(auth, userId, hostId);
  const confirmed = useSettingsEnvironmentPickStore(currentConfirmedMove);
  const ownerGeneration = useSharingGeneration(
    authQueryKeys.hostOwnership(auth, userId, hostId),
  );
  const statusGeneration = useSharingGeneration(
    hostQueryKeys.method<HostRpcRegistry, "environment.status">(
      hostId,
      "environment.status",
      {},
    ),
  );
  const generation = Math.max(
    confirmed?.hostId === hostId ? confirmed.commitGeneration : 0,
    ownerGeneration,
    statusGeneration,
  );
  useEffect(() => {
    if (!generation || userId === null || auth === null) return;
    // The first read may still be in flight when a later move finishes.
    queryClient.setQueryData<PlacementRead>(
      authQueryKeys.claimPlacement(auth, userId, hostId),
      (previous) =>
        !previous || previous.generation < generation
          ? { state: "superseded", generation }
          : undefined,
    );
  }, [queryClient, auth, userId, hostId, generation]);
  return useQuery(
    queryOptions<PlacementRead, Error, ClaimPlacement | null>({
      select: (value) =>
        value && value.generation >= generation && value.state !== "superseded"
          ? value
          : null,
      queryKey,
      meta: signInReadMeta(userId, null),
      enabled: enabled && auth !== null && userId !== null,
      gcTime: Infinity,
      staleTime: 0,
      retry: false,
      refetchInterval: (q) =>
        enabled && q.state.data?.state === "wanted" ? 10000 : false,
      queryFn: async (context): Promise<PlacementRead> => {
        if (auth === null) return null;
        const current = () =>
          queryClient.getQueryData<PlacementRead>(context.queryKey);
        try {
          const answer = await claimPlacement(
            auth.environmentCloud(),
            hostId,
            null,
          );
          return newerPlacement(current(), answer);
        } catch (error) {
          // Failed inactive sign-in reads can be discarded. A confirmed join must keep polling.
          const held = current();
          if (held?.state === "wanted") return held;
          throw error;
        }
      },
    }),
  );
}

export function useClaimPlacement(hostId: string) {
  const binding = useHostBinding();
  const auth = binding?.auth ?? null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const queryClient = useQueryClient();
  const queryKey = authQueryKeys.claimPlacement(auth, userId, hostId);
  const read = useClaimPlacementRead(hostId, true);
  const keep = usePressCapturedMutation<
    ClaimPlacement | null,
    Error,
    number,
    WritePress
  >(useWritePress(), {
    mutationKey: authMutationKeys.keepLocal(hostId),
    retry: false,
    mutationFn: (generation, pressed) =>
      failedOnPress(pressed, "teamComputer.keepLocal", null, async () => {
        if (auth === null)
          throw new Error("Sign in to keep this computer local.");
        return sendOnPress(pressed, "teamComputer.keepLocal", null, () =>
          claimPlacement(auth.environmentCloud(), hostId, generation),
        );
      }),
    onSuccess: async (answer) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData<PlacementRead>(queryKey, (previous) =>
        newerPlacement(previous, answer),
      );
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
    onSettled: () => {
      refreshComputerPlacementReads(queryClient, hostId);
      void binding?.directory.refresh();
    },
  });
  return { placement: read.data, keep };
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
  return usePressCapturedMutation<void, Error, ClaimChoice, WritePress>(press, {
    mutationKey: authMutationKeys.claimTeamComputer(environmentId),
    retry: false,
    mutationFn: (choice, pressed) =>
      failedOnPress(pressed, CLAIM_METHOD, null, async () => {
        if (auth === null || userId === null)
          throw new Error("Sign in to claim this computer.");
        const hostId = typeof choice === "string" ? choice : choice.hostId;
        const result = await sendOnPress(pressed, CLAIM_METHOD, null, () =>
          typeof choice === "string"
            ? auth.releaseTeamComputer(hostId, environmentId)
            : claimForPersonal(
                auth.environmentCloud(),
                hostId,
                environmentId,
                choice.personalAt,
              ),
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
    onSuccess: async (_data, choice) => {
      if (userId !== null) {
        const queryKey = authQueryKeys.claimPlacement(
          auth,
          userId,
          typeof choice === "string" ? choice : choice.hostId,
        );
        await queryClient.cancelQueries({ queryKey, exact: true });
        if (useAuthStore.getState().contextMetadata?.userId !== userId) return;
        // The claim confirms this generation even when the first read hits an older server.
        const query = queryClient.getQueryCache().build(
          queryClient,
          queryClient.defaultQueryOptions<PlacementRead>({
            queryKey,
            gcTime: Infinity,
            meta: signInReadMeta(userId, null),
          }),
        );
        query.setData(
          typeof choice === "string"
            ? null
            : newerPlacement(query.state.data, {
                state: "wanted",
                generation: choice.personalAt + 1,
              }),
          { manual: true },
        );
      }
      onClaimed?.();
    },
    onSettled: (_data, _error, choice) => {
      const hostId = typeof choice === "string" ? choice : choice.hostId;
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.claimPlacement(auth, userId, hostId),
      });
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
