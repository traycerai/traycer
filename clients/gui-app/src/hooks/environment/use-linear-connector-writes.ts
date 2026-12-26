import {
  createLinearAdminLink,
  endLinearAdminWait,
} from "@traycer-clients/shared/environment/configuration-connectors";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import {
  useConnectorServiceWrite,
  type ConnectorServiceWrite,
} from "@/hooks/environment/use-direct-connector-action";

export const LINK_COPY_FAILED = "Couldn't copy the link. Try again.";

interface LinearAdminLinkWrite extends ConnectorServiceWrite {
  /** Takes the link, which opens an approval and so never enters Query state. */
  readonly deliver: (url: string) => void;
}

/** Makes a link for an admin of the Linear workspace. */
export function useLinearAdminLinkCreate() {
  return useConnectorServiceWrite<LinearAdminLinkWrite, void>({
    failedLine: LINK_COPY_FAILED,
    moves: null,
    send: async (cloud, { environmentId, actionSnapshot, deliver }) =>
      deliver(
        await createLinearAdminLink(cloud, environmentId, actionSnapshot),
      ),
  });
}

/** Stops waiting for a Linear admin. */
export function useLinearAdminWaitEnd() {
  return useConnectorServiceWrite<ConnectorServiceWrite, void>({
    failedLine: CONNECTOR_LIST_COPY.cancelFailed,
    moves: null,
    send: (cloud, { environmentId, actionSnapshot }) =>
      endLinearAdminWait(cloud, environmentId, actionSnapshot),
  });
}
