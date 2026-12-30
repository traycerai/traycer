import { webhookBotOf } from "./use-thread-bot";
import { TriggerProposalContext } from "../trigger-proposal-context";
import { userMessageShownSentAt } from "../../external-sender-label";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { use, useMemo, useEffect, useEffectEvent, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useRefreshBotWebhooks } from "@/hooks/bot-connectors/use-bot-webhooks";

/** A request older than this is in the list already: a card reads it as often. */
const ARRIVING_MS = 10_000;

/**
 * Asks for the bot's webhooks again as a request comes in, so the card above
 * it says "Last request just now" beside it.
 */
function RefreshWebhook(props: {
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

// Requests can arrive while their conversation is folded or off screen.
export function WebhookRequestArrival({
  messages,
}: {
  readonly messages: readonly ChatMessage[];
}): ReactNode {
  const session = use(TriggerProposalContext);
  const latest = useMemo(
    () =>
      messages.findLast(
        (message) => message.externalMessage?.webhook !== undefined,
      ),
    [messages],
  );
  return session && latest ? (
    <RefreshWebhook
      bot={webhookBotOf(session).key}
      receivedAt={userMessageShownSentAt(latest)}
    />
  ) : null;
}
