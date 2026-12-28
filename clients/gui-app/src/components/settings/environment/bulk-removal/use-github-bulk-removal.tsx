import type { ListedMentionChoice } from "@traycer-clients/shared/host-client/bot-connector-settings";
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
    !choice ||
    !listing.canEdit ||
    listing.githubRemoved ||
    choice.state === "removed" ||
    serviceUnread(descriptors, "github") ||
    serviceUnread(listing, "github")
  )
    return false;

  if (shown?.triggers) {
    // A binding for mentions alone isn't an event trigger in usage.
    const live = new Map(
      bindings
        .filter(
          (row) =>
            row.provider === "github" &&
            row.triggers.some(
              ({ kind }) => !isMention(github.bindingSchema, kind),
            ),
        )
        .map((row) => [row.id, row]),
    );
    if (
      live.size !== shown.triggers.length ||
      !shown.triggers.every(({ bindingId, paused, repository }) => {
        const row = live.get(bindingId);
        return (
          row &&
          row.paused === paused &&
          (row.scopeKey === "all") === (repository === null)
        );
      })
    )
      return false;
  }

  return sameReach(shown, choice);
}

function sameReach(
  shown: ConnectorUsageBot["github"],
  choice: ListedMentionChoice,
): boolean {
  const mentions = shown?.mentions;
  if (!mentions?.length) return true;

  // Usage gives live repository labels. Settings has keys and optional
  // old labels. We can distinguish a restriction from all repositories.
  const restricted = mentions.some((row) => row.repositories.length > 0);
  if (restricted && choice.state === "everywhere") return false;
  if (
    choice.state === "narrowed" &&
    choice.scopes.length &&
    choice.scopes.every((scope) => scope.scopeKey !== "all") &&
    !restricted
  )
    return false;

  // For a narrowed choice the names read also covers accounts outside
  // the selection. Compare sets when both lists cover all accounts.
  if (
    choice.state !== "everywhere" ||
    !choice.names?.length ||
    mentions.some((row) => row.name === null)
  )
    return true;
  const names = new Set(choice.names.map((row) => row.mentionName));
  const previous = new Set(mentions.map((row) => row.name));
  return (
    names.size === previous.size &&
    [...names].every((name) => previous.has(name))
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
