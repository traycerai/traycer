import { useEffect, useMemo, type ReactNode } from "react";
import { useHostTaskListRead } from "@/hooks/epic/use-host-task-list-read";
import { hostTaskReadsOf } from "@/lib/epics/host-task-reads";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";

/**
 * Reads each open task on the host that serves its tab, and nowhere else: one
 * probe per host, keyed by host so each keeps its own hook calls. Each
 * reports what its host said, row and home, to {@link useHostLocalTasksStore}
 * under the account it asked for. Renders nothing.
 */
export function HostLocalTasksProbes(props: {
  /** The open tasks to read, by the host serving each. */
  readonly taskIdsByHost: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly userId: string | null;
}): ReactNode {
  return [...props.taskIdsByHost].map(([hostId, taskIds]) => (
    <HostLocalTasksProbe
      key={hostId}
      hostId={hostId}
      taskIds={taskIds}
      userId={props.userId}
    />
  ));
}

/**
 * How many mounted probes read each host (two task lists can be mounted): a
 * host's answer goes when its last probe does.
 */
const probesByHost = new Map<string, number>();

/**
 * One host's read (`useHostTaskListRead`): its latest answer about the open
 * tasks it serves, reported whole, and nothing read anywhere else.
 */
function HostLocalTasksProbe(props: {
  readonly hostId: string;
  readonly taskIds: ReadonlyArray<string>;
  readonly userId: string | null;
}): ReactNode {
  const { hostId, taskIds, userId } = props;
  const answer = useHostTaskListRead(hostId, taskIds, userId);
  const reads = useMemo(() => hostTaskReadsOf(answer), [answer]);
  const report = useHostLocalTasksStore((state) => state.report);
  const forgetHost = useHostLocalTasksStore((state) => state.forgetHost);
  useEffect(() => {
    if (userId !== null) report(userId, hostId, reads);
  }, [hostId, reads, report, userId]);
  useEffect(() => {
    probesByHost.set(hostId, (probesByHost.get(hostId) ?? 0) + 1);
    return () => {
      const left = (probesByHost.get(hostId) ?? 1) - 1;
      if (left > 0) {
        probesByHost.set(hostId, left);
        return;
      }
      probesByHost.delete(hostId);
      if (userId !== null) forgetHost(userId, hostId);
    };
  }, [forgetHost, hostId, userId]);
  return null;
}
