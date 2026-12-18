import { ChevronDown, Target } from "lucide-react";
import { useState, type ReactNode } from "react";
import type {
  ChatCodexGoalAction,
  CodexGoal,
  CodexGoalStatus,
} from "@traycer/protocol/host/agent/gui/codex-goal";
import {
  CODEX_GOAL_STATUS_LABEL,
  codexGoalStatusControl,
  codexGoalUsage,
} from "@/components/chat/chat-codex-goal";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { useChatCodexGoalMutation } from "@/hooks/chats/use-chat-codex-goal-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { cn } from "@/lib/utils";

type GoalWrite = ChatCodexGoalAction["kind"];

/**
 * A Codex chat's goal as one row of the dock's frame: the status and the
 * objective on one line, and on opening the tokens and time used with the
 * controls the status allows. Drawn from the chat subscription's `codexGoal`
 * alone, so a chat on any other harness, or on a host that never sends the
 * key, has none.
 */
export function ChatCodexGoalPanel(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly goal: CodexGoal;
  /** The person may act on this chat; otherwise the row is read-only. */
  readonly canAct: boolean;
  /** A hairline above this row, because a sibling drew before it. */
  readonly separated: boolean;
}) {
  const { goal } = props;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const mutation = useChatCodexGoalMutation({
    epicId: props.epicId,
    chatId: props.chatId,
  });
  // One write per press: the slot is claimed synchronously, so a second
  // press before the pending render sends nothing.
  const slot = useWriteSlot<GoalWrite>();

  const send = (action: ChatCodexGoalAction, onApplied: () => void) => {
    const release = slot.take(action.kind);
    if (release === null) return;
    void mutation
      .mutateAsync(action)
      .then((response) => {
        if (response.outcome === "applied") onApplied();
      })
      .catch(() => undefined)
      .finally(release);
  };

  const statusControl = codexGoalStatusControl(goal.status);
  // A finished goal can only be cleared.
  const editable = goal.status !== "complete";
  const editing = draft !== null && editable && props.canAct;
  const trimmedDraft = draft?.trim() ?? "";
  const saveReady =
    trimmedDraft.length > 0 && trimmedDraft !== goal.objective.trim();

  const submitEdit = () => {
    if (!saveReady) return;
    // On a goal that exists, `set` changes the objective only: its status
    // and, with a null budget, its budget stay as they are.
    send({ kind: "set", objective: trimmedDraft, tokenBudget: null }, () => {
      setDraft(null);
    });
  };

  let controls: ReactNode = null;
  if (editing) {
    controls = (
      <form
        className="flex min-w-0 items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          submitEdit();
        }}
      >
        <Input
          size="xs"
          aria-label="Goal"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
        />
        <GoalButton
          type="submit"
          label="Save"
          pending={slot.holder === "set"}
          busy={slot.holder !== null || !saveReady}
          onPress={null}
        />
        <GoalButton
          type="button"
          label="Cancel"
          pending={false}
          busy={false}
          onPress={() => {
            setDraft(null);
          }}
        />
      </form>
    );
  } else if (props.canAct) {
    controls = (
      <div className="flex flex-wrap items-center gap-1.5">
        {statusControl === null ? null : (
          <GoalButton
            type="button"
            label={statusControl === "pause" ? "Pause" : "Resume"}
            pending={slot.holder === statusControl}
            busy={slot.holder !== null}
            onPress={() => {
              send({ kind: statusControl }, noop);
            }}
          />
        )}
        {editable ? (
          <GoalButton
            type="button"
            label="Edit"
            pending={false}
            busy={slot.holder !== null}
            onPress={() => {
              setDraft(goal.objective);
            }}
          />
        ) : null}
        <GoalButton
          type="button"
          label="Clear"
          pending={slot.holder === "clear"}
          busy={slot.holder !== null}
          onPress={() => {
            send({ kind: "clear" }, noop);
          }}
        />
      </div>
    );
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn(props.separated ? "border-t border-border/50" : null)}
      data-testid="codex-goal-panel"
      data-goal-status={goal.status}
      variant="panel"
    >
      <div className="flex items-stretch">
        <CollapsibleTrigger
          className="group/goal flex min-w-0 flex-1 items-center text-left"
          variant="panel"
        >
          <ChevronDown
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground/70 transition-transform",
              open ? null : "-rotate-90",
            )}
          />
          <Target
            aria-hidden
            className={cn("size-3.5 shrink-0", goalStatusTone(goal.status))}
          />
          <span className="shrink-0 text-ui-xs font-medium text-foreground/85">
            Goal
          </span>
          <span aria-hidden className="shrink-0 text-muted-foreground/40">
            ·
          </span>
          <span
            data-testid="codex-goal-status"
            className={cn("shrink-0 text-ui-xs", goalStatusTone(goal.status))}
          >
            {CODEX_GOAL_STATUS_LABEL[goal.status]}
          </span>
          <span
            data-testid="codex-goal-objective"
            className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground"
          >
            {goal.objective}
          </span>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className="flex flex-col gap-1.5 border-t border-border/50 px-2 py-1.5">
          <span
            data-testid="codex-goal-usage"
            className="text-ui-xs text-muted-foreground tabular-nums"
          >
            {codexGoalUsage(goal)}
          </span>
          {controls}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

const noop = (): void => undefined;

/**
 * A pending control stays focusable: `aria-disabled` rather than `disabled`,
 * and a press while busy does nothing.
 */
function GoalButton(props: {
  readonly type: "button" | "submit";
  readonly label: string;
  readonly pending: boolean;
  readonly busy: boolean;
  readonly onPress: (() => void) | null;
}) {
  return (
    <Button
      type={props.type}
      size="xs"
      variant="outline"
      aria-disabled={props.busy || undefined}
      onClick={(event) => {
        if (props.busy) {
          event.preventDefault();
          return;
        }
        props.onPress?.();
      }}
    >
      {props.label}
      {props.pending ? (
        <AgentSpinningDots
          className="size-3"
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}

function goalStatusTone(status: CodexGoalStatus): string {
  switch (status) {
    case "active":
      return "text-primary";
    case "complete":
      return "text-success-foreground";
    case "blocked":
    case "usageLimited":
    case "budgetLimited":
      return "text-warning-foreground";
    case "paused":
    case "unknown":
      return "text-muted-foreground";
  }
}
