import { useCallback, useState, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useChatMigrationRun } from "@/components/epic-canvas/use-chat-migration-run";
import { useCountedMigrationLesson } from "@/components/epic-canvas/use-migration-lesson";
import { useHasOpenLesson } from "@/components/migration-lesson/lesson-visits";
import {
  chatMigrationProgressLine,
  TASK_STILL_USABLE_COPY,
  type ChatMigrationProgress,
} from "@/components/epic-canvas/chat-migration-row-state";
import { useChatMigrationState } from "@/lib/epic-selectors";
import { TASK_CHATS_UPDATING_SENTENCE } from "@/lib/chats/task-updating-copy";
import { isEditableEventTarget } from "@/lib/keybindings/editable-target";

/**
 * The runs whose window stays away in this app window: closed by hand, or
 * not opened because someone was typing when it would have.
 */
const closedRuns = new Set<string>();

/**
 * Whether the focus is where someone may be typing or working in another
 * window: a text field, a select, editable content, or any open dialog.
 */
function focusIsBusy(): boolean {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) return false;
  return (
    isEditableEventTarget(focused) ||
    focused.tagName === "SELECT" ||
    focused.closest('[role="dialog"], [role="alertdialog"]') !== null
  );
}

/**
 * Opens the window for `key` unless it stays away: never over someone who is
 * typing, who then sees only the row at the top of the task for that run.
 */
function decideOpen(key: string, open: (key: string) => void): void {
  if (closedRuns.has(key)) return;
  if (focusIsBusy()) {
    closedRuns.add(key);
    return;
  }
  open(key);
}

/**
 * A window that says this task's older chats are being updated, for the task
 * in front, while a run is still going after a moment. It never takes the
 * focus from someone typing. Closed by hand, it never comes back for that run
 * in this app window. Closing it never waits on the update: the row at the
 * top of the task says the same until the run ends, and the window closes by
 * itself when it does. It stands back for the migration lesson.
 */
export function ChatMigrationProgressWindow(): ReactNode {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const onShown = useCallback((key: string) => {
    decideOpen(key, setOpenKey);
  }, []);
  const standsBack = useLessonStands();
  // Asked again once the lesson is over: somebody may be typing by then.
  if (standsBack && openKey !== null) setOpenKey(null);
  const runKey = useChatMigrationRun(standsBack ? null : onShown);
  const progress = useChatMigrationState().running?.progress ?? null;
  return (
    <ChatMigrationProgressWindowView
      open={runKey !== null && openKey === runKey}
      progress={progress}
      onClose={() => {
        if (runKey !== null) closedRuns.add(runKey);
        setOpenKey(null);
      }}
    />
  );
}

/** Whether the host has a word on the migration lesson, or it is open. */
function useLessonStands(): boolean {
  const hasWord = useCountedMigrationLesson() !== null;
  return useHasOpenLesson() || hasWord;
}

/** The window itself, with no reads of its own. */
export function ChatMigrationProgressWindowView(props: {
  readonly open: boolean;
  /** How many of the task's old chats are updated so far, when the host says. */
  readonly progress: ChatMigrationProgress | null;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent data-testid="chat-migration-progress-window">
        <DialogHeader>
          <DialogTitle>Updating this task&apos;s chats</DialogTitle>
          <DialogDescription className="flex items-center gap-2">
            <AgentSpinningDots
              className="shrink-0"
              testId={undefined}
              variant={undefined}
            />
            <span>
              {TASK_CHATS_UPDATING_SENTENCE}{" "}
              {props.progress === null
                ? null
                : `${chatMigrationProgressLine(props.progress)} `}
              {TASK_STILL_USABLE_COPY}
            </span>
          </DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>
  );
}
