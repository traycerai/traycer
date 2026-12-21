import {
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { activateTabIntent } from "@/lib/tab-navigation";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { openEpicFromListIntent } from "@/lib/tab-navigation/intents";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import {
  useTaskMovePreviewQuery,
  useTaskMoveQuery,
  useTaskMoveSendMutation,
  useTaskMoveStarting,
  type TaskMovePreviewRead,
  type TaskMoveRead,
  type TaskMoveWriteCall,
} from "@/hooks/task-move/use-task-move-calls";
import { useTaskMoveReads } from "@/hooks/task-move/use-task-move-reads";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import {
  buildMoveOverview,
  endsTaskMoveRequest,
  INITIAL_MOVE_CHOICES,
  taskMoveRefusalSentence,
  taskMoveRequestRefusalSentence,
  type MoveChoices,
  type MoveInputs,
} from "@/lib/task-move/task-move-overview";
import type {
  TaskMovePlan,
  TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { buildTaskMoveAcceptModel } from "@/lib/task-move/task-move-progress";
import { useAcceptedRequest } from "@/hooks/task-move/use-task-move-request";
import {
  useTaskMoveDialogStore,
  type TaskMoveAcceptTarget,
  type TaskMoveDialogTarget,
} from "@/stores/task-move/task-move-dialog-store";
import { TaskMoveAcceptView, TaskMoveRequestDialog } from "./task-move-request";
import {
  TaskMoveChangeView,
  TaskMoveDialogContent,
  TaskMoveOverviewView,
} from "./task-move-views";

/**
 * The task move's dialogs, mounted once, app-wide, opened through
 * `useTaskMoveDialogStore`. The overview lives here; the moving dialog that
 * follows a start mounts beside it, reading `started` from the same store.
 */
export function TaskMoveDialogHost(): ReactNode {
  const target = useTaskMoveDialogStore((state) => state.target);
  const close = useTaskMoveDialogStore((state) => state.closeOverview);
  const requestTarget = useTaskMoveDialogStore((state) => state.requestTarget);
  const closeRequest = useTaskMoveDialogStore((state) => state.closeRequest);
  const acceptTarget = useTaskMoveDialogStore((state) => state.acceptTarget);
  const closeAccept = useTaskMoveDialogStore((state) => state.closeAccept);
  // While a start is out, the move may already exist: closing then would
  // hide a move that runs anyway. Its progress view offers the real Cancel.
  const starting = useTaskMoveStarting();
  return (
    <>
      <Dialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open && !starting) close();
        }}
      >
        <TaskMoveDialogContent closeDisabled={starting}>
          {target === null ? null : (
            <TaskMoveOverviewDialog
              key={`${target.taskId}\n${target.environmentId}`}
              target={target}
              acceptMoveId={null}
              onRequestRefused={null}
              onClose={close}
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
          if (!open && !starting) closeAccept();
        }}
      >
        <TaskMoveDialogContent closeDisabled={starting}>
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

/**
 * The request as its member opens it, then the overview of a move to their
 * own computer. Accepting is the start of the request's move: the freeze
 * begins there, not at the request.
 */
function TaskMoveAcceptDialog(props: {
  readonly target: TaskMoveAcceptTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target, onClose } = props;
  const openTitle = useRegisteredEpicTitle(target.taskId);
  const taskTitle = target.taskTitle ?? openTitle ?? "this task";
  const [choosing, setChoosing] = useState(target.atOverview);
  // A call the server refused because the request is no longer this
  // person's to answer: the flow ends on this one line.
  const [endedLine, setEndedLine] = useState<string | null>(null);
  const request = useAcceptedRequest(target);
  // The overview stays while its start is out: it owns the answer's toast and
  // the hand-off of a start that timed out but happened.
  const starting = useTaskMoveStarting();
  const showStarted = useTaskMoveDialogStore((state) => state.showStarted);
  const { startedByViewer } = request;
  useEffect(() => {
    // While the start is out, the overview hands the move on itself.
    if (!startedByViewer || starting) return;
    showStarted({
      taskId: target.taskId,
      moveId: target.moveId,
      teamName: "Personal",
      bringUnpushedWork: null,
    });
  }, [startedByViewer, starting, showStarted, target.taskId, target.moveId]);
  const endIfRequestRefused = (code: TaskMoveRefusalCode): boolean => {
    if (!endsTaskMoveRequest(code)) return false;
    setEndedLine(
      taskMoveRequestRefusalSentence(code, request.teamName ?? "the team"),
    );
    setChoosing(false);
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
  if (
    choosing &&
    endedLine === null &&
    request.personalEnvironmentId !== null &&
    (request.open || starting)
  ) {
    return (
      <TaskMoveOverviewDialog
        target={{
          taskId: target.taskId,
          taskTitle,
          environmentId: request.personalEnvironmentId,
          teamName: "Personal",
        }}
        acceptMoveId={target.moveId}
        onRequestRefused={endIfRequestRefused}
        onClose={onClose}
      />
    );
  }
  return (
    <TaskMoveAcceptView
      model={
        request.teamName === null
          ? null
          : buildTaskMoveAcceptModel({
              taskTitle,
              teamName: request.teamName,
              agentCount: request.agentCount,
              askedBy: request.askedBy,
              expiresAt: request.expiresAt,
            })
      }
      closedLine={endedLine ?? request.closedLine}
      declining={decline.isPending}
      onDecline={() =>
        decline.mutate({
          op: "decline",
          body: { taskId: target.taskId, moveId: target.moveId },
        })
      }
      onChoose={() => setChoosing(true)}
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
    !query.isPlaceholderData &&
    !query.isFetching &&
    asked?.targetHostId === shown?.targetHostId
  );
}

/**
 * The plan the preview is asked about names a target, and which targets may
 * be picked depends on what the first answer says about coverage: so the plan
 * is built again from that answer, and the preview returned is the one asked
 * about that plan.
 */
function usePlannedPreview(
  taskId: string,
  inputs: MoveInputs,
  choices: MoveChoices,
): {
  readonly draftPlan: TaskMovePlan | null;
  readonly previewQuery: UseQueryResult<TaskMovePreviewRead>;
} {
  const first = useTaskMovePreviewQuery(
    taskId,
    buildMoveOverview(inputs, choices).draftPlan,
  ).data;
  const draftPlan = buildMoveOverview(
    { ...inputs, preview: first?.kind === "preview" ? first.preview : null },
    choices,
  ).draftPlan;
  return {
    draftPlan,
    previewQuery: useTaskMovePreviewQuery(taskId, draftPlan),
  };
}

/**
 * Reads what the overview needs, asks the server's preview for the plan as it
 * stands, and starts the move. The answers live here for as long as the
 * dialog is open, so Change and back keeps them.
 */
function TaskMoveOverviewDialog(props: {
  readonly target: TaskMoveDialogTarget;
  /**
   * The request this person accepts, its move moving the team's task to
   * their own computer (`target` is their own environment); `null` for a
   * move to a team.
   */
  readonly acceptMoveId: string | null;
  /**
   * Ends the accept on a refusal that says the request is no longer this
   * person's to answer, answering whether it did; `null` for a move to a team.
   */
  readonly onRequestRefused: ((code: TaskMoveRefusalCode) => boolean) | null;
  readonly onClose: () => void;
}): ReactNode {
  const { target, acceptMoveId } = props;
  const toPerson = acceptMoveId !== null;
  const queryClient = useQueryClient();
  const openTitle = useRegisteredEpicTitle(target.taskId);
  const taskTitle = target.taskTitle ?? openTitle ?? "this task";
  // `back`: the overview after Change, which returns focus to Change.
  const [screen, setScreen] = useState<"overview" | "change" | "back">(
    "overview",
  );
  const [choices, setChoices] = useState<MoveChoices>(INITIAL_MOVE_CHOICES);
  // One id per open dialog: a start sent twice is one move. Accepting starts
  // the request's own move.
  const [mintedMoveId] = useState(() => crypto.randomUUID());
  const moveId = acceptMoveId ?? mintedMoveId;
  const reads = useTaskMoveReads(target, toPerson);
  const baseInputs = reads.inputs;
  const { draftPlan, previewQuery } = usePlannedPreview(
    target.taskId,
    baseInputs,
    choices,
  );
  const preview =
    previewQuery.data?.kind === "preview" ? previewQuery.data.preview : null;
  const overview = buildMoveOverview({ ...baseInputs, preview }, choices);
  // Read every 2 seconds while the dialog is open: a move started elsewhere
  // (another window, another Admin) stops this one before Move is pressed.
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
  // Move is never pressed on an answer for an older plan.
  const previewCurrent = previewAnswersPlan(
    previewQuery,
    draftPlan,
    overview.plan,
  );
  const shownOverview = {
    ...overview,
    blockers:
      previewBlocker === null
        ? overview.blockers
        : [previewBlocker, ...overview.blockers],
    plan: previewBlocker === null && previewCurrent ? overview.plan : null,
  };
  const checking = stillChecking(reads.loading, draftPlan, previewQuery);

  const send = useStartedMoveHandOff(target, current, {
    moveId,
    bringUnpushedWork: shownOverview.plan?.bringUnpushedWork ?? null,
    onRequestRefused: props.onRequestRefused,
  });
  const start = () => {
    const plan = shownOverview.plan;
    if (plan === null || send.isPending) return;
    send.mutate({
      op: "start",
      body: { taskId: target.taskId, moveId, plan },
    });
  };

  const answerFolder = (folderKey: string, answer: "bring" | "leave") =>
    setChoices((current) => ({
      ...current,
      folders: { ...current.folders, [folderKey]: answer },
    }));
  const pickTarget = (hostId: string) =>
    setChoices((current) => ({ ...current, targetHostId: hostId }));

  if (screen === "change" && !checking) {
    return (
      <TaskMoveChangeView
        overview={shownOverview}
        focusCrumb
        onBack={() => setScreen("back")}
        onPickTarget={pickTarget}
        onFolderAnswer={answerFolder}
        onReset={() =>
          setChoices((current) => ({
            ...current,
            targetHostId: null,
            folders: {},
          }))
        }
      />
    );
  }
  return (
    <TaskMoveOverviewView
      taskTitle={taskTitle}
      teamName={target.teamName}
      toPerson={toPerson}
      overview={checking ? null : shownOverview}
      bringUnpushedWork={choices.bringUnpushedWork}
      starting={send.isPending}
      focusChange={screen === "back"}
      actions={{
        onChange: () => setScreen("change"),
        onOfflineAnswer: (chatId, answer) =>
          setChoices((current) => ({
            ...current,
            offline: { ...current.offline, [chatId]: answer },
          })),
        onFolderAnswer: answerFolder,
        onPickTarget: pickTarget,
        onTogglePrivate: (chatId) =>
          setChoices((current) => {
            const ticked = new Set(current.privateTicked);
            if (!ticked.delete(chatId)) ticked.add(chatId);
            return { ...current, privateTicked: ticked };
          }),
        onToggleUnpushed: () =>
          setChoices((current) => ({
            ...current,
            bringUnpushedWork: !current.bringUnpushedWork,
          })),
        onCheckAgain: () => {
          void queryClient.invalidateQueries({
            queryKey: taskMoveQueryKeys.all(),
          });
        },
        onCancel: props.onClose,
        onStart: start,
      }}
    />
  );
}

/** The reads, or the first preview of a plan, are still out. */
function stillChecking(
  readsLoading: boolean,
  draftPlan: TaskMovePlan | null,
  preview: { readonly data: unknown; readonly isError: boolean },
): boolean {
  if (readsLoading) return true;
  return draftPlan !== null && preview.data === undefined && !preview.isError;
}

/** Why the server stops this move now, or `null`. */
function serverBlockerOf(
  current: TaskMoveRead | undefined,
  preview: TaskMovePreviewRead | undefined,
  unread: {
    readonly failed: boolean;
    /** The team that owns the task is not one of the viewer's. */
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
  if (unread.outsideOwner)
    return taskMoveRefusalSentence("ADMIN_REQUIRED", teamName);
  if (unread.failed) {
    return "This move couldn't be checked. Check again in a moment.";
  }
  return null;
}

/**
 * Hands a started move to the moving dialog. Answered at the mutation, so a
 * start whose dialog closed meanwhile still hands its move on; and a start
 * that timed out but happened shows up in the polled move.
 */
function useStartedMoveHandOff(
  target: TaskMoveDialogTarget,
  current: TaskMoveRead | undefined,
  start: {
    readonly moveId: string;
    readonly bringUnpushedWork: boolean | null;
    /** See `TaskMoveOverviewDialog`'s `onRequestRefused`. */
    readonly onRequestRefused: ((code: TaskMoveRefusalCode) => boolean) | null;
  },
): UseMutationResult<TaskMoveRead, Error, TaskMoveWriteCall> {
  const { moveId, bringUnpushedWork, onRequestRefused } = start;
  const showStarted = useTaskMoveDialogStore((state) => state.showStarted);
  const openTask = useOpenMovingTask(target.taskId, target.taskTitle);
  const queryClient = useQueryClient();
  const { taskId, teamName } = target;
  const send = useTaskMoveSendMutation((answer, call) => {
    if (call.op !== "start") return;
    if (answer.kind === "refused") {
      if (onRequestRefused?.(answer.code) === true) return;
      // The preview, read again, names the agent that cannot move and why.
      // A start that lost a race (`WRITE_NOT_APPLIED`, read as `UNKNOWN`)
      // is checked again too, so Move can be pressed once more.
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
    // A request answered as it stands did not start: nothing moves yet.
    if (answer.move?.state === "requested") {
      toast("The move didn't start. Check it, then press Move again.");
      return;
    }
    showStarted({
      taskId,
      moveId,
      teamName,
      bringUnpushedWork: call.body.plan.bringUnpushedWork,
    });
    openTask();
  });
  // A request's move is this move's id before it starts: only a start counts.
  const ownMoveSeen =
    current?.kind === "move" &&
    current.move?.moveId === moveId &&
    current.move.state !== "requested";
  // Showing it closes this dialog, so this runs once.
  useEffect(() => {
    if (!ownMoveSeen) return;
    showStarted({ taskId, moveId, teamName, bringUnpushedWork });
  }, [ownMoveSeen, showStarted, taskId, moveId, teamName, bringUnpushedWork]);
  return send;
}

/**
 * Brings a task whose move just started to the front. Its moving view lives
 * in the task, so a move started from a list (the home page, History) would
 * otherwise go on with nothing on screen. History is a modal over the task:
 * it closes, as it does when a row there opens a task.
 */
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
