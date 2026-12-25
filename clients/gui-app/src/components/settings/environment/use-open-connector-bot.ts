import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { connectorMentionProviderSchema } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  settleUsageBotSettings,
  openUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useLeaveSettingsForTask } from "./use-leave-settings-for-task";

/** Leaves Settings for a bot's own settings, on what a connector changes there. */
export function useOpenConnectorBot(
  catalogueId: string | null,
): (bot: ConnectorUsageBot, opener: HTMLElement) => void {
  const leaveForTask = useLeaveSettingsForTask();
  const provider = connectorCatalogueProvider(catalogueId ?? "");
  const channels =
    provider === "slack" ||
    provider === "discord" ||
    provider === "teams" ||
    connectorMentionProviderSchema.safeParse(provider).success;
  return (bot, opener) => {
    if (!openUsageBotSettings(bot, channels ? "channels" : "triggers", opener))
      return;
    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    if (!pending) return;
    leaveForTask(bot.taskId, () => settleUsageBotSettings(pending, null));
  };
}
