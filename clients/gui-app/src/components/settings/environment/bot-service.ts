import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { BotWebhookOpening } from "@/components/task-bots/bot-settings-dialog-store";

/** A connector with nothing to log in to: it's added to a bot. */
export interface BotService {
  /** Its id in the catalogue. */
  readonly id: ConnectorProviderId;
  readonly name: string;
  /** Heads the bots it can be added to. */
  readonly addTo: string;
  /** What a new bot's box starts with. */
  readonly ask: string;
  /** What a picked bot's Triggers open on. */
  readonly opening: BotWebhookOpening;
}

export const WEBHOOK_SERVICE: BotService = {
  id: "webhook",
  name: connectorProviderLabel("webhook"),
  addTo: "Add a webhook to",
  ask: "Add a webhook: ",
  opening: { kind: "add" },
};
