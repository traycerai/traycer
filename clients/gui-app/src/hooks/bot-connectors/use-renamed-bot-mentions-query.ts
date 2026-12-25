import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  mentionNamesFollow,
  type MentionListing,
} from "@/components/task-bots/bot-channels/mention-model";
import {
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { useRecentBotRename } from "@/stores/task-bots/bot-rename-store";

const RENAMED_MENTIONS_POLL_MS = 1_000;

/**
 * Reads the bot's mentions again each second after a rename, until its names
 * are the new ones; answers whether they are. It is a read of its own because
 * the settings lock while theirs is in flight. Each answer replaces theirs.
 */
export function useRenamedBotMentionsQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<boolean> {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const rename = useRecentBotRename(bot.taskId, bot.botChatId);
  return useQuery(
    queryOptions<boolean>({
      queryKey: botConnectorQueryKeys.renamedMentions(viewer, bot, rename),
      meta: signInReadMeta(viewer.userId, null),
      enabled: enabled && viewer.ready && rename !== null,
      retry: false,
      staleTime: (query) => (query.state.data === true ? Infinity : 0),
      refetchInterval: (query) =>
        query.state.data === true ? false : RENAMED_MENTIONS_POLL_MS,
      queryFn: async ({ signal }) => {
        const {
          mentions,
          gitlabProjects,
          chatMentions,
          gitlabConnected,
          githubRemoved,
          canEdit,
        } = await sendBotConnectorRead(viewer, { op: "mentions.list", bot });
        // A refresh drops this read, whose answer may predate a write.
        signal.throwIfAborted();
        const listing = {
          mentions,
          gitlabProjects,
          chatMentions,
          gitlabConnected,
          githubRemoved,
          canEdit,
        };
        client.setQueryData<MentionListing>(
          botConnectorQueryKeys.mentions(viewer, bot),
          listing,
        );
        return rename !== null && mentionNamesFollow(listing, rename.title);
      },
    }),
  );
}
