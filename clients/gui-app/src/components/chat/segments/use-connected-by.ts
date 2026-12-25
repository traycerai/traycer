import { useState } from "react";
import { peopleToAsk } from "@traycer/protocol/environment/connector-list";
import { useConnectorUsageQuery } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentMembers } from "@/hooks/environment/use-environment-members-query";

interface Connected {
  readonly environmentId: string;
  readonly installKey: string;
}

/**
 * Who connected the service, for everyone but that person. Null while it isn't
 * known, and for somebody who has left or has no name.
 */
export function useConnectedBy(connected: Connected | null): string | null {
  const environmentId = connected?.environmentId ?? null;
  const usage = useConnectorUsageQuery(environmentId, false);
  const viewerId = useCloudChatViewerId();
  const read =
    connected === null || usage === undefined || usage === "loading"
      ? undefined
      : (usage.installs.find((row) => row.installKey === connected.installKey)
          ?.connectedBy ?? null);
  // A name that is read again stays where it is meanwhile.
  const [known, setKnown] = useState<string | null>(null);
  if (read !== undefined && read !== known) setKnown(read);
  const connectedBy = connected === null || known === viewerId ? null : known;
  const nameOf = useEnvironmentMembers(environmentId, connectedBy !== null);
  const name =
    connectedBy === null ? null : (nameOf(connectedBy)?.displayName ?? null);
  return name === null ? null : peopleToAsk([name]);
}
