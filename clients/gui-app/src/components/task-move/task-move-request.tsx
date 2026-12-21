import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup } from "@/components/ui/radio-group";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import { useTaskMoveSendMutation } from "@/hooks/task-move/use-task-move-calls";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { taskMoveRefusalSentence } from "@/lib/task-move/task-move-overview";
import type { TaskMoveAcceptModel } from "@/lib/task-move/task-move-progress";
import {
  useTaskMoveDialogStore,
  type TaskMoveDialogTarget,
} from "@/stores/task-move/task-move-dialog-store";
import { LabelledControl, OverviewRow, Sub } from "./task-move-views";

/**
 * A team's task moving to one of its members: the Admin picks the member and
 * asks; the member answers the request, then chooses their computer and
 * folders in the overview. Nothing freezes until the member accepts.
 */

/** One member an Admin may ask, as the picker lists them. */
interface TaskMoveMemberOption {
  readonly userId: string;
  readonly label: string;
  readonly sub: string | null;
}

export function TaskMoveRequestPickerView(props: {
  readonly taskTitle: string;
  readonly teamName: string;
  /** `null` while the team's members load. */
  readonly members: ReadonlyArray<TaskMoveMemberOption> | null;
  /** Reads the members again; `null` unless the read failed. */
  readonly onRetryMembers: (() => void) | null;
  readonly picked: string | null;
  readonly sending: boolean;
  readonly onPick: (userId: string) => void;
  readonly onCancel: () => void;
  readonly onSend: () => void;
}): ReactNode {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Move “{props.taskTitle}” to a person</DialogTitle>
        <DialogDescription>
          Pick a member of {props.teamName}. They have 7 days to accept, then
          choose their computer. Nothing changes until they accept.
        </DialogDescription>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4"
        data-testid="task-move-request"
      >
        {props.onRetryMembers === null ? null : (
          <div
            className="flex items-center justify-between gap-3 rounded-md border p-3"
            data-testid="task-move-members-failed"
          >
            <p className="text-muted-foreground">Couldn’t load the members.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={props.onRetryMembers}
            >
              Try again
            </Button>
          </div>
        )}
        {props.members === null && props.onRetryMembers === null ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
            Loading members
          </p>
        ) : null}
        {props.members === null ? null : (
          <div className="rounded-md border p-3">
            <RadioGroup
              aria-label="Member"
              value={props.picked ?? ""}
              onValueChange={props.onPick}
            >
              {props.members.map((member) => (
                <LabelledControl
                  key={member.userId}
                  label={member.label}
                  sub={member.sub}
                  testId="task-move-member"
                  control={{ kind: "radio", value: member.userId }}
                />
              ))}
            </RadioGroup>
          </div>
        )}
        <Sub>
          Once it moves, {props.teamName} and everyone in it lose access.
        </Sub>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={props.picked === null || props.sending}
          onClick={props.onSend}
          data-testid="task-move-send-request"
        >
          {props.sending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Send request
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * "A person…": the Admin picks a member of the team that owns the task (or
 * themself) and sends the request. Asking themself opens the request for
 * them to accept straight away.
 */
export function TaskMoveRequestDialog(props: {
  readonly target: TaskMoveDialogTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target, onClose } = props;
  const viewerId = useCloudChatViewerId();
  const openTitle = useRegisteredEpicTitle(target.taskId);
  const taskTitle = target.taskTitle ?? openTitle ?? "this task";
  const openAccept = useTaskMoveDialogStore((state) => state.openAccept);
  const list = useEnvironmentMembersList(target.environmentId, true);
  const [picked, setPicked] = useState<string | null>(null);
  // A send to one person retried is one request, so it keeps its id; a send
  // to another person is a new request and takes a new one.
  const lastSend = useRef<{
    readonly moveId: string;
    readonly recipient: string;
  } | null>(null);
  const members =
    list.isError || (list.isPending && list.members.length === 0)
      ? null
      : list.members
          .filter((member) => member.inviteState !== "pending")
          .map((member): TaskMoveMemberOption => ({
            userId: member.userId,
            label:
              member.userId === viewerId
                ? "You"
                : (member.displayName ?? member.email ?? "A member"),
            sub: member.userId === viewerId ? null : member.email,
          }))
          .sort(
            (a, b) =>
              Number(b.userId === viewerId) - Number(a.userId === viewerId),
          );
  const send = useTaskMoveSendMutation((answer, call) => {
    if (call.op !== "request") return;
    if (answer.kind === "refused") {
      toast.error(taskMoveRefusalSentence(answer.code, target.teamName));
      return;
    }
    // A late answer closes only the opening it was sent from, not a picker
    // opened since (each opening holds its own target object).
    if (useTaskMoveDialogStore.getState().requestTarget === target) {
      onClose();
    }
    // The request the server holds names its recipient: say that one.
    const held = answer.move;
    const recipient =
      held?.to.kind === "personal" ? held.to.userId : call.body.recipientUserId;
    const name =
      members?.find((member) => member.userId === recipient)?.label ?? "them";
    if (recipient === viewerId) {
      openAccept({
        taskId: target.taskId,
        moveId: held?.moveId ?? call.body.moveId,
        taskTitle,
        atOverview: true,
      });
      return;
    }
    toast(`Asked ${name} to take over “${taskTitle}”.`);
  });
  return (
    <TaskMoveRequestPickerView
      taskTitle={taskTitle}
      teamName={target.teamName}
      members={members}
      onRetryMembers={list.isError ? list.retry : null}
      picked={picked}
      sending={send.isPending}
      onPick={setPicked}
      onCancel={onClose}
      onSend={() => {
        if (picked === null || send.isPending) return;
        const previous = lastSend.current;
        const moveId =
          previous !== null && previous.recipient === picked
            ? previous.moveId
            : crypto.randomUUID();
        lastSend.current = { moveId, recipient: picked };
        send.mutate({
          op: "request",
          body: { taskId: target.taskId, moveId, recipientUserId: picked },
        });
      }}
    />
  );
}

/**
 * The request as its member opens it: who asks, what accepting means, and
 * Accept (choose a computer) or Decline. `closedLine`: the
 * request is no longer open (declined, expired, cancelled, already
 * answered), said in one line with Close.
 */
export function TaskMoveAcceptView(props: {
  readonly model: TaskMoveAcceptModel | null;
  readonly closedLine: string | null;
  readonly declining: boolean;
  readonly onDecline: () => void;
  readonly onChoose: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const { model } = props;
  if (props.closedLine !== null || model === null) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Move request</DialogTitle>
          <DialogDescription data-testid="task-move-request-closed">
            {props.closedLine ?? "Checking the request"}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" onClick={props.onClose}>
            Close
          </Button>
        </DialogFooter>
      </>
    );
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{model.title}</DialogTitle>
        <DialogDescription>{model.description}</DialogDescription>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4"
        data-testid="task-move-accept"
      >
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] rounded-md border">
          {model.rows.map((row) => (
            <OverviewRow key={row.label} label={row.label} action={null}>
              <p>{row.value}</p>
            </OverviewRow>
          ))}
        </div>
        <Sub>{model.askedLine}</Sub>
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          disabled={props.declining}
          onClick={props.onDecline}
          data-testid="task-move-decline"
        >
          {props.declining ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
          Decline
        </Button>
        <Button
          type="button"
          onClick={props.onChoose}
          data-testid="task-move-choose"
        >
          Choose a computer
        </Button>
      </DialogFooter>
    </>
  );
}

/** The quiet line a waiting request shows above the task's tabs. */
export function TaskMoveRequestBarView(props: {
  readonly line: string;
  readonly action: { readonly label: string; readonly run: () => void } | null;
  readonly pending: boolean;
}): ReactNode {
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b bg-background py-1.5 pr-2 pl-4"
      data-testid="task-move-request-bar"
    >
      <p className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
        {props.line}
      </p>
      {props.action === null ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.pending}
          onClick={props.action.run}
        >
          {props.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
          {props.action.label}
        </Button>
      )}
    </div>
  );
}
