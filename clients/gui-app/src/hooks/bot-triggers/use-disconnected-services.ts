import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

/**
 * The services whose connection a person ended, by the Connectors list of the
 * environment a computer is in. That list gives a reason for a connection the
 * service ended, and none for a person's Disconnect. A service the list doesn't
 * name, or whose tools still work, isn't one of them. Empty while that isn't
 * known.
 */
export function useDisconnectedServices(
  hostId: string,
  enabled: boolean,
): ReadonlySet<string> {
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(client, hostId, enabled);
  const { data } = useConnectorServices(enabled ? environmentId : null);
  return new Set(
    (data?.connectors ?? [])
      .filter(({ tools }) => tools?.status !== "connected")
      .flatMap(({ events }) => events?.installs ?? [])
      .filter(
        ({ status, statusReason }) =>
          status === "disconnected" && statusReason === null,
      )
      .map(({ provider }) => provider),
  );
}
