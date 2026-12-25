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
 * Reads the bot's mentions again each second, after a rename until its names
 * are the new ones, and while a service is `naming` it for the first time;
 * answers whether that is over. It is a read of its own because the settings
 * lock while theirs is in flight. Each answer replaces theirs.
 */
export function useRenamedBotMentionsQuery(
  bot: ConnectorBotKey,
  naming: boolean,
  enabled: boolean,
): UseQueryResult<boolean> {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const rename = useRecentBotRename(bot.taskId, bot.botChatId);
  return useQuery(
    queryOptions<boolean>({
      queryKey: botConnectorQueryKeys.renamedMentions(viewer, bot, rename),
      meta: signInReadMeta(viewer.userId, null),
      enabled: enabled && viewer.ready && (rename !== null || naming),
      retry: false,
      // A rename settles once. Without one, another service can start naming.
      staleTime: (query) =>
        rename !== null && query.state.data === true ? Infinity : 0,
      refetchInterval: (query) =>
        query.state.data === true ? false : RENAMED_MENTIONS_POLL_MS,
      queryFn: async ({ signal }) => {
        const listing = await sendBotConnectorRead(viewer, {
          op: "mentions.list",
          bot,
        });
        // A refresh drops this read, whose answer may predate a write.
        signal.throwIfAborted();
        client.setQueryData<MentionListing>(
          botConnectorQueryKeys.mentions(viewer, bot),
          listing,
        );
        return (
          listing.waitingNames.length === 0 &&
          (rename === null || mentionNamesFollow(listing, rename.title))
        );
      },
    }),
  );
}
