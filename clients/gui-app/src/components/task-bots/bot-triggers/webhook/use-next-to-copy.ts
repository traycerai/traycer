import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import {
  useWebhookPressStore,
  type WebhookCopyPart,
} from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { isAfter } from "@/components/task-bots/bot-triggers/webhook/webhook-status";

/**
 * The new value whose Copy stands out: the first not copied yet, until a
 * request came with it.
 */
export function useNextToCopy(
  webhook: ConnectorWebhook,
): WebhookCopyPart | null {
  const toCopy = useWebhookPressStore(
    (state) => state.toCopy[webhook.bindingId],
  );
  if (toCopy === undefined || isAfter(webhook.lastDelivered, toCopy.since))
    return null;
  return toCopy.parts.at(0) ?? null;
}
