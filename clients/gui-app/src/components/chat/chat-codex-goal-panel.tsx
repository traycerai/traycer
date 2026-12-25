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
import { ChatDockAttachedPanelBody } from "@/components/chat/chat-dock-attached-panel";
import {
  CHAT_DOCK_PANEL_LIST,
  CHAT_DOCK_PANEL_ROW,
  CHAT_DOCK_PANEL_ROW_TEXT,
} from "@/components/chat/chat-dock-panel-row";
import { useChatDockSectionAttached } from "@/components/chat/chat-dock-compact-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
  useChatCodexGoalMutation,
  useChatCodexGoalSupported,
} from "@/hooks/chats/use-chat-codex-goal-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { cn } from "@/lib/utils";
import { useOpenEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";

type GoalWrite = ChatCodexGoalAction["kind"];

/** An objective being edited, and the objective it was opened on. */
interface GoalDraft {
  readonly base: string;
  readonly text: string;
}

/**
 * A Codex chat's goal as the dock's Goal member, with its controls: Pause,
 * Resume, Edit and Clear as the status allows. Drawn from the chat
 * subscription's `codexGoal` alone, so a chat on any other harness, or on a
 * host that never sends the key, has none.
 */
export function ChatCodexGoalPanel(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly goal: CodexGoal;
  /** The person may act on this chat; otherwise the goal is read-only. */
  readonly canAct: boolean;
  readonly scrollRegionMaxHeightClass: string;
  /** A hairline above this row, because a sibling drew before it. */
  readonly separated: boolean;
}) {
  const { goal } = props;
  // Attached above the composer because its pill is the open one.
  const attached = useChatDockSectionAttached("goal");
  const [open, setOpen] = useState(false);
  const supported = useChatCodexGoalSupported();
  const canAct = props.canAct && supported !== false;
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
  const { draft, setDraft, trimmedDraft, saveReady } = useGoalDraft(
    goal.objective,
    editable && canAct && (attached || open),
  );
  const busy = slot.holder !== null;

  const submitEdit = () => {
    if (!saveReady) return;
    // On a goal that exists, `set` changes the objective only: its status
    // and, with a null budget, its budget stay as they are.
    send({ kind: "set", objective: trimmedDraft, tokenBudget: null }, () => {
      setDraft(null);
    });
  };

  let controls: ReactNode = null;
  if (draft !== null) {
    controls = (
      <form
        className="flex min-w-0 flex-1 items-center gap-1.5 pointer-coarse:gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          submitEdit();
        }}
      >
        <Input
          size="xs"
          aria-label="Goal"
          value={draft.text}
          // Locked while Save runs: Save sent what it held, and an applied
          // answer closes the editor, which would drop an edit made meanwhile.
          disabled={busy}
          onChange={(event) => {
            setDraft({ base: draft.base, text: event.target.value });
          }}
        />
        <GoalButton
          type="submit"
          label="Save"
          pending={slot.holder === "set"}
          disabled={busy || !saveReady}
          onPress={null}
        />
        <GoalButton
          type="button"
          label="Cancel"
          pending={false}
          disabled={false}
          onPress={() => {
            setDraft(null);
          }}
        />
      </form>
    );
  } else if (canAct) {
    controls = (
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 pointer-coarse:gap-3">
        {statusControl === null ? null : (
          <GoalButton
            type="button"
            label={statusControl === "pause" ? "Pause" : "Resume"}
            pending={slot.holder === statusControl}
            disabled={busy}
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
            disabled={busy}
            onPress={() => {
              setDraft({ base: goal.objective, text: goal.objective });
            }}
          />
        ) : null}
        <GoalButton
          type="button"
          label="Clear"
          pending={slot.holder === "clear"}
          disabled={busy}
          onPress={() => {
            send({ kind: "clear" }, noop);
          }}
        />
      </div>
    );
  }

  const body = <CodexGoalBody goal={goal} controls={controls} />;
  if (attached) {
    return (
      <ChatDockAttachedPanelBody section="goal" testId="codex-goal-body">
        {body}
      </ChatDockAttachedPanelBody>
    );
  }
  return (
    <CodexGoalRow
      goal={goal}
      open={open}
      onOpenChange={setOpen}
      scrollRegionMaxHeightClass={props.scrollRegionMaxHeightClass}
      separated={props.separated}
      body={body}
    />
  );
}

/**
 * The objective being edited. It lives only while its editor may be shown,
 * and only for the objective it was opened on: hidden, or on a goal whose
 * objective moved, it is dropped, so it can never come back and be saved
 * onto another goal.
 */
function useGoalDraft(
  objective: string,
  editorAllowed: boolean,
): {
  /** The draft while its editor is shown, else `null`. */
  readonly draft: GoalDraft | null;
  readonly setDraft: (draft: GoalDraft | null) => void;
  readonly trimmedDraft: string;
  /** A non-empty objective that differs from the goal's. */
  readonly saveReady: boolean;
} {
  const [stored, setDraft] = useState<GoalDraft | null>(null);
  const live =
    stored !== null && editorAllowed && stored.base === objective
      ? stored
      : null;
  if (stored !== null && live === null) setDraft(null);
  useOpenEpicDraftGuard(live !== null && live.text !== live.base);
  const trimmedDraft = live === null ? "" : live.text.trim();
  return {
    draft: live,
    setDraft,
    trimmedDraft,
    saveReady: trimmedDraft.length > 0 && trimmedDraft !== objective.trim(),
  };
}

/**
 * The goal as a full row: the status and the objective on one line, and
 * opened, its body. Also the layout editor's picture of the member.
 */
export function CodexGoalRow(props: {
  readonly goal: CodexGoal;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly scrollRegionMaxHeightClass: string;
  readonly separated: boolean;
  readonly body: ReactNode;
}) {
  const { goal } = props;
  return (
    <Collapsible
      open={props.open}
      onOpenChange={props.onOpenChange}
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
              props.open ? null : "-rotate-90",
            )}
          />
          <Target
            aria-hidden
            className={cn(
              "size-3.5 shrink-0",
              codexGoalStatusTone(goal.status),
            )}
          />
          <span className="shrink-0 text-ui-xs font-medium text-foreground/85">
            Goal
          </span>
          <span aria-hidden className="shrink-0 text-muted-foreground/40">
            ·
          </span>
          <span
            data-testid="codex-goal-status"
            className={cn(
              "shrink-0 text-ui-xs",
              codexGoalStatusTone(goal.status),
            )}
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
        <div
          data-native-scrollbar="true"
          className={cn(
            "overflow-y-auto border-t border-border/50",
            props.scrollRegionMaxHeightClass,
          )}
        >
          {props.body}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * What the goal shows opened, on the dock's shared list and row metric: its
 * full wrapping objective (so both an expanded full row and the attached panel
 * opened from a Goal chip show the complete text, including for viewers), its
 * usage, then its controls. Its own touch scope, so on a phone the 24px
 * controls get a finger-sized hit area.
 */
function CodexGoalBody(props: {
  readonly goal: CodexGoal;
  readonly controls: ReactNode;
}) {
  return (
    <div data-mobile-shell-touch-scope="" className={CHAT_DOCK_PANEL_LIST}>
      <div className={CHAT_DOCK_PANEL_ROW}>
        <p
          data-testid="codex-goal-body-objective"
          className={cn(
            "m-0 min-w-0 flex-1 text-foreground/85 wrap-break-word whitespace-pre-wrap",
            CHAT_DOCK_PANEL_ROW_TEXT,
          )}
        >
          {props.goal.objective}
        </p>
      </div>
      <div className={CHAT_DOCK_PANEL_ROW}>
        <span
          data-testid="codex-goal-usage"
          className={cn(
            "min-w-0 flex-1 truncate text-muted-foreground tabular-nums",
            CHAT_DOCK_PANEL_ROW_TEXT,
          )}
        >
          {codexGoalUsage(props.goal)}
        </span>
      </div>
      {props.controls === null ? null : (
        <div className={CHAT_DOCK_PANEL_ROW}>{props.controls}</div>
      )}
    </div>
  );
}

const noop = (): void => undefined;

/** A goal control: disabled while a write holds the row, or while not ready. */
function GoalButton(props: {
  readonly type: "button" | "submit";
  readonly label: string;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onPress: (() => void) | null;
}) {
  return (
    <Button
      type={props.type}
      size="xs"
      variant="outline"
      disabled={props.disabled}
      onClick={props.onPress ?? undefined}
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

function codexGoalStatusTone(status: CodexGoalStatus): string {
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
