import { useState } from "react";
import { peopleToAsk } from "@traycer/protocol/environment/connector-list";
import {
  useConnectorUsageQuery,
  type ConnectorUsageRead,
} from "@/hooks/bot-connectors/use-connector-usage-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentMembers } from "@/hooks/environment/use-environment-members-query";

interface Connected {
  readonly environmentId: string;
  readonly installKey: string;
}

/** Undefined while it isn't read. */
function readConnectedBy(
  usage: ConnectorUsageRead,
  connected: Connected | null,
): string | null | undefined {
  if (connected === null || usage === undefined || usage === "loading")
    return undefined;
  const { installKey } = connected;
  return (
    usage.installs.find((row) => row.installKey === installKey)?.connectedBy ??
    null
  );
}

/**
 * Who connected the service. `namesReader` says whether a reader who did it
 * reads their own name. Null while it isn't known, and for somebody who has
 * left or has no name.
 */
export function useConnectedBy(
  connected: Connected | null,
  namesReader: boolean,
): string | null {
  const environmentId = connected?.environmentId ?? null;
  const usage = useConnectorUsageQuery(environmentId, false, "others");
  const viewerId = useCloudChatViewerId();
  const read = readConnectedBy(usage ?? undefined, connected);
  // A name that is read again stays where it is meanwhile.
  const [known, setKnown] = useState<string | null>(null);
  if (read !== undefined && read !== known) setKnown(read);
  const connectedBy =
    connected === null || (known === viewerId && !namesReader) ? null : known;
  const nameOf = useEnvironmentMembers(environmentId, connectedBy !== null);
  const name =
    connectedBy === null ? null : (nameOf(connectedBy)?.displayName ?? null);
  return name === null ? null : peopleToAsk([name]);
}
