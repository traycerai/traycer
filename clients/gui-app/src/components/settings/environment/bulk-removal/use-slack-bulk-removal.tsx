import { useId } from "react";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  botConnectorReadsOf,
  type BotConnectorViewer,
  refreshBotConnectorReads,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import type { UseServiceBulkRemoval } from "./types";

export const useSlackBulkRemoval: UseServiceBulkRemoval = ({ bots, open }) => {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  // Pin each installation for this question, including across background refreshes.
  const question = useId();
  const read = useQuery(
    queryOptions({
      queryKey: removalKey(viewer, question, bots.map(usageBotKey)),
      enabled: open && viewer.ready,
      gcTime: 0,
      staleTime: "static",
      retry: false,
      queryFn: async () => {
        const installs = new Map<string, string>();
        const queue = bots.values();
        async function readNext() {
          for (const entry of queue) {
            const { taskId, botOwnerKey, botChatId } = entry;
            const { slackApp } = await sendBotConnectorRead(viewer, {
              op: "slack-app.get",
              bot: { taskId, botOwnerKey, botChatId },
            });
            if (slackApp.state === "connected")
              installs.set(usageBotKey(entry), slackApp.installKey);
          }
        }
        await Promise.all([readNext(), readNext(), readNext()]);
        return installs;
      },
    }),
  );
  const warning =
    bots.length === 1
      ? "It leaves Slack. Added again, it starts with no channels."
      : "They leave Slack. Added again, they start with no channels.";
  return {
    body: read.data ? warning : null,
    failed: read.isError
      ? { message: "Couldn’t load Slack.", retry: () => void read.refetch() }
      : null,
    remove: async ({ taskId, botOwnerKey, botChatId }) => {
      const bot = { taskId, botOwnerKey, botChatId };
      try {
        // The usage row names the workspace. Channels disconnects the bot's own app.
        const [{ slackApp }, status] = await Promise.all([
          sendBotConnectorRead(viewer, { op: "slack-app.get", bot }),
          sendBotConnectorRead(viewer, { op: "chat-services.list", bot }),
        ]);
        if (
          slackApp.state !== "connected" ||
          read.data?.get(usageBotKey(bot)) !== slackApp.installKey ||
          serviceUnread(status, "slack") ||
          status.services?.some(
            (s) => s.provider === "slack" && s.canEdit === false,
          )
        )
          throw new Error();
        const answer = await sendBotConnectorRead(viewer, {
          op: "slack-app.disconnect",
          write: { ...bot, installKey: slackApp.installKey },
        });
        if (answer.slackApp.state !== "none") throw new Error();
      } catch {
        throw new Error("Couldn't remove from Slack.");
      } finally {
        void refreshBotConnectorReads(client, botConnectorReadsOf(viewer, bot));
      }
    },
  };
};

function removalKey(
  viewer: BotConnectorViewer,
  question: string,
  bots: readonly string[],
) {
  return [
    "slack-removal",
    viewer.userId,
    viewer.signIn?.session,
    question,
    bots,
  ] as const;
}
