import { useEffect, useEffectEvent, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useRefreshBotWebhooks } from "@/hooks/bot-connectors/use-bot-webhooks";

/** A request older than this is in the list already: a card reads it as often. */
const ARRIVING_MS = 10_000;

/**
 * Asks for the bot's webhooks again as a request comes in, so the card above
 * it says "Last request just now" beside it.
 */
export function WebhookRequestArrival(props: {
  readonly bot: ConnectorBotKey;
  readonly receivedAt: number;
}): ReactNode {
  const { bot, receivedAt } = props;
  const refresh = useEffectEvent(useRefreshBotWebhooks(bot));
  useEffect(() => {
    if (Date.now() - receivedAt < ARRIVING_MS) refresh();
    // A thread's bot can be known only after the request is drawn.
  }, [receivedAt, bot.botChatId]);
  return null;
}
