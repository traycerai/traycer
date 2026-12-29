import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";

/** The task record the settings dialog uses to identify the bot. */
export function withTriggerTask(bot: ConnectorBotKey) {
  warmEpic(bot.taskId, [
    chatProjection(bot.botChatId, { userId: bot.botOwnerKey, chatKind: "bot" }),
  ]);
  const task = __getOpenEpicRegistryForTests().peek(bot.taskId);
  return function TriggerTask({ children }: { children: ReactNode }) {
    return <EpicSessionContext value={task}>{children}</EpicSessionContext>;
  };
}
