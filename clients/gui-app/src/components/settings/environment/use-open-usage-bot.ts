import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  settleUsageBotSettings,
  openUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useLeaveSettingsForTask } from "./use-leave-settings-for-task";

/** Opens a bot's settings over its own task, which may still have to open. */
export function useOpenUsageBot(): (
  bot: ConnectorUsageBot,
  tab: "channels" | "triggers",
  opener: HTMLElement | null,
) => void {
  const leaveForTask = useLeaveSettingsForTask();
  return (bot, tab, opener) => {
    if (!openUsageBotSettings(bot, tab, opener)) return;
    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    if (!pending) return;
    leaveForTask(bot.taskId, () => settleUsageBotSettings(pending, null));
  };
}
