import { useId, type MouseEvent, type ReactNode } from "react";
import { Archive } from "lucide-react";
import { ChatRowIdleTime } from "@/components/epic-canvas/sidebar/chat-row-status-marks";
import {
  FailedIcon,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import {
  PanelNeedsYouDot,
  PanelRowTooltip,
} from "@/components/task-bots/task-panel/task-panel-parts";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { needsYouAsk } from "@/components/task-bots/task-panel/task-thread-state";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { useThreadDisplayTitle } from "@/components/task-bots/task-panel/use-thread-display-title";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { cn } from "@/lib/utils";
import {
  workerStateOf,
  type DepthRow,
  type WorkerState,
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
  return (
    <WorkerRowBody
      epicId={props.epicId}
      worker={props.worker}
      state={workerStateOf(props.worker.chat, props.activity, props.failures)}
      parent={props.named ? props.worker.row : null}
      onOpen={props.onOpen}
      panel={null}
    />
  );
}

function workerButtonAttributes(panel: boolean, stateId: string) {
  return panel
    ? {
        "aria-describedby": stateId,
        "data-slot": "panel-worker-open",
        "data-testid": "task-panel-worker-row",
      }
    : { "data-testid": "bots-depth-worker" };
}

export function WorkerRowBody(props: {
  readonly epicId: string;
  readonly worker: Pick<ListedWorker, "chat" | "title" | "archived">;
  readonly state: WorkerState;
  readonly parent: DepthRow | null;
  readonly onOpen: ((event: MouseEvent<HTMLButtonElement>) => void) | null;
  readonly panel: {
    arrow: ReactNode;
    needsYou: NeedsYouReason | undefined;
    renderSummary: (state: WorkerState | "archived") => ReactNode;
    key: string;
    /** The row's "…": the room it takes at the row's end, `null` with none. */
    menuRoom: string | null;
    /** The class its time label gives way to the "…" with, if it does. */
    timeYields: string | undefined;
  } | null;
}) {
  const { worker, panel, onOpen } = props;
  const stateId = useId();
  const offer = useBuyingOffer();
  const { state, moving } = useDrawnWorkerState(
    props.epicId,
    worker,
    props.state,
  );
  const { setNodeRef, onPointerDown, cursorClass, isDragging } =
    useTaskChatNameDrag({
      chatId: onOpen ? worker.chat.id : null,
      ...(panel ? { rowKey: panel.key } : {}),
      hostId: worker.chat.hostId,
      jump: null,
    });
  const marks = (
    <WorkerMarks
      state={state}
      chat={worker.chat}
      moving={moving}
      timeYields={panel?.timeYields}
    />
  );
  const button = (
    <button
      type="button"
      {...workerButtonAttributes(panel !== null, stateId)}
      data-chat-id={worker.chat.id}
      disabled={onOpen === null}
      ref={setNodeRef}
      className={cn(
        "flex min-w-0 items-center gap-2 text-start outline-none",
        panel
          ? "before:absolute before:inset-0 before:rounded-md focus-visible:before:ring-2 focus-visible:before:ring-ring"
          : "min-h-7 w-full rounded-md px-2 py-0.5 text-ui-xs hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11",
        onOpen && "cursor-pointer",
        cursorClass,
        isDragging && "opacity-60",
      )}
      onPointerDown={onPointerDown}
      onClick={onOpen ?? undefined}
      onAuxClick={(event) => {
        if (event.button === 1) onOpen?.(event);
      }}
    >
      <WorkerMark className="size-3.5" />
      <span className={cn("min-w-0 truncate", !panel && "flex-1")}>
        {worker.title}
      </span>
      {props.parent ? <UnderThread row={props.parent} /> : null}
      {panel ? null : marks}
    </button>
  );
  if (!panel) return button;
  return (
    <div
      className={cn(
        "relative flex min-h-7 min-w-0 flex-1 items-center gap-1 rounded-md px-2 text-ui-xs",
        panel.menuRoom,
        worker.archived ? "text-muted-foreground" : "text-foreground/75",
        onOpen && "hover:bg-foreground/6",
      )}
    >
      <PanelRowTooltip
        describe
        label={
          panel.needsYou
            ? `Needs you: ${needsYouAsk(panel.needsYou, offer)}`
            : null
        }
      >
        {button}
      </PanelRowTooltip>
      {panel.arrow}
      <span className="ms-auto flex shrink-0 items-center gap-1">
        <span id={stateId} className="contents">
          {marks}
        </span>
        {panel.needsYou ? <PanelNeedsYouDot reason={panel.needsYou} /> : null}
        {panel.renderSummary(state)}
      </span>
    </div>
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

function WorkerMarks({
  state,
  chat,
  moving,
  timeYields,
}: {
  state: WorkerState | "archived";
  chat: ListedWorker["chat"];
  moving: string | undefined;
  timeYields: string | undefined;
}) {
  const time = (
    <ChatRowIdleTime updatedAt={chat.archivedAt ?? chat.updatedAt} />
  );
  return (
    <>
      {state === "working" || timeYields !== undefined ? null : time}
      {state !== "working" && timeYields !== undefined ? (
        <span className={timeYields}>{time}</span>
      ) : null}
      {state === "working" ? (
        <>
          <WorkingDots />
          <span className="sr-only">{moving ?? "Working"}</span>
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
    </>
  );
}

function useDrawnWorkerState(
  epicId: string,
  worker: Pick<ListedWorker, "chat" | "archived">,
  state: WorkerState,
) {
  const move = useChatRowMove(epicId, worker.chat.id);
  const activity: WorkerState | "archived" = worker.archived
    ? "archived"
    : state;
  return {
    state: move?.state.activity ?? activity,
    moving: move?.activity.word,
  };
}
