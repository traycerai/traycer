import { setUpIsPerAccount } from "@traycer/protocol/environment/connector-bot-settings";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";

/** The scope of the standing set_up permission for this bot. */
export function setupApprovalLabel(catalogueId: string): string {
  const provider = connectorCatalogueProvider(catalogueId);
  switch (provider) {
    case "webhook":
      return "Allow this bot to set up future webhooks with a key";
    case "discord":
      return "Allow this bot to join other Discord servers without asking";
    case "sentry":
      return "Allow this bot to set up alerts for this Sentry organization";
    case "traycer":
      return "Allow Tracy to add and change these triggers without asking";
    default: {
      const service = connectorProviderLabel(provider ?? catalogueId);
      return provider && setUpIsPerAccount(provider)
        ? `Allow this bot to add and change alerts for this ${service} account`
        : `Allow this bot to set up future ${service} alerts`;
    }
  }
}

export function setupApprovalFailure(catalogueId: string): string {
  return `Couldn’t save “${setupApprovalLabel(catalogueId)}”`;
}
