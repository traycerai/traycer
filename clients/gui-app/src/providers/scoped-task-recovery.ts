import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { authorizedHomes } from "@/components/environments/authorized-homes";
import { use, useLayoutEffect } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import {
  isFoundTaskContext,
  type PermissionDto,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { TaskEnvironmentContext } from "@/components/environments/task-environment-context";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { hideDeniedTask } from "@/lib/cloud-epic-tasks-query/cache";
import { pruneRecoveryEpics } from "@/lib/tab-recovery/history";
import { recoverPendingSandboxSendsAfterTaskLoss } from "@/lib/sandboxes/pending-sandbox-send";
import { evictChatTabPersistenceForEpics } from "@/stores/chats/chat-tab-persistence-eviction";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import {
  collectOpenEpicIds,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import {
  clearTaskLoss,
  currentTaskLossSequence,
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  allowTask,
  beginTaskCheck,
  bindTaskHome,
  confirmTaskLoss,
  deferTaskCheck,
  forgetTaskHome,
  knownTaskHome,
  listenForTaskRetry,
  taskCheckCurrent,
  useScopedTaskLoss,
  type TaskCheck,
} from "@/stores/epics/scoped-task-loss";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { refreshPhoneEnvironment } from "@/stores/home/phone-environment-return";
import { unsentTaskText } from "./task-loss-drafts";

export function useOpenTaskHomes() {
  const directory = use(TaskEnvironmentContext);
  useLayoutEffect(() => {
    if (!directory) return;
    const viewer = currentViewerGeneration();
    const bind = () => {
      const userId = useAuthStore.getState().contextMetadata?.userId;
      if (!userId || viewer !== currentViewerGeneration()) return;
      for (const id of collectOpenEpicIds()) {
        const home = directory.byTask.get(id);
        if (home) bindTaskHome(userId, id, home.id);
      }
    };
    bind();
    return useEpicCanvasStore.subscribe((next, prev) => {
      if (next.openTabOrder !== prev.openTabOrder) bind();
    });
  }, [directory]);
}

function clearPreviews(taskId: string) {
  pruneRecoveryEpics([taskId]);
  evictChatTabPersistenceForEpics([taskId]);
  useAppLocalNotificationsStore.getState().noteEpicClosedForLostAccess(taskId);
  useEpicCanvasStore.setState((state) => {
    const tabsById = { ...state.tabsById };
    const canvasByTabId = { ...state.canvasByTabId };
    const closedTilePayloadsByTabId = { ...state.closedTilePayloadsByTabId };
    const artifactTreeByEpicId = { ...state.artifactTreeByEpicId };
    delete artifactTreeByEpicId[taskId];
    for (const tab of Object.values(tabsById)) {
      if (tab?.epicId !== taskId) continue;
      tabsById[tab.tabId] = {
        ...tab,
        name: "You don’t have access to this task.",
      };
      canvasByTabId[tab.tabId] = createEmptyCanvas();
      delete closedTilePayloadsByTabId[tab.tabId];
    }
    return {
      tabsById,
      canvasByTabId,
      closedTilePayloadsByTabId,
      artifactTreeByEpicId,
    };
  });
}

interface Handlers {
  queryClient: QueryClient | undefined;
  moving: (taskId: string) => boolean;
  checking: (taskId: string) => void;
  deleted: (taskId: string) => void;
  denied: (taskId: string) => void;
  admitted: (taskId: string) => void;
}

function joinedHomes() {
  const { contextMetadata, shareableTeams } = useAuthStore.getState();
  if (contextMetadata?.directory?.nextCursor !== null) return [];
  return authorizedHomes(
    contextMetadata.directory,
    shareableTeams,
    contextMetadata.userId,
  );
}

function directShare(permission: PermissionDto | null) {
  const userId = useAuthStore.getState().contextMetadata?.userId;
  return (
    userId &&
    permission?.accessType === "direct" &&
    permission.userId === userId &&
    !permission.organizationId
  );
}

function unstampedGrant(check: TaskCheck, permission: PermissionDto | null) {
  return (
    !check.confirmed &&
    !knownTaskHome(check.taskId, check.userId) &&
    (directShare(permission) ||
      (permission?.accessType === "organization" &&
        !!permission.organizationId))
  );
}

function missingMembership(permission: PermissionDto | null, homeId: string) {
  const directory = useAuthStore.getState().contextMetadata?.directory;
  return (
    permission?.accessType === "organization" &&
    directory &&
    !directory.authorized.some((row) => row.environmentId === homeId)
  );
}

function readable(check: TaskCheck, answer: GetTaskContextsResponse) {
  const { taskId } = check;
  const placement = answer.homeByTaskId?.[taskId];
  const task = answer.tasks[taskId];
  if (
    !isFoundTaskContext(task) ||
    task.task.epic?.light?.id !== taskId ||
    !grantedRole(task.task.epic.permission?.role ?? null)
  )
    return null;
  // Before backfill, the pool can confirm a grant without a placement.
  // Never downgrade a previously scoped task to the legacy redirect path.
  if (!placement) {
    return unstampedGrant(check, task.task.epic.permission)
      ? { id: null, title: task.task.epic.light.title }
      : null;
  }
  if (placement.taskId !== taskId) return null;
  const home = joinedHomes().find(
    (row) => row.id === placement.homeEnvironmentId,
  );
  if (home) return { id: home.id, title: task.task.epic.light.title };
  if (directShare(task.task.epic.permission))
    return { id: null, title: task.task.epic.light.title };
  return missingMembership(
    task.task.epic.permission,
    placement.homeEnvironmentId,
  )
    ? ("missing-membership" as const)
    : null;
}

function selectedTask() {
  const ref = selectHostFocusedRef(useTabsStore.getState());
  return ref?.kind === "epic"
    ? useEpicCanvasStore.getState().tabsById[ref.id]?.epicId
    : null;
}

export function observeTaskLoss(handlers: Handlers) {
  const registry = getOpenEpicRegistry();
  const pending = new Map<string, AbortController>();
  let disposed = false;
  let followUp: {
    taskId: string;
    due: number[];
    timer: number | undefined;
  } | null = null;
  function endFollowUp() {
    if (!followUp) return;
    window.clearTimeout(followUp.timer);
    followUp = null;
  }
  function scheduleRefresh(taskId: string) {
    const series = followUp;
    const held = useScopedTaskLoss.getState().entries.get(taskId);
    if (
      series?.taskId !== taskId ||
      !held?.confirmed ||
      selectedTask() !== taskId
    )
      return;
    const due = series.due.at(0);
    if (due === undefined) return;
    series.timer = window.setTimeout(
      () => {
        series.due.shift();
        if (taskCheckCurrent(held) && !handlers.moving(taskId))
          refreshForOpen(held, false);
      },
      Math.max(0, due - Date.now()),
    );
  }
  function cancel(taskId: string) {
    if (followUp?.taskId === taskId) window.clearTimeout(followUp.timer);
    pending.get(taskId)?.abort();
    pending.delete(taskId);
  }
  function stop(taskId: string) {
    cancel(taskId);
    forgetTaskHome(taskId);
    const held = useScopedTaskLoss.getState().entries.get(taskId);
    if (held) allowTask(held);
  }
  function deny(check: TaskCheck) {
    const { taskId, userId } = check;
    const drafts = unsentTaskText(userId, taskId);
    if (!confirmTaskLoss(check, drafts)) return;
    if (followUp?.taskId === taskId) endFollowUp();
    recoverPendingSandboxSendsAfterTaskLoss([taskId], userId);
    clearPreviews(taskId);
    if (handlers.queryClient)
      hideDeniedTask(handlers.queryClient, userId, taskId);
    handlers.denied(taskId);
  }

  async function verify(check: TaskCheck, controller: AbortController) {
    const { taskId } = check;
    const handle = registry.peek(taskId);
    const generation = registry.getDisposalGeneration();
    const sequence = currentTaskLossSequence();
    const identity = useAuthStore.getState().contextMetadata;
    const cloud = resolveNamedHostClient(
      getHostBindingSnapshot(),
      POOL_HOST_ID,
    );
    if (cloud?.getRequestContextUserId() !== check.userId) {
      pending.delete(taskId);
      deferTaskCheck(check);
      return;
    }
    cloudVerdictPreflight("epic.getTaskContexts")();
    const answer = await cloud
      .requestWithSignal(
        "epic.getTaskContexts",
        { taskIds: [taskId] },
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      )
      .catch(() => null);
    if (disposed || controller.signal.aborted || !taskCheckCurrent(check))
      return;
    pending.delete(taskId);
    if (handlers.moving(taskId)) {
      allowTask(check);
      return;
    }
    if (!collectOpenEpicIds().includes(taskId)) {
      stop(taskId);
      return;
    }
    function sessionMatches() {
      const current = registry.peek(taskId);
      // A History reopen can start the read before the tab attaches its session.
      return (
        current === handle ||
        (check.confirmed && handle === null && current?.userId === check.userId)
      );
    }
    if (
      cloud.getRequestContextUserId() !== check.userId ||
      !sessionMatches() ||
      registry.getDisposalGeneration() !== generation ||
      useAuthStore.getState().status !== "signed-in" ||
      useAuthStore.getState().contextMetadata !== identity ||
      !answer
    ) {
      deferTaskCheck(check);
      return;
    }
    resolveAnswer(check, sequence, answer);
  }

  function resolveAnswer(
    check: TaskCheck,
    sequence: number,
    answer: GetTaskContextsResponse,
  ) {
    const { taskId, userId } = check;
    const loss = taskLossFor(
      useTaskLossRegister.getState(),
      userId,
      null,
      taskId,
    );
    if (loss && (loss.sequence > sequence || loss.loss === "gone")) {
      deferTaskCheck(check);
      return;
    }
    if (!Object.hasOwn(answer.tasks, taskId)) {
      deferTaskCheck(check);
      return;
    }
    const row = answer.tasks[taskId];
    if (row.status === "confirmed-absent") {
      handlers.deleted(taskId);
      stop(taskId);
      return;
    }
    if (row.status === "unknown" && row.reason === "denied") {
      deny(check);
      return;
    }
    const home = readable(check, answer);
    if (!home || home === "missing-membership") {
      deferTaskCheck(check);
      if (home === "missing-membership") scheduleRefresh(taskId);
      return;
    }
    if (home.id === null) forgetTaskHome(taskId);
    else bindTaskHome(userId, taskId, home.id);
    clearTaskLoss(userId, null, taskId, sequence);
    if (allowTask(check)) restoreTask(taskId, home.title);
  }

  function restoreTask(taskId: string, title: string) {
    if (followUp?.taskId === taskId) endFollowUp();
    const canvas = useEpicCanvasStore.getState();
    for (const tab of Object.values(canvas.tabsById)) {
      if (
        tab?.epicId === taskId &&
        tab.name === "You don’t have access to this task."
      )
        canvas.renameTab(tab.tabId, title);
    }
    handlers.admitted(taskId);
  }

  // A restored tab can be refused before its first joined list row arrives.
  // Only a negotiated scoped reader can resolve that task on this account.
  function supportsScopedLookup() {
    const version = readNegotiatedMethodVersion(
      POOL_HOST_ID,
      "epic.getTaskContexts",
    );
    return !!version && version.major === 1 && version.minor >= 8;
  }
  function check(taskId: string) {
    const { status, contextMetadata } = useAuthStore.getState();
    if (!contextMetadata || status !== "signed-in" || handlers.moving(taskId))
      return false;
    const { userId, directory } = contextMetadata;
    if (
      !knownTaskHome(taskId, userId) &&
      !useScopedTaskLoss.getState().entries.has(taskId) &&
      !(directory && supportsScopedLookup())
    )
      return false;
    const session = registry.peek(taskId);
    if (session && session.userId !== userId) return false;
    handlers.checking(taskId);
    cancel(taskId);
    const entry = beginTaskCheck(userId, taskId);
    if (contextMetadata.directoryIncomplete || directory?.nextCursor !== null) {
      deferTaskCheck(entry);
      return true;
    }
    const controller = new AbortController();
    pending.set(taskId, controller);
    void verify(entry, controller).catch(() => deferTaskCheck(entry));
    return true;
  }

  function onDirectory() {
    const metadata = useAuthStore.getState().contextMetadata;
    if (
      metadata?.directoryIncomplete ||
      metadata?.directory?.nextCursor !== null
    )
      return;
    const joined = new Set(joinedHomes().map((home) => home.id));
    for (const id of collectOpenEpicIds()) {
      const known = knownTaskHome(id, metadata.userId);
      const held = useScopedTaskLoss.getState().entries.get(id);
      if ((known && !joined.has(known)) || held) check(id);
    }
  }
  const selection = useTabsStore.subscribe(() => {
    if (followUp && selectedTask() !== followUp.taskId) endFollowUp();
  });
  const viewer = subscribeViewerGeneration(() => {
    endFollowUp();
    for (const id of pending.keys()) cancel(id);
  });
  const auth = useAuthStore.subscribe((next, prev) => {
    if (
      next.contextMetadata?.directory !== prev.contextMetadata?.directory ||
      next.contextMetadata?.directoryIncomplete !==
        prev.contextMetadata?.directoryIncomplete
    )
      onDirectory();
  });
  const canvas = useEpicCanvasStore.subscribe((state, prev) => {
    if (state.openTabOrder === prev.openTabOrder) return;
    const open = new Set(collectOpenEpicIds());
    const previous = new Set(prev.openTabOrder);
    for (const key of previous) {
      const id = prev.tabsById[key]?.epicId;
      if (!id || open.has(id)) continue;
      if (followUp?.taskId === id) endFollowUp();
      const held = useScopedTaskLoss.getState().entries.get(id);
      if (held?.confirmed) continue;
      stop(id);
    }
    for (const key of state.openTabOrder) {
      if (previous.has(key)) continue;
      const id = state.tabsById[key]?.epicId;
      if (id && useScopedTaskLoss.getState().entries.has(id)) check(id);
    }
  });
  function refreshForOpen(entry: TaskCheck, first: boolean) {
    const auth = getHostBindingSnapshot()?.auth;
    if (!entry.confirmed || !auth || !handlers.queryClient) {
      check(entry.taskId);
      return;
    }
    // History can return before membership. An unchanged directory emits no
    // event, so only a pool-confirmed placement missing there gets another read.
    if (first) {
      const start = Date.now();
      followUp = {
        taskId: entry.taskId,
        due: [1500, 5000, 15000].map((ms) => start + ms),
        timer: undefined,
      };
    }
    // A restored membership may be missing from the last directory. A new
    // directory already starts its own check, even before refresh resolves.
    void refreshPhoneEnvironment(auth, handlers.queryClient).then((ready) => {
      if (
        ready &&
        !disposed &&
        taskCheckCurrent(entry) &&
        collectOpenEpicIds().includes(entry.taskId)
      )
        check(entry.taskId);
    });
  }
  const retry = listenForTaskRetry((entry) => {
    endFollowUp();
    refreshForOpen(entry, true);
  });
  function resume() {
    const { entries } = useScopedTaskLoss.getState();
    if (!entries.size) return;
    const open = new Set(collectOpenEpicIds());
    for (const entry of entries.values()) {
      if (entry.status !== "checking" && open.has(entry.taskId))
        check(entry.taskId);
    }
  }
  onDirectory();
  window.addEventListener("online", resume);
  window.addEventListener("focus", resume);
  return {
    check,
    dispose: () => {
      disposed = true;
      auth();
      canvas();
      retry();
      viewer();
      selection();
      endFollowUp();
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      for (const id of pending.keys()) cancel(id);
    },
  };
}
