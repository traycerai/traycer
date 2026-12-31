import { holdPlacementQuery } from "@/lib/query/placement-read";
import { useLayoutEffect } from "react";
import { useMoveActivities } from "@/stores/settings/move-activity";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { authQueryKeys } from "@/lib/query-keys";

export function useHostOwnership(hostId: string | null, enabled: boolean) {
  const binding = useHostBinding();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const auth = binding?.auth ?? null;
  return useQuery(
    queryOptions({
      queryKey: authQueryKeys.hostOwnership(auth, userId, hostId),
      meta: signInReadMeta(userId, null),
      enabled: enabled && auth !== null && userId !== null && hostId !== null,
      retry: false,
      queryFn: async () => {
        if (auth === null || hostId === null || userId === null)
          throw new Error("Sign in to read this computer's ownership.");
        const era = auth.currentAuthEra();
        if (era.identity !== userId)
          throw new Error(
            "The signed-in account changed. Refresh this computer's Overview.",
          );
        const result = await auth.readHostOwnership(hostId, era);
        if (result.kind !== "ok")
          throw new Error(
            "Could not confirm this computer's ownership. Refresh its Overview.",
          );
        return result.host;
      },
    }),
  );
}

// Only the pressing window sees the mutation. Retire the old owner in every
// window, even where the landing composer is closed and its query inactive.
export function useRefreshMovedHostOwnership(userId: string | null) {
  const client = useQueryClient();
  useLayoutEffect(
    () =>
      useMoveActivities.subscribe((current, previous) => {
        // A lost execute reply can leave a sibling without a verdict even
        // though the owner changed. Silence releases Send in that window too.
        for (const [attempt, move] of new Map([...previous, ...current])) {
          if (move.userId !== userId) continue;
          const prior = previous.get(attempt);
          const retired = !current.has(attempt) && move.committed;
          const silentDispatch =
            move.silent &&
            (move.acceptanceId !== null || move.committed) &&
            (!prior?.silent || prior.committed !== move.committed);
          if (!retired && !silentDispatch) continue;
          const owners = client.getQueryCache().findAll({
            queryKey: authQueryKeys.hostOwnershipAll(),
            predicate: ({ queryKey }) =>
              queryKey.at(-2) === userId && queryKey.at(-1) === move.hostId,
          });
          for (const owner of owners) {
            holdPlacementQuery(client, owner, () =>
              client.resetQueries({ queryKey: owner.queryKey, exact: true }),
            );
          }
        }
      }),
    [client, userId],
  );
}
