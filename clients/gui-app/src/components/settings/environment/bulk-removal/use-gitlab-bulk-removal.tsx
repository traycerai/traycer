import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { BOT_CHANNELS_COPY } from "@/components/task-bots/bot-channels/bot-channels-copy";
import { gitlabRemovalLine } from "@/components/task-bots/bot-channels/gitlab/gitlab-channel-model";
import { gitlabTriggersOf } from "@/components/task-bots/bot-channels/gitlab/use-gitlab-triggers";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  botGitlabRead,
  gitlabTriggerIds,
  removeBotFromGitlab,
  type ShownOnGitlab,
} from "@/hooks/bot-connectors/use-bot-gitlab";
import { botTriggerDescriptorsQueryOptions } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { botBindingsQueryOptions } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import type { ServiceBulkRemoval, UseServiceBulkRemoval } from "./types";

interface RemovalLine {
  readonly key: string;
  readonly title: string;
  readonly text: string;
}

function botKey(bot: ConnectorUsageBot): ConnectorBotKey {
  const { taskId, botOwnerKey, botChatId } = bot;
  return { taskId, botOwnerKey, botChatId };
}

/** Several bots each need their name before what their removal ends. */
function removalBody(lines: readonly RemovalLine[], named: boolean): ReactNode {
  if (!named) return lines.map(({ text }) => text).join("");
  return lines.map(({ key, title, text }) => (
    <span key={key} className="block">
      {title}: {text}
    </span>
  ));
}

/** Removes several bots from GitLab, each as its own editor would. */
export const useGitlabBulkRemoval: UseServiceBulkRemoval = ({
  bots,
  open,
}): ServiceBulkRemoval => {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const asked = open ? bots.filter(({ canEdit }) => canEdit !== false) : [];
  const keys = asked.map(botKey);
  const answers = useQueries({
    queries: keys.map((bot) => ({
      ...botGitlabRead(viewer, bot),
      enabled: viewer.ready,
    })),
  });
  const bindings = useQueries({
    queries: keys.map((bot) => botBindingsQueryOptions(viewer, bot, true)),
  });
  const descriptors = useQueries({
    queries: keys.map((bot) =>
      botTriggerDescriptorsQueryOptions(viewer, bot, true),
    ),
  });
  const triggers = bindings.map((read, index) =>
    gitlabTriggersOf(read, descriptors[index], null),
  );

  const unreadTriggers = triggers.filter(({ read }) => read === "failed");
  const unreadAnswers = answers.filter(
    ({ data, isError, isFetching }) =>
      data === undefined && isError && !isFetching,
  );
  const failed =
    unreadTriggers.length + unreadAnswers.length === 0
      ? null
      : {
          message:
            unreadTriggers.length > 0
              ? "Couldn't load Triggers."
              : BOT_CHANNELS_COPY.loadFailed,
          retry: () => {
            for (const { retryRead } of unreadTriggers) retryRead();
            for (const { refetch } of unreadAnswers) void refetch();
          },
        };

  const known =
    open &&
    answers.every(({ data }) => data !== undefined) &&
    triggers.every(({ read }) => read === "done");
  const lines = asked.flatMap((bot, index): RemovalLine[] => {
    const onGitlab = answers[index].data?.bot ?? null;
    if (onGitlab === null) return [];
    const text = gitlabRemovalLine(onGitlab, triggers[index].rows.length);
    return text === null
      ? []
      : [{ key: usageBotKey(bot), title: bot.title, text }];
  });

  /** What the question says of `bot`. It says nothing of one that is read only. */
  const shownOf = (bot: ConnectorUsageBot): ShownOnGitlab | null => {
    const id = usageBotKey(bot);
    const index = asked.findIndex((item) => usageBotKey(item) === id);
    const answer = answers.at(index)?.data;
    const list = bindings.at(index)?.data;
    if (index === -1 || answer === undefined || list === undefined) return null;
    return { answer, triggerIds: gitlabTriggerIds(list) };
  };

  return {
    body: known ? removalBody(lines, asked.length > 1) : null,
    failed,
    remove: async (bot) => {
      const shown = shownOf(bot);
      if (shown === null)
        throw new Error("Couldn't remove", {
          cause: new Error("not asked about"),
        });
      try {
        await removeBotFromGitlab(viewer, client, botKey(bot), shown);
      } catch (cause) {
        throw new Error("Couldn't remove", { cause });
      }
    },
  };
};
