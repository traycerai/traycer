import { use, useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import { useChatSearchHost } from "@/hooks/chats/use-chat-search-host";
import {
  useChatSearchMessageHits,
  type ChatSearchMessageHitsStatus,
  type ChatSearchSurfaceScope,
} from "@/hooks/chats/use-chat-search-message-hits";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { taskArtifactIds } from "@/lib/bots-in-tasks";
import type { HostRpcRegistry } from "@/lib/host";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { TaskBotSummary } from "./task-bots-model";
import {
  taskSearchResults,
  type TaskSearchResults,
} from "./task-bots-search-model";
import { useOpenTaskChatRows } from "./use-task-bots";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";

export interface TaskBotsSearch {
  readonly results: TaskSearchResults;
  /** The message-text half, as the Agents panel's search read it. */
  readonly messages: ChatSearchMessageHitsStatus;
  /** The task's host answered its handshake without message search. */
  readonly messagesUnsupported: boolean;
  readonly client: HostClient<HostRpcRegistry> | null;
}

const NO_MESSAGES: ReadonlyArray<ChatSearchMessageMatch> = [];

/**
 * The open task's chats matching `query`: titles here, from one character,
 * and message text on the task's own session host, from two, asked through
 * the same request the Agents panel's search sent.
 */
export function useTaskBotsSearch(input: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly query: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly showArchived: boolean;
}): TaskBotsSearch {
  const { epicId, sessionHostId, query, bots, showArchived } = input;
  const client = useEpicSessionHostClient();
  const scope = useMemo<ChatSearchSurfaceScope>(
    () => ({ kind: "current-task", epicId }),
    [epicId],
  );
  const messages = useChatSearchMessageHits({
    client,
    hostId: sessionHostId,
    query,
    scope,
  });
  const { methodUnsupported } = useChatSearchHost(sessionHostId, client);
  const chats = useOpenTaskChatRows();
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  const teammates = use(TeammateTaskBotsContext);
  const matches = messages.kind === "ready" ? messages.messages : NO_MESSAGES;
  const results = useMemo(
    () =>
      taskSearchResults({
        query,
        chats,
        artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
        bots,
        teammates,
        showArchived,
        messages: matches,
      }),
    [
      artifacts,
      bots,
      chats,
      deletedArtifacts,
      matches,
      query,
      showArchived,
      teammates,
    ],
  );
  return {
    results,
    messages,
    messagesUnsupported: methodUnsupported,
    client,
  };
}
