import { useState } from "react";
import type { DiscordServersResponse } from "@traycer/protocol/environment/connector-discord-bots";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useDiscordRemove,
  useDiscordServersQuery,
} from "@/hooks/bot-connectors/use-bot-discord";
import type { ServiceBulkRemoval, UseServiceBulkRemoval } from "./types";

const REMOVE_FAILED = "Couldn't remove it. Try again.";

function serverOf(
  read: DiscordServersResponse | null | undefined,
  installKey: string | null,
) {
  return read?.servers.find(({ install }) => install.installKey === installKey);
}

function bodyFor(count: number, server: string): string {
  return count === 1
    ? `It stops answering in ${server}. Its messages there stay. Where people wrote its name, Discord shows @unknown-role.`
    : `They stop answering in ${server}. Their messages there stay. Where people wrote their names, Discord shows @unknown-role.`;
}

/** The server's bots, and the row that each one has there. */
type ShownRows = ReadonlyMap<string, string>;

/** Takes bots out of the one Discord server that the list is under. */
export const useDiscordBulkRemoval: UseServiceBulkRemoval = ({
  usedBy,
  bots,
  open,
}): ServiceBulkRemoval => {
  const { environmentId, installKey } = usedBy;
  const viewer = useBotConnectorViewer();
  const query = useDiscordServersQuery(open ? environmentId : null, false);
  const { mutateAsync } = useDiscordRemove(environmentId);
  // A bot taken out and added again meanwhile has another row, which nobody was
  // asked about. So the question keeps the rows that it was opened over.
  const [shown, setShown] = useState<ShownRows | null>(null);
  if (!open && shown !== null) setShown(null);
  if (open && shown === null && query.data)
    setShown(
      new Map(
        serverOf(query.data, installKey)?.bots.map((entry) => [
          usageBotKey(entry),
          entry.id,
        ]),
      ),
    );
  const failed = open && (query.isError || query.data === null);

  const remove = async (bot: ConnectorUsageBot): Promise<void> => {
    const { taskId, botOwnerKey, botChatId } = bot;
    const key = { taskId, botOwnerKey, botChatId };
    // Another removal may be reading the shared list again, so this asks for
    // the bot's own servers: its row and the right to it, as they are now.
    const { discord } = await sendBotConnectorRead(viewer, {
      op: "discord.servers",
      query: key,
    });
    const botKey = usageBotKey(bot);
    const member = serverOf(discord, installKey)?.bots.find(
      (entry) => usageBotKey(entry) === botKey,
    );
    if (member !== undefined && member.id !== shown?.get(botKey)) {
      // Once the person has read that it failed, Remove is about the new row.
      setShown((rows) => new Map(rows).set(botKey, member.id));
      throw new Error(REMOVE_FAILED);
    }
    // The call goes out as whoever is signed in by then.
    if (
      member?.canEdit !== true ||
      liveSignIn(viewer.client, viewer.signIn) === null
    )
      throw new Error(REMOVE_FAILED);
    await mutateAsync({ ...key, id: member.id });
  };

  return {
    body:
      failed || !query.data
        ? null
        : bodyFor(
            bots.length,
            serverOf(query.data, installKey)?.name ?? usedBy.place ?? "Discord",
          ),
    failed: failed
      ? {
          message: "Couldn't load Discord.",
          retry: () => void query.refetch(),
        }
      : null,
    remove: (bot) =>
      remove(bot).catch(() => {
        throw new Error(REMOVE_FAILED);
      }),
  };
};
