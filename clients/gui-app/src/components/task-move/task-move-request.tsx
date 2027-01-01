import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { TeamRole } from "@/components/settings/members/types";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { DialogDescription } from "@/components/ui/dialog";
import { RadioGroup } from "@/components/ui/radio-group";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import { useTaskMoveSendMutation } from "@/hooks/task-move/use-task-move-calls";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { formatSingleLine } from "@/lib/text/format-single-line";
import { displayPersonName } from "@/lib/identity/person-name";
import {
  teamPlace,
  taskMoveRefusalSentence,
} from "@/lib/task-move/task-move-overview";
import {
  useTaskMoveDialogStore,
  type TaskMoveDialogTarget,
} from "@/stores/task-move/task-move-dialog-store";
import { MoveRoute, MoveStrip, TaskMoveFrame } from "./task-move-frame";
import { LabelledControl } from "./task-move-views";

/** One member an Admin may ask (display name and role only — never email). */
export interface TaskMoveMemberOption {
  readonly userId: string;
  readonly label: string;
  readonly sub: string | null;
  readonly isSelf: boolean;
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

function requestFooterNote(pickedMember: TaskMoveMemberOption | null): string {
  if (pickedMember === null) return "Task stays editable until they accept.";
  if (pickedMember.isSelf) return "Moves straight to your Personal review.";
  const name = formatSingleLine(pickedMember.label, {
    maxLength: 32,
    ellipsis: "…",
  });
  return `Task stays editable until ${name} accepts.`;
}

function memberDisplayLabel(isSelf: boolean, safeName: string | null): string {
  if (isSelf) return safeName !== null ? `You (${safeName})` : "You";
  return safeName ?? "Team member";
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
  const pickedMember =
    props.members?.find((member) => member.userId === props.picked) ?? null;
  return (
    <TaskMoveFrame
      title={`Move “${props.taskTitle}”`}
      subtitle={
        <MoveRoute
          from={{ kind: "team", name: props.teamName }}
          to={
            pickedMember === null
              ? { kind: "personal", name: "A person" }
              : { kind: "person", name: pickedMember.label }
          }
        />
      }
      bodyTestId="task-move-request"
      strip={<MoveStrip>{requestFooterNote(pickedMember)}</MoveStrip>}
      footer={
        <>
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
            <span>Send request</span>
          </Button>
        </>
      }
    >
      <DialogDescription>
        They have 7 days to accept and pick their computer. If they accept, all
        team chats in this task move with it and {props.teamName} loses access.
      </DialogDescription>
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
                control={{
                  kind: "radio",
                  value: member.userId,
                  disabled: false,
                }}
              />
            ))}
          </RadioGroup>
        </div>
      )}
    </TaskMoveFrame>
  );
}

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
  const lastSend = useRef<{
    readonly moveId: string;
    readonly recipient: string;
  } | null>(null);
  const members =
    list.isError || (list.isPending && list.members.length === 0)
      ? null
      : list.members
          .filter((member) => member.inviteState !== "pending")
          .map((member): TaskMoveMemberOption => {
            const isSelf = member.userId === viewerId;
            const safeName = displayPersonName(member.displayName);
            const role = roleLabel(member.effectiveRole);
            return {
              userId: member.userId,
              isSelf,
              label: memberDisplayLabel(isSelf, safeName),
              sub: isSelf
                ? `${role} · Moves straight to your Personal review`
                : role,
            };
          })
          .sort((a, b) => Number(b.isSelf) - Number(a.isSelf));

  const send = useTaskMoveSendMutation((answer, call) => {
    if (call.op !== "request") return;
    if (answer.kind === "refused") {
      toast.error(taskMoveRefusalSentence(answer.code, target.teamName));
      return;
    }
    if (useTaskMoveDialogStore.getState().requestTarget === target) {
      onClose();
    }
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

export function TaskMoveRequestClosedView(props: {
  readonly taskTitle: string;
  readonly teamName: string | null;
  readonly closedLine: string | null;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <TaskMoveFrame
      step={props.closedLine === null ? "checking" : "closed"}
      title={`Move “${props.taskTitle}”`}
      subtitle={
        <MoveRoute
          from={teamPlace(
            props.teamName ?? (props.closedLine === null ? undefined : null),
          )}
          to={{ kind: "personal", name: "Personal" }}
        />
      }
      bodyTestId="task-move-request-status"
      strip={null}
      footer={
        <Button type="button" onClick={props.onClose}>
          Close
        </Button>
      }
    >
      <DialogDescription data-testid="task-move-request-closed">
        {props.closedLine === null ? (
          <span className="inline-flex items-center gap-2">
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
            Checking the request
          </span>
        ) : (
          props.closedLine
        )}
      </DialogDescription>
    </TaskMoveFrame>
  );
}

/** Top bar shown above the task's tabs while a transfer request awaits a member. */
export function TaskMoveRequestBarView(props: {
  readonly line: string;
  readonly action: {
    readonly label: string;
    readonly primary: boolean;
    readonly run: () => void;
  } | null;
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
          variant={props.action.primary ? "default" : "ghost"}
          size={props.action.primary ? "xs" : "sm"}
          disabled={props.pending}
          onClick={props.action.run}
        >
          {props.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone={props.action.primary ? undefined : "muted"}
            />
          ) : null}
          {props.action.label}
        </Button>
      )}
    </div>
  );
}
