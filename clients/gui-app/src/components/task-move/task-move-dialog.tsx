import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import {
  useTaskMovePreviewQuery,
  useTaskMoveQuery,
  useTaskMoveSendMutation,
  type TaskMovePreviewRead,
  type TaskMoveRead,
  type TaskMoveWriteCall,
} from "@/hooks/task-move/use-task-move-calls";
import { useTaskMoveReads } from "@/hooks/task-move/use-task-move-reads";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  taskMoveRefusalSentence,
  type MoveChoices,
} from "@/lib/task-move/task-move-overview";
import type { TaskMovePlan } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  useTaskMoveDialogStore,
  type TaskMoveDialogTarget,
} from "@/stores/task-move/task-move-dialog-store";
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
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <TaskMoveDialogContent>
        {target === null ? null : (
          <TaskMoveOverviewDialog
            key={`${target.taskId}\n${target.environmentId}`}
            target={target}
            onClose={close}
          />
        )}
      </TaskMoveDialogContent>
    </Dialog>
  );
}

/**
 * Reads what the overview needs, asks the server's preview for the plan as it
 * stands, and starts the move. The answers live here for as long as the
 * dialog is open, so Change and back keeps them.
 */
function TaskMoveOverviewDialog(props: {
  readonly target: TaskMoveDialogTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target } = props;
  const queryClient = useQueryClient();
  const openTitle = useRegisteredEpicTitle(target.taskId);
  const taskTitle = target.taskTitle ?? openTitle ?? "this task";
  // `back`: the overview after Change, which returns focus to Change.
  const [screen, setScreen] = useState<"overview" | "change" | "back">(
    "overview",
  );
  const [choices, setChoices] = useState<MoveChoices>(INITIAL_MOVE_CHOICES);
  // One id per open dialog: a start sent twice is one move.
  const [moveId] = useState(() => crypto.randomUUID());
  const reads = useTaskMoveReads(target);
  const baseInputs = reads.inputs;
  const draftPlan = buildMoveOverview(baseInputs, choices).draftPlan;
  const previewQuery = useTaskMovePreviewQuery(target.taskId, draftPlan);
  const preview =
    previewQuery.data?.kind === "preview" ? previewQuery.data.preview : null;
  const overview = buildMoveOverview({ ...baseInputs, preview }, choices);
  // Read every 2 seconds while the dialog is open: a move started elsewhere
  // (another window, another Admin) stops this one before Move is pressed.
  const current = useTaskMoveQuery(target.taskId, true).data;
  const previewBlocker = serverBlockerOf(
    current,
    previewQuery.data,
    previewQuery.isError,
    target.teamName,
  );
  // Move is never pressed on an answer for an older plan.
  const previewCurrent =
    !previewQuery.isPlaceholderData && !previewQuery.isFetching;
  const shownOverview = {
    ...overview,
    blockers:
      previewBlocker === null
        ? overview.blockers
        : [previewBlocker, ...overview.blockers],
    plan: previewBlocker === null && previewCurrent ? overview.plan : null,
  };
  const checking =
    reads.loading ||
    (draftPlan !== null &&
      previewQuery.data === undefined &&
      !previewQuery.isError);

  const send = useStartedMoveHandOff(
    target,
    moveId,
    current,
    shownOverview.plan,
  );
  const start = () => {
    const plan = shownOverview.plan;
    if (plan === null || send.isPending) return;
    send.mutate(
      { op: "start", body: { taskId: target.taskId, moveId, plan } },
      {
        onError: () => {
          toast.error("Couldn't start the move. Try again.");
        },
      },
    );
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
        teamName={target.teamName}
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

/** Why the server stops this move now, or `null`. */
function serverBlockerOf(
  current: TaskMoveRead | undefined,
  preview: TaskMovePreviewRead | undefined,
  previewFailed: boolean,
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
  if (previewFailed) {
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
  moveId: string,
  current: TaskMoveRead | undefined,
  plan: TaskMovePlan | null,
): UseMutationResult<TaskMoveRead, Error, TaskMoveWriteCall> {
  const showStarted = useTaskMoveDialogStore((state) => state.showStarted);
  const queryClient = useQueryClient();
  const { taskId, teamName } = target;
  const send = useTaskMoveSendMutation((answer, call) => {
    if (call.op !== "start") return;
    if (answer.kind === "refused") {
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
    showStarted({ taskId, moveId, teamName, plan: call.body.plan });
  });
  const ownMoveSeen =
    current?.kind === "move" && current.move?.moveId === moveId;
  // Showing it closes this dialog, so this runs once.
  useEffect(() => {
    if (ownMoveSeen) showStarted({ taskId, moveId, teamName, plan });
  }, [ownMoveSeen, showStarted, taskId, moveId, teamName, plan]);
  return send;
}
