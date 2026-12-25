import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import {
  CONNECTOR_LIST_COPY,
  connectorShortName,
} from "@traycer/protocol/environment/connector-list";
import type { ComputerClient } from "../../../../client";
import type { Navigator } from "../../../shell/navigator";
import { ConnectSheet } from "./ConnectSheet";
import { ConnectorVisit, type ConnectedConnector } from "./visit";

/**
 * Opens a service's sign-in page over a sheet that says how the connection
 * stands. Answers `null` when nothing was connected; the sheet has said why.
 * `reconnect` opens the page even where the service is connected already.
 */
export function connectConnector({
  computer,
  navigator,
  environmentId,
  catalogueId,
  reconnect,
}: {
  readonly computer: ComputerClient;
  readonly navigator: Navigator;
  readonly environmentId: string;
  readonly catalogueId: string;
  readonly reconnect: boolean;
}): Promise<ConnectedConnector | null> {
  const name = connectorCatalogueName(catalogueId);
  if (name === null) return Promise.resolve(null);
  return new Promise((resolve) => {
    const visit = new ConnectorVisit(
      {
        environmentId,
        catalogueId,
        name,
        remote: computer.remote,
        reconnect,
      },
      resolve,
    );
    navigator.present({
      title: `${CONNECTOR_LIST_COPY.connect} ${connectorShortName(catalogueId, name)}`,
      detents: "fit",
      offline: true,
      render: () => (
        <ConnectSheet
          visit={visit}
          name={connectorShortName(catalogueId, name)}
        />
      ),
      onClose: () => visit.close(),
    });
    void visit.start();
  });
}
