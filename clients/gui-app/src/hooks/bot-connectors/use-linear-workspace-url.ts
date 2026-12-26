import { linearWorkspaceUrl } from "@traycer/protocol/environment/linear-standing";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

const LINEAR_URL = "https://linear.app";

/**
 * The Linear workspace of a bot's own computer. Linear's own address while the
 * workspace's isn't known: it opens the workspace the person used last.
 */
export function useLinearWorkspaceUrl(hostId: string): string {
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(client, hostId, true);
  const services = useConnectorServices(environmentId);
  if (!services.isViewAllowed()) return LINEAR_URL;
  const linear = services.data?.connectors.find(
    (service) => service.catalogueId === "linear",
  );
  return linearWorkspaceUrl(linear) ?? LINEAR_URL;
}
