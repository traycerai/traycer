import { CONNECTOR_ACCESS_ENDED } from "@traycer/protocol/environment/connector-installs";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

/** A missing or failed read gives no evidence that the service ended access. */
export function useDisconnectedServices(hostId: string, enabled: boolean) {
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(client, hostId, enabled);
  const { data, isSuccess, isFetching } = useConnectorServices(
    enabled ? environmentId : null,
  );
  const connectors = data?.connectors ?? [];
  const byPerson = new Set(
    connectors
      .filter(({ tools }) => tools?.status !== "connected")
      .flatMap(({ events }) => events?.installs ?? [])
      .filter(
        ({ status, statusReason }) =>
          status === "disconnected" && statusReason === null,
      )
      .map(({ provider }) => provider),
  );
  const lost = new Set(
    (isSuccess && !isFetching ? connectors : [])
      .flatMap(({ events }) => events?.installs ?? [])
      .filter(
        ({ status, statusReason }) =>
          status === "disconnected" &&
          (statusReason === CONNECTOR_ACCESS_ENDED ||
            statusReason === "credential_revoked"),
      )
      .map(({ provider }) => provider),
  );
  return { byPerson, lost };
}
