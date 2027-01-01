import { useId, useState, type ReactNode } from "react";
import type { TeamRole } from "@/components/settings/members/types";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { DialogDescription } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import { useSendTaskMoveRequest } from "@/hooks/task-move/use-task-move-calls";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { formatSingleLine } from "@/lib/text/format-single-line";
import { displayPersonName } from "@/lib/identity/person-name";
import { teamPlace } from "@/lib/task-move/task-move-overview";
import { requestDay } from "@/lib/task-move/task-move-progress";
import type {
  TaskMoveDialogTarget,
  WaitingTaskMoveRequest,
} from "@/stores/task-move/task-move-dialog-store";
import { MoveRoute, MoveStrip, TaskMoveFrame } from "./task-move-frame";
import { useTaskMoveReads } from "@/hooks/task-move/use-task-move-reads";
import { useSampledNow } from "@/lib/relative-time";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveFacts,
} from "@/lib/task-move/task-move-facts";
import { CheckAgain, WarningLine } from "./task-move-review-row";
import { SavedWarning } from "./task-move-warnings";
import { savedCopiesOf } from "./use-saved-copies";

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

function RequestSummary({
  name,
  label,
}: {
  readonly name: string;
  readonly label: string;
}): ReactNode {
  const now = useSampledNow();
  const deadline = requestDay(now + 7 * 86_400_000);
  return (
    <div className="space-y-4">
      <h3 className="text-base font-semibold">If {name} accepts</h3>
      <dl className="divide-y rounded-[0.625rem] border">
        {[
          ["Owns and pays", label],
          ["Can open it", `Only ${name}`],
          ["Bots run on", `A computer ${name} chooses`],
          ["Time to answer", `Until ${deadline}. Work goes on meanwhile.`],
        ].map(([term, value]) => (
          <div
            key={term}
            className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3.5 px-3.5 py-2 @min-[31rem]:grid-cols-[8.25rem_minmax(0,1fr)]"
          >
            <dt className="text-muted-foreground">{term}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function recipientName(member: TaskMoveMemberOption | null): string | null {
  if (!member || member.isSelf) return null;
  if (member.label === "Team member") return "this member";
  return formatSingleLine(member.label.split(/\s+/)[0], {
    maxLength: 32,
    ellipsis: "…",
  });
}

interface PickerProps {
  readonly taskTitle: string;
  readonly teamName: string;
  /** `null` while the team's members load. */
  readonly members: ReadonlyArray<TaskMoveMemberOption> | null;
  /** Reads the members again; `null` unless the read failed. */
  readonly onRetryMembers: (() => void) | null;
  readonly picked: string | null;
  readonly overview: MoveFacts | null;
  readonly checkFailed: boolean;
  readonly checking: boolean;
  readonly rechecking: boolean;
  readonly onCheckAgain: () => void;
  readonly sending: boolean;
  readonly onPick: (userId: string) => void;
  readonly onCancel: () => void;
  readonly onSend: () => void;
}

function MemberName({
  member,
}: {
  readonly member: TaskMoveMemberOption;
}): ReactNode {
  return (
    <>
      <span
        aria-hidden
        className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground/8 text-[0.6875rem] font-semibold"
      >
        {Array.from(member.label)[0]?.toUpperCase()}
      </span>
      <span className="min-w-0">
        <span className="block font-medium">{member.label}</span>{" "}
        <span className="block text-[0.8125rem] leading-4.5 text-muted-foreground">
          {member.sub}
        </span>
      </span>
    </>
  );
}

function MemberList(
  props: Pick<
    PickerProps,
    "members" | "onRetryMembers" | "picked" | "onPick" | "sending"
  >,
): ReactNode {
  const id = useId();
  const self = props.members?.find((member) => member.isSelf);
  const others = props.members?.filter((member) => !member.isSelf) ?? [];
  const row =
    "flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2 text-left";
  return (
    <>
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
        <div className="divide-y rounded-lg border">
          {self ? (
            <button
              type="button"
              className={row}
              data-testid="task-move-member"
              disabled={props.sending}
              onClick={() => props.onPick(self.userId)}
            >
              <MemberName member={self} />
            </button>
          ) : null}
          {others.length > 0 && (
            <RadioGroup
              aria-label="Member"
              value={props.picked ?? ""}
              onValueChange={props.onPick}
              disabled={props.sending}
              loop={false}
            >
              <div className="divide-y">
                {others.map((member) => (
                  <label
                    key={member.userId}
                    htmlFor={id + member.userId}
                    data-testid="task-move-member"
                    className={row}
                  >
                    <RadioGroupItem
                      id={id + member.userId}
                      value={member.userId}
                    />
                    <MemberName member={member} />
                  </label>
                ))}
              </div>
            </RadioGroup>
          )}
        </div>
      )}
    </>
  );
}

export function TaskMoveRequestPickerView(props: PickerProps): ReactNode {
  const pickedMember =
    props.members?.find((member) => member.userId === props.picked) ?? null;
  const stripId = useId();
  const warningId = useId();
  const name = recipientName(pickedMember);
  const copies = savedCopiesOf(props.overview);
  const warn = name !== null && (props.checkFailed || copies.length > 0);
  const check = {
    locked: props.sending,
    rechecking: props.rechecking,
    onCheckAgain: props.onCheckAgain,
  };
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
      warnings={
        warn
          ? {
              id: warningId,
              content:
                copies.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <WarningLine>Couldn't check</WarningLine>
                    <CheckAgain {...check} />
                  </div>
                ) : (
                  <>
                    {props.checkFailed ? (
                      <WarningLine>Couldn't check</WarningLine>
                    ) : null}
                    <SavedWarning
                      saved={{ copies }}
                      recipient={name}
                      {...check}
                    />
                  </>
                ),
            }
          : null
      }
      strip={
        <MoveStrip id={stripId} pinned={warn}>
          {name ? (
            <WarningLine>
              <span data-slot="move-access-long">
                If {name} accepts, you and everyone else in {props.teamName}{" "}
                lose access<span className="sr-only">.</span>
              </span>
              <span data-slot="move-access-short">
                If they accept, everyone else loses access.
              </span>
            </WarningLine>
          ) : null}
        </MoveStrip>
      }
      footer={
        <>
          <Button type="button" variant="ghost" onClick={props.onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={name === null || props.sending || props.checking}
            aria-describedby={warn ? `${stripId} ${warningId}` : stripId}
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
      <DialogDescription className="sr-only">
        Who takes the task?
      </DialogDescription>
      <h3 className="text-base font-semibold">Who takes the task?</h3>
      <MemberList
        members={props.members}
        onRetryMembers={props.onRetryMembers}
        picked={props.picked}
        onPick={props.onPick}
        sending={props.sending}
      />
      {name && pickedMember ? (
        <RequestSummary name={name} label={pickedMember.label} />
      ) : null}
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
  const list = useEnvironmentMembersList(target.environmentId, true);
  const reads = useTaskMoveReads(target, "request");
  const [picked, setPicked] = useState<string | null>(null);
  const members =
    list.isError || (list.isPending && list.members.length === 0)
      ? null
      : list.members
          .filter((member) => member.inviteState !== "pending")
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

  const { request, sending } = useSendTaskMoveRequest(
    target,
    taskTitle,
    members,
  );

  return (
    <TaskMoveRequestPickerView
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
          : buildMoveOverview(
              { ...reads.inputs, viewerUserId: picked },
              INITIAL_MOVE_CHOICES,
            )
      }
      onPick={(userId) => {
        if (userId === viewerId) request(userId);
        else setPicked(userId);
      }}
      onCancel={onClose}
      onSend={() => {
        if (picked !== null) request(picked);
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

/** The request above the task's tabs, including the outcome of a refusal or expiry. */
export function TaskMoveRequestBarView(props: {
  readonly line: string;
  readonly action: WaitingTaskMoveRequest["action"];
  readonly onReview: () => void;
  readonly onCancel: () => void;
  readonly pending: boolean;
}): ReactNode {
  const review = props.action === "open";
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b bg-background py-1.5 pr-2 pl-4"
      data-testid="task-move-request-bar"
    >
      <p className="min-w-0 flex-1 text-sm wrap-anywhere">{props.line}</p>
      {props.action === null || props.action === "closed" ? null : (
        <Button
          type="button"
          variant={review ? "default" : "ghost"}
          size="sm"
          disabled={props.pending}
          onClick={review ? props.onReview : props.onCancel}
        >
          {props.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone={review ? undefined : "muted"}
            />
          ) : null}
          {review ? "Review" : "Cancel request"}
        </Button>
      )}
    </div>
  );
}
