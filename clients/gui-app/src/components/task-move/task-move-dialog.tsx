import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  useQueryClient,
  useMutation,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import type {
  TaskMovePlan,
  TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { teamBillingUrl } from "@/components/settings/members/dashboard-urls";
import {
  showTaskPanel,
  useTaskPanelViewReachable,
} from "@/components/task-bots/task-panel/task-panel-open";
import { Dialog } from "@/components/ui/dialog";
import { useTaskHome } from "@/components/environments/task-environment-context";
import { EnvironmentMoveReview } from "./environment-move-review";
import type { TeamRole } from "@/components/settings/members/types";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useOpenConnectComputer } from "@/hooks/host/use-open-connect-computer";
import {
  useSendTaskMoveRequest,
  ownReview,
  useTaskMoveDeclining,
  useTaskMovePreviewQuery,
  useTaskMoveQuery,
  useTaskMoveSendMutation,
  useTaskMoveStarting,
  type TaskMovePreviewRead,
  type TaskMoveRead,
  type TaskMoveWriteCall,
} from "@/hooks/task-move/use-task-move-calls";
import {
  useTaskMoveReads,
  type TaskMoveReads,
} from "@/hooks/task-move/use-task-move-reads";
import {
  useAcceptedRequest,
  useRequestDeadline,
  useCancelMoveRequest,
} from "@/hooks/task-move/use-task-move-request";
import { MEMBERS } from "@/components/settings/environment/members-page.definitions";
import { useTaskMoveNavigation } from "@/hooks/task-move/use-task-move-navigation";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { displayPersonName } from "@/lib/identity/person-name";
import { useOpenLink } from "@/lib/links/open-link";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { readActiveEpicIdFromPath } from "@/lib/routes";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  closeSystemOverlay,
  navigateToSettingsSection,
  navigateToSettingsAnchor,
} from "@/lib/settings-navigation";
import { parseSystemTabOverlayView } from "@/lib/system-tab-overlay-search";
import { activateTabIntent } from "@/lib/tab-navigation";
import { openEpicFromListIntent } from "@/lib/tab-navigation/intents";
import {
  type OfflineAnswer,
  moveChatKey,
  buildMoveOverview as buildMoveFacts,
} from "@/lib/task-move/task-move-facts";
import {
  endsTaskMoveRequest,
  INITIAL_MOVE_CHOICES,
  taskMoveRefusalSentence,
  taskMoveRequestRefusalSentence,
  type MoveChoices,
  type MoveInputs,
  type MovePlaceLabel,
} from "@/lib/task-move/task-move-overview";
import {
  taskMoveReason,
  type MoveReason,
  type MoveRemedy,
} from "@/lib/task-move/task-move-reason";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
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
  TaskMoveBlockedView,
  type TaskMoveBlockedProps,
} from "./task-move-blocked";
import { TaskMoveDialogContent } from "./task-move-frame";
import {
  TaskMoveRequestClosedView,
  TaskMoveRequestPickerView,
  type TaskMoveMemberOption,
} from "./task-move-request";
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

function matchesReturnPathname(
  pathname: string,
  returnPathname: string,
): boolean {
  if (pathname === returnPathname) return true;
  const returnEpic = readActiveEpicIdFromPath(returnPathname);
  return (
    returnEpic !== null && readActiveEpicIdFromPath(pathname) === returnEpic
  );
}

/**
 * Returning from Connectors to the same task reopens the review with its
 * setup row expanded. Navigating elsewhere cancels the suspended move.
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
      {target ? (
        <OverviewEntry
          key={JSON.stringify([target.taskId, target.environmentId])}
          target={target}
          starting={starting}
          onClose={() => close(target)}
        />
      ) : null}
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
  readonly selfRequest: boolean;
  readonly fromTeamName: string | null | undefined;
  readonly askedBy: string | null;
  readonly expiresAt: number | null;
  readonly declining: boolean;
  readonly onDecline: () => void;
  readonly onRequestRefused: (code: TaskMoveRefusalCode) => boolean;
  readonly beginAnswer: () => boolean;
  readonly finishAnswer: () => void;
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
  const taskTitle = moveTaskTitle(target.taskId, target.taskTitle, openTitle);
  const [endedLine, setEndedLine] = useState<string | null>(null);
  const request = useAcceptedRequest(
    target,
    target.taskTitle ?? openTitle ?? null,
  );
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

  const signIn = useSignInLifetime();
  const answering = useRef<string | null>(null);
  function beginAnswer() {
    if (!signIn || answering.current === signIn) return false;
    answering.current = signIn;
    return true;
  }
  function finishAnswer() {
    if (answering.current === signIn) answering.current = null;
  }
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
    if (request.selfRequest) toast("Nothing was moved.");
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
    selfRequest: request.selfRequest,
    fromTeamName:
      request.teamName ??
      (request.personalEnvironmentId === null && request.retryPersonal === null
        ? undefined
        : null),
    askedBy: request.askedBy,
    expiresAt: request.expiresAt,
    declining: decline.isPending,
    beginAnswer,
    finishAnswer,
    onDecline: () => {
      if (!beginAnswer()) return;
      decline.mutate(
        {
          op: "decline",
          selfRequest: request.selfRequest,
          body: { taskId: target.taskId, moveId: target.moveId },
        },
        {
          onSettled: finishAnswer,
        },
      );
    },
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
        ...(target.inBackground ? { inBackground: target.inBackground } : {}),
      }}
      acceptContext={acceptContext}
      onClose={onClose}
    />
  );
}

/** The preview is settled and answered the plan that is shown, target included. */
function startablePlan(
  current: UseQueryResult<TaskMoveRead>,
  reason: MoveReason | null,
  query: UseQueryResult<TaskMovePreviewRead>,
  {
    asked,
    shown,
  }: {
    readonly asked: TaskMovePlan | null;
    readonly shown: TaskMovePlan | null;
  },
): TaskMovePlan | null {
  return reason === null &&
    !current.isFetching &&
    current.data?.kind === "move" &&
    current.data.startsAllowed &&
    !query.isError &&
    !query.isPlaceholderData &&
    !query.isFetching &&
    asked?.targetHostId === shown?.targetHostId
    ? shown
    : null;
}

function moveTaskTitle(
  taskId: string,
  target: string | null | undefined,
  open: string | null | undefined,
): string {
  const title = displayPersonName(target ?? open);
  return title && title !== taskId ? title : "this task";
}

function reviewModeOf(
  acceptContext: AcceptReviewContext | null,
  teamName: string,
  source: MovePlaceLabel | null,
): TaskMoveReviewMode {
  if (acceptContext !== null) {
    return {
      kind: "accept",
      selfRequest: acceptContext.selfRequest,
      fromTeamName: acceptContext.fromTeamName,
      retryPersonal: acceptContext.retryPersonal,
      askedBy: acceptContext.askedBy,
      expiresAt: acceptContext.expiresAt,
      declining: acceptContext.declining,
      onDecline: acceptContext.onDecline,
    };
  }
  return {
    kind: "direct",
    teamName,
    source,
  };
}

function changeBotChoice(
  current: MoveChoices,
  chatId: string,
  action: OfflineAnswer | "toggle" | "undo",
): MoveChoices {
  const key = moveChatKey(chatId);
  const privateTicked = new Set(current.privateTicked);
  const tick = [...privateTicked].find((id) => moveChatKey(id) === key);
  const offline = { ...current.offline };
  const prior = Object.keys(offline).find((id) => moveChatKey(id) === key);
  if (prior !== undefined) delete offline[prior];
  if (typeof action === "object" || action === "leave")
    offline[chatId] = action;
  if (typeof action === "string" && tick !== undefined)
    privateTicked.delete(tick);
  else if (action === "toggle") privateTicked.add(chatId);
  return { ...current, offline, privateTicked };
}

function stillRefusedLeaves(
  refused: ReadonlySet<string>,
  answer: TaskMovePreviewRead | undefined,
  reason: MoveReason | null,
  pendingOrFailed: boolean,
): ReadonlySet<string> {
  if (
    !refused.size ||
    pendingOrFailed ||
    (reason?.kind === "blocked" && reason.code === "check-failed") ||
    answer?.kind !== "preview" ||
    answer.preview.refusals.length
  )
    return refused;
  const remaining = new Set<string>();
  for (const blocker of answer.preview.blockingChats) {
    const id = moveChatKey(blocker.chatId);
    if (blocker.reason === "owner-clash" && refused.has(id)) remaining.add(id);
  }
  return remaining.size === refused.size ? refused : remaining;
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

function callRefusals(
  current: TaskMoveRead | undefined,
  answer: TaskMovePreviewRead | undefined,
  sent: TaskMoveRead | undefined,
  outsideOwner: boolean,
): TaskMoveRefusalCode[] {
  const refusals: TaskMoveRefusalCode[] = [];
  if (outsideOwner) refusals.push("ADMIN_REQUIRED");
  if (current?.kind === "move" && !current.startsAllowed)
    refusals.push("FEATURE_OFF");
  for (const read of [current, answer, sent]) {
    if (read?.kind === "refused") refusals.push(read.code);
  }
  return refusals;
}

function usePreviewedFacts(
  inputs: MoveInputs,
  choices: MoveChoices,
  pendingPersonal: boolean,
  taskId: string,
) {
  const draft = buildMoveFacts({ ...inputs, preview: null }, choices);
  const draftPlan = pendingPersonal ? null : draft.draftPlan;
  const previewQuery = useTaskMovePreviewQuery(taskId, draftPlan);
  const answer =
    draftPlan && !previewQuery.isPlaceholderData
      ? previewQuery.data
      : undefined;
  const facts =
    answer?.kind === "preview"
      ? buildMoveFacts({ ...inputs, preview: answer.preview }, choices)
      : draft;
  return { draftPlan, previewQuery, answer, facts };
}

function useChangedMoveNotice(
  reason: MoveReason | null,
  answer: TaskMovePreviewRead | undefined,
  accept: AcceptReviewContext | null,
  reset: () => void,
) {
  const client = useQueryClient();
  const notified = useRef<string | null>(null);
  const previewCode =
    answer?.kind === "refused"
      ? answer.code
      : answer?.preview.refusals.find(endsTaskMoveRequest);
  const changedLine = reason?.kind === "changed" ? reason.line : null;
  const onRequestRefused = accept?.onRequestRefused;
  useEffect(() => {
    if (
      previewCode &&
      endsTaskMoveRequest(previewCode) &&
      onRequestRefused?.(previewCode)
    ) {
      void client.invalidateQueries({ queryKey: taskMoveQueryKeys.previews() });
      return;
    }
    if (notified.current === changedLine) return;
    notified.current = changedLine;
    if (!changedLine) return;
    toast(changedLine);
    reset();
    if (previewCode)
      void client.invalidateQueries({ queryKey: taskMoveQueryKeys.previews() });
  }, [changedLine, reset, previewCode, onRequestRefused, client]);
}

// Sending or starting triggers a get. A chat refusal can also trigger a preview for
// the current answers, which may point at an editable private selection.
function currentWriteResult(
  send: Pick<
    UseMutationResult<TaskMoveRead, Error, TaskMoveWriteCall>,
    "data" | "submittedAt"
  >,
  current: UseQueryResult<TaskMoveRead>,
  preview: UseQueryResult<TaskMovePreviewRead> | null,
) {
  const sent = send.data;
  if (sent?.kind !== "refused") return sent;
  if (sent.code === "TASK_MOVING" && current.dataUpdatedAt >= send.submittedAt)
    return undefined;
  if (
    sent.code === "CHAT_NOT_MOVABLE" &&
    preview &&
    preview.dataUpdatedAt >= send.submittedAt &&
    !preview.isPlaceholderData
  )
    return undefined;
  return sent;
}

function otherMove(move: TaskMove | null, accept: AcceptReviewContext | null) {
  return move?.state === "requested" && move.moveId === accept?.moveId
    ? null
    : move;
}

function useReviewedMove(
  target: TaskMoveDialogTarget,
  accept: AcceptReviewContext | null,
  choices: MoveChoices,
  {
    moveId,
    refreshFailed,
    refusedLeaves,
  }: {
    readonly moveId: string;
    readonly refreshFailed: boolean;
    readonly refusedLeaves: ReadonlySet<string>;
  },
) {
  const reads = useTaskMoveReads(target, accept !== null);
  const { inputs } = reads;
  const pendingPersonal = accept !== null && !target.environmentId;
  const { draftPlan, previewQuery, answer, facts } = usePreviewedFacts(
    { ...inputs, refusedLeaves },
    choices,
    pendingPersonal,
    target.taskId,
  );
  const current = useTaskMoveQuery(
    pendingPersonal ? null : target.taskId,
    true,
  );
  const send = useStartedMoveHandOff(target, current.data, {
    moveId,
    onRequestRefused: accept?.onRequestRefused ?? null,
  });
  const move = current.data?.kind === "move" ? current.data.move : null;
  const sent = currentWriteResult(send, current, previewQuery);
  const failed = [
    refreshFailed,
    current.isError,
    previewQuery.isError,
    reads.failed && !reads.outsideOwner,
  ].some(Boolean);
  const verifying = useTaskMoveDialogStore(
    (state) => state.attempts.get(target.taskId)?.state === "checking",
  );
  const remedies = useRemedyContext(reads);
  const reason: MoveReason | null = verifying
    ? {
        kind: "inline",
        error: "This move couldn't be checked. Check again in a moment.",
      }
    : taskMoveReason(facts, {
        ...remedies,
        move: otherMove(move, accept),
        refusals: callRefusals(current.data, answer, sent, reads.outsideOwner),
        failed,
      });
  useChangedMoveNotice(
    reason,
    failed || previewQuery.isFetching ? undefined : answer,
    accept,
    send.reset,
  );
  const plan = startablePlan(current, reason, previewQuery, {
    asked: draftPlan,
    shown: facts.ready.plan,
  });
  const checking =
    pendingPersonal ||
    (!failed &&
      stillChecking(
        [reads.loading, current.isLoading].some(Boolean),
        draftPlan,
        previewQuery,
      ));
  return {
    pendingPersonal,
    reads,
    checking,
    previewQuery,
    answer,
    reason,
    plan,
    polling: current.isRefetching,
    refetchMove: current.refetch,
    move,
    send,
    facts,
  };
}

function useRemedyContext(reads: TaskMoveReads) {
  const runner = useRunnerHostOrNull();
  const { inputs } = reads;
  return {
    viewerUserId: inputs.viewerUserId,
    names: inputs.names,
    sourceAdmin: reads.sourceAdmin,
    sourceAdmins: reads.sourceAdminNames,
    sourceEditors: reads.sourceEditorNames,
    targetAdmins: reads.targetAdminNames,
    targetAdmin: reads.targetAdmin,
    targetCanEdit: [reads.targetAdmin, reads.targetEditor].some(Boolean),
    sourceCanEdit: reads.sourceCanEdit,
    localNotInPersonal: reads.localNotInPersonal,
    sharingReachable: useTaskPanelViewReachable("sharing"),
    planHandle: runner?.signInUrl ? reads.planHandle : null,
    removedHostIds: reads.removedHostIds,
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
  const taskTitle = moveTaskTitle(target.taskId, target.taskTitle, openTitle);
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

  // The dialog is keyed by task and destination. Only choices belong in the saved draft.
  const [refusedLeaves, setRefusedLeaves] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [refreshFailed, setRefreshFailed] = useState(false);
  const {
    pendingPersonal,
    reads,
    send,
    reason,
    plan,
    polling,
    refetchMove,
    move,
    checking,
    facts,
    previewQuery,
    answer: previewAnswer,
  } = useReviewedMove(target, acceptContext, choices, {
    moveId,
    refreshFailed,
    refusedLeaves,
  });

  // A copy that vanished must not regain consent if it later reappears.
  useEffect(() => {
    if (pendingPersonal || reads.loading || reads.failed) return;
    const active = new Set(
      facts.trees.flatMap((tree) =>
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
    facts.trees,
    updateChoices,
  ]);

  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const {
    mutate,
    isPending: rechecking,
    variables: previous,
  } = useMutation({
    mutationFn: async (_previous: MoveReason | null) => {
      const [fresh] = await Promise.all([
        reads.refreshDestinationSetup(),
        queryClient.invalidateQueries(
          {
            queryKey: taskMoveQueryKeys.move(viewerId, target.taskId),
          },
          { throwOnError: true },
        ),
        queryClient.invalidateQueries({
          queryKey: taskMoveQueryKeys.sourceFactsAll(),
        }),
        queryClient.invalidateQueries(
          {
            queryKey: taskMoveQueryKeys.previews(),
          },
          { throwOnError: true },
        ),
      ]);
      return fresh;
    },
  });
  const remaining = stillRefusedLeaves(
    refusedLeaves,
    previewAnswer,
    reason,
    [
      rechecking,
      checking,
      reads.failed,
      reads.recheckingSources,
      previewQuery.isFetching,
    ].some(Boolean),
  );
  if (remaining !== refusedLeaves) setRefusedLeaves(remaining);
  const { reset, isPending } = send;
  const checkAgain = useCallback(() => {
    if (isPending) return;
    // Per-call callbacks only run on the latest, still-mounted mutation observer.
    mutate(reason, {
      onSuccess: (fresh) => {
        setRefreshFailed(!fresh);
        if (fresh) reset();
      },
      onError: () => setRefreshFailed(true),
    });
  }, [mutate, reason, isPending, reset]);
  const { send: cancel, cancelRequest } = useCancelMoveRequest(
    target.taskId,
    refetchMove,
    () => {
      const dialogs = useTaskMoveDialogStore.getState();
      return (
        dialogs.target === target ||
        dialogs.acceptTarget === acceptContext?.acceptTarget
      );
    },
    (answer) => {
      if (answer.kind === "refused")
        toast.error(
          taskMoveRefusalSentence(answer.code, reads.inputs.teamName),
        );
      else checkAgain();
    },
  );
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

  const start = () => {
    if (
      plan === null ||
      send.isPending ||
      rechecking ||
      acceptContext?.beginAnswer() === false
    )
      return;
    if (viewerId.length > 0 && facts.target !== null) {
      useTaskMoveDialogStore.getState().captureStart({
        viewerId,
        taskId: target.taskId,
        moveId,
        taskTitle: taskTitle === target.taskId ? "Untitled task" : taskTitle,
        facts,
      });
      saveSetupRecord({
        userId: viewerId,
        taskId: target.taskId,
        moveId,
        destinationKind: toPerson ? "personal" : "team",
        destinationEnvironmentId: target.environmentId,
        destinationLabel: reads.inputs.teamName,
        targetHostId: facts.target.hostId,
        targetHostLabel: facts.target.label,
        targetIsSandbox: facts.target.sandbox,
        snapshot: facts.setupSnapshot,
      });
    }
    send.mutate(
      {
        op: "start",
        body: { taskId: target.taskId, moveId, plan },
      },
      {
        onSettled: acceptContext?.finishAnswer,
      },
    );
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

  const mode = reviewModeOf(acceptContext, reads.inputs.teamName, reads.source);
  const settled = checking ? null : reason;
  const displayed = rechecking ? previous : settled;
  if (displayed?.kind === "blocked") {
    return (
      <BlockedDialog
        taskTitle={taskTitle}
        target={target}
        mode={mode}
        sourceEnvironmentId={reads.inputs.sourceEnvironmentId}
        review={{
          reason: displayed,
          checking: rechecking,
          now: facts.now,
          viewer: viewerId,
          busy: [
            rechecking,
            send.isPending,
            cancel.isPending,
            acceptContext?.declining,
          ].some(Boolean),
          onCheckAgain: checkAgain,
          onClose: props.onClose,
        }}
        onShowMove={() => {
          if (move)
            useTaskMoveDialogStore
              .getState()
              .setMoveHidden(target.taskId, move.moveId, false);
        }}
        onCancelRequest={(id) => void cancelRequest(id)}
        onTakeBack={(chatId) => {
          const key = moveChatKey(chatId);
          if (
            Object.entries(choices.offline).some(
              ([id, answer]) => answer === "leave" && moveChatKey(id) === key,
            )
          ) {
            setRefusedLeaves(new Set(refusedLeaves).add(key));
          }
          updateChoices((current) => changeBotChoice(current, chatId, "undo"));
          checkAgain();
        }}
      />
    );
  }

  return (
    <TaskMoveOverviewView
      taskTitle={taskTitle}
      mode={mode}
      taskId={target.taskId}
      setupOpen={setupOpen}
      resumedCopies={resumeOnDetails ? choices.confirmedCopies : undefined}
      previewPending={plan === null && !polling}
      polling={polling}
      reviewError={reason?.kind === "inline" ? reason.error : null}
      computerError={reason?.kind === "computer" ? reason.error : null}
      overview={checking ? null : facts}
      rechecking={[
        rechecking,
        reads.recheckingSources,
        previewQuery.isFetching,
      ].some(Boolean)}
      starting={send.isPending}
      actions={{
        onPickTarget: (hostId) => {
          if (send.isPending) return;
          send.reset();
          updateChoices((current) => ({ ...current, targetHostId: hostId }));
        },
        onOfflineAnswer: (chatId, answer) => {
          if (send.isPending) return;
          send.reset();
          updateChoices((current) =>
            changeBotChoice(current, chatId, answer ?? "undo"),
          );
        },
        onTogglePrivate: (chatId) => {
          if (send.isPending) return;
          send.reset();
          updateChoices((current) =>
            changeBotChoice(current, chatId, "toggle"),
          );
        },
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
  const { showing, openTask } = useMovingTaskOnScreen(
    target.taskId,
    target.taskTitle,
  );
  const queryClient = useQueryClient();
  const { taskId, taskTitle, teamName } = target;
  const staysBehind = target.inBackground === true && !showing;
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
    if (dialogs.hiddenMoveIds.has(taskMoveInstanceKey(taskId, moveId))) return;
    if (!staysBehind) {
      openTask();
      return;
    }
    const shownTitle = moveTaskTitle(taskId, taskTitle, null);
    // The move can already have ended by the first poll that shows it.
    toast(`Started moving “${shownTitle}” to ${teamName}.`, {
      action: {
        label: "Show the move",
        onClick: () => {
          dialogs.setMoveHidden(taskId, moveId, false);
          openTask();
        },
      },
    });
  }, [
    target,
    viewerId,
    taskId,
    taskTitle,
    moveId,
    teamName,
    showStarted,
    staysBehind,
    openTask,
  ]);
  const send = useTaskMoveSendMutation((answer, call) => {
    if (call.op !== "start") return;
    if (answer.kind === "refused") {
      if (viewerId.length > 0) discardPending(viewerId, taskId, moveId);
      if (onRequestRefused?.(answer.code) === true) return;
      if (answer.code === "CHAT_NOT_MOVABLE" || answer.code === "UNKNOWN") {
        void queryClient.invalidateQueries({
          queryKey: taskMoveQueryKeys.previews(),
        });
      }
      return;
    }
    if (
      answer.move?.state === "requested" ||
      (onRequestRefused !== null &&
        (!answer.move || answer.move.state === "cancelled"))
    ) {
      if (viewerId.length > 0) discardPending(viewerId, taskId, moveId);
      if (answer.move?.state === "requested")
        toast("The move didn't start. Check it, then press Move again.");
      return;
    }
    handOff();
  });
  const ownMoveSeen =
    current?.kind === "move" &&
    current.move?.moveId === moveId &&
    current.move.state !== "requested" &&
    // A declined request has the same id as a start, but belongs to the request dialog.
    !(onRequestRefused !== null && current.move.state === "cancelled");
  useEffect(() => {
    if (!ownMoveSeen) return;
    handOff();
  }, [ownMoveSeen, handOff]);
  return send;
}

function OverviewEntry(props: {
  readonly target: TaskMoveDialogTarget;
  readonly starting: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const { target, onClose, starting } = props;
  const home = useTaskHome(target.taskId);
  // A directory refresh must not turn a named review into a legacy write.
  const [sourceId] = useState(() => target.sourceEnvironmentId ?? home?.id);
  if (sourceId)
    return (
      <ScopedOverview sourceId={sourceId} target={target} onClose={onClose} />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !starting) onClose();
      }}
    >
      <TaskMoveDialogContent closeDisabled={starting}>
        <TaskMoveOverviewDialog
          target={target}
          acceptContext={null}
          onClose={onClose}
        />
      </TaskMoveDialogContent>
    </Dialog>
  );
}

function ScopedOverview(props: {
  readonly sourceId: string;
  readonly target: TaskMoveDialogTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target } = props;
  const title = useRegisteredEpicTitle(target.taskId);
  const { openTask } = useMovingTaskOnScreen(target.taskId, target.taskTitle);
  return (
    <EnvironmentMoveReview
      {...props}
      title={target.taskTitle ?? title ?? "this task"}
      openTask={openTask}
    />
  );
}

function useMovingTaskOnScreen(
  taskId: string,
  title: string | null,
): { readonly showing: boolean; readonly openTask: () => void } {
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const showing = readActiveEpicIdFromPath(pathname) === taskId;
  const openTask = useCallback(() => {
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
  return { showing, openTask };
}

function roleLabel(role: TeamRole): string {
  switch (role) {
    case "admin":
      return "Admin";
    case "editor":
      return "Editor";
    case "viewer":
      return "Viewer";
  }
}

function useRequestPicker(props: {
  readonly target: TaskMoveDialogTarget;
  readonly onClose: () => void;
}) {
  const { target, onClose } = props;
  const viewerId = useCloudChatViewerId();
  const openTitle = useRegisteredEpicTitle(target.taskId);
  const taskTitle = target.taskTitle ?? openTitle ?? "this task";
  const list = useEnvironmentMembersList(target.environmentId, true);
  const reads = useTaskMoveReads(target, "request");
  const [picked, setPicked] = useState<string | null>(
    target.preselectSelf ? viewerId : null,
  );
  const members =
    list.isError || (list.isPending && list.members.length === 0)
      ? null
      : list.members
          .filter(
            (member) =>
              member.inviteState !== "pending" &&
              (!target.sourceEnvironmentId || member.userId !== viewerId),
          )
          .map((member): TaskMoveMemberOption => {
            const isSelf = member.userId === viewerId;
            const safeName = displayPersonName(member.displayName);
            const label =
              safeName && safeName !== member.userId && !safeName.includes("@")
                ? safeName
                : "Team member";
            const role = roleLabel(member.effectiveRole);
            return {
              userId: member.userId,
              isSelf,
              label: isSelf ? "You" : label,
              sub: isSelf ? `${role} · no request needed` : role,
            };
          });

  const send = useSendTaskMoveRequest(target, taskTitle, members);

  const { request, sending } = send;
  return {
    send,
    taskTitle,
    reads,
    members,
    picker: (
      <TaskMoveRequestPickerView
        preselectSelf={target.preselectSelf === true}
        taskTitle={taskTitle}
        teamName={target.teamName}
        members={members}
        onRetryMembers={list.isError ? list.retry : null}
        picked={picked}
        sending={sending}
        checkFailed={
          reads.failed ||
          reads.inputs.sources.some((source) => source.state === "error")
        }
        checking={reads.recheckingSources ? false : reads.loading}
        rechecking={reads.recheckingSources}
        onCheckAgain={reads.refreshSources}
        overview={
          picked === null || reads.failed
            ? null
            : buildMoveFacts(
                { ...reads.inputs, viewerUserId: picked },
                INITIAL_MOVE_CHOICES,
              )
        }
        onPick={setPicked}
        onCancel={onClose}
        onSend={() => {
          if (picked !== null) request(picked);
        }}
      />
    ),
  };
}

function TaskMoveRequestDialog(props: {
  readonly target: TaskMoveDialogTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target, onClose } = props;
  const { picker, reads, members, taskTitle, send } = useRequestPicker(props);
  const current = useTaskMoveQuery(target.taskId, "review");
  const { send: cancel, cancelRequest } = useCancelMoveRequest(
    target.taskId,
    current.refetch,
    () => useTaskMoveDialogStore.getState().requestTarget === target,
    (answer) => {
      if (answer.kind === "refused")
        toast.error(taskMoveRefusalSentence(answer.code, target.teamName));
    },
  );
  const move = current.data?.kind === "move" ? current.data.move : null;
  const late = useRequestDeadline(move);
  const resume = !late && ownReview(move, send.viewerId) ? move?.moveId : null;
  useEffect(() => {
    const dialogs = useTaskMoveDialogStore.getState();
    if (!resume || dialogs.requestTarget !== target) return;
    dialogs.closeRequest();
    dialogs.openAccept({
      taskId: target.taskId,
      moveId: resume,
      taskTitle,
      ...(target.inBackground ? { inBackground: target.inBackground } : {}),
    });
  }, [resume, target, taskTitle]);
  const facts = buildMoveFacts(reads.inputs, INITIAL_MOVE_CHOICES);
  const context = useRemedyContext(reads);
  const names = new Map(context.names);
  for (const member of members ?? []) names.set(member.userId, member.label);
  const refusal = currentWriteResult(send, current, null);
  const reason = taskMoveReason(facts, {
    ...context,
    names,
    move,
    refusals: callRefusals(
      current.data,
      undefined,
      refusal,
      reads.outsideOwner,
    ),
    failed: current.isError,
  });
  const status = (line: string | null) => (
    <TaskMoveRequestClosedView
      taskTitle={taskTitle}
      teamName={target.teamName}
      closedLine={line}
      onClose={onClose}
    />
  );
  if (late) return status("The deadline has passed.");
  if (current.isLoading || resume) return status(null);
  // Only the recipient can choose the destination computer.
  if (!reason || (reason.kind === "blocked" && reason.code === "no-target"))
    return picker;
  if (reason.kind !== "blocked")
    return status(reason.kind === "changed" ? reason.line : reason.error);
  const checkAgain = () => {
    send.reset();
    cancel.reset();
    reads.refreshSources();
    void current.refetch();
  };
  return (
    <BlockedDialog
      taskTitle={taskTitle}
      target={target}
      mode={{ kind: "request", teamName: target.teamName }}
      sourceEnvironmentId={target.environmentId}
      review={{
        reason,
        now: facts.now,
        viewer: send.viewerId,
        busy: [cancel.isPending, send.sending, current.isFetching].some(
          Boolean,
        ),
        onCheckAgain: checkAgain,
        onClose,
      }}
      onShowMove={() => {
        if (move)
          useTaskMoveDialogStore
            .getState()
            .setMoveHidden(target.taskId, move.moveId, false);
      }}
      onCancelRequest={(moveId) => {
        send.reset();
        void cancelRequest(moveId);
      }}
      onTakeBack={checkAgain}
    />
  );
}

function BlockedDialog(props: {
  readonly taskTitle: string;
  readonly target: TaskMoveDialogTarget;
  readonly mode: TaskMoveBlockedProps["mode"];
  readonly sourceEnvironmentId: string | null;
  readonly review: Omit<
    TaskMoveBlockedProps,
    "mode" | "taskTitle" | "onRemedy"
  >;
  readonly onShowMove: () => void;
  readonly onCancelRequest: (moveId: string) => void;
  readonly onTakeBack: (chatId: string) => void;
}): ReactNode {
  const { target, mode, review } = props;
  const { openTask } = useMovingTaskOnScreen(target.taskId, target.taskTitle);
  const { taskId, environmentId } = target;
  const navigateToChat = useTaskMoveNavigation(taskId, target.taskTitle);
  const botsReachable = useTaskPanelViewReachable("bots");
  const destination = mode.kind === "direct" ? environmentId : null;
  const connect = useOpenConnectComputer();
  const link = useOpenLink();
  const runner = useRunnerHostOrNull();
  const namedAction = (action: Exclude<MoveRemedy, string>) => {
    switch (action.label) {
      case "Cancel request":
        props.onCancelRequest(action.moveId);
        return;
      case "Take it back":
        props.onTakeBack(action.chatId);
        return;
      case "Open Plans": {
        const url =
          runner?.signInUrl && teamBillingUrl(runner.signInUrl, action.handle);
        if (url) void link(url, "account", null);
        return;
      }
      case "See chats":
      case "Open bot":
      case "Open chat": {
        review.onClose();
        navigateToChat(action);
        return;
      }
    }
  };
  const openSettings = (
    action:
      | "Open Settings"
      | "Open team members"
      | "Open Sandboxes"
      | "Connect a computer",
  ) => {
    const team =
      review.reason.code === "no-synced-copy"
        ? props.sourceEnvironmentId
        : destination;
    useSettingsEnvironmentPickStore
      .getState()
      .setPick(
        team === null ? PERSONAL_PICK : { kind: "team", environmentId: team },
      );
    if (action === "Connect a computer") {
      if (team !== null) {
        if (
          navigateToSettingsAnchor(
            "members",
            MEMBERS.definitions.computers.anchor,
          )
        )
          review.onClose();
        return;
      }
      review.onClose();
      connect();
      return;
    }
    const section = (
      {
        "Open Settings": "getting-started",
        "Open team members": "members",
        "Open Sandboxes": "sandboxes",
      } as const
    )[action];
    if (navigateToSettingsSection(section)) review.onClose();
    return;
  };
  const remedy = (action: MoveRemedy) => {
    if (typeof action !== "string") return namedAction(action);
    switch (action) {
      case "Contact support":
        void link("https://traycer.ai/contact-us", "app", null);
        return;
      case "Open Settings":
      case "Open team members":
      case "Open Sandboxes":
      case "Connect a computer": {
        openSettings(action);
        return;
      }
      case "Open Sharing":
      case "Open task":
      case "Show the move":
        review.onClose();
        openTask();
        if (action === "Show the move") props.onShowMove();
        if (action === "Open Sharing") showTaskPanel(taskId, "sharing", null);
    }
  };
  return (
    <TaskMoveBlockedView
      {...review}
      botsReachable={botsReachable}
      taskTitle={props.taskTitle}
      mode={mode}
      onRemedy={remedy}
    />
  );
}
