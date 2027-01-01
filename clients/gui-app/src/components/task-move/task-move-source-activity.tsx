import { useEffect } from "react";
import { AgentActivityStreamClient } from "@traycer-clients/shared/host-transport/agent-activity-stream-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHostStreamClientFor } from "@/hooks/host/use-host-stream-client-for";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";

// The normal signed-in stream may merge several computers. Only the
// source's own tracker can say which computer would receive Stop.
export function TaskMoveSourceActivity({
  source,
  taskId,
  record,
}: {
  readonly source: HostDirectoryEntry;
  readonly taskId: string;
  readonly record: (hostId: string, turns: readonly string[]) => void;
}): null {
  const auth = useStreamAuthRevalidator();
  const client = useHostStreamClientFor(source, auth);
  const { hostId } = source;
  useEffect(() => {
    if (!client?.subscribeAtVersion) return;
    let open = false;
    let disposed = false;
    const stream = new AgentActivityStreamClient({
      wsStreamClient: client,
      plane: "local-only",
      callbacks: {
        onConnectionStatus(status) {
          if (disposed) return;
          open = status === "open";
          if (!open) record(hostId, []);
        },
        onState(servedBy, byEpic) {
          if (disposed) return;
          record(
            hostId,
            open && servedBy === "local" && Object.hasOwn(byEpic, taskId)
              ? byEpic[taskId].turn
              : [],
          );
        },
      },
    });
    return () => {
      disposed = true;
      stream.close();
      record(hostId, []);
    };
  }, [client, taskId, hostId, record]);
  return null;
}
