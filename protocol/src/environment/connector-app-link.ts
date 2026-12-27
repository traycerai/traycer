/** What the address of Webhook in the app carries. */
export interface WebhookConnectorLink {
  /** Names one press, so an address handed over again isn't a second one. */
  readonly press: string | null;
  /** The environment it was pressed in. */
  readonly environmentId: string | null;
}

const PRESS = /^[\w-]{1,64}$/;
const MAX_ENVIRONMENT_ID = 256;

function webhookAddress(scheme: string): string {
  return `${scheme}://settings/connectors/webhook`;
}

/** The address that opens the app at Settings, Connectors, Webhook. */
export function webhookConnectorLink(
  scheme: string,
  link: { readonly press: string; readonly environmentId: string },
): string {
  const query = new URLSearchParams({
    press: link.press,
    environment: link.environmentId,
  });
  return `${webhookAddress(scheme)}?${query.toString()}`;
}

/**
 * Reads that address, or null for any other one. It only navigates: an
 * address that carries anything more is a different one.
 */
export function parseWebhookConnectorLink(
  url: string,
  scheme: string,
): WebhookConnectorLink | null {
  const address = webhookAddress(scheme);
  if (url === address) return { press: null, environmentId: null };
  if (!url.startsWith(`${address}?`) || url.includes("#")) return null;
  let press: string | null = null;
  let environmentId: string | null = null;
  for (const [key, value] of new URLSearchParams(
    url.slice(address.length + 1),
  )) {
    if (key === "press" && press === null && PRESS.test(value)) press = value;
    else if (
      key === "environment" &&
      environmentId === null &&
      value.length > 0 &&
      value.length <= MAX_ENVIRONMENT_ID
    )
      environmentId = value;
    else return null;
  }
  return { press, environmentId };
}
