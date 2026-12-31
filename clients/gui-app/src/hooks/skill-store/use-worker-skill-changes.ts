import { useCallback, useEffect } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";
import { readWorkerSkillChanges } from "@/lib/skill-store/skill-store-call";
import {
  useSkillStoreViewer,
  type SkillStoreViewer,
} from "./use-skill-store-reads";

/** Nothing tells the app that a worker changed a skill, so this is how late its line can be. */
const WORKER_CHANGES_ROUND_MS = 30 * 1000;

/**
 * What the workers of a bot, or of its thread, changed in the skill store,
 * oldest first. It is read while `reading`: now, every round, and when the
 * window gains focus. It keeps its last answer after that. A change is the same
 * object from one answer to the next.
 */
export function useWorkerSkillChanges(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly reading: boolean;
}): UseQueryResult<readonly WorkerSkillChange[]> {
  const { taskId, chatId, reading } = input;
  const viewer = useSkillStoreViewer();
  const { userId } = viewer;
  const queryClient = useQueryClient();
  const read = useQuery(
    workerSkillChangesOptions(viewer, { taskId, chatId }, reading),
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
  return read;
}

/** The last answer {@link useWorkerSkillChanges} got; it asks for none itself. */
export function useKnownWorkerSkillChanges(
  chat: BotChat,
): readonly WorkerSkillChange[] | undefined {
  return useQuery(workerSkillChangesOptions(useSkillStoreViewer(), chat, false))
    .data;
}

/**
 * When the chat's {@link useWorkerSkillChanges} last came to an end, with an
 * answer or without one; 0 for not yet. It only looks: the tile reads them.
 */
export function useWorkerSkillChangesReadAt(chat: BotChat | null): number {
  const { dataUpdatedAt, errorUpdatedAt } = useQuery(
    workerSkillChangesOptions(
      useSkillStoreViewer(),
      chat ?? { taskId: "", chatId: "" },
      false,
    ),
  );
  return Math.max(dataUpdatedAt, errorUpdatedAt);
}

interface BotChat {
  readonly taskId: string;
  readonly chatId: string;
}

function workerSkillChangesOptions(
  { auth, userId }: SkillStoreViewer,
  { taskId, chatId }: BotChat,
  reading: boolean,
) {
  // `auth` only sends as the person the key already names.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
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
  });
}
