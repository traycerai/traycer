import { useNavigate, useRouter } from "@tanstack/react-router";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  openUsageBotSettings,
  settleUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";

interface UsageBotLinks {
  /** Whether a bot's settings are open already. */
  readonly editing: boolean;
  /** Opens a bot's settings on `tab`. */
  readonly edit: (
    bot: ConnectorUsageBot,
    tab: "channels" | "triggers",
    opener: HTMLElement | null,
  ) => void;
  /** Opens one of a task's chats. */
  readonly openChat: (taskId: string, chatId: string) => void;
}

/** The ways from a connector's page to the bots that use it. */
export function useUsageBotLinks(): UsageBotLinks {
  const navigate = useNavigate();
  const router = useRouter();
  const editing = useBotSettingsDialogStore((state) => state.target !== null);
  return {
    editing,
    edit: (bot, tab, opener) => {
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
    },
    openChat: (taskId, chatId) => {
      closeSystemOverlay();
      activateTabIntent(
        navigate,
        openEpicTabIntent({
          epicId: taskId,
          focus: {
            focusedAt: Date.now(),
            focusArtifactId: chatId,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            migrationSource: undefined,
          },
        }),
        undefined,
      );
    },
  };
}
