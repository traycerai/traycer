import { buildMoveOverview } from "@/lib/task-move/task-move-facts";
import {
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useEffectEvent,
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
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  closeSystemOverlay,
  navigateToSettingsSection,
} from "@/lib/settings-navigation";
import { parseSystemTabOverlayView } from "@/lib/system-tab-overlay-search";
import { activateTabIntent } from "@/lib/tab-navigation";
import { openEpicFromListIntent } from "@/lib/tab-navigation/intents";
import {
  endsTaskMoveRequest,
  INITIAL_MOVE_CHOICES,
  taskMoveRefusalSentence,
  taskMoveRequestRefusalSentence,
  type MoveChoices,
  type MovePlaceLabel,
} from "@/lib/task-move/task-move-overview";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useTabsStore, type TabsStoreState } from "@/stores/tabs/store";
import {
  taskMoveInstanceKey,
  moveDraftKey,
  useTaskMoveDialogStore,
  type SuspendedMoveForConnectors,
  type TaskMoveAcceptTarget,
  type TaskMoveDialogTarget,
} from "@/stores/task-move/task-move-dialog-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import {
  TaskMoveRequestClosedView,
  TaskMoveRequestDialog,
} from "./task-move-request";
import { TaskMoveDialogContent } from "./task-move-frame";
import {
  TaskMoveOverviewView,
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

/** Resume with setup open only when Settings returns to the original task. */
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

/** Mount once for the whole app. */
export function TaskMoveDialogHost(): ReactNode {
  const target = useTaskMoveDialogStore((state) => state.target);
  const close = useTaskMoveDialogStore((state) => state.closeOverview);
  const requestTarget = useTaskMoveDialogStore((state) => state.requestTarget);
  const closeRequest = useTaskMoveDialogStore((state) => state.closeRequest);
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
          if (!open && !starting && target !== null) close(target);
        }}
      >
        <TaskMoveDialogContent closeDisabled={starting}>
          {target === null ? null : (
            <TaskMoveOverviewDialog
              key={`${target.taskId}\n${target.environmentId}`}
              target={target}
              acceptContext={null}
              onClose={() => close(target)}
            />
          )}
        </TaskMoveDialogContent>
      </Dialog>
      <Dialog
        open={requestTarget !== null}
        onOpenChange={(open) => {
          if (!open) closeRequest();
        }}
      >
        <TaskMoveDialogContent closeDisabled={false}>
          {requestTarget === null ? null : (
            <TaskMoveRequestDialog
              key={requestTarget.taskId}
              target={requestTarget}
              onClose={closeRequest}
            />
          )}
        </TaskMoveDialogContent>
      </Dialog>
      <Dialog
        open={acceptTarget !== null}
        onOpenChange={(open) => {
          if (!open && !starting && !declining && acceptTarget !== null)
            closeAccept(acceptTarget);
        }}
      >
        <TaskMoveDialogContent closeDisabled={starting || declining}>
          {acceptTarget === null ? null : (
            <TaskMoveAcceptDialog
              key={acceptTarget.moveId}
              target={acceptTarget}
              onClose={() => closeAccept(acceptTarget)}
            />
          )}
        </TaskMoveDialogContent>
      </Dialog>
    </>
  );
}

interface AcceptReviewContext {
  readonly acceptTarget: TaskMoveAcceptTarget;
  readonly retryPersonal: (() => void) | null;
  readonly moveId: string;
  readonly fromTeamName: string | null | undefined;
  readonly selfReturn: boolean;
  readonly askedBy: string | null;
  readonly expiresAt: number | null;
  readonly declining: boolean;
  readonly onDecline: () => void;
  readonly onRequestRefused: (code: TaskMoveRefusalCode) => boolean;
}

/**
 * Merged Team to Personal recipient review.
 * `Decline` is enabled immediately once the request is verified open, even
 * while Personal computers and preview are still loading.
 */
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
  const viewerId = useCloudChatViewerId();
  const { startedByViewer } = request;

  useEffect(() => {
    if (!startedByViewer || starting) return;
    showStarted({
      viewerId,
      taskId: target.taskId,
      moveId: target.moveId,
      teamName: "Personal",
    });
  }, [
    viewerId,
    startedByViewer,
    starting,
    showStarted,
    target.taskId,
    target.moveId,
  ]);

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
    toast(
      request.selfReturn
        ? "Nothing was moved."
        : "You declined the move. Nothing changed.",
    );
  });

  const closedLine = endedLine ?? request.closedLine;
  if (closedLine !== null || request.checking) {
    return (
      <TaskMoveRequestClosedView
        taskTitle={taskTitle}
        teamName={request.teamName}
        closedLine={closedLine}
        onClose={onClose}
      />
    );
  }

  const acceptContext: AcceptReviewContext = {
    acceptTarget: target,
    retryPersonal: request.retryPersonal,
    moveId: target.moveId,
    fromTeamName:
      request.teamName ??
      (request.personalEnvironmentId === null && request.retryPersonal === null
        ? undefined
        : null),
    selfReturn: request.selfReturn,
    askedBy: request.askedBy,
    expiresAt: request.expiresAt,
    declining: decline.isPending,
    onDecline: () =>
      decline.mutate({
        op: "decline",
        body: { taskId: target.taskId, moveId: target.moveId },
      }),
    onRequestRefused: endIfRequestRefused,
  };

  // Keep Decline mounted while Personal resolves. An empty environment
  // disables destination reads and preview until there is a real target.
  return (
    <TaskMoveOverviewDialog
      target={{
        taskId: target.taskId,
        taskTitle,
        environmentId: request.personalEnvironmentId ?? "",
        teamName: "Personal",
      }}
      acceptContext={acceptContext}
      onClose={onClose}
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
    !query.isError &&
    !query.isPlaceholderData &&
    !query.isFetching &&
    asked?.targetHostId === shown?.targetHostId
  );
}

function reviewModeOf(
  acceptContext: AcceptReviewContext | null,
  target: TaskMoveDialogTarget,
  source: MovePlaceLabel | null,
): TaskMoveReviewMode {
  if (acceptContext !== null) {
    return {
      kind: "accept",
      fromTeamName: acceptContext.fromTeamName,
      retryPersonal: acceptContext.retryPersonal,
      selfReturn: acceptContext.selfReturn,
      askedBy: acceptContext.askedBy,
      expiresAt: acceptContext.expiresAt,
      declining: acceptContext.declining,
      onDecline: acceptContext.onDecline,
    };
  }
  return {
    kind: "direct",
    teamName: target.teamName,
    source,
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

function useReviewedMove(
  target: TaskMoveDialogTarget,
  toPerson: boolean,
  choices: MoveChoices,
) {
  const reads = useTaskMoveReads(target, toPerson);
  const baseInputs = reads.inputs;
  const pendingPersonal = toPerson && !target.environmentId;
  const draftPlan = pendingPersonal
    ? null
    : buildMoveOverview(baseInputs, choices).draftPlan;
  const previewQuery = useTaskMovePreviewQuery(target.taskId, draftPlan);
  const preview =
    !previewQuery.isPlaceholderData && previewQuery.data?.kind === "preview"
      ? previewQuery.data.preview
      : null;
  const overview = buildMoveOverview({ ...baseInputs, preview }, choices);

  const read = useTaskMoveQuery(pendingPersonal ? null : target.taskId, true);
  const current = read.data;
  const verifying = useTaskMoveDialogStore(
    (state) => state.attempts.get(target.taskId)?.state === "checking",
  );
  const previewBlocker = serverBlockerOf(
    current,
    previewQuery.data,
    {
      failed: verifying || read.isError || previewQuery.isError || reads.failed,
      outsideOwner: reads.outsideOwner,
    },
    target.teamName,
  );
  const shownOverview = {
    facts: overview,
    reviewError: previewBlocker,
    computerError: overview.ready.missing.some(
      (m) => m.kind === "refusal" && m.code === "TARGET_HOST_INVALID",
    )
      ? "That computer can’t be used. Pick another one."
      : null,
    plan:
      !previewBlocker &&
      previewAnswersPlan(previewQuery, draftPlan, overview.ready.plan)
        ? overview.ready.plan
        : null,
  };
  const checking =
    pendingPersonal || stillChecking(reads.loading, draftPlan, previewQuery);

  return {
    pendingPersonal,
    reads,
    current,
    checking,
    shownOverview,
    previewQuery,
  };
}

/**
 * Keep move choices across preview refreshes and trips to Connectors.
 * Save the setup snapshot before sending the start request when the
 * viewer and target are known.
 */
function TaskMoveOverviewDialog(props: {
  readonly target: TaskMoveDialogTarget;
  readonly acceptContext: AcceptReviewContext | null;
  readonly onClose: () => void;
}): ReactNode {
  const { target, acceptContext } = props;
  const toPerson = acceptContext !== null;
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

  const [setupOpen, setSetupOpen] = useState(resumeOnDetails);
  const [mintedMoveId] = useState(() => crypto.randomUUID());
  const moveId = acceptContext?.moveId ?? mintedMoveId;

  const {
    pendingPersonal,
    reads,
    current,
    checking,
    shownOverview,
    previewQuery,
  } = useReviewedMove(target, toPerson, choices);

  // A copy that vanished must not regain consent if it later reappears.
  useEffect(() => {
    if (pendingPersonal || reads.loading || reads.failed) return;
    const active = new Set(
      shownOverview.facts.trees.flatMap((tree) =>
        tree.offline?.answer === "sync" ? [tree.copyKey] : [],
      ),
    );
    const expired = Object.entries(choices.offline).filter(
      ([, answer]) =>
        answer && answer !== "leave" && !active.has(answer.copyKey),
    );
    if (!expired.length) return;
    updateChoices((current) => {
      const offline = { ...current.offline };
      for (const [id, answer] of expired) {
        if (offline[id] === answer) delete offline[id];
      }
      return { ...current, offline };
    });
  }, [
    choices.offline,
    pendingPersonal,
    reads.failed,
    reads.loading,
    shownOverview.facts.trees,
    updateChoices,
  ]);

  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const { refreshDestinationSetup } = reads;
  const checkAgain = useCallback(() => {
    refreshDestinationSetup();
    void queryClient.invalidateQueries({
      queryKey: taskMoveQueryKeys.move(viewerId, target.taskId),
    });
    void queryClient.invalidateQueries({
      queryKey: taskMoveQueryKeys.sourceFactsAll(),
    });
    void queryClient.invalidateQueries({
      queryKey: taskMoveQueryKeys.previews(),
    });
  }, [queryClient, refreshDestinationSetup, viewerId, target.taskId]);

  // Refresh live destination connectors and preview on return from Settings or browser OAuth.
  useEffect(() => {
    if (!resumeOnDetails || pendingPersonal) return;
    clearResumeOnDetails();
    checkAgain();
  }, [checkAgain, clearResumeOnDetails, pendingPersonal, resumeOnDetails]);

  const onFocus = useEffectEvent(checkAgain);
  useEffect(() => {
    if (!setupOpen) return;
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [setupOpen]);

  const send = useStartedMoveHandOff(target, current, {
    moveId,
    onRequestRefused: acceptContext?.onRequestRefused ?? null,
  });

  const start = () => {
    const plan = shownOverview.plan;
    if (plan === null || send.isPending) return;
    if (viewerId.length > 0 && shownOverview.facts.target !== null) {
      useTaskMoveDialogStore.getState().captureStart({
        viewerId,
        taskId: target.taskId,
        moveId,
        taskTitle: taskTitle === target.taskId ? "Untitled task" : taskTitle,
        facts: shownOverview.facts,
      });
      saveSetupRecord({
        userId: viewerId,
        taskId: target.taskId,
        moveId,
        destinationKind: toPerson ? "personal" : "team",
        destinationEnvironmentId: target.environmentId,
        destinationLabel: target.teamName,
        targetHostId: shownOverview.facts.target.hostId,
        targetHostLabel: shownOverview.facts.target.label,
        targetIsSandbox: shownOverview.facts.target.sandbox,
        snapshot: shownOverview.facts.setupSnapshot,
      });
    }
    send.mutate({
      op: "start",
      body: { taskId: target.taskId, moveId, plan },
    });
  };

  const openConnectorsInSettings = useCallback(
    (confirmedCopies: ReadonlySet<string>) => {
      if (send.isPending) return;
      useSettingsEnvironmentPickStore
        .getState()
        .setPick(
          toPerson
            ? PERSONAL_PICK
            : { kind: "team", environmentId: target.environmentId },
        );
      saveCurrentChoices({ ...choices, confirmedCopies });
      const suspended: SuspendedMoveForConnectors =
        acceptContext !== null
          ? {
              kind: "accept",
              target: acceptContext.acceptTarget,
              draftKey,
              returnPathname: pathname,
            }
          : {
              kind: "overview",
              target,
              draftKey,
              returnPathname: pathname,
            };
      if (navigateToSettingsSection("mcp-servers")) {
        suspendForConnectors(suspended);
      }
    },
    [
      acceptContext,
      choices,
      draftKey,
      pathname,
      saveCurrentChoices,
      send.isPending,
      suspendForConnectors,
      target,
      toPerson,
    ],
  );

  return (
    <TaskMoveOverviewView
      taskTitle={taskTitle}
      mode={reviewModeOf(acceptContext, target, reads.source)}
      taskId={target.taskId}
      setupOpen={setupOpen}
      resumedCopies={resumeOnDetails ? choices.confirmedCopies : undefined}
      previewPending={shownOverview.plan === null}
      reviewError={shownOverview.reviewError}
      computerError={shownOverview.computerError}
      overview={checking ? null : shownOverview.facts}
      rechecking={reads.recheckingSources || previewQuery.isFetching}
      starting={send.isPending}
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
        onSetupOpenChange: setSetupOpen,
        onOpenConnectors: openConnectorsInSettings,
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
  if (current?.kind === "refused")
    return taskMoveRefusalSentence(current.code, teamName);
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
    readonly onRequestRefused: ((code: TaskMoveRefusalCode) => boolean) | null;
  },
): UseMutationResult<TaskMoveRead, Error, TaskMoveWriteCall> {
  const { moveId, onRequestRefused } = start;
  const viewerId = useCloudChatViewerId();
  const showStarted = useTaskMoveDialogStore((state) => state.showStarted);
  const discardPending = useTaskMoveSetupStore((state) => state.discardPending);
  const openTask = useOpenMovingTask(target.taskId, target.taskTitle);
  const queryClient = useQueryClient();
  const { taskId, teamName } = target;
  const handOff = useCallback(() => {
    const dialogs = useTaskMoveDialogStore.getState();
    // Both the poll and the reply can win. Showing progress consumes
    // this review, so a later reply cannot navigate again or replace another.
    if (
      dialogs.target !== target &&
      (dialogs.acceptTarget?.taskId !== taskId ||
        dialogs.acceptTarget.moveId !== moveId)
    ) {
      // Keep watching a successful start behind another task's review.
      if (
        (dialogs.acceptTarget || dialogs.target) &&
        dialogs.acceptTarget?.taskId !== taskId &&
        dialogs.target?.taskId !== taskId &&
        dialogs.started?.moveId !== moveId
      )
        showStarted({ viewerId, taskId, moveId, teamName });
      return;
    }
    showStarted({ viewerId, taskId, moveId, teamName });
    if (!dialogs.hiddenMoveIds.has(taskMoveInstanceKey(taskId, moveId)))
      openTask();
  }, [target, viewerId, taskId, moveId, teamName, showStarted, openTask]);
  const send = useTaskMoveSendMutation((answer, call) => {
    if (call.op !== "start") return;
    if (answer.kind === "refused") {
      if (viewerId.length > 0) discardPending(viewerId, taskId, moveId);
      if (onRequestRefused?.(answer.code) === true) return;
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
    handOff();
  });
  const ownMoveSeen =
    current?.kind === "move" &&
    current.move?.moveId === moveId &&
    current.move.state !== "requested";
  useEffect(() => {
    if (!ownMoveSeen) return;
    handOff();
  }, [ownMoveSeen, handOff]);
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
