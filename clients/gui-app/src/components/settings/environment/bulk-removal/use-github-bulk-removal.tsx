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
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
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

export const useGithubBulkRemoval: UseServiceBulkRemoval = ({ bots, open }) => {
  const client = useQueryClient();
  const viewer = useBotConnectorViewer();
  return {
    body:
      bots.length === 1
        ? removalLine(bots[0])
        : bots.map((bot) => (
            <p key={usageBotKey(bot)}>
              <strong>{bot.title}</strong> {removalLine(bot)}
            </p>
          )),
    failed: null,
    async remove(bot) {
      const { taskId, botOwnerKey, botChatId, title } = bot;
      const failure = GITHUB_BOT_COPY.removeFailed(title);
      if (!open || bot.canEdit === false || githubNameOnly(bot))
        throw new Error(failure);
      const options = githubBotRemoveOptions(viewer, {
        taskId,
        botOwnerKey,
        botChatId,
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
