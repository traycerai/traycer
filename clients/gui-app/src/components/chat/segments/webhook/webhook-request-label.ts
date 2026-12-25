import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";

/**
 * What a folded request says: the webhook's name and the request's title, or
 * the name alone for one without a title. A sender wrote the title, so
 * nothing in it can add a line or turn the text around it.
 */
export function webhookRequestLabel(
  name: string,
  title: string | null,
): string {
  const line = connectorHeaderLabel(title ?? "");
  const webhook = connectorHeaderLabel(name);
  return line === "" ? webhook : `${webhook} · ${line}`;
}
