import type { QueryClient } from "@tanstack/react-query";
import {
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { readCachedLocatedAgentLabel } from "@/hooks/agent/use-agent-reference-query";
import { hostQueryEntryKey } from "@/hooks/host/use-host-query";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  findCachedTaskContext,
  findCachedTaskIdsByPrefix,
  readEpicTitlesFromCloudTaskCaches,
  type CloudEpicTasksCacheScope,
} from "@/lib/cloud-epic-tasks-query/cache";
import { liveEpicTitleFromHandle } from "@/lib/epic-selectors";
import type { HostRpcRegistry } from "@/lib/host";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { TASK_REFERENCE_LOOKUP_TAG } from "@/lib/query-keys/host-query-keys";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  taskLossFor,
  useTaskLossRegister,
  type TaskLossEntry,
} from "@/stores/epics/task-loss-register-store";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";

/** A complete id: the only form a task or an agent is ever looked up by. */
const COMPLETE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TaskReferenceTokenKind =
  | "code-complete"
  | "code-prefix"
  | "prose-complete"
  | "prose-prefix";

/**
 * Classifies an id-shaped token for task vs located-agent resolution: a code
 * span is never a task chip, and only a complete id is ever looked up.
 */
export function classifyTaskReferenceToken(
  referenceId: string,
  display: "text" | "code",
): TaskReferenceTokenKind {
  const complete = COMPLETE_ID.test(referenceId);
  if (display === "code") {
    return complete ? "code-complete" : "code-prefix";
  }
  return complete ? "prose-complete" : "prose-prefix";
}

/**
 * What the window knows of the id as a task's: a task with its title (`null`
 * for one with none), an answer that it names no task the person can open,
 * or nothing settled yet (no answer, a failed read, an older host).
 */
export type TaskReference =
  | { readonly kind: "task"; readonly title: string | null }
  | { readonly kind: "not-a-task" }
  | { readonly kind: "unsettled" };

type TaskVerdict =
  | { readonly kind: "found"; readonly title: string | null }
  | { readonly kind: "gone" }
  | { readonly kind: "denied" };

/**
 * The one task the window holds whose id `prefix` begins: a mounted task, a
 * row of the cached task lists, or a task a cached title lookup found. `null`
 * when it begins none of them, or more than one.
 */
export function findHeldTaskIdForPrefix(
  queryClient: QueryClient,
  userId: string | null,
  prefix: string,
): string | null {
  const normalizedPrefix = prefix.toLowerCase();
  const matches = new Set(
    userId === null
      ? []
      : findCachedTaskIdsByPrefix(queryClient, userId, prefix),
  );
  for (const handle of getOpenEpicRegistry().liveHandles()) {
    if (handle.epicId.toLowerCase().startsWith(normalizedPrefix)) {
      matches.add(handle.epicId);
    }
  }
  return matches.size === 1 ? (matches.values().next().value ?? null) : null;
}

export function taskReferenceLookupCacheIdentity(
  userId: string | null,
): ReadonlyArray<unknown> | undefined {
  return userId === null ? undefined : [userId, TASK_REFERENCE_LOOKUP_TAG];
}

export function isSettledTaskLoss(loss: TaskLossEntry | null): boolean {
  return loss !== null && loss.loss !== "recheck";
}

export function pickWindowTaskTitle(
  liveTitle: string | null,
  listTitle: string | null,
  lookupTitle: string | null,
): string | null {
  return nonEmptyTitle(liveTitle) ?? listTitle ?? lookupTitle;
}

export function resolveTaskReference(input: {
  readonly settledLoss: boolean;
  readonly liveTitle: string | null;
  readonly windowTitle: string | null;
  readonly ownLookupAnswer: TaskContextResult | undefined;
}): TaskReference {
  if (input.settledLoss) return { kind: "not-a-task" };
  const verdict = verdictOf(input.ownLookupAnswer);
  if (verdict === null) {
    return input.windowTitle === null
      ? { kind: "unsettled" }
      : { kind: "task", title: input.windowTitle };
  }
  if (verdict.kind !== "found") return { kind: "not-a-task" };
  return {
    kind: "task",
    title: nonEmptyTitle(input.liveTitle) ?? verdict.title,
  };
}

/**
 * What one answer settles about the task: found, gone, or out of the person's
 * reach. `null` for an answer that settles nothing (no answer yet, a failed
 * read, an older host), which is read again.
 */
export function verdictOf(
  answer: TaskContextResult | undefined,
): TaskVerdict | null {
  if (answer === undefined) return null;
  if (isFoundTaskContext(answer)) {
    const light = answer.task.epic?.light;
    return {
      kind: "found",
      title:
        light === null || light === undefined
          ? null
          : nonEmptyTitle(light.title),
    };
  }
  if (answer.status === "confirmed-absent") return { kind: "gone" };
  return answer.reason === "denied" ||
    answer.reason === "not-found-or-not-permitted"
    ? { kind: "denied" }
    : null;
}

export function cachedLookupTitle(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  taskId: string,
): string | null {
  const light = findCachedTaskContext(queryClient, scope, taskId)?.task.epic
    ?.light;
  return light === null || light === undefined
    ? null
    : nonEmptyTitle(light.title);
}

function nonEmptyTitle(title: string | null): string | null {
  const trimmed = title?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function readCachedTaskReference(
  queryClient: QueryClient,
  hostClient: HostClient<HostRpcRegistry>,
  taskId: string,
): TaskReference {
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  const hostId = hostClient.getActiveHostId();
  const settledLoss = isSettledTaskLoss(
    taskLossFor(useTaskLossRegister.getState(), userId, hostId, taskId),
  );
  if (settledLoss) return { kind: "not-a-task" };
  const liveTitle = liveEpicTitleFromHandle(getOpenEpicRegistry().peek(taskId));
  const ownLookupKey = hostQueryEntryKey<
    HostRpcRegistry,
    "epic.getTaskContexts"
  >({
    hostId: readHostReadiness(hostClient).hostId,
    effectiveHostId: readEffectiveHostIdSnapshot(),
    method: "epic.getTaskContexts",
    params: { taskIds: [taskId] },
    cacheKeyIdentity: taskReferenceLookupCacheIdentity(userId),
    serving: readAppServingDecision(),
  });
  const ownLookupAnswer =
    queryClient.getQueryData<GetTaskContextsResponse>(ownLookupKey)?.tasks[
      taskId
    ];
  if (verdictOf(ownLookupAnswer) !== null) {
    return resolveTaskReference({
      settledLoss,
      liveTitle,
      windowTitle: null,
      ownLookupAnswer,
    });
  }
  const nonEmptyLiveTitle = nonEmptyTitle(liveTitle);
  const scope: CloudEpicTasksCacheScope | null =
    userId === null ? null : { hostId: null, userId };
  let windowTitle = nonEmptyLiveTitle;
  if (windowTitle === null && scope !== null) {
    const listTitles = readEpicTitlesFromCloudTaskCaches(queryClient, scope, [
      taskId,
    ]);
    const listTitle = Object.hasOwn(listTitles, taskId)
      ? listTitles[taskId]
      : null;
    const lookupTitle =
      listTitle === null ? cachedLookupTitle(queryClient, scope, taskId) : null;
    windowTitle = pickWindowTaskTitle(liveTitle, listTitle, lookupTitle);
  }
  return resolveTaskReference({
    settledLoss,
    liveTitle,
    windowTitle,
    ownLookupAnswer,
  });
}

/**
 * The label `TaskReferenceChip` (or its `LocatedAgentReferenceChip` fallback)
 * would draw for `referenceId` from what the window already holds, or `null`
 * when it would draw the token as written. Sends no host request.
 */
export function readCachedTaskOrLocatedAgentLabel(args: {
  readonly queryClient: QueryClient;
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly openTaskId: string | null;
  readonly referenceId: string;
  readonly display: "text" | "code";
}): string | null {
  const { queryClient, hostClient, openTaskId, referenceId, display } = args;
  switch (classifyTaskReferenceToken(referenceId, display)) {
    case "code-prefix":
      return null;
    case "code-complete":
      return readCachedLocatedAgentLabel({
        queryClient,
        client: hostClient,
        taskId: openTaskId,
        text: referenceId,
      });
    case "prose-complete": {
      const taskReference = readCachedTaskReference(
        queryClient,
        hostClient,
        referenceId,
      );
      if (taskReference.kind === "not-a-task") {
        return readCachedLocatedAgentLabel({
          queryClient,
          client: hostClient,
          taskId: openTaskId,
          text: referenceId,
        });
      }
      return taskReference.kind === "task" ? taskReference.title : null;
    }
    case "prose-prefix": {
      const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
      const taskId = findHeldTaskIdForPrefix(queryClient, userId, referenceId);
      if (taskId === null) return null;
      const taskReference = readCachedTaskReference(
        queryClient,
        hostClient,
        taskId,
      );
      return taskReference.kind === "task" ? taskReference.title : null;
    }
  }
}
