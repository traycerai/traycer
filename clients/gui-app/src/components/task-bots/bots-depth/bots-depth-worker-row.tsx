import type { MouseEvent, ReactNode } from "react";
import { Archive } from "lucide-react";
import { ChatRowIdleTime } from "@/components/epic-canvas/sidebar/chat-row-status-marks";
import {
  FailedIcon,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { useThreadDisplayTitle } from "@/components/task-bots/task-panel/use-thread-display-title";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { cn } from "@/lib/utils";
import {
  workerStateOf,
  type DepthRow,
  type ListedWorker,
} from "./bots-depth-model";

/** One worker: its mark and name, the row it is under where that is not the selected one, when it was last active, and its state's mark. */
export function WorkerRow(props: {
  readonly epicId: string;
  readonly worker: ListedWorker;
  /** Whether to name the thread it was started under. */
  readonly named: boolean;
  readonly activity: EpicAgentActivity;
  readonly failures: ReadonlyMap<string, boolean>;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}): ReactNode {
  const { worker } = props;
  const move = useChatRowMove(props.epicId, worker.chat.id);
  const { setNodeRef, onPointerDown, cursorClass, isDragging } =
    useTaskChatNameDrag({
      chatId: worker.chat.id,
      hostId: worker.chat.hostId,
      jump: null,
    });
  const state =
    move?.state.activity ??
    (worker.archived
      ? "archived"
      : workerStateOf(worker.chat, props.activity, props.failures));
  return (
    <button
      type="button"
      data-testid="bots-depth-worker"
      ref={setNodeRef}
      className={cn(
        "flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-0.5 text-start text-ui-xs outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11",
        cursorClass,
        isDragging && "opacity-60",
      )}
      onPointerDown={onPointerDown}
      onClick={props.onOpen}
      onAuxClick={(event) => {
        if (event.button === 1) props.onOpen(event);
      }}
    >
      <WorkerMark className="size-3.5" />
      <span className="min-w-0 flex-1 truncate">{worker.title}</span>
      {props.named ? <UnderThread row={worker.row} /> : null}
      {state === "working" ? null : (
        <ChatRowIdleTime
          updatedAt={worker.chat.archivedAt ?? worker.chat.updatedAt}
        />
      )}
      {state === "working" ? (
        <>
          <WorkingDots />
          <span className="sr-only">{move?.activity.word ?? "Working"}</span>
        </>
      ) : null}
      {state === "waiting" ? (
        <StatusGlyph
          status="background"
          className="size-3.5"
          testId={undefined}
          label="Waiting"
        />
      ) : null}
      {state === "failed" ? (
        <>
          <FailedIcon />
          <span className="sr-only">Failed</span>
        </>
      ) : null}
      {state === "archived" ? (
        <>
          <Archive
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="sr-only">Archived</span>
        </>
      ) : null}
    </button>
  );
}

function UnderThread(props: { readonly row: DepthRow }): ReactNode {
  const title = useThreadDisplayTitle(props.row.chat);
  return (
    <span className="max-w-24 min-w-0 truncate text-muted-foreground">
      {title}
    </span>
  );
}
