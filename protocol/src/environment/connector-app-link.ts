/**
 * The address that opens the app at Settings, Connectors, Webhook. It only
 * navigates: an address that carries anything more is a different one.
 */
export function webhookConnectorLink(scheme: string): string {
  return `${scheme}://settings/connectors/webhook`;
}

export function isWebhookConnectorLink(url: string, scheme: string): boolean {
  return url === webhookConnectorLink(scheme);
}
