import { useNavigate } from "@tanstack/react-router";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  botWindowUp,
  openBotOverSettings,
  useBotSettingsDialogStore,
  type BotSettingsTarget,
  type ChannelOpening,
  type TriggersOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  openChatInTaskAt,
  openTaskForChat,
} from "@/components/task-bots/task-panel/open-chat-in-task";
import { openBotWithDraft } from "@/components/task-bots/task-panel/task-panel-open";
import { taskChatRowOf } from "@/components/task-bots/task-panel/task-bots-model";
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
  readonly removeFrom: (
    bot: ConnectorUsageBot,
    destination: ChannelOpening,
    opener: HTMLElement | null,
  ) => void;
  /** Opens one of a task's chats. */
  readonly openChat: (taskId: string, chatId: string) => void;
  /** Opens a chat at one event the connector sent it. */
  readonly openDelivery: (
    taskId: string,
    chatId: string,
    deliveryId: string,
  ) => void;
  /** Opens a bot's chat with `text` in its message box, for the person to send. */
  readonly draft: (bot: ConnectorBotKey, text: string) => void;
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
    removeFrom: (bot, removeFrom, opener) => {
      openBotOverSettings({
        bot,
        initialTab: "channels",
        triggersOn: null,
        removeFrom,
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
    openDelivery: (taskId, chatId, deliveryId) => {
      closeSystemOverlay();
      openChatInTaskAt(
        navigate,
        { taskId, chatId },
        // The bot's computer stores the event under its delivery's id.
        { kind: "message", messageId: deliveryId },
      );
    },
    draft: ({ taskId, botChatId }, text) => {
      closeSystemOverlay();
      openTaskForChat(navigate, { taskId, chatId: botChatId }, (handle, chat) =>
        openBotWithDraft(
          taskId,
          taskChatRowOf(chat, handle.store.getState().chatRecordStarters),
          handle.hostId,
          text,
        ),
      );
    },
  };
}
