import { useNavigate, useRouter } from "@tanstack/react-router";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { connectorMentionProviderSchema } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  settleUsageBotSettings,
  openUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";

/** Leaves Settings for a bot's own settings, on what a connector changes there. */
export function useOpenConnectorBot(
  catalogueId: string | null,
): (bot: ConnectorUsageBot, opener: HTMLElement) => void {
  const navigate = useNavigate();
  const router = useRouter();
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
