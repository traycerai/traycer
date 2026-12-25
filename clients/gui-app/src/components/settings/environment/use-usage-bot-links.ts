import { useNavigate } from "@tanstack/react-router";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  openBotOverSettings,
  useBotSettingsDialogStore,
  type BotSettingsTarget,
  type BotWebhookOpening,
  type TriggersOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import { returnToConnector } from "./use-connector-focus";

interface UsageBotLinks {
  /** Whether a bot's settings are open already. */
  readonly editing: boolean;
  /** The bot whose settings are open, if any. */
  readonly opened: BotSettingsTarget | null;
  /** Opens a bot's settings over Settings on `tab`. */
  readonly edit: (
    bot: ConnectorUsageBot,
    tab: "channels" | "triggers",
    opener: HTMLElement | null,
    triggersOn: TriggersOpening | null,
  ) => void;
  /** Opens a bot's Triggers over Settings at its webhooks. */
  readonly editWebhooks: (
    bot: ConnectorUsageBot,
    webhook: BotWebhookOpening,
    opener: HTMLElement | null,
  ) => void;
  /** Opens one of a task's chats. */
  readonly openChat: (taskId: string, chatId: string) => void;
}

function releaseOf(opener: HTMLElement | null): (() => void) | null {
  return opener === null ? null : returnToConnector(opener);
}

/** The ways from a connector's page to the bots that use it. */
export function useUsageBotLinks(): UsageBotLinks {
  const navigate = useNavigate();
  const opened = useBotSettingsDialogStore((state) => state.target);
  return {
    editing: opened !== null,
    opened,
    edit: (bot, tab, opener, triggersOn) => {
      openBotOverSettings({
        bot,
        initialTab: tab,
        triggersOn,
        webhook: null,
        opener,
        releaseAnchor: releaseOf(opener),
      });
    },
    editWebhooks: (bot, webhook, opener) => {
      openBotOverSettings({
        bot,
        initialTab: "triggers",
        triggersOn: null,
        webhook,
        opener,
        releaseAnchor: releaseOf(opener),
      });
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
