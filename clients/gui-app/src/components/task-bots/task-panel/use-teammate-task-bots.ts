import { createContext, useMemo } from "react";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { EMPTY_PROJECTED_SLICES } from "@/stores/epics/open-epic/types";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useCloudChatRowsStateKinds } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { heldParentKindIn } from "./cloud-chat-roles";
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
  const chats = useMaybeEpicStore(
    (state) => state.chats,
    EMPTY_PROJECTED_SLICES.chats,
  );
  return useMemo(
    () =>
      rows === undefined
        ? []
        : teammateTaskBots(rows, {
            statesKinds,
            heldParentKind: heldParentKindIn(chats),
          }),
    [chats, rows, statesKinds],
  );
}

/**
 * The open task's teammates' bots, given by the panel to its Bots list.
 * Empty where no panel gives it.
 */
export const TeammateTaskBotsContext = createContext<
  ReadonlyArray<TeammateTaskBot>
>([]);
