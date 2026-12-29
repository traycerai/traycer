import type { BotTriggerServiceAdvertisement } from "@/hooks/bot-triggers/bot-trigger-model";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

/**
 * The service with its account's name. Only GitHub's triggers come with one;
 * for the others it is the name the Connectors list shows for the install,
 * and null while that list is unread, or names none.
 */
export function useNamedService(
  hostId: string,
  service: BotTriggerServiceAdvertisement,
): BotTriggerServiceAdvertisement {
  const unnamed = service.accountName === null && service.installKey !== null;
  const client = useHostClientForHostId(hostId);
  const placement = useHostOwnEnvironment(client, hostId, unnamed);
  const { data } = useConnectorServices(placement.environmentId);
  if (!unnamed) return service;
  const install = data?.connectors
    .flatMap(({ events }) => events?.installs ?? [])
    .find(({ id }) => id === service.installKey);
  return { ...service, accountName: install?.vendorAccountLabel ?? null };
}
