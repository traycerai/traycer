import { createContext, useCallback, useEffect } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";
import { readWorkerSkillChanges } from "@/lib/skill-store/skill-store-call";
import { useSkillStoreViewer } from "./use-skill-store-reads";

/** Nothing tells the app that a worker changed a skill, so this is how late its line can be. */
const WORKER_CHANGES_ROUND_MS = 30 * 1000;

const NO_CHANGES: readonly WorkerSkillChange[] = [];

/** The changes the tile above read, which its rows hold; none in a chat without. */
export const WorkerSkillChangesContext =
  createContext<readonly WorkerSkillChange[]>(NO_CHANGES);

/**
 * What the workers of a bot, or of its thread, changed in the skill store,
 * oldest first: none until a read has answered. It is read while `reading`:
 * now, every round, and when the window gains focus. It keeps its last answer
 * after that. A change is the same object from one answer to the next.
 */
export function useWorkerSkillChanges(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly reading: boolean;
}): readonly WorkerSkillChange[] {
  const { taskId, chatId, reading } = input;
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const { data } = useQuery(
    // `auth` only sends as the person the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: skillStoreQueryKeys.workerChanges(userId, taskId, chatId),
      meta: signInReadMeta(userId, null),
      queryFn: () => {
        if (auth === null || userId === null) throw new Error();
        return readWorkerSkillChanges(auth, userId, taskId, chatId);
      },
      enabled: reading && auth !== null && userId !== null,
      staleTime: 0,
      // The next round asks again.
      retry: false,
    }),
  );
  const askAgain = useCallback(
    () =>
      queryClient.invalidateQueries(
        { queryKey: skillStoreQueryKeys.workerChanges(userId, taskId, chatId) },
        { cancelRefetch: false },
      ),
    [chatId, queryClient, taskId, userId],
  );
  useRefetchOnWindowFocus(askAgain);
  useEffect(() => {
    if (!reading) return undefined;
    return startVisibleInterval({
      tick: () => void askAgain(),
      intervalMs: WORKER_CHANGES_ROUND_MS,
      fireOnShow: true,
    });
  }, [askAgain, reading]);
  return data ?? NO_CHANGES;
}
