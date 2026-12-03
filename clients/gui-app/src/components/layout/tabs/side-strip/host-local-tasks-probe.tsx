import { useEffect, type ReactNode } from "react";
import { useCachedHostTaskReads } from "@/hooks/epic/use-cached-host-task-reads";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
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
 * How many mounted probes read each host (two task lists can be mounted): a
 * host's entries go when its last probe does.
 */
const probesByHost = new Map<string, number>();

/**
 * One host's reads: through that host's own client, with the same cloud
 * admission and dispatch-time verdict as every other read of these contexts.
 * It reports the word the host last gave this account on each task among
 * every answer the query cache holds, the mounted read's included, so the
 * answer received last wins whichever batch is mounted now, and while the
 * host is away the cache still answers. Its host's entries go with the
 * host's last probe.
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
  const report = useHostLocalTasksStore((state) => state.report);
  const forgetHost = useHostLocalTasksStore((state) => state.forgetHost);
  useEffect(() => {
    if (userId !== null) report(userId, hostId, cached, taskIds);
  }, [cached, hostId, report, taskIds, userId]);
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
