import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useServedByCloud } from "@/lib/host/serving-decision";

/**
 * The requester a task record (a task's title and context) is asked through:
 * Traycer cloud when `client` names no host while the cloud serves, `client`
 * otherwise. Task records are `addressed-peer`, so a requester naming no host
 * would be refused, while the cloud holds the record itself. A requester that
 * names a computer keeps asking it, which keeps that computer's local-homed
 * tasks titled.
 */
export function useTaskRecordRequester<
  Client extends HostClient<HostRpcRegistry> | null,
>(client: Client): Client | HostClient<HostRpcRegistry> {
  const servedByCloud = useServedByCloud();
  const namedHostId = useRequesterHostId(client);
  return useMemo(
    () =>
      client !== null && namedHostId === null && servedByCloud
        ? client.createRequesterForHostId(POOL_HOST_ID)
        : client,
    [client, namedHostId, servedByCloud],
  );
}
