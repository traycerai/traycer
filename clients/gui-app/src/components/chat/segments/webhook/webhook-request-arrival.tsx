import { useEffect, useEffectEvent, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useRefreshBotWebhooks } from "@/hooks/bot-connectors/use-bot-webhooks";
import { useWebhookCardBot } from "./use-webhook-card-bot";

/** A request older than this is in the list already: a card reads it as often. */
const ARRIVING_MS = 10_000;

/**
 * Asks for the bot's webhooks again as a request comes in, so the card above
 * it says "Last request just now" beside it.
 */
export function WebhookRequestArrival(props: {
  /** The chat the request came into: the bot's own, or a thread of it. */
  readonly chat: ConnectorBotKey;
  readonly receivedAt: number;
}): ReactNode {
  const { receivedAt } = props;
  const bot = useWebhookCardBot(props.chat) ?? props.chat;
  const refresh = useEffectEvent(useRefreshBotWebhooks(bot));
  useEffect(() => {
    if (Date.now() - receivedAt < ARRIVING_MS) refresh();
  }, [receivedAt]);
  return null;
}
