import { useEffect, useEffectEvent } from "react";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import type { WebhookReplaced } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";

/** A replacement nothing answered, and the webhook as it was at the press. */
export interface LostReplacement {
  readonly what: WebhookReplaced;
  readonly before: ConnectorWebhook;
}

/**
 * Calls `onMade` once the webhook as it is read next shows that a replacement
 * was made though its answer was lost.
 */
export function useLostReplacement(
  lost: LostReplacement | null,
  webhook: ConnectorWebhook,
  onMade: () => void,
): void {
  const made = lost !== null && wasMade(lost, webhook);
  const end = useEffectEvent(onMade);
  useEffect(() => {
    if (made) end();
  }, [made]);
}

/** Whether the webhook as read now has what a lost replacement asked for. */
export function wasMade(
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
