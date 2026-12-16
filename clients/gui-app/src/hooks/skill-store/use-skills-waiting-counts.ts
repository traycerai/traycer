import { useEffect } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { reviewableWaitingCount } from "@/components/settings/skill-store/skill-list-model";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  skillListQueryOptions,
  useSkillStoreViewer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreQueryKeys } from "@/lib/query-keys";

/**
 * The changes waiting for the viewer to decide, by environment, in every
 * environment the viewer belongs to: the number beside each environment in
 * the Skills picker, and summed, the sidebar's. Read from each environment's
 * own list, the page's read, so the page, the picker and the sidebar never
 * disagree. A member decides nothing in a team, so its count there is 0.
 */
export function useSkillsWaitingCounts(): ReadonlyMap<string, number> {
  const environments = useEnvironmentListQuery(true);
  const { auth, userId } = useSkillStoreViewer();
  const environmentIds =
    environments.data?.environments.map(
      (environment) => environment.environmentId,
    ) ?? [];
  const lists = useQueries({
    queries: environmentIds.map((environmentId) => ({
      ...skillListQueryOptions(auth, userId, environmentId),
      enabled: auth !== null && userId !== null,
    })),
  });
  useRereadListsOnFocus(userId, environmentIds);
  return new Map(
    (environments.data?.environments ?? []).map((environment, index) => {
      // A team's skill that reaches Personal is listed there too; it is
      // counted once, in its own environment.
      const ownerKind = environment.ownerKind === "user" ? "user" : "team";
      const ownSkills = (lists[index]?.data?.skills ?? []).filter(
        (skill) => skill.owner.kind === ownerKind,
      );
      return [environment.environmentId, reviewableWaitingCount(ownSkills)];
    }),
  );
}

/**
 * The window's own focus event, as `useRereadSkillStoreOnFocus` listens for
 * one environment: TanStack's focus manager never fires in the desktop shell.
 */
function useRereadListsOnFocus(
  userId: string | null,
  environmentIds: readonly string[],
): void {
  const queryClient = useQueryClient();
  const idsKey = environmentIds.join("\n");
  useEffect(() => {
    const ids = idsKey === "" ? [] : idsKey.split("\n");
    const listener = (): void => {
      for (const environmentId of ids)
        void queryClient.invalidateQueries(
          { queryKey: skillStoreQueryKeys.list(userId, environmentId) },
          { cancelRefetch: false },
        );
    };
    window.addEventListener("focus", listener);
    return () => {
      window.removeEventListener("focus", listener);
    };
  }, [idsKey, queryClient, userId]);
}
