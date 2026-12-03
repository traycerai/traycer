import { useEffect, useMemo, type ReactNode } from "react";
import { useCachedHostTaskReads } from "@/hooks/epic/use-cached-host-task-reads";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  hostTaskReadOf,
  type HostTaskRead,
  type HostTaskReads,
} from "@/lib/epics/host-task-reads";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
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
 * One host's reads: through that host's own client, with the same cloud
 * admission and dispatch-time verdict as every other read of these contexts.
 * What it reports is the newest word the host gave this account on each of
 * its tasks among every answer the query cache holds, the mounted read's
 * included, so a batch that answered later wins whichever batch is mounted
 * now, and while the host is away the cache still answers.
 */
function HostLocalTasksProbe(props: {
  readonly hostId: string;
  readonly taskIds: ReadonlyArray<string>;
  readonly userId: string | null;
}): ReactNode {
  const { hostId, taskIds, userId } = props;
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const client = useHostClientForHostId(hostId);
  useEpicGetTaskContextsForClient(client, taskIds, userId, {
    enabled: cloudAuthorized,
  });
  const cached = useCachedHostTaskReads(hostId, userId);
  const reads = useMemo<HostTaskReads>(() => {
    const picked: Record<string, HostTaskRead> = {};
    for (const taskId of taskIds) {
      const read = hostTaskReadOf(cached, taskId);
      if (read !== undefined) picked[taskId] = read;
    }
    return picked;
  }, [cached, taskIds]);
  const report = useHostLocalTasksStore((state) => state.report);
  useEffect(() => {
    if (userId !== null) report(userId, hostId, reads);
  }, [hostId, reads, report, userId]);
  return null;
}
