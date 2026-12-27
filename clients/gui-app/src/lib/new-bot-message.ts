import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";

/** The editable first message, using only the place named by the service. */
export function newBotMessage(
  catalogueId: string | null,
  account: string | null,
): string {
  if (catalogueId === null) return "";
  const service =
    catalogueId === "teams"
      ? "Microsoft Teams"
      : connectorProviderLabel(catalogueId);
  const place = connectorHeaderLabel(account ?? "");
  return place.length === 0
    ? `Add yourself to ${service}.`
    : `Add yourself to ${service}, in ${place}.`;
}
