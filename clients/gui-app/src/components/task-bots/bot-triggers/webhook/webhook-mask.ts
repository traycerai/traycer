import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";

const HIDDEN = "••••••••";

/** The key as drawn: its prefix and last four characters. */
export function maskedKey(webhook: ConnectorWebhook): string {
  return `whk_${HIDDEN}${webhook.keyHint ?? ""}`;
}

export function maskedKeyName(webhook: ConnectorWebhook): string {
  return webhook.keyHint === null ? "Key" : `Key ending in ${webhook.keyHint}`;
}

/**
 * The address as drawn, without its scheme. Its last part is hidden where the
 * address alone starts the bot.
 */
export function shownAddress(address: string, hidden: boolean): string {
  const bare = address.replace(/^https?:\/\//, "");
  return hidden
    ? `${bare.slice(0, bare.lastIndexOf("/") + 1)}${HIDDEN}${bare.slice(-4)}`
    : bare;
}
