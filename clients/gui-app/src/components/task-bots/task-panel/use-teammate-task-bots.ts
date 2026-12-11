import { createContext, use, useMemo } from "react";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { teammateTaskBots, type TeammateTaskBot } from "./teammate-task-chats";

/**
 * The open task's teammates' bots, from the same cloud chat list the side
 * list shows them from (one cached read, no request of its own). Empty while
 * the list has not answered, when the session's host cannot serve it, and
 * from a host or server that states no kinds.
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
  return useMemo(
    () => (rows === undefined ? [] : teammateTaskBots(rows)),
    [rows],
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
