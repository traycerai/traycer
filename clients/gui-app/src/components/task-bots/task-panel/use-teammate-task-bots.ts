import { createContext, use, useMemo } from "react";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useCloudChatRowsStateKinds } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { teammateTaskBots, type TeammateTaskBot } from "./teammate-task-chats";

/**
 * The open task's teammates' bots, from the same cloud chat list the side
 * list shows them from (one cached read, no request of its own). Empty while
 * the list has not answered and when the session's host cannot serve it. A
 * host whose list states no kinds lists none by position.
 */
export function useTeammateTaskBots(
  epicId: string,
): ReadonlyArray<TeammateTaskBot> {
  const client = useEpicSessionHostClient();
  const list = useCloudChatList({
    client,
    taskId: epicId,
    enabled: epicId.length > 0,
  });
  const rows = list.data?.chats;
  const statesKinds = useCloudChatRowsStateKinds({
    taskId: epicId,
    dataUpdatedAt: list.dataUpdatedAt,
    isFetching: list.isFetching,
    hasData: rows !== undefined,
    refetch: list.refetch,
  });
  const artifactIds = useTaskArtifactIds();
  return useMemo(
    () =>
      rows === undefined
        ? []
        : teammateTaskBots(rows, { statesKinds, artifactIds }),
    [artifactIds, rows, statesKinds],
  );
}

/**
 * The open task's artifact ids, deleted ones included, changing only as
 * artifacts are added or removed; `null` until the task's snapshot has
 * loaded, while an empty list would say the task has none.
 */
export function useTaskArtifactIds(): ReadonlyArray<string> | null {
  const loaded = useEpicStore((state) => state.snapshotLoaded);
  const live = useEpicStore((state) => state.artifacts.allIds);
  const deleted = useEpicStore((state) => state.deletedArtifacts.allIds);
  return useMemo(
    () => (loaded ? [...live, ...deleted] : null),
    [deleted, live, loaded],
  );
}

/**
 * The open task's teammates' bots, given by the panel to its Bots and Threads
 * tabs. Empty where no panel gives it.
 */
export const TeammateTaskBotsContext = createContext<
  ReadonlyArray<TeammateTaskBot>
>([]);

/** Whether any teammate's bot in the task has a thread to list. */
export function useTeammateThreadsListed(): boolean {
  return use(TeammateTaskBotsContext).some((bot) => bot.threads.length > 0);
}
