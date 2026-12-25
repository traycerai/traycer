import { useEffect, useEffectEvent } from "react";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import {
  useWebhookPressStore,
  type WebhookReplaced,
} from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";

/** A replacement nothing answered, and the webhook as it was at the press. */
export interface LostReplacement {
  readonly what: WebhookReplaced;
  readonly before: ConnectorWebhook;
}

/**
 * A replacement whose answer was lost may still have been made. The webhook as
 * it is read next tells. Its new values are then offered to copy, and `onMade`
 * ends it, as its answer would have.
 */
export function useLostReplacement(
  lost: LostReplacement | null,
  webhook: ConnectorWebhook,
  onMade: () => void,
): void {
  const offerReplaced = useWebhookPressStore((state) => state.offerReplaced);
  const made = lost !== null && wasMade(lost, webhook) ? lost.what : null;
  const end = useEffectEvent((what: WebhookReplaced) => {
    offerReplaced(what, webhook);
    onMade();
  });
  useEffect(() => {
    if (made !== null) end(made);
  }, [made]);
}

function wasMade(
  { what, before }: LostReplacement,
  now: ConnectorWebhook,
): boolean {
  if (what === "address") return now.address !== before.address;
  if (now.keyKind !== what) return false;
  return (
    now.keyKind !== before.keyKind ||
    now.keyHint !== before.keyHint ||
    // A tool's own secret shows nothing of itself but when it came.
    (now.changed?.what === "key" && now.changed.at !== before.changed?.at)
  );
}
