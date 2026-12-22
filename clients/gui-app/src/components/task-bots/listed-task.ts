import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  groupInputFromTask,
  type TaskListBadgeColor,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { isCloudEpicTasksQueryKey } from "@/lib/query-keys";
import { useHostBinding, useOptionalHostClient } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  getEpicSessionHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { nextFactoryBadgeColor } from "./intro-draft-list";

const NO_TASK_IDS: readonly string[] = [];

/**
 * A task as one computer reads it, to change its kind there: the computer
 * that serves its session, else the one this app follows. The kind and edit
 * rights are derived from a targeted context refresh on that same computer,
 * completely independent of `OrganizationProvider`; `BaseTaskService.setTaskKind`
 * enforces final server-side authorization on write.
 */
export interface ListedTask {
  /** The computer's row for the task; `null` until it has answered with one. */
  readonly row: TaskListGroupInput | null;
  /** Its targeted read is on its way, or refreshing cached data on open. */
  readonly reading: boolean;
  /** Its latest targeted read failed. */
  readonly failed: boolean;
  /** Whether the current session holds a verified cloud authorization verdict. */
  readonly cloudAuthorized: boolean;
  /** Whether the refreshed target-host context grants an editable cloud role. */
  readonly canEditKind: boolean;
  /** Whether edit rights could not be verified because the targeted read failed. */
  readonly rightsUnknown: boolean;
  /** The computer the task is read through and a change is written to. */
  readonly hostId: string | null;
}

function subscribeTaskSessions(listener: () => void): () => void {
  return getOpenEpicRegistry().subscribe(listener);
}

/** The host serving `taskId`'s open session; `null` while it names none. */
function useTaskSessionHostId(taskId: string): string | null {
  return useSyncExternalStore(
    subscribeTaskSessions,
    () => getEpicSessionHostId(taskId),
    () => null,
  );
}

type RefreshSettlement =
  | {
      readonly token: number;
      readonly status: "ok";
    }
  | {
      readonly token: number;
      readonly status: "error";
      readonly failedAtSuccessAt: number;
    };

interface RefreshActivation {
  readonly key: string | null;
  readonly token: number;
}

function useTargetedContextRefresh(input: {
  readonly currentTargetKey: string | null;
  readonly refetchSettled: () => Promise<boolean>;
  readonly latestSuccessAt: number;
  readonly readError: Error | null;
}): {
  readonly waitingForRefresh: boolean;
  readonly refreshFailed: boolean;
} {
  const { currentTargetKey, refetchSettled, latestSuccessAt, readError } =
    input;
  // Mint a unique monotonic token for every activation of `currentTargetKey`
  // (including A -> B -> A and auth drop -> restore) during render so first
  // paint is never unlocked by a previous activation's settlement.
  const [activation, setActivation] = useState<RefreshActivation>(() => ({
    key: currentTargetKey,
    token: currentTargetKey === null ? 0 : 1,
  }));
  if (activation.key !== currentTargetKey) {
    setActivation({
      key: currentTargetKey,
      token: activation.token + 1,
    });
  }
  const activeToken = currentTargetKey === null ? 0 : activation.token;

  const [settlement, setSettlement] = useState<RefreshSettlement | null>(null);
  const refetchSettledRef = useRef(refetchSettled);
  const latestSuccessAtRef = useRef(latestSuccessAt);
  useEffect(() => {
    refetchSettledRef.current = refetchSettled;
    latestSuccessAtRef.current = latestSuccessAt;
  });

  useEffect(() => {
    if (currentTargetKey === null || activeToken === 0) return;
    let active = true;
    void refetchSettledRef.current().then(
      (ok) => {
        if (!active) return;
        setSettlement(
          ok
            ? { token: activeToken, status: "ok" }
            : {
                token: activeToken,
                status: "error",
                failedAtSuccessAt: latestSuccessAtRef.current,
              },
        );
      },
      () => {
        if (!active) return;
        setSettlement({
          token: activeToken,
          status: "error",
          failedAtSuccessAt: latestSuccessAtRef.current,
        });
      },
    );
    return () => {
      active = false;
    };
  }, [activeToken, currentTargetKey]);

  const settledForCurrent =
    activeToken !== 0 && settlement?.token === activeToken;
  const recoveredAfterFailure =
    settledForCurrent &&
    settlement.status === "error" &&
    readError === null &&
    latestSuccessAt > settlement.failedAtSuccessAt;
  return {
    waitingForRefresh: activeToken !== 0 && !settledForCurrent,
    refreshFailed:
      settledForCurrent &&
      settlement.status === "error" &&
      !recoveredAfterFailure,
  };
}

function buildListedTaskState(input: {
  readonly taskId: string;
  readonly hostId: string | null;
  readonly cloudAuthorized: boolean;
  readonly reading: boolean;
  readonly failed: boolean;
  readonly read: {
    readonly resolutionsById: ReadonlyMap<string, unknown>;
    readonly tasksById: ReadonlyMap<string, ListTaskLight>;
    readonly homeAnsweredTaskIds: ReadonlySet<string>;
    readonly localHomedTaskIds: ReadonlySet<string>;
  };
}): ListedTask {
  const { taskId, hostId, cloudAuthorized, reading, failed, read } = input;
  const answer = read.resolutionsById.has(taskId)
    ? (read.tasksById.get(taskId) ?? null)
    : null;
  const row = answer === null ? null : groupInputFromTask(answer);
  // A computer that said nothing about home is not taken for keeping it
  // only on itself; it refuses the change of kind if it does.
  const local =
    read.homeAnsweredTaskIds.has(taskId) && read.localHomedTaskIds.has(taskId);
  const permissionRole = grantedRole(answer?.epic?.permission?.role ?? null);
  const canEditKind =
    cloudAuthorized &&
    !local &&
    !reading &&
    !failed &&
    answer !== null &&
    isEditableRole(permissionRole);
  return {
    row: row === null ? null : { ...row, homeLocal: local },
    reading,
    failed,
    cloudAuthorized,
    canEditKind,
    rightsUnknown: failed && !local,
    hostId,
  };
}

/**
 * `taskId` as one computer reads it (`ListedTask`). The task list's rows,
 * which another computer's listing may have supplied, never stand for it:
 * the read, the edit-rights check, the capability check and the write all
 * name the same computer. Starts in a `reading` state on mount until a
 * targeted `refetchSettled` finishes for the current `(hostId, viewerId, taskId)`
 * so a warm 5-minute context cache never flashes stale edit rights on open.
 */
export function useListedTask(taskId: string): ListedTask {
  const sessionHostId = useTaskSessionHostId(taskId);
  const followingClient = useOptionalHostClient();
  const binding = useHostBinding();
  const client = useMemo(
    () =>
      sessionHostId === null
        ? followingClient
        : resolveNamedHostClient(binding, sessionHostId),
    [binding, followingClient, sessionHostId],
  );
  const { hostId, requestContextUserId } = useReactiveHostReadiness(client);
  const authViewerId = useAuthStore((state) => state.profile?.userId ?? null);
  const viewerId = requestContextUserId ?? authViewerId;
  const taskIds = useMemo(
    () => (hostId === null ? NO_TASK_IDS : [taskId]),
    [hostId, taskId],
  );
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const read = useEpicGetTaskContextsForClient(client, taskIds, viewerId, {
    enabled: cloudAuthorized,
  });

  const currentTargetKey =
    cloudAuthorized && hostId !== null && viewerId !== null
      ? JSON.stringify([hostId, viewerId, taskId])
      : null;
  const { waitingForRefresh, refreshFailed } = useTargetedContextRefresh({
    currentTargetKey,
    refetchSettled: read.refetchSettled,
    latestSuccessAt: read.latestSuccessAt,
    readError: read.error,
  });
  const reading =
    read.pendingTaskIds.has(taskId) || read.isFetching || waitingForRefresh;
  const failed = !reading && (refreshFailed || read.error !== null);

  return buildListedTaskState({
    taskId,
    hostId,
    cloudAuthorized,
    reading,
    failed,
    read,
  });
}

/** The colour a task takes when it is made a factory now. */
export function useNextFactoryBadgeColor(): TaskListBadgeColor {
  const queryClient = useQueryClient();
  const colors: Array<TaskListBadgeColor | null> = [];
  const seenIds = new Set<string>();
  for (const [, data] of queryClient.getQueriesData<ListTasksResponse>({
    predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
  })) {
    if (data === undefined) continue;
    for (const task of data.tasks) {
      const row = groupInputFromTask(task);
      if (row === null || row.kind !== "factory" || seenIds.has(row.id)) {
        continue;
      }
      seenIds.add(row.id);
      colors.push(row.badgeColor);
    }
  }
  return nextFactoryBadgeColor(colors);
}
