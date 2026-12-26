import {
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { toast } from "sonner";
import type {
  TaskMovePlan,
  TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { Dialog } from "@/components/ui/dialog";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useTaskMoveDeclining,
  useTaskMovePreviewQuery,
  useTaskMoveQuery,
  useTaskMoveSendMutation,
  useTaskMoveStarting,
  type TaskMovePreviewRead,
  type TaskMoveRead,
  type TaskMoveWriteCall,
} from "@/hooks/task-move/use-task-move-calls";
import { useTaskMoveReads } from "@/hooks/task-move/use-task-move-reads";
import { useAcceptedRequest } from "@/hooks/task-move/use-task-move-request";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import {
  closeSystemOverlay,
  navigateToSettingsSection,
} from "@/lib/settings-navigation";
import { parseSystemTabOverlayView } from "@/lib/system-tab-overlay-search";
import { activateTabIntent } from "@/lib/tab-navigation";
import { openEpicFromListIntent } from "@/lib/tab-navigation/intents";
import {
  buildMoveOverview,
  endsTaskMoveRequest,
  INITIAL_MOVE_CHOICES,
  taskMoveRefusalSentence,
  taskMoveRequestRefusalSentence,
  type MoveChoices,
  type MoveInputs,
  type MoveOverview,
} from "@/lib/task-move/task-move-overview";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useTabsStore, type TabsStoreState } from "@/stores/tabs/store";
import {
  moveDraftKey,
  useTaskMoveDialogStore,
  type SuspendedMoveForConnectors,
  type TaskMoveAcceptTarget,
  type TaskMoveDialogTarget,
} from "@/stores/task-move/task-move-dialog-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import { TaskMoveRequestClosedView } from "./task-move-request";
import {
  TaskMoveDialogContent,
  TaskMoveOverviewView,
  TaskMoveSetupDetailsView,
  type TaskMoveReviewMode,
} from "./task-move-views";

function isSettingsActiveInLayout(state: TabsStoreState): boolean {
  const active = state.items.find((item) => item.id === state.activeItemId);
  if (active === undefined) return false;
  if (active.kind === "tab") return active.ref.kind === "settings";
  return (
    (active.left.kind === "tab" && active.left.ref.kind === "settings") ||
    (active.right.kind === "tab" && active.right.ref.kind === "settings")
  );
}

function epicIdFromPathname(pathname: string): string | null {
  const match = /^\/epics\/([^/]+)/.exec(pathname);
  return match?.[1] ?? null;
}

function matchesReturnPathname(
  pathname: string,
  returnPathname: string,
): boolean {
  if (pathname === returnPathname) return true;
  const returnEpic = epicIdFromPathname(returnPathname);
  return returnEpic !== null && epicIdFromPathname(pathname) === returnEpic;
}

/**
 * Watches Settings closing after a surgical `Open Connectors ↗` link-out and
 * restores the suspended Move dialog onto `Integrations & secrets` only if the
 * user returns to the same route; navigating elsewhere cancels the suspension.
 */
function useResumeSuspendedMoveFromSettings(): void {
  const suspended = useTaskMoveDialogStore(
    (state) => state.suspendedForConnectors,
  );
  const resumeFromConnectors = useTaskMoveDialogStore(
    (state) => state.resumeFromConnectors,
  );
  const cancelSuspendedForConnectors = useTaskMoveDialogStore(
    (state) => state.cancelSuspendedForConnectors,
  );
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const settingsRouteOrOverlay = useRouterState({
    select: (state) =>
      parseSystemTabOverlayView(state.location.search).settingsOverlay ||
      state.location.pathname.startsWith("/settings"),
  });
  const settingsTabVisible = useTabsStore(isSettingsActiveInLayout);
  const settingsOpen = settingsRouteOrOverlay || settingsTabVisible;
  const sawSettingsOpen = useRef(false);

  useEffect(() => {
    if (suspended === null) {
      sawSettingsOpen.current = false;
      return;
    }
    if (settingsOpen) {
      sawSettingsOpen.current = true;
      return;
    }
    if (sawSettingsOpen.current) {
      sawSettingsOpen.current = false;
      if (matchesReturnPathname(pathname, suspended.returnPathname)) {
        resumeFromConnectors();
      } else {
        cancelSuspendedForConnectors();
      }
      return;
    }
    if (!matchesReturnPathname(pathname, suspended.returnPathname)) {
      cancelSuspendedForConnectors();
    }
  }, [
    cancelSuspendedForConnectors,
    pathname,
    resumeFromConnectors,
    settingsOpen,
    suspended,
  ]);
}

/**
 * The task move's dialogs, mounted once app-wide, opened through
 * `useTaskMoveDialogStore`.
 */
export function TaskMoveDialogHost(): ReactNode {
  const target = useTaskMoveDialogStore((state) => state.target);
  const close = useTaskMoveDialogStore((state) => state.closeOverview);
  const acceptTarget = useTaskMoveDialogStore((state) => state.acceptTarget);
  const closeAccept = useTaskMoveDialogStore((state) => state.closeAccept);
  const starting = useTaskMoveStarting();
  const declining = useTaskMoveDeclining();
  useResumeSuspendedMoveFromSettings();

  return (
    <>
      <Dialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open && !starting) close();
        }}
      >
        <TaskMoveDialogContent
          closeDisabled={starting}
          onCloseAutoFocus={undefined}
        >
          {target === null ? null : (
            <TaskMoveOverviewDialog
              key={`${target.taskId}\n${target.environmentId}`}
              target={target}
              onClose={close}
            />
          )}
        </TaskMoveDialogContent>
      </Dialog>
      <Dialog
        open={acceptTarget !== null}
        onOpenChange={(open) => {
          if (!open && !starting && !declining) closeAccept();
        }}
      >
        <TaskMoveDialogContent
          closeDisabled={starting || declining}
          onCloseAutoFocus={undefined}
        >
          {acceptTarget === null ? null : (
            <TaskMoveAcceptDialog
              key={acceptTarget.moveId}
              target={acceptTarget}
              onClose={closeAccept}
            />
          )}
        </TaskMoveDialogContent>
      </Dialog>
    </>
  );
}

/** An outstanding request can still be declined until it expires. */
function TaskMoveAcceptDialog(props: {
  readonly target: TaskMoveAcceptTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target, onClose } = props;
  const openTitle = useRegisteredEpicTitle(target.taskId);
  const taskTitle = target.taskTitle ?? openTitle ?? "this task";
  const [endedLine, setEndedLine] = useState<string | null>(null);
  const request = useAcceptedRequest(target);
  const starting = useTaskMoveStarting();
  const showStarted = useTaskMoveDialogStore((state) => state.showStarted);
  const { startedByViewer } = request;

  useEffect(() => {
    if (!startedByViewer || starting) return;
    showStarted({
      taskId: target.taskId,
      moveId: target.moveId,
      teamName: "Personal",
    });
  }, [startedByViewer, starting, showStarted, target.taskId, target.moveId]);

  const endIfRequestRefused = (code: TaskMoveRefusalCode): boolean => {
    if (!endsTaskMoveRequest(code)) return false;
    setEndedLine(
      taskMoveRequestRefusalSentence(code, request.teamName ?? "the team"),
    );
    return true;
  };

  const decline = useTaskMoveSendMutation((answer, call) => {
    if (call.op !== "decline") return;
    if (answer.kind === "refused") {
      if (endIfRequestRefused(answer.code)) return;
      toast.error(
        taskMoveRefusalSentence(answer.code, request.teamName ?? "the team"),
      );
      return;
    }
    onClose();
    toast("You declined the move. Nothing changed.");
  });

  const closedLine = endedLine ?? request.closedLine;
  if (closedLine !== null || request.checking) {
    return (
      <TaskMoveRequestClosedView closedLine={closedLine} onClose={onClose} />
    );
  }

  return (
    <TaskMoveOverviewView
      taskTitle={taskTitle}
      mode={{
        kind: "accept",
        fromTeamName: request.teamName,
        askedBy: request.askedBy,
        expiresAt: request.expiresAt,
        declining: decline.isPending,
        onDecline: () =>
          decline.mutate({
            op: "decline",
            body: { taskId: target.taskId, moveId: target.moveId },
          }),
      }}
      overview={null}
      rechecking={false}
      starting={starting}
      focusDetails={false}
      actions={{
        onPickTarget: () => undefined,
        onOfflineAnswer: () => undefined,
        onTogglePrivate: () => undefined,
        onCheckAgain: () => undefined,
        onOpenDetails: () => undefined,
        onCancel: onClose,
        onStart: () => undefined,
      }}
    />
  );
}

/** The preview is settled and answered the plan that is shown, target included. */
function previewAnswersPlan(
  query: UseQueryResult<TaskMovePreviewRead>,
  asked: TaskMovePlan | null,
  shown: TaskMovePlan | null,
): boolean {
  return (
    !query.isPlaceholderData &&
    !query.isFetching &&
    asked?.targetHostId === shown?.targetHostId
  );
}

function reviewModeOf(
  target: TaskMoveDialogTarget,
  direction: MoveInputs["direction"],
): TaskMoveReviewMode {
  return {
    kind: "direct",
    teamName: target.teamName,
    teamSource: direction === "team-to-team",
  };
}

function togglePrivateChoice(
  current: MoveChoices,
  chatId: string,
): MoveChoices {
  const ticked = new Set(current.privateTicked);
  if (!ticked.delete(chatId)) ticked.add(chatId);
  return { ...current, privateTicked: ticked };
}

function applyPreviewBlocker(
  overview: MoveOverview,
  previewBlocker: string | null,
  previewCurrent: boolean,
): MoveOverview {
  return {
    ...overview,
    blockers:
      previewBlocker === null
        ? overview.blockers
        : [previewBlocker, ...overview.blockers],
    plan: previewBlocker === null && previewCurrent ? overview.plan : null,
  };
}

function useMoveChoicesDraft(draftKey: string): {
  readonly choices: MoveChoices;
  readonly updateChoices: (
    updater: (current: MoveChoices) => MoveChoices,
  ) => void;
  readonly saveCurrentChoices: (choices: MoveChoices) => void;
} {
  const storedChoices = useTaskMoveDialogStore(
    (state) => state.draftsByKey.get(draftKey) ?? null,
  );
  const setDraftChoices = useTaskMoveDialogStore(
    (state) => state.setDraftChoices,
  );
  const updateChoices = useCallback(
    (updater: (current: MoveChoices) => MoveChoices) => {
      const current =
        useTaskMoveDialogStore.getState().draftsByKey.get(draftKey) ??
        INITIAL_MOVE_CHOICES;
      setDraftChoices(draftKey, updater(current));
    },
    [draftKey, setDraftChoices],
  );
  const saveCurrentChoices = useCallback(
    (next: MoveChoices) => setDraftChoices(draftKey, next),
    [draftKey, setDraftChoices],
  );
  return {
    choices: storedChoices ?? INITIAL_MOVE_CHOICES,
    updateChoices,
    saveCurrentChoices,
  };
}

/**
 * Drives the single-screen pre-move review and breadcrumb `Integrations & secrets`
 * sub-view. Persists choices in `useTaskMoveDialogStore` across refreshes and
 * surgical Slack Connectors link-outs, and captures the safe dependency snapshot
 * into `useTaskMoveSetupStore` when starting the move.
 */
function TaskMoveOverviewDialog(props: {
  readonly target: TaskMoveDialogTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target } = props;
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const openTitle = useRegisteredEpicTitle(target.taskId);
  const taskTitle = target.taskTitle ?? openTitle ?? "this task";
  const draftKey = moveDraftKey(target.taskId, target.environmentId);

  const resumeOnDetails = useTaskMoveDialogStore(
    (state) => state.resumeOnDetails,
  );
  const clearResumeOnDetails = useTaskMoveDialogStore(
    (state) => state.clearResumeOnDetails,
  );
  const suspendForConnectors = useTaskMoveDialogStore(
    (state) => state.suspendForConnectors,
  );
  const saveSetupRecord = useTaskMoveSetupStore((state) => state.saveRecord);
  const { choices, updateChoices, saveCurrentChoices } =
    useMoveChoicesDraft(draftKey);

  // `back`: returned from `Integrations & secrets`, restores focus to `Details`.
  const [screen, setScreen] = useState<"overview" | "details" | "back">(() =>
    resumeOnDetails ? "details" : "overview",
  );
  const [moveId] = useState(() => crypto.randomUUID());

  const reads = useTaskMoveReads(target, false);
  const baseInputs = reads.inputs;
  const draftPlan = buildMoveOverview(baseInputs, choices).draftPlan;
  const previewQuery = useTaskMovePreviewQuery(target.taskId, draftPlan);
  const preview =
    previewQuery.data?.kind === "preview" ? previewQuery.data.preview : null;
  const overview = buildMoveOverview({ ...baseInputs, preview }, choices);

  const current = useTaskMoveQuery(target.taskId, true).data;
  const previewBlocker = serverBlockerOf(
    current,
    previewQuery.data,
    {
      failed: previewQuery.isError || reads.failed,
      outsideOwner: reads.outsideOwner,
    },
    target.teamName,
  );
  const shownOverview = applyPreviewBlocker(
    overview,
    previewBlocker,
    previewAnswersPlan(previewQuery, draftPlan, overview.plan),
  );
  const checking = stillChecking(reads.loading, draftPlan, previewQuery);

  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const { refreshDestinationSetup } = reads;
  const checkAgain = useCallback(() => {
    refreshDestinationSetup();
    void queryClient.invalidateQueries({
      queryKey: taskMoveQueryKeys.sourceFactsAll(),
    });
    void queryClient.invalidateQueries({
      queryKey: taskMoveQueryKeys.previews(),
    });
  }, [queryClient, refreshDestinationSetup]);

  // Refresh live destination connectors and preview on return from Settings or browser OAuth.
  useEffect(() => {
    if (!resumeOnDetails) return;
    clearResumeOnDetails();
    checkAgain();
  }, [checkAgain, clearResumeOnDetails, resumeOnDetails]);

  useEffect(() => {
    if (screen !== "details") return;
    const onFocus = () => checkAgain();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [checkAgain, screen]);

  const send = useStartedMoveHandOff(target, current, {
    moveId,
  });

  const start = () => {
    const plan = shownOverview.plan;
    if (plan === null || send.isPending) return;
    if (viewerId.length > 0 && shownOverview.target !== null) {
      saveSetupRecord({
        userId: viewerId,
        taskId: target.taskId,
        moveId,
        destinationKind: "team",
        destinationEnvironmentId: target.environmentId,
        destinationLabel: target.teamName,
        targetHostId: shownOverview.target.hostId,
        targetHostLabel: shownOverview.target.label,
        targetIsSandbox: shownOverview.target.sandbox,
        snapshot: shownOverview.setupSnapshot,
      });
    }
    send.mutate({
      op: "start",
      body: { taskId: target.taskId, moveId, plan },
    });
  };

  const openConnectorsInSettings = useCallback(() => {
    useSettingsEnvironmentPickStore
      .getState()
      .setPick({ kind: "team", environmentId: target.environmentId });
    saveCurrentChoices(choices);
    const suspended: SuspendedMoveForConnectors = {
      kind: "overview",
      target,
      draftKey,
      returnPathname: pathname,
    };
    if (navigateToSettingsSection("mcp-servers")) {
      suspendForConnectors(suspended);
    }
  }, [
    choices,
    draftKey,
    pathname,
    saveCurrentChoices,
    suspendForConnectors,
    target,
  ]);

  if (screen === "details" && !checking) {
    return (
      <TaskMoveSetupDetailsView
        taskId={target.taskId}
        breadcrumbLabel={`Move to ${target.teamName}`}
        destinationLabel={target.teamName}
        setup={shownOverview.setup}
        rechecking={reads.recheckingSources || previewQuery.isFetching}
        focusCrumb
        onBack={() => setScreen("back")}
        onCheckAgain={checkAgain}
        onOpenConnectors={openConnectorsInSettings}
      />
    );
  }

  return (
    <TaskMoveOverviewView
      taskTitle={taskTitle}
      mode={reviewModeOf(target, baseInputs.direction)}
      overview={checking ? null : shownOverview}
      rechecking={reads.recheckingSources}
      starting={send.isPending}
      focusDetails={screen === "back"}
      actions={{
        onPickTarget: (hostId) =>
          updateChoices((current) => ({ ...current, targetHostId: hostId })),
        onOfflineAnswer: (chatId, answer) =>
          updateChoices((current) => ({
            ...current,
            offline: { ...current.offline, [chatId]: answer },
          })),
        onTogglePrivate: (chatId) =>
          updateChoices((current) => togglePrivateChoice(current, chatId)),
        onCheckAgain: checkAgain,
        onOpenDetails: () => setScreen("details"),
        onCancel: props.onClose,
        onStart: start,
      }}
    />
  );
}

function stillChecking(
  readsLoading: boolean,
  draftPlan: TaskMovePlan | null,
  preview: { readonly data: unknown; readonly isError: boolean },
): boolean {
  if (readsLoading) return true;
  return draftPlan !== null && preview.data === undefined && !preview.isError;
}

function serverBlockerOf(
  current: TaskMoveRead | undefined,
  preview: TaskMovePreviewRead | undefined,
  unread: {
    readonly failed: boolean;
    readonly outsideOwner: boolean;
  },
  teamName: string,
): string | null {
  const state = current?.kind === "move" ? (current.move?.state ?? null) : null;
  if (
    state === "preparing" ||
    state === "committed" ||
    state === "rolling_back"
  ) {
    return taskMoveRefusalSentence("TASK_MOVING", teamName);
  }
  if (preview?.kind === "refused") {
    return taskMoveRefusalSentence(preview.code, teamName);
  }
  if (unread.outsideOwner) {
    return taskMoveRefusalSentence("ADMIN_REQUIRED", teamName);
  }
  if (unread.failed) {
    return "This move couldn't be checked. Check again in a moment.";
  }
  return null;
}

function useStartedMoveHandOff(
  target: TaskMoveDialogTarget,
  current: TaskMoveRead | undefined,
  start: {
    readonly moveId: string;
  },
): UseMutationResult<TaskMoveRead, Error, TaskMoveWriteCall> {
  const { moveId } = start;
  const viewerId = useCloudChatViewerId();
  const showStarted = useTaskMoveDialogStore((state) => state.showStarted);
  const discardPending = useTaskMoveSetupStore((state) => state.discardPending);
  const openTask = useOpenMovingTask(target.taskId, target.taskTitle);
  const queryClient = useQueryClient();
  const { taskId, teamName } = target;
  const send = useTaskMoveSendMutation((answer, call) => {
    if (call.op !== "start") return;
    if (answer.kind === "refused") {
      if (viewerId.length > 0) discardPending(viewerId, taskId, moveId);
      if (answer.code === "CHAT_NOT_MOVABLE" || answer.code === "UNKNOWN") {
        void queryClient.invalidateQueries({
          queryKey: taskMoveQueryKeys.previews(),
        });
        if (answer.code === "UNKNOWN") {
          toast("The move didn't start. Check it, then press Move again.");
        }
        return;
      }
      toast.error(taskMoveRefusalSentence(answer.code, teamName));
      return;
    }
    if (answer.move?.state === "requested") {
      if (viewerId.length > 0) discardPending(viewerId, taskId, moveId);
      toast("The move didn't start. Check it, then press Move again.");
      return;
    }
    showStarted({ taskId, moveId, teamName });
    openTask();
  });
  const ownMoveSeen =
    current?.kind === "move" &&
    current.move?.moveId === moveId &&
    current.move.state !== "requested";
  useEffect(() => {
    if (!ownMoveSeen) return;
    showStarted({ taskId, moveId, teamName });
  }, [ownMoveSeen, showStarted, taskId, moveId, teamName]);
  return send;
}

function useOpenMovingTask(taskId: string, title: string | null): () => void {
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const showing = pathname.startsWith(`/epics/${taskId}/`);
  return useCallback(() => {
    closeSystemOverlay();
    if (showing) return;
    activateTabIntent(
      navigate,
      openEpicFromListIntent({
        epicId: taskId,
        focus: undefined,
        name: title ?? undefined,
        replaceEmptyDraftId: null,
      }),
      undefined,
    );
  }, [navigate, showing, taskId, title]);
}
