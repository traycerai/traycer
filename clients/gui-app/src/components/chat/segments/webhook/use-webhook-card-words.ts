import { use } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import {
  findWebhookOfCard,
  type ConnectorWebhook,
} from "@traycer/protocol/environment/connector-webhooks";
import { TriggerProposalContext } from "@/components/chat/segments/trigger-proposal-context";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { useWebhookCardBot } from "./use-webhook-card-bot";

/** What a webhook's card says it is called and does. */
export interface WebhookCardWords {
  readonly name: string;
  readonly instruction: string;
}

/** A card whose webhook the list does not hold draws its stamp's words. */
export type ReadWebhookCardWords = (
  bindingId: string,
) => WebhookCardWords | null;

/**
 * The words the cards of this conversation's bot draw, from the list they read
 * them from, at the call: the caller does not draw again when a name changes.
 */
export function useWebhookCardWords(): ReadWebhookCardWords {
  const session = use(TriggerProposalContext);
  const viewer = useBotConnectorViewer();
  const queries = use(QueryClientContext);
  const bot = useWebhookCardBot(session === null ? null : session.bot);
  return (bindingId) => {
    if (bot === null) return null;
    const webhooks = queries?.getQueryData<ReadonlyArray<ConnectorWebhook>>(
      botConnectorQueryKeys.webhooks(viewer, bot),
    );
    if (webhooks === undefined) return null;
    const found = findWebhookOfCard(webhooks, bindingId);
    if (found === undefined) return null;
    return { name: found.name, instruction: found.instruction };
  };
}
