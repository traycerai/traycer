import { useMemo, useState, type ReactNode } from "react";
import { PanelRightClose } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { RowWorkers } from "@/components/task-bots/task-panel/task-bots-model";
import { useThreadDisplayTitle } from "@/components/task-bots/task-panel/use-thread-display-title";
import { ThreadMark } from "@/components/task-bots/thread-mark";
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
import {
  filteredWorkers,
  sortedWorkers,
  treeWorkers,
  type DepthRow,
  type WorkerFilter,
  type WorkerSort,
} from "./bots-depth-model";
import { WorkerRow } from "./bots-depth-worker-row";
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
 * The workers of the selected row and the rows under it, beside the drawing or the tree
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
