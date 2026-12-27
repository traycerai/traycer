import {
  queryOptions,
  useQuery,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  mentionListing,
  mergeMentionListing,
  mentionNamesFollow,
  nameFollowsTitle,
  mentionServices,
  type MentionListing,
} from "@/components/task-bots/bot-channels/mention-model";
import {
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import {
  useRecentBotRename,
  type BotRename,
} from "@/stores/task-bots/bot-rename-store";

const RENAMED_MENTIONS_POLL_MS = 1_000;
/** How long a name being registered is waited for. A pass takes a minute. */
const NAMING_WAITED_MS = 60_000;

interface NamingRead {
  readonly client: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly rename: BotRename | null;
  readonly naming: boolean;
}

function waitingOnFailedName(
  cached: MentionListing | undefined,
  listing: MentionListing,
  rename: BotRename | null,
): boolean {
  if (!cached || !listing.failed?.length) return false;
  if (cached.waitingNames.some((provider) => serviceUnread(listing, provider)))
    return true;
  return (
    rename !== null &&
    [...cached.mentions, ...(cached.chatMentions ?? [])].some(
      (choice) =>
        serviceUnread(listing, choice.provider) &&
        choice.state !== "removed" &&
        choice.names?.some(
          (name) =>
            name.followsDisplayName === true &&
            !nameFollowsTitle(name.mentionName, rename.title),
        ),
    )
  );
}

/** One read: true once it is over, else when the reads began. */
async function readMentionsAgain(
  { client, viewer, bot, rename, naming }: NamingRead,
  signal: AbortSignal,
): Promise<true | number> {
  const mentionsKey = botConnectorQueryKeys.mentions(viewer, bot);
  /** Shows the name as unavailable, and ends the reads. */
  const stopNaming = (listing: MentionListing): true => {
    client.setQueryData<MentionListing>(mentionsKey, {
      ...listing,
      waitingNames: [],
    });
    return true;
  };
  const previous = client.getQueryData<true | number>(
    botConnectorQueryKeys.renamedMentions(viewer, bot, rename, naming),
  );
  const since = typeof previous === "number" ? previous : Date.now();
  const cached = client.getQueryData<MentionListing>(mentionsKey);
  let listing: MentionListing;
  try {
    listing = mentionListing(
      await sendBotConnectorRead(viewer, { op: "mentions.list", bot }),
    );
    if (waitingOnFailedName(cached, listing, rename))
      throw new Error("Mention name unavailable");
    listing = mergeMentionListing(
      listing,
      client.getQueryData<MentionListing>(mentionsKey),
    );
  } catch (error) {
    // After a rename the new name is still to come: the reads go on.
    if (rename !== null || signal.aborted || cached === undefined) throw error;
    return stopNaming(cached);
  }
  // A refresh drops this read, whose answer may predate a write.
  signal.throwIfAborted();
  // A service connected, moved or gone since: the rows read both answers.
  const descriptorsKey = botConnectorQueryKeys.descriptors(viewer, bot);
  const descriptors =
    client.getQueryData<ConnectorTriggerDescriptors>(descriptorsKey);
  if (descriptors && mentionServices(descriptors, listing) === null)
    void client.invalidateQueries({ queryKey: descriptorsKey });
  if (listing.waitingNames.length > 0 && Date.now() - since >= NAMING_WAITED_MS)
    return stopNaming(listing);
  client.setQueryData<MentionListing>(mentionsKey, listing);
  return listing.waitingNames.length === 0 &&
    (rename === null || mentionNamesFollow(listing, rename.title))
    ? true
    : since;
}

/**
 * Reads the bot's mentions again each second, after a rename until its names
 * are the new ones, and for up to a minute while a service is `naming` it.
 * Then, or when a read fails with no rename, the name shows as unavailable. It is
 * a read of its own because the settings lock while theirs is in flight. Each
 * answer replaces theirs.
 */
export function useRenamedBotMentionsQuery(
  bot: ConnectorBotKey,
  naming: boolean,
  enabled: boolean,
): UseQueryResult<true | number> {
  const viewer = useBotConnectorViewer();
  const rename = useRecentBotRename(bot.taskId, bot.botChatId);
  return useQuery(
    queryOptions<true | number>({
      queryKey: botConnectorQueryKeys.renamedMentions(
        viewer,
        bot,
        rename,
        naming,
      ),
      meta: signInReadMeta(viewer.userId, null),
      enabled: enabled && viewer.ready && (rename !== null || naming),
      retry: false,
      // A rename settles once. A name being registered is read afresh.
      staleTime: (query) =>
        rename !== null && !naming && query.state.data === true ? Infinity : 0,
      refetchInterval: (query) =>
        query.state.data === true ? false : RENAMED_MENTIONS_POLL_MS,
      queryFn: ({ client, signal }) =>
        readMentionsAgain({ client, viewer, bot, rename, naming }, signal),
    }),
  );
}
