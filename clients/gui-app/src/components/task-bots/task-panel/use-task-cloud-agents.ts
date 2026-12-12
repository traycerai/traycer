import { useMemo } from "react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  publicationTargetMap,
  useChatPublicationTargets,
} from "@/hooks/chats/use-chat-publication-targets";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useCloudChatRowsStateKinds } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { selectUnfoldedCloudChats } from "@/lib/chats/unified-chat-list";
import {
  useEpicChatIds,
  useEpicChatPublicationRedirectRevision,
  useEpicChatPublicationRedirectRevisionSupported,
  useEpicChatRecordListAuthoritative,
  useEpicChatRecordListFailed,
} from "@/lib/epic-selectors";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { cloudTaskAgents, type CloudTaskAgents } from "./cloud-task-agents";
import type { TaskBotAgents, TaskChatRow } from "./task-bots-model";
import type { TeammateTaskBot } from "./teammate-task-chats";
import { useTaskArtifactIds } from "./use-teammate-task-bots";

const NO_CLOUD_CHATS: readonly CloudChatSummaryV13[] = [];

/**
 * The task's chats only the cloud lists, folded against the task's own rows
 * by publication, as the sidebar and the command palette fold them: one read
 * of the list on the task's session host, shared with them.
 */
function useUnfoldedTaskCloudChats(epicId: string): {
  readonly rows: readonly CloudChatSummaryV13[];
  /** Whether those rows state kinds (`useCloudChatRowsStateKinds`). */
  readonly statesKinds: boolean;
} {
  const sessionHostClient = useEpicSessionHostClient();
  const localChatIds = useEpicChatIds();
  const recordListStore = useOpenEpicHandle().store;
  const publicationRedirectRevision = useEpicChatPublicationRedirectRevision();
  const publicationRedirectRevisionSupported =
    useEpicChatPublicationRedirectRevisionSupported();
  const chatIdsAuthoritative = useEpicChatRecordListAuthoritative();
  const chatRecordListFailed = useEpicChatRecordListFailed();
  const cloudChats = useCloudChatList({
    client: sessionHostClient,
    taskId: epicId,
    enabled: epicId.length > 0,
  });
  const publicationTargets = useChatPublicationTargets({
    client: sessionHostClient,
    epicId,
    chatIds: localChatIds,
    publicationRedirectRevision,
    publicationRedirectRevisionSupported,
    recordListStore,
    chatIdsAuthoritative,
    chatRecordListFailed,
    enabled: epicId.length > 0,
  });
  const rows = useMemo(
    () =>
      selectUnfoldedCloudChats({
        chats: cloudChats.data?.chats ?? NO_CLOUD_CHATS,
        localChatIds,
        publicationChatIdByChatId: publicationTargetMap(
          publicationTargets.data,
        ),
      }),
    [cloudChats.data, localChatIds, publicationTargets.data],
  );
  const statesKinds = useCloudChatRowsStateKinds({
    taskId: epicId,
    dataUpdatedAt: cloudChats.dataUpdatedAt,
    isFetching: cloudChats.isFetching,
    hasData: cloudChats.data !== undefined,
    refetch: cloudChats.refetch,
  });
  return { rows, statesKinds };
}

/**
 * The agents only the cloud lists for the open task, placed under the bot
 * each works for among `groups` (the task's own bots) and `teammateBots`.
 */
export function useTaskCloudAgents(input: {
  readonly epicId: string;
  readonly groups: ReadonlyArray<TaskBotAgents>;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly teammateBots: ReadonlyArray<TeammateTaskBot>;
}): CloudTaskAgents {
  const { rows: cloudRows, statesKinds } = useUnfoldedTaskCloudChats(
    input.epicId,
  );
  const artifactIds = useTaskArtifactIds();
  const { groups, chats, teammateBots } = input;
  return useMemo(() => {
    const localBotOf = new Map<string, string>();
    for (const group of groups) {
      localBotOf.set(group.bot.id, group.bot.id);
      for (const agent of group.agents) {
        localBotOf.set(agent.chat.id, group.bot.id);
      }
    }
    for (const chat of chats) {
      if (
        chat.threadOf !== null &&
        localBotOf.get(chat.threadOf) === chat.threadOf
      ) {
        localBotOf.set(chat.id, chat.threadOf);
      }
    }
    return cloudTaskAgents({
      cloudRows,
      localBotOf,
      teammateBots,
      statesKinds,
      artifactIds,
      ownChatIds: chats.map((chat) => chat.id),
    });
  }, [artifactIds, chats, cloudRows, groups, statesKinds, teammateBots]);
}
