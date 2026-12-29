import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { Archive, PanelRightClose } from "lucide-react";
import { ChatRowIdleTime } from "@/components/epic-canvas/sidebar/chat-row-status-marks";
import {
  FailedIcon,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { RowWorkers } from "@/components/task-bots/task-panel/task-bots-model";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { useThreadDisplayTitle } from "@/components/task-bots/task-panel/use-thread-display-title";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import {
  filteredWorkers,
  sortedWorkers,
  treeWorkers,
  workerStateOf,
  type DepthRow,
  type ListedWorker,
  type WorkerFilter,
  type WorkerSort,
} from "./bots-depth-model";
import type { OpenWorkerTile } from "./use-open-worker-tile";

/** How many workers the list shows at once; a factory row holds hundreds. */
const PAGE_SIZE = 50;

const FILTERS: ReadonlyArray<{
  readonly filter: WorkerFilter;
  readonly label: string;
}> = [
  { filter: "all", label: "All" },
  { filter: "active", label: "Active" },
  { filter: "archived", label: "Archived" },
];

const SORTS: ReadonlyArray<{
  readonly sort: WorkerSort;
  readonly label: string;
}> = [
  { sort: "status", label: "Active first" },
  { sort: "recent", label: "Last active" },
  { sort: "name", label: "Name" },
];

function isWorkerSort(value: string): value is WorkerSort {
  return SORTS.some((option) => option.sort === value);
}

/**
 * The workers of the selected row and the rows under it, beside the drawing
 * until the person folds the list away,
 * cut by a filter and a search of their names, in the order the person picks:
 * live ones then archived ones until they pick another.
 */
export function BotsDepthWorkers(props: {
  readonly epicId: string;
  readonly rows: ReadonlyArray<DepthRow>;
  readonly selected: DepthRow;
  /** The selected row first, then the rows under it. */
  readonly tree: ReadonlyArray<DepthRow>;
  readonly workers: ReadonlyMap<string, RowWorkers>;
  readonly activity: EpicAgentActivity;
  readonly failures: ReadonlyMap<string, boolean>;
  readonly filter: WorkerFilter;
  readonly onFilterChange: (filter: WorkerFilter) => void;
  readonly onOpenWorker: OpenWorkerTile;
  readonly onFold: () => void;
}): ReactNode {
  const { selected, tree, filter } = props;
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<WorkerSort>("status");
  const all = useMemo(
    () => treeWorkers(tree, props.workers),
    [tree, props.workers],
  );
  const shown = useMemo(
    () => sortedWorkers(filteredWorkers(all, filter, query), sort),
    [all, filter, query, sort],
  );
  const archived = all.filter((worker) => worker.archived).length;
  const counts: Readonly<Record<WorkerFilter, number>> = {
    all: all.length,
    active: all.length - archived,
    archived,
  };
  // A worker archived or finished while the list is open can empty its page.
  const lastPage = Math.max(0, Math.ceil(shown.length / PAGE_SIZE) - 1);
  const at = Math.min(page, lastPage);
  const from = at * PAGE_SIZE;
  const to = Math.min(shown.length, from + PAGE_SIZE);
  return (
    <aside
      className="flex max-h-full min-h-0 min-w-0 flex-[0_1_18rem] flex-col gap-2 border-s border-border p-3"
      data-testid="bots-depth-workers"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui-xs tracking-wider text-muted-foreground uppercase">
          Workers
        </span>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Hide workers list"
          data-testid="bots-depth-workers-fold"
          onClick={props.onFold}
        >
          <PanelRightClose aria-hidden />
        </Button>
      </div>
      <RowPath rows={props.rows} row={selected} />
      <div className="flex flex-wrap gap-1" role="group" aria-label="Show">
        {FILTERS.map((option) => (
          <Button
            key={option.filter}
            type="button"
            size="pill"
            variant="ghost"
            aria-pressed={option.filter === filter}
            onClick={() => {
              props.onFilterChange(option.filter);
              setPage(0);
            }}
          >
            {option.label}
            <span className="text-muted-foreground tabular-nums">
              {String(counts[option.filter])}
            </span>
          </Button>
        ))}
      </div>
      <Input
        type="search"
        size="xs"
        aria-label="Search workers"
        placeholder="Search by name"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setPage(0);
        }}
      />
      <Select
        value={sort}
        onValueChange={(value) => {
          if (!isWorkerSort(value)) return;
          setSort(value);
          setPage(0);
        }}
      >
        <SelectTrigger
          size="xs"
          aria-label="Sort workers"
          data-testid="bots-depth-sort"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SORTS.map((option) => (
            <SelectItem key={option.sort} value={option.sort}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {shown.length === 0 ? (
        <p className="text-ui-xs text-muted-foreground">
          No worker here matches.
        </p>
      ) : (
        <>
          <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {shown.slice(from, to).map((worker) => (
              <li key={worker.chat.id}>
                <WorkerRow
                  epicId={props.epicId}
                  worker={worker}
                  named={worker.row.id !== selected.id}
                  activity={props.activity}
                  failures={props.failures}
                  onOpen={(event) => props.onOpenWorker(worker.chat, event)}
                />
              </li>
            ))}
          </ul>
          {shown.length <= PAGE_SIZE ? null : (
            <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={at === 0}
                onClick={() => setPage(at - 1)}
              >
                Previous
              </Button>
              <span className="tabular-nums">
                {`${String(from + 1)}–${String(to)} of ${String(shown.length)}`}
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={at === lastPage}
                onClick={() => setPage(at + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </aside>
  );
}

/** The selected row's place: its bot, then each thread down to it, as the dashboard names an agent. */
function RowPath(props: {
  readonly rows: ReadonlyArray<DepthRow>;
  readonly row: DepthRow;
}): ReactNode {
  const path: DepthRow[] = [];
  const byId = new Map(props.rows.map((row) => [row.id, row]));
  let at: DepthRow | undefined = props.row;
  while (at !== undefined) {
    path.unshift(at);
    at = at.parentId === null ? undefined : byId.get(at.parentId);
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-ui-sm">
      {path.map((row, index) => {
        const last = index === path.length - 1;
        return (
          <span
            key={row.id}
            className={
              last
                ? "flex min-w-0 items-center gap-1.5 font-medium text-foreground"
                : "flex min-w-0 items-center gap-1.5 text-muted-foreground"
            }
          >
            {row.kind === "bot" ? (
              <BotName row={row} />
            ) : (
              <ThreadName row={row} />
            )}
            {last ? null : <span aria-hidden>›</span>}
          </span>
        );
      })}
    </div>
  );
}

function BotName(props: { readonly row: DepthRow }): ReactNode {
  const { chat } = props.row;
  return (
    <>
      <BotMascot
        chatId={chat.id}
        appearance={chat.appearance ?? null}
        taskId={null}
      />
      <span className="min-w-0 truncate">
        {displayTitle(chat.title, "bot")}
      </span>
    </>
  );
}

function ThreadName(props: { readonly row: DepthRow }): ReactNode {
  const title = useThreadDisplayTitle(props.row.chat);
  return (
    <>
      <ThreadMark className="size-3.5" />
      <span className="min-w-0 truncate">{title}</span>
    </>
  );
}

/** One worker: its mark and name, the row it is under where that is not the selected one, when it was last active, and its state's mark. */
function WorkerRow(props: {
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
