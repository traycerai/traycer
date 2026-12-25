/** A link that opens a connector in Settings ▸ Connectors. */
export interface ConnectorLink {
  /** The service as the catalogue names it, such as `gitlab`. */
  readonly catalogueId: string;
  /** Null: the environment the app has open. */
  readonly environmentId: string | null;
}

/**
 * Reads `<scheme>://settings/connectors/<service>`, with `?environment=<id>`
 * where the link is about one. Anybody can send the app a link, so it only ever
 * opens a page: nothing changes without a press there. The sender adds
 * `press=<random>` anew at each press, which tells a new press from a link the
 * OS announces again. It is no part of what the link says.
 */
export function parseConnectorLink(
  url: string,
  scheme: string | null,
): ConnectorLink | null {
  const prefix = `${scheme}://settings/connectors/`;
  if (scheme === null || !url.startsWith(prefix)) return null;
  const [catalogueId, query] = url.slice(prefix.length).split("?", 2);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(catalogueId)) return null;
  // Webhook has an address of its own, `parseWebhookConnectorLink`.
  if (catalogueId === "webhook") return null;
  const environmentId = new URLSearchParams(query ?? "").get("environment");
  if (environmentId !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(environmentId))
    return null;
  return { catalogueId, environmentId };
}
