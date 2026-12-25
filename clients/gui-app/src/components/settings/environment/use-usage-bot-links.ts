import { useNavigate } from "@tanstack/react-router";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  botWindowUp,
  openBotOverSettings,
  useBotSettingsDialogStore,
  type BotSettingsTarget,
  type TriggersOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import { returnToConnector } from "./use-connector-focus";

interface UsageBotLinks {
  /** Whether a bot's settings are open already. */
  readonly editing: boolean;
  /** The bot whose settings are on the screen or about to be, if any. */
  readonly opened: BotSettingsTarget | null;
  /** Opens a bot's settings over Settings on `tab`. */
  readonly edit: (
    bot: ConnectorUsageBot,
    tab: "channels" | "triggers",
    opener: HTMLElement | null,
    triggersOn: TriggersOpening | null,
  ) => void;
  /** Opens one of a task's chats. */
  readonly openChat: (taskId: string, chatId: string) => void;
}

/** The ways from a connector's page to the bots that use it. */
export function useUsageBotLinks(): UsageBotLinks {
  const navigate = useNavigate();
  const up = useBotSettingsDialogStore((state) => botWindowUp(state.target));
  return {
    editing: up !== null,
    opened: up,
    edit: (bot, tab, opener, triggersOn) => {
      openBotOverSettings({
        bot,
        initialTab: tab,
        triggersOn,
        opener,
        releaseAnchor: opener === null ? null : returnToConnector(opener),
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
