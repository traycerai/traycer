import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { openUsageBotWebhook } from "@/components/task-bots/bot-settings-dialog-store";

/** A connector with nothing to log in to: it's added to a bot. */
export interface BotService {
  /** Its id in the catalogue. */
  readonly id: ConnectorProviderId;
  readonly name: string;
  /** Heads the bots it can be added to. */
  readonly addTo: string;
  /** What a new bot's box starts with. */
  readonly ask: string;
  /**
   * Asks for the bot's settings with adding the service ready. False when
   * another bot's settings are open.
   */
  readonly addToBot: (bot: ConnectorBotKey, opener: HTMLElement) => boolean;
}

export const WEBHOOK_SERVICE: BotService = {
  id: "webhook",
  name: connectorProviderLabel("webhook"),
  addTo: "Add a webhook to",
  ask: "Add a webhook: ",
  addToBot: (bot, opener) => openUsageBotWebhook(bot, { kind: "add" }, opener),
};
