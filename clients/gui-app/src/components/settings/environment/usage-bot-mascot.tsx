import type { ReactNode } from "react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";

/** An open task's own row is newer than the picture the usage read carried. */
export function UsageBotMascot(props: {
  readonly bot: Pick<
    ConnectorUsageBot,
    "taskId" | "botOwnerKey" | "botChatId" | "appearance"
  >;
}): ReactNode {
  const { bot } = props;
  return (
    <OpenTaskChatMark
      epicId={bot.taskId}
      chat={{
        chatId: bot.botChatId,
        ownerUserId: bot.botOwnerKey,
        hostId: null,
      }}
      className="size-3.5"
      mascotSize="sm"
      fallback={
        <BotMascot
          chatId={bot.botChatId}
          appearance={bot.appearance ?? null}
          taskId={bot.taskId}
          size="sm"
        />
      }
    />
  );
}
