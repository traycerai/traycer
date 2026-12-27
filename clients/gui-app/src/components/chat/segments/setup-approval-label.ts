import { setUpIsPerAccount } from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorCatalogueName,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";

/** The standing set_up permission covers one bot and service, and sometimes one account. */
export function setupApprovalLabel(catalogueId: string): string {
  if (catalogueId === "webhook")
    return "Allow this bot to set up future webhooks";
  if (catalogueId === "discord")
    return "Allow this bot to set up Discord alerts and join servers";
  const service = connectorCatalogueName(catalogueId) ?? catalogueId;
  const provider = connectorCatalogueProvider(catalogueId);
  return provider !== null && setUpIsPerAccount(provider)
    ? `Allow this bot to set up future alerts for this ${service} account`
    : `Allow this bot to set up future ${service} alerts`;
}
