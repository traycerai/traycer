import { useEffect, useEffectEvent } from "react";
import type {
  ConnectorWebhook,
  ConnectorWebhookKeyKind,
} from "@traycer/protocol/environment/connector-webhooks";

/** What was replaced: the key, by one of this kind, or the address. */
export type WebhookReplaced = ConnectorWebhookKeyKind | "address";

/** A replacement nothing answered, and the webhook as it was at the press. */
export interface LostReplacement<What extends WebhookReplaced> {
  readonly what: What;
  readonly before: ConnectorWebhook;
}

/**
 * A replacement whose answer was lost may still have been made. The webhook as
 * it is read next tells, and `onMade` then ends it as its answer would have.
 */
export function useLostReplacement<What extends WebhookReplaced>(
  lost: LostReplacement<What> | null,
  webhook: ConnectorWebhook,
  onMade: (what: What) => void,
): void {
  const made = lost !== null && wasMade(lost, webhook) ? lost.what : null;
  const end = useEffectEvent(onMade);
  useEffect(() => {
    if (made !== null) end(made);
  }, [made]);
}

function wasMade(
  { what, before }: LostReplacement<WebhookReplaced>,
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
