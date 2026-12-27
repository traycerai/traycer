import { useEffect, useState, type ReactNode } from "react";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useConnectorUsageQuery } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useEnvironmentMembers } from "@/hooks/environment/use-environment-members-query";
import { displayPersonName } from "@/lib/identity/person-name";
import { ConnectorLine, ConnectorRowPanel } from "./connector-list-row";

export interface ConnectedInstall {
  readonly environmentId: string;
  readonly provider: string;
  readonly installKey: string;
  readonly ownershipGeneration?: string;
}

/** Only a newly connected row that was waiting here can name a teammate. */
export function RecentConnection(props: {
  readonly waitingIn: string | null;
  readonly install: ConnectedInstall | null;
}): ReactNode {
  const { waitingIn, install } = props;
  const [pending, setPending] = useState(waitingIn);
  const [recent, setRecent] = useState<ConnectedInstall | null>(null);
  if (pending !== waitingIn) {
    setPending(waitingIn);
    setRecent(pending === install?.environmentId ? install : null);
  }
  useEffect(() => {
    if (recent === null) return;
    const timer = window.setTimeout(() => setRecent(null), 60_000);
    return () => window.clearTimeout(timer);
  }, [recent]);
  if (
    recent === null ||
    install === null ||
    recent.environmentId !== install.environmentId ||
    recent.installKey !== install.installKey ||
    recent.ownershipGeneration !== install.ownershipGeneration
  )
    return null;
  return <ConnectedBy install={install} />;
}

/** A fresh usage read is needed when the service list arrived before its bots. */
function ConnectedBy({
  install,
}: {
  readonly install: ConnectedInstall;
}): ReactNode {
  const { environmentId, provider, installKey, ownershipGeneration } = install;
  const { userId } = useBotConnectorViewer();
  const usage = useConnectorUsageQuery(environmentId, false);
  const actor =
    usage === "loading" || usage?.environmentId !== environmentId
      ? null
      : (usage.installs.find(
          (row) =>
            row.provider === provider &&
            row.installKey === installKey &&
            row.ownershipGeneration === ownershipGeneration,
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
