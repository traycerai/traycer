import { CircleAlert, Info } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { DialogDescription } from "@/components/ui/dialog";
import { displayPersonName } from "@/lib/identity/person-name";
import type { MoveFacts } from "@/lib/task-move/task-move-facts";
import { listWords, teamPlace } from "@/lib/task-move/task-move-overview";
import type { BlockedMove, MoveRemedy } from "@/lib/task-move/task-move-reason";
import { MoveStrip, TaskMoveFrame, MoveRoute } from "./task-move-frame";

import {
  DeclineMove,
  TaskMoveReviewRoute,
  type TaskMoveReviewMode,
} from "./task-move-views";
type Present = MoveFacts["now"];

function CurrentTask({
  now,
  viewer,
}: {
  readonly now: Present;
  readonly viewer: string;
}): ReactNode {
  const names = (people: Present["owners"], readers: boolean) =>
    people &&
    listWords(
      people.map((person, index) => {
        if (person.kind === "team") {
          const team = displayPersonName(person.name) ?? "The team";
          return readers && person.members?.length
            ? `${index === 0 ? "Everyone" : "everyone"} in ${team} (${String(person.members.length)})`
            : team;
        }
        if (person.userId === viewer) return "You";
        const name =
          person.name === person.userId ? null : displayPersonName(person.name);
        return name ?? (index === 0 ? "A member" : "a member");
      }),
    );
  const computers = listWords(
    now.computers.map((host) =>
      host.label === host.hostId
        ? "A computer"
        : (displayPersonName(host.label) ?? "A computer"),
    ),
  );
  const rows = [
    ["Owns and pays", names(now.owners, false)],
    ["Can open it", names(now.readers, true)],
    ["Bots run on", computers],
  ].filter(([, value]) => value);
  if (!rows.length) return null;
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-base font-semibold">As it is now</h3>
      <dl className="divide-y rounded-[0.625rem] border">
        {rows.map(([title, value]) => (
          <div
            className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3.5 px-3.5 py-2 @min-[31rem]:grid-cols-[8.25rem_minmax(0,1fr)]"
            key={title}
          >
            <dt className="text-muted-foreground">{title}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function waysTitle(reason: BlockedMove): string {
  if (reason.code === "FEATURE_OFF") return "What you can do instead";
  return reason.retry ? "How to fix it" : "What you can do";
}

export interface TaskMoveBlockedProps {
  readonly taskTitle: string;
  readonly mode:
    | TaskMoveReviewMode
    | { readonly kind: "request"; readonly teamName: string };
  readonly viewer: string;
  readonly now: Present;
  readonly reason: BlockedMove;
  readonly busy: boolean;
  readonly checking?: boolean;
  readonly botsReachable?: boolean;
  readonly onClose: () => void;
  readonly onCheckAgain: () => void;
  readonly onRemedy: (action: MoveRemedy) => void;
}
export function TaskMoveBlockedView(props: TaskMoveBlockedProps): ReactNode {
  const { reason, busy, onClose, onCheckAgain, onRemedy } = props;
  const [checked, setChecked] = useState(false);
  if (props.checking && !checked) setChecked(true);
  const result = checked ? `Checked. ${reason.title}` : null;
  const size = reason.code === "TOO_MANY_CHATS";
  return (
    <TaskMoveFrame
      title={`“${props.taskTitle}” can’t move yet`}
      subtitle={
        props.mode.kind === "request" ? (
          <MoveRoute
            from={teamPlace(props.mode.teamName)}
            to={{ kind: "personal", name: "Personal" }}
          />
        ) : (
          <TaskMoveReviewRoute mode={props.mode} />
        )
      }
      step={reason.code}
      bodyTestId="task-move-blocker"
      strip={
        size ? (
          <MoveStrip>
            <div className="flex items-center gap-2">
              <Info aria-hidden className="size-3.75 shrink-0" />
              Nothing is deleted from here. You see the chats first.
            </div>
          </MoveStrip>
        ) : null
      }
      footer={
        <>
          {props.mode.kind === "accept" ? (
            <DeclineMove
              mode={props.mode}
              busy={busy}
              hasNextAction={reason.retry}
            />
          ) : null}
          {props.mode.kind === "accept" && props.mode.selfRequest ? null : (
            <Button
              type="button"
              variant={reason.retry ? "ghost" : "default"}
              onClick={onClose}
              disabled={busy}
            >
              Close
            </Button>
          )}
          {reason.retry ? (
            <Button
              type="button"
              aria-busy={props.checking}
              aria-disabled={busy}
              onClick={() => {
                if (busy) return;
                onCheckAgain();
              }}
            >
              {props.checking ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                />
              ) : null}
              Check again
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-4.5">
        <span role="status" className="sr-only">
          {props.checking ? "Checking this move…" : result}
        </span>
        <div role="alert" className="flex items-center gap-3.5 py-1.5">
          <span className="grid size-11 shrink-0 place-items-center rounded-[0.625rem] bg-warning/15 text-warning-foreground">
            <CircleAlert aria-hidden className="size-5.5" />
          </span>
          <div>
            <h3 className="text-[1.1875rem] leading-6.5 font-semibold text-balance">
              {reason.title}
            </h3>
            <DialogDescription>{reason.detail}</DialogDescription>
          </div>
        </div>
        <Ways
          botsReachable={props.botsReachable}
          reason={reason}
          busy={busy}
          onRemedy={onRemedy}
        />
        {size ? null : <CurrentTask now={props.now} viewer={props.viewer} />}
      </div>
    </TaskMoveFrame>
  );
}

function Ways({
  botsReachable,
  reason,
  busy,
  onRemedy,
}: Pick<
  TaskMoveBlockedProps,
  "reason" | "busy" | "onRemedy" | "botsReachable"
>): ReactNode {
  if (reason.code === "TOO_MANY_CHATS")
    return (
      <>
        {reason.canChoose ? (
          <Button
            type="button"
            className="self-start"
            variant="outline"
            disabled={busy}
            onClick={() => onRemedy("Which bots go")}
          >
            Which bots go
          </Button>
        ) : null}
        {reason.excess ? (
          <div className="flex flex-col gap-2 text-[0.8125rem] leading-4.5 text-warning-foreground">
            <div aria-hidden className="h-1.25 rounded-full bg-warning" />
            {reason.excess}
          </div>
        ) : null}
        <section className="flex flex-col gap-4">
          <h3 className="text-base font-semibold">
            Delete chats or bots you no longer need
          </h3>
          {reason.ways.length ? (
            <ul className="divide-y rounded-[0.625rem] border">
              {reason.ways.map(({ title, detail, action }) => {
                if (
                  !action ||
                  typeof action === "string" ||
                  action.label !== "See chats"
                )
                  return null;
                const { chat } = action;
                return (
                  <li
                    className="flex items-center gap-2.5 px-3.5 py-1.75"
                    key={`${chat.ownerUserId}/${chat.chatId}`}
                  >
                    <BotMascot
                      chatId={chat.chatId}
                      appearance={chat.appearance}
                      taskId={null}
                      size="xs"
                    />
                    <span className="min-w-0 flex-1 font-medium">{title}</span>
                    <span className="text-[0.8125rem] text-muted-foreground">
                      {detail}
                    </span>
                    {botsReachable !== false ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => onRemedy(action)}
                      >
                        {action.label}
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>
      </>
    );
  if (!reason.ways.length) return null;
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-base font-semibold">{waysTitle(reason)}</h3>
      {reason.ways.map(({ title, detail, action }, i) => {
        return (
          <Fragment key={title}>
            {i > 0 ? (
              <p className="-my-2 pl-3.5 text-[0.8125rem] leading-4.5 text-muted-foreground">
                Or
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5">
              <div className="flex min-w-0 flex-1 basis-44 flex-col gap-0.5">
                <span className="font-semibold">{title}</span>
                <span className="text-[0.8125rem] leading-4.5 text-muted-foreground">
                  {detail}
                </span>
              </div>
              {action ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => onRemedy(action)}
                >
                  {typeof action === "string" ? action : action.label}
                </Button>
              ) : null}
            </div>
          </Fragment>
        );
      })}
    </section>
  );
}
