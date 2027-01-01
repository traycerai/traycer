import { useEffect } from "react";
import { isReopenableHostStreamClose } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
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
    const connection = acquireHostConnection(hostId);
    type Attempt = { stream: AgentActivityStreamClient | null };
    let current: Attempt | null = null;
    const openStream = () => {
      let open = false;
      let turns: readonly string[] = [];
      // An incompatible host can replay a close during construction.
      const attempt: Attempt = { stream: null };
      current = attempt;
      attempt.stream = new AgentActivityStreamClient({
        wsStreamClient: client,
        plane: "local-only",
        callbacks: {
          onConnectionStatus(status, reason, _retryCause, continuity) {
            if (current !== attempt) return;
            // A continued subscription sends no snapshot. Keep its turns
            // private while held, and forget them on a fresh subscription.
            if (continuity === null) turns = [];
            open = status === "open";
            record(hostId, open ? turns : []);
            if (status === "closed") {
              current = null;
              attempt.stream?.close();
              lane.scheduleAfterClose(reason);
            }
          },
          onState(servedBy, byEpic) {
            if (current !== attempt) return;
            if (servedBy === "local") lane.resetBackoff();
            turns =
              servedBy === "local" && Object.hasOwn(byEpic, taskId)
                ? byEpic[taskId].turn
                : [];
            if (open) record(hostId, turns);
          },
        },
      });
    };
    const lane = connection.reconnect.openReopenLane(
      openStream,
      isReopenableHostStreamClose,
    );
    openStream();
    return () => {
      lane.dispose();
      const attempt = current;
      current = null;
      attempt?.stream?.close();
      connection.release();
      record(hostId, []);
    };
  }, [client, taskId, hostId, record]);
  return null;
}
