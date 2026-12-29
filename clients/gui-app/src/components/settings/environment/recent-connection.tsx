import { useSyncExternalStore, type ReactNode } from "react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import {
  justConnected,
  serviceInstall,
  subscribeReturns,
} from "./connector-return-broker";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useConnectorUsageQuery } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useEnvironmentMembers } from "@/hooks/environment/use-environment-members-query";
import { displayPersonName } from "@/lib/identity/person-name";
import { ConnectorLine, ConnectorRowPanel } from "./connector-list-row";

interface Props {
  readonly service: EnvironmentConnectorSummary;
  readonly environmentId: string;
}

export function RecentConnection(props: Props): ReactNode {
  const recent = useSyncExternalStore(subscribeReturns, () =>
    justConnected(props.environmentId, props.service),
  );
  return recent ? <ConnectedBy {...props} /> : null;
}

/** A fresh usage read is needed when the service list arrived before its bots. */
function ConnectedBy({ service, environmentId }: Props): ReactNode {
  const install = serviceInstall(service);
  const provider = connectorCatalogueProvider(service.catalogueId);
  const { userId } = useBotConnectorViewer();
  const usage = useConnectorUsageQuery(
    environmentId,
    false,
    provider === "github" ? "github" : "others",
  );
  const actor =
    usage === "loading" || usage?.environmentId !== environmentId
      ? null
      : (usage.installs.find(
          (row) =>
            row.provider === provider &&
            row.installKey === install?.installKey &&
            row.ownershipGeneration === install.ownershipGeneration,
        )?.connectedBy ?? null);
  const teammate = actor !== null && userId !== null && actor !== userId;
  const nameOf = useEnvironmentMembers(environmentId, teammate);
  if (!teammate) return null;
  const name = displayPersonName(nameOf(actor)?.displayName);
  return (
    <ConnectorRowPanel>
      <span role="status">
        <ConnectorLine tone="plain">
          Connected by {name ?? "a teammate"} just now.
        </ConnectorLine>
      </span>
    </ConnectorRowPanel>
  );
}
