import { createContext, useMemo } from "react";
import {
  isCloudChatListSettled,
  useCloudChatList,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useCloudChatRowsStateKinds } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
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
 * Whether the open task's teammates' bots are known: `pending` until the
 * cloud chat list answers, `known` once it has (or never will, on a host that
 * cannot serve it), and `unknown` when it failed or this session may not read
 * it. Reads the same cached list as {@link useTeammateTaskBots}.
 */
export function useTeammateTaskBotsAnswer(
  epicId: string,
): "pending" | "known" | "unknown" {
  const client = useEpicSessionHostClient();
  const list = useCloudChatList({
    client,
    taskId: epicId,
    enabled: epicId.length > 0,
  });
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  if (!cloudAuthorized || list.isError) return "unknown";
  return isCloudChatListSettled(list, cloudAuthorized) ? "known" : "pending";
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
 * The open task's teammates' bots, given by the panel to its Bots list.
 * Empty where no panel gives it.
 */
export const TeammateTaskBotsContext = createContext<
  ReadonlyArray<TeammateTaskBot>
>([]);
