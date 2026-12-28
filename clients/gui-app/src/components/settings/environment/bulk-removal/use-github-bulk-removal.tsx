import { useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useQueryClient } from "@tanstack/react-query";
import {
  GITHUB_BOT_COPY,
  githubBotRemoveLine,
} from "@traycer/protocol/environment/connector-github-bot";
import { githubNameOnly } from "@traycer/protocol/environment/connector-github-usage";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { githubBotAddresses } from "@/components/task-bots/bot-channels/github/github-bot-row-model";
import { isMention } from "@/hooks/bot-triggers/bot-trigger-model";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import {
  sendBotConnectorRead,
  type BotConnectorViewer,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { githubBotRemoveOptions } from "@/hooks/bot-connectors/use-github-bot-writes";
import type { UseServiceBulkRemoval } from "./types";

function removalLine({ github, title }: ConnectorUsageBot): string {
  const names = github?.mentions.flatMap(({ name }) => name ?? []) ?? [];
  // Usage merges accounts and no longer has their install keys.
  const addresses = (names.length ? names : [title]).flatMap((botName) =>
    githubBotAddresses({ botName, names: [] }),
  );
  return githubBotRemoveLine(github?.triggers?.length ?? null, [
    ...new Set(addresses),
  ]);
}

/** Called inside this bot's queue. A closed Channels tab may have left
 * successful reads from before the question, including permission to edit. */
async function stillCurrent(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  shown: ConnectorUsageBot["github"],
): Promise<boolean> {
  const [{ descriptors }, { bindings }, listing] = await Promise.all([
    sendBotConnectorRead(viewer, { op: "descriptors.list", bot }),
    sendBotConnectorRead(viewer, { op: "bindings.list", bot }),
    sendBotConnectorRead(viewer, { op: "mentions.list", bot }),
  ]);
  const github = descriptors.providers.find((row) => row.provider === "github");
  const choice = listing.mentions.find((row) => row.provider === "github");
  if (
    !github ||
    !listing.canEdit ||
    listing.githubRemoved ||
    choice?.state === "removed" ||
    serviceUnread(descriptors, "github") ||
    serviceUnread(listing, "github")
  )
    return false;

  if (!shown?.triggers) return true;
  const known = new Set(shown.triggers.map(({ bindingId }) => bindingId));
  const connected = new Set(
    github.installs.map(({ installKey }) => installKey),
  );
  // Usage omits stopped accounts and bindings for mentions alone.
  return !bindings.some(
    (row) =>
      row.provider === "github" &&
      connected.has(row.installKey) &&
      !known.has(row.id) &&
      row.triggers.some(({ kind }) => !isMention(github.bindingSchema, kind)),
  );
}

export const useGithubBulkRemoval: UseServiceBulkRemoval = ({ bots, open }) => {
  const [opening, setOpening] = useState(open ? bots : null);
  if (open !== (opening !== null)) setOpening(open ? bots : null);
  const shown = opening ?? bots;
  const client = useQueryClient();
  const viewer = useBotConnectorViewer();
  return {
    body:
      shown.length === 1
        ? removalLine(shown[0])
        : shown.map((bot) => (
            <p key={usageBotKey(bot)}>
              <strong>{bot.title}</strong> {removalLine(bot)}
            </p>
          )),
    failed: null,
    async remove(bot) {
      const { taskId, botOwnerKey, botChatId, title } = bot;
      const failure = GITHUB_BOT_COPY.removeFailed(title);
      const original = opening?.find(
        (row) => usageBotKey(row) === usageBotKey(bot),
      );
      if (
        !open ||
        !original ||
        original.canEdit === false ||
        bot.canEdit === false ||
        githubNameOnly(original)
      )
        throw new Error(failure);
      const key = { taskId, botOwnerKey, botChatId };
      const options = githubBotRemoveOptions(viewer, key, async () => {
        if (!(await stillCurrent(viewer, key, original.github)))
          throw new Error(failure);
      });
      try {
        await client
          .getMutationCache()
          .build(client, options)
          .execute(undefined);
      } catch (cause) {
        throw new Error(failure, { cause });
      }
    },
  };
};
