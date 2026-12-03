import {
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient, type QueryCache } from "@tanstack/react-query";
import {
  taskContextHomeAnswers,
  useEpicGetTaskContextsForClient,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  useHostLocalTasksStore,
  type HostHomeAnswers,
} from "@/stores/layout/host-local-tasks-store";

/**
 * Asks each host that serves open tasks whether it keeps them only on its
 * computer: one probe per host, keyed by host so each keeps its own hook
 * calls. Each reports its answers to {@link useHostLocalTasksStore}. Renders
 * nothing.
 */
export function HostLocalTasksProbes(props: {
  /** The open tasks whose list facts name no kind, by the host serving each. */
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
 * One host's answers: through that host's own client, with the same cloud
 * admission and dispatch-time verdict as every other read of these contexts;
 * and while the mounted read has none (the host is offline, or the set of ids
 * just changed), the newest answer the query cache still holds from that host
 * for this account.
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
  const live = useEpicGetTaskContextsForClient(client, taskIds, userId, {
    enabled: cloudAuthorized,
  });
  const cached = useCachedHomeAnswers(hostId, userId);
  const answers = useMemo<HostHomeAnswers>(() => {
    const read: Record<string, boolean> = {};
    for (const taskId of taskIds) {
      if (live.homeAnsweredTaskIds.has(taskId)) {
        read[taskId] = live.localHomedTaskIds.has(taskId);
        continue;
      }
      const held = cached.get(taskId);
      if (held !== undefined) read[taskId] = held;
    }
    return read;
  }, [cached, live.homeAnsweredTaskIds, live.localHomedTaskIds, taskIds]);
  const report = useHostLocalTasksStore((state) => state.report);
  const forget = useHostLocalTasksStore((state) => state.forget);
  useEffect(() => {
    report(hostId, answers);
  }, [answers, hostId, report]);
  useEffect(
    () => () => {
      forget(hostId);
    },
    [forget, hostId],
  );
  return null;
}

/**
 * Per task id, the newest answer about its home that the query cache holds
 * from `hostId` for `userId`: entries under the host's own scope (never the
 * client's, which a host with no client does not have), keyed last by the
 * account, with data. Gone with the cache's own retention.
 */
function useCachedHomeAnswers(
  hostId: string,
  userId: string | null,
): ReadonlyMap<string, boolean> {
  const cache = useQueryClient().getQueryCache();
  const subscribe = useCallback(
    (onChange: () => void) => cache.subscribe(onChange),
    [cache],
  );
  // A string, so an unchanged answer reads as the same snapshot.
  const encoded = useSyncExternalStore(subscribe, () =>
    encodeAnswers(cachedHomeAnswers(cache, hostId, userId)),
  );
  return useMemo(() => decodeAnswers(encoded), [encoded]);
}

function cachedHomeAnswers(
  cache: QueryCache,
  hostId: string,
  userId: string | null,
): ReadonlyMap<string, boolean> {
  const newest = new Map<string, { at: number; local: boolean }>();
  if (userId === null) return new Map();
  const queries = cache.findAll({
    queryKey: hostQueryKeys.methodScope(hostId, "epic.getTaskContexts"),
  });
  for (const query of queries) {
    if (query.queryKey.at(-1) !== userId) continue;
    const answers = homeAnswersOf(query.state.data);
    if (answers === null) continue;
    const at = query.state.dataUpdatedAt;
    for (const [taskId, local] of answers) {
      const held = newest.get(taskId);
      if (held === undefined || at > held.at) newest.set(taskId, { at, local });
    }
  }
  return new Map([...newest].map(([taskId, { local }]) => [taskId, local]));
}

/** What a cached answer says about home, read as `taskContextHomeAnswers` reads a live one. */
function homeAnswersOf(data: unknown): ReadonlyMap<string, boolean> | null {
  if (typeof data !== "object" || data === null) return null;
  const tasks: unknown = Reflect.get(data, "tasks");
  const localHomed: unknown = Reflect.get(data, "localHomedTaskIds");
  if (typeof tasks !== "object" || tasks === null) return null;
  return taskContextHomeAnswers(
    Object.fromEntries(Object.keys(tasks).map((id) => [id, true])),
    Array.isArray(localHomed)
      ? localHomed.filter((id): id is string => typeof id === "string")
      : undefined,
  );
}

function encodeAnswers(answers: ReadonlyMap<string, boolean>): string {
  return [...answers]
    .map(([taskId, local]) => `${taskId}\t${local ? "1" : "0"}`)
    .sort()
    .join("\n");
}

function decodeAnswers(encoded: string): ReadonlyMap<string, boolean> {
  if (encoded.length === 0) return new Map();
  return new Map(
    encoded.split("\n").map((line) => {
      const fields = line.split("\t");
      return [fields.at(0) ?? "", fields.at(1) === "1"] as const;
    }),
  );
}
