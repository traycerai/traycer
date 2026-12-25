import { useNavigate, useRouter } from "@tanstack/react-router";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  settleUsageBotSettings,
  openUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";

/** Opens a bot's settings over its own task, which may still have to open. */
export function useOpenUsageBot(): (
  bot: ConnectorUsageBot,
  tab: "channels" | "triggers",
  opener: HTMLElement | null,
) => void {
  const navigate = useNavigate();
  const router = useRouter();
  return (bot, tab, opener) => {
    if (!openUsageBotSettings(bot, tab, opener)) return;
    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    if (!pending) return;
    const cancel = () => settleUsageBotSettings(pending, null);
    closeSystemOverlay();
    activateTabIntent(
      async (options) => {
        try {
          await navigate(options);
          const match = router.state.matches.at(-1);
          if (
            match?.routeId !== "/epics/$epicId/$tabId" ||
            match.params.epicId !== bot.taskId ||
            match.status !== "success"
          )
            cancel();
        } catch (error) {
          cancel();
          throw error;
        }
      },
      openEpicTabIntent({ epicId: bot.taskId, focus: undefined }),
      { onRejected: cancel },
    );
  };
}
