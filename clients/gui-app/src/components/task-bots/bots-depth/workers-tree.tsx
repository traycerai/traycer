import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { RowWorkers } from "@/components/task-bots/task-panel/task-bots-model";
import {
  PanelListFailure,
  PanelLoadingRows,
} from "@/components/task-bots/task-panel/task-panel-parts";
import type { BotListStatus } from "@/components/task-bots/task-panel/task-rail-context";
import { useThreadDisplayTitle } from "@/components/task-bots/task-panel/use-thread-display-title";
import { Button } from "@/components/ui/button";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import {
  rowTree,
  workerBranches,
  type DepthRow,
  type WorkerBranch,
} from "./bots-depth-model";
import { BotRowBody, ThreadRowBody } from "./bots-depth-row-body";
import { WorkerRow } from "./bots-depth-worker-row";
import type { OpenWorkerTile } from "./use-open-worker-tile";

/** How many archived workers a row shows at first, and how many more a press adds. */
const ARCHIVED_STEP = 50;

interface WorkersTreeProps {
  readonly epicId: string;
  readonly rows: ReadonlyArray<DepthRow>;
  readonly workers: ReadonlyMap<string, RowWorkers>;
  readonly activity: EpicAgentActivity;
  readonly failures: ReadonlyMap<string, boolean>;
  /** How many bots the heading counts; `null` until that is known. */
  readonly count: number | null;
  /** What stands in for the rows while none can be drawn; `null` once one can. */
  readonly emptyStatus: BotListStatus | null;
  readonly selectedId: string | null;
  /**
   * The parts the person folded or unfolded, by chat id, or by
   * {@link archivedPart} for a row's archived workers. Every part starts
   * unfolded but the archived workers.
   */
  readonly toggled: ReadonlySet<string>;
  readonly onToggle: (part: string) => void;
  readonly onSelect: (rowId: string | null) => void;
  readonly onOpenWorker: OpenWorkerTile;
}

function archivedPart(rowId: string): string {
  return `archived:${rowId}`;
}

/**
 * A task's bots as one tree: under each bot or thread the workers it started,
 * each with its own workers under it, then the archived ones behind their
 * count, then the threads.
 */
export function WorkersTree(props: WorkersTreeProps): ReactNode {
  const { count, emptyStatus } = props;
  return (
    <div
      className="h-full min-h-0 min-w-0 flex-[1_1_24rem] overflow-auto p-3"
      data-testid="workers-tree"
    >
      <div className="max-w-3xl">
        <div className="flex h-7 items-center gap-1.5 px-2 text-ui-xs tracking-wider text-muted-foreground uppercase">
          <span>Bots</span>
          {count === null ? null : (
            <span className="tracking-normal tabular-nums">
              {String(count)}
            </span>
          )}
        </div>
        {emptyStatus === "pending" ? <PanelLoadingRows /> : null}
        {emptyStatus === "failed" ? <PanelListFailure list="bots" /> : null}
        <ul aria-label="Bots" className="flex flex-col gap-1">
          {props.rows
            .filter((row) => row.parentId === null)
            .map((row) => (
              <TreeRow key={row.id} tree={props} row={row} />
            ))}
        </ul>
      </div>
    </div>
  );
}

/** A bot or a thread, and everything under it. */
function TreeRow(props: {
  readonly tree: WorkersTreeProps;
  readonly row: DepthRow;
}): ReactNode {
  const { tree, row } = props;
  const { rows, workers } = tree;
  const threadTitle = useThreadDisplayTitle(row.chat);
  const own = workers.get(row.id);
  const live = useMemo(
    () => workerBranches(row, own?.live ?? [], false),
    [row, own],
  );
  const archived = useMemo(
    () => workerBranches(row, own?.archived ?? [], true),
    [row, own],
  );
  const threads = rows.filter((other) => other.parentId === row.id);
  const holds = live.length + archived.length + threads.length > 0;
  const open = holds && !tree.toggled.has(row.id);
  const selected = row.id === tree.selectedId;
  return (
    <TreeItem
      name={
        row.kind === "bot" ? displayTitle(row.chat.title, "bot") : threadTitle
      }
      nested={row.parentId !== null}
      open={holds ? open : null}
      onToggle={() => tree.onToggle(row.id)}
      hidden={rowTree(rows, row.id).reduce(
        (sum, { id }) => sum + (workers.get(id)?.live.length ?? 0),
        0,
      )}
      line={
        <button
          type="button"
          aria-pressed={selected}
          data-testid="workers-tree-row"
          data-row-id={row.id}
          className={cn(
            "flex min-w-40 flex-1 cursor-pointer items-center px-2 text-start outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
            row.kind === "bot"
              ? "min-h-11 gap-2.5 rounded-lg"
              : "min-h-7 gap-2 rounded-md text-ui-xs pointer-coarse:min-h-11",
            selected && "bg-foreground/6",
          )}
          onClick={() => tree.onSelect(selected ? null : row.id)}
        >
          {row.thread === null ? (
            <BotRowBody row={row} epicId={tree.epicId} />
          ) : (
            <ThreadRowBody epicId={tree.epicId} row={row} thread={row.thread} />
          )}
        </button>
      }
    >
      {live.map((branch) => (
        <TreeWorker key={branch.worker.chat.id} tree={tree} branch={branch} />
      ))}
      {archived.length === 0 ? null : (
        <ArchivedWorkers
          tree={tree}
          part={archivedPart(row.id)}
          count={own?.archived.length ?? 0}
          branches={archived}
        />
      )}
      {threads.map((thread) => (
        <TreeRow key={thread.id} tree={tree} row={thread} />
      ))}
    </TreeItem>
  );
}

/** A worker, and the workers it started under it. */
function TreeWorker(props: {
  readonly tree: WorkersTreeProps;
  readonly branch: WorkerBranch;
}): ReactNode {
  const { tree, branch } = props;
  const { worker, workers } = branch;
  return (
    <TreeItem
      name={worker.title}
      nested
      open={workers.length === 0 ? null : !tree.toggled.has(worker.chat.id)}
      onToggle={() => tree.onToggle(worker.chat.id)}
      hidden={branchSize(branch) - 1}
      line={
        <div className="min-w-40 flex-1">
          <WorkerRow
            epicId={tree.epicId}
            worker={worker}
            named={false}
            activity={tree.activity}
            failures={tree.failures}
            onOpen={(event) => tree.onOpenWorker(worker.chat, event)}
          />
        </div>
      }
    >
      {workers.map((under) => (
        <TreeWorker key={under.worker.chat.id} tree={tree} branch={under} />
      ))}
    </TreeItem>
  );
}

function branchSize(branch: WorkerBranch): number {
  return branch.workers.reduce((sum, under) => sum + branchSize(under), 1);
}

/** A row's archived workers, behind their count until it is pressed. */
function ArchivedWorkers(props: {
  readonly tree: WorkersTreeProps;
  readonly part: string;
  readonly count: number;
  readonly branches: ReadonlyArray<WorkerBranch>;
}): ReactNode {
  const { tree, part, branches } = props;
  const [limit, setLimit] = useState(ARCHIVED_STEP);
  const open = tree.toggled.has(part);
  const left = branches.length - limit;
  return (
    <li className="relative">
      <Elbow leaf={false} />
      <button
        type="button"
        aria-expanded={open}
        data-testid="workers-tree-archived"
        className="flex min-h-7 cursor-pointer items-center gap-1 rounded-md pe-2 text-ui-xs text-muted-foreground outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
        onClick={() => tree.onToggle(part)}
      >
        <FoldMark open={open} />
        <span className="tabular-nums">{`${String(props.count)} archived`}</span>
      </button>
      {open ? (
        <ul className="ps-5">
          {branches.slice(0, limit).map((branch) => (
            <TreeWorker
              key={branch.worker.chat.id}
              tree={tree}
              branch={branch}
            />
          ))}
          {left <= 0 ? null : (
            <li className="relative">
              <Elbow leaf={false} />
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setLimit(limit + ARCHIVED_STEP)}
              >
                {`Show ${String(Math.min(left, ARCHIVED_STEP))} more`}
              </Button>
            </li>
          )}
        </ul>
      ) : null}
    </li>
  );
}

/** One line of the tree with its fold control, and what is under it. */
function TreeItem(props: {
  readonly name: string;
  /** Whether it hangs under another line, by an elbow. */
  readonly nested: boolean;
  /** `null` where nothing is under it. */
  readonly open: boolean | null;
  readonly onToggle: () => void;
  /** How many workers folding it hides, archived ones aside. */
  readonly hidden: number;
  readonly line: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { open } = props;
  return (
    <li className="relative">
      {props.nested ? <Elbow leaf={open === null} /> : null}
      <div className="flex items-center">
        {open === null ? (
          <span className="w-5 shrink-0" />
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`Under ${props.name}`}
            data-testid="workers-tree-fold"
            className="flex h-7 shrink-0 cursor-pointer items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11"
            onClick={props.onToggle}
          >
            <FoldMark open={open} />
          </button>
        )}
        {props.line}
        {open === false && props.hidden > 0 ? (
          <span className="shrink-0 px-2 text-ui-xs text-muted-foreground tabular-nums">
            {props.hidden === 1
              ? "1 worker"
              : `${String(props.hidden)} workers`}
          </span>
        ) : null}
      </div>
      {open === true ? <ul className="ps-5">{props.children}</ul> : null}
    </li>
  );
}

function FoldMark(props: { readonly open: boolean }): ReactNode {
  return (
    <span className="flex w-5 shrink-0 justify-center">
      <ChevronRight
        aria-hidden
        className={cn(
          "size-3.5 transition-transform motion-reduce:transition-none",
          props.open ? "rotate-90" : "rtl:rotate-180",
        )}
      />
    </span>
  );
}

/**
 * Joins a line to the one it is under: down from its fold control, and on to
 * the next line under the same one. A line with no fold control of its own is
 * reached across the room that control would take.
 */
function Elbow(props: { readonly leaf: boolean }): ReactNode {
  return (
    <>
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute -start-2.5 top-0 h-3.5 rounded-es-md border-s-[1.5px] border-b-[1.5px] border-border pointer-coarse:h-5.5",
          props.leaf ? "w-7" : "w-2.5",
        )}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 -start-2.5 border-s-[1.5px] border-border [li:last-child>&]:hidden"
      />
    </>
  );
}
