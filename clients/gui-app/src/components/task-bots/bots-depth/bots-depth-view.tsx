import {
  use,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { PanelRightOpen } from "lucide-react";
import { SettingsSegmentedControl } from "@/components/settings/controls/settings-segmented-control";
import { TaskChatIndicatorScope } from "@/components/task-bots/task-panel/task-chat-indicator-scope";
import {
  workersByRow,
  type RowWorkers,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  PanelListFailure,
  PanelLoadingRows,
} from "@/components/task-bots/task-panel/task-panel-parts";
import {
  BotListStatusContext,
  useBotListPresentation,
  type BotListStatus,
} from "@/components/task-bots/task-panel/task-rail-context";
import { useBotListStatus } from "@/components/task-bots/task-panel/use-bot-list-status";
import {
  useOpenTaskBotSummaries,
  useOpenTaskChatRows,
  useOpenTaskHoldings,
  useTaskChatFailures,
} from "@/components/task-bots/task-panel/use-task-bots";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { Button } from "@/components/ui/button";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import {
  useWorkersViewStore,
  type WorkersShape,
} from "@/stores/task-bots/workers-view-store";
import {
  depthLane,
  depthRows,
  drawingBox,
  FRONT_WIDTH,
  frontFaceMatrix,
  HEADING_HEIGHT,
  laneDepths,
  rowTree,
  sideFaceMatrix,
  SLAB_DEPTH,
  THREAD_INDENT_LEVELS,
  THREAD_LEVEL_INDENT,
  topFaceMatrix,
  workerStateOf,
  type DepthLane,
  type DepthRow,
  type LaneDepths,
  type WorkerFilter,
  type WorkerState,
} from "./bots-depth-model";
import { BotRowBody, ThreadRowBody } from "./bots-depth-row-body";
import { BotsDepthWorkers } from "./bots-depth-workers";
import { useOpenWorkerTile, type OpenWorkerTile } from "./use-open-worker-tile";
import { WorkersTree } from "./workers-tree";

const NO_WORKERS: RowWorkers = { live: [], archived: [] };

const SHAPES: ReadonlyArray<{
  readonly value: WorkersShape;
  readonly label: string;
}> = [
  { value: "3d", label: "3D" },
  { value: "2d", label: "2D" },
];

/** A worker's block seen from the side, where its name is read. */
const SIDE_TONE: Readonly<Record<WorkerState, string>> = {
  working: "bg-success/25 motion-safe:animate-pulse",
  waiting: "bg-info/25",
  failed: "bg-destructive/25",
  idle: "bg-foreground/8",
};

/** The same block seen from above, a step stronger so the two faces read apart. */
const TOP_TONE: Readonly<Record<WorkerState, string>> = {
  working: "bg-success/45 motion-safe:animate-pulse",
  waiting: "bg-info/45",
  failed: "bg-destructive/45",
  idle: "bg-foreground/14",
};

/** A block standing for a count of workers: fine lines, one per slice. */
const SIDE_HATCH =
  "repeating-linear-gradient(90deg, var(--border) 0 1px, transparent 1px 4px)";
const TOP_HATCH =
  "repeating-linear-gradient(0deg, var(--border) 0 1px, transparent 1px 4px)";

/**
 * A task's bots and threads with the workers under them, in the shape the
 * person last picked: the Bots list drawn as the front of a block, each row's
 * workers running back from it, or one tree. The selected row's workers are
 * listed beside either.
 */
export function BotsDepthView(props: {
  readonly epicId: string;
  readonly viewTabId: string;
}): ReactNode {
  const chats = useOpenTaskChatRows();
  // The drawing uses this task's chat records only, without the teammate list.
  const status = useBotListStatus({ teammates: "complete" });
  return (
    <TaskChatIndicatorScope epicId={props.epicId} chats={chats}>
      <BotListStatusContext value={status}>
        <BotsDepthBody
          epicId={props.epicId}
          viewTabId={props.viewTabId}
          chats={chats}
        />
      </BotListStatusContext>
    </TaskChatIndicatorScope>
  );
}

function BotsDepthBody(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly chats: ReadonlyArray<TaskChatRow>;
}): ReactNode {
  const { epicId, chats } = props;
  const openWorker = useOpenWorkerTile(epicId, props.viewTabId);
  const { uncheckedChatIds } = useOpenTaskHoldings();
  const activity = useEpicAgentActivity(epicId);
  const failures = useTaskChatFailures(epicId, chats);
  const summaries = useOpenTaskBotSummaries(epicId);
  const status = use(BotListStatusContext);
  const { count, pending } = useBotListPresentation({
    epicId,
    tabId: props.viewTabId,
    first: summaries.at(0)?.chat.id,
    rowCount: summaries.length,
  });
  const order = useTaskBotOrder(epicId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<WorkerFilter>("all");
  const [listFolded, setListFolded] = useState(false);
  // Kept here, so the tree is as the person left it after a look at the drawing.
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const shape = useWorkersViewStore((state) => state.shape);
  const setShape = useWorkersViewStore((state) => state.setShape);

  const { rows, height } = useMemo(
    () =>
      depthRows(
        pending ? [] : ownBotsInOrder(summaries, (bot) => bot.chat.id, order),
      ),
    [pending, summaries, order],
  );
  // The panel can show the first bot during Send. This view draws only
  // recorded rows, so after the first-chat hold it still needs the list status.
  const awaitingRows = count === null && rows.length === 0;
  const emptyStatus = pending ? "pending" : status;
  const workers = useMemo(
    () =>
      workersByRow({
        rowIds: rows.map((row) => row.id),
        chats,
        uncheckedChatIds,
      }),
    [rows, chats, uncheckedChatIds],
  );
  const selected = rows.find((row) => row.id === selectedId) ?? null;
  const tree = useMemo(
    () => (selected === null ? [] : rowTree(rows, selected.id)),
    [rows, selected],
  );
  const toggle = (part: string): void => {
    setToggled((before) => {
      const next = new Set(before);
      if (!next.delete(part)) next.add(part);
      return next;
    });
  };
  const select = (rowId: string | null, next: WorkerFilter): void => {
    setSelectedId(rowId);
    setFilter(next);
    setListFolded(false);
  };

  return (
    <div
      className="flex size-full min-h-0 flex-col bg-background"
      data-testid="bots-depth-view"
    >
      <div className="flex shrink-0 items-center gap-2 px-3 pt-2">
        <SettingsSegmentedControl
          value={shape}
          options={SHAPES}
          onChange={setShape}
          ariaLabel="Show workers in"
          disabled={false}
        />
        {selected !== null && listFolded ? (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="ms-auto"
            aria-label="Show workers list"
            data-testid="bots-depth-workers-unfold"
            onClick={() => setListFolded(false)}
          >
            <PanelRightOpen aria-hidden />
          </Button>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1 flex-wrap overflow-auto">
        {shape === "2d" ? (
          <WorkersTree
            epicId={epicId}
            rows={rows}
            workers={workers}
            activity={activity}
            failures={failures}
            count={count}
            emptyStatus={awaitingRows ? emptyStatus : null}
            selectedId={selectedId}
            toggled={toggled}
            onToggle={toggle}
            onSelect={(rowId) => select(rowId, "all")}
            onOpenWorker={openWorker}
          />
        ) : (
          <WorkersDrawing
            epicId={epicId}
            rows={rows}
            height={height}
            workers={workers}
            activity={activity}
            failures={failures}
            count={count}
            emptyStatus={awaitingRows ? emptyStatus : null}
            selectedId={selectedId}
            tree={tree}
            filter={filter}
            onSelect={select}
            onOpenWorker={openWorker}
          />
        )}
        {selected !== null && !listFolded ? (
          <BotsDepthWorkers
            epicId={epicId}
            // A new row starts its list over: the search, the page.
            key={selected.id}
            rows={rows}
            selected={selected}
            tree={tree}
            workers={workers}
            activity={activity}
            failures={failures}
            filter={filter}
            onFilterChange={setFilter}
            onOpenWorker={openWorker}
            onFold={() => setListFolded(true)}
          />
        ) : null}
      </div>
    </div>
  );
}

/** The Bots list as the front of a block, each row's lane of workers behind it. */
function WorkersDrawing(props: {
  readonly epicId: string;
  readonly rows: ReadonlyArray<DepthRow>;
  /** The front face's height. */
  readonly height: number;
  readonly workers: ReadonlyMap<string, RowWorkers>;
  readonly activity: EpicAgentActivity;
  readonly failures: ReadonlyMap<string, boolean>;
  /** How many bots the heading counts; `null` until that is known. */
  readonly count: number | null;
  /** What stands in for the rows while none can be drawn; `null` once one can. */
  readonly emptyStatus: BotListStatus | null;
  readonly selectedId: string | null;
  /** The selected row and the rows under it, whose lanes are open. */
  readonly tree: ReadonlyArray<DepthRow>;
  readonly filter: WorkerFilter;
  readonly onSelect: (rowId: string | null, filter: WorkerFilter) => void;
  readonly onOpenWorker: OpenWorkerTile;
}): ReactNode {
  const { epicId, rows, height, workers, activity, failures } = props;
  const { selectedId, tree, filter, emptyStatus } = props;
  const openIds = new Set(tree.map((row) => row.id));
  const lanes = rows.map((row) => {
    const lane = depthLane(workers.get(row.id) ?? NO_WORKERS);
    return { row, lane, depths: laneDepths(lane, openIds.has(row.id)) };
  });
  // Sized for every lane open, so selecting a row moves nothing but its lanes.
  const box = drawingBox(
    height,
    lanes.map(({ row, lane }) => ({
      top: row.top,
      depth: laneDepths(lane, true).total,
    })),
  );
  // The room kept above the list for lanes that are not open is scrolled out
  // of sight, so the list starts at the top of the tile and stays there.
  const spare =
    box.lift -
    drawingBox(
      height,
      lanes.map(({ row, lane }) => ({
        top: row.top,
        depth: laneDepths(lane, false).total,
      })),
    ).lift;
  const drawingRef = useRef<HTMLDivElement>(null);
  const scrolledSpare = useRef(0);
  useLayoutEffect(() => {
    const drawing = drawingRef.current;
    if (drawing === null) return;
    drawing.scrollTop += spare - scrolledSpare.current;
    scrolledSpare.current = spare;
  }, [spare]);

  return (
    <div
      // Without its own scroll anchoring: the browser would move the scroll
      // as a lane grows, and the list stays put.
      className="h-full min-h-0 min-w-0 flex-[1_1_24rem] overflow-auto p-4 [overflow-anchor:none]"
      data-testid="bots-depth-drawing"
      ref={drawingRef}
    >
      <div
        // Room below, so the room above can always be scrolled away.
        className="relative min-h-[calc(100%+var(--spare))]"
        style={
          {
            width: box.width,
            height: box.height,
            "--spare": `${String(spare)}px`,
          } as CSSProperties
        }
      >
        {
          // Lowest row first, so a row's lane covers the lane of the row
          // below it where the two meet.
          lanes.toReversed().map(({ row, lane, depths }) => (
            <RowLane
              key={row.id}
              row={row}
              lane={lane}
              depths={depths}
              lift={box.lift}
              open={openIds.has(row.id)}
              dimmed={selectedId !== null && !openIds.has(row.id)}
              archivedListed={selectedId === row.id && filter === "archived"}
              activity={activity}
              failures={failures}
              onOpen={() => props.onSelect(row.id, "all")}
              onOpenWorker={props.onOpenWorker}
              onListArchived={() => props.onSelect(row.id, "archived")}
            />
          ))
        }
        <div
          className="absolute top-0 left-0 origin-top-left border border-border bg-background"
          style={{
            width: FRONT_WIDTH,
            height: emptyStatus === null ? height : undefined,
            transform: frontFaceMatrix(box.lift),
          }}
        >
          <div
            className="flex items-center gap-1.5 px-2 text-ui-xs tracking-wider text-muted-foreground uppercase"
            style={{ height: HEADING_HEIGHT }}
          >
            <span>Bots</span>
            {props.count === null ? null : (
              <span className="tracking-normal tabular-nums">
                {String(props.count)}
              </span>
            )}
          </div>
          {emptyStatus === "pending" ? <PanelLoadingRows /> : null}
          {emptyStatus === "failed" ? <PanelListFailure list="bots" /> : null}
          {rows.map((row) => (
            <FrontRow
              key={row.id}
              epicId={epicId}
              row={row}
              selected={row.id === selectedId}
              dimmed={selectedId !== null && !openIds.has(row.id)}
              onSelect={() =>
                props.onSelect(row.id === selectedId ? null : row.id, "all")
              }
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/** One row's workers behind the list: its top face and the side that names them. */
function RowLane(props: {
  readonly row: DepthRow;
  readonly lane: DepthLane;
  readonly depths: LaneDepths;
  readonly lift: number;
  readonly open: boolean;
  readonly dimmed: boolean;
  /** The list beside the drawing shows this row's archived workers. */
  readonly archivedListed: boolean;
  readonly activity: EpicAgentActivity;
  readonly failures: ReadonlyMap<string, boolean>;
  /** A press on the lane while it is closed: its row is selected. */
  readonly onOpen: () => void;
  readonly onOpenWorker: OpenWorkerTile;
  readonly onListArchived: () => void;
}): ReactNode {
  const { row, lane, depths, open } = props;
  // A closed lane is one target, laid over each of its faces. The row's own
  // button on the front face does the same for the keyboard and a reader.
  const cover = open ? null : (
    <button
      type="button"
      aria-hidden
      tabIndex={-1}
      data-testid="bots-depth-lane-open"
      className="pointer-events-auto absolute inset-0 cursor-pointer outline-none hover:bg-foreground/6"
      onClick={props.onOpen}
    />
  );
  const states = lane.drawn.map((worker) =>
    workerStateOf(worker, props.activity, props.failures),
  );
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-0 transition-opacity",
        props.dimmed && "opacity-30",
      )}
      data-testid="bots-depth-lane"
      data-row-id={row.id}
    >
      <div
        aria-hidden
        className="absolute top-0 left-0 flex origin-top-left flex-col border border-border bg-background"
        style={{
          width: FRONT_WIDTH,
          transform: topFaceMatrix(props.lift, row.top),
        }}
      >
        <div className="bg-foreground/6" style={{ height: SLAB_DEPTH }} />
        {lane.drawn.map((worker, index) => (
          <div
            key={worker.id}
            className={cn(
              "border-t border-border transition-[height]",
              TOP_TONE[states[index]],
            )}
            style={{ height: depths.worker }}
          />
        ))}
        <div
          className="transition-[height]"
          style={{
            height: depths.more + depths.archived,
            backgroundImage: TOP_HATCH,
          }}
        />
        {cover}
      </div>
      <div
        className="absolute top-0 left-0 flex origin-top-left border border-border bg-background"
        style={{
          height: row.height,
          transform: sideFaceMatrix(props.lift, row.top),
        }}
      >
        <div className="bg-foreground/12" style={{ width: SLAB_DEPTH }} />
        {cover}
        {lane.drawn.map((worker, index) =>
          open ? (
            <LaneWorker
              key={worker.id}
              worker={worker}
              state={states[index]}
              width={depths.worker}
              onOpen={(event) => props.onOpenWorker(worker, event)}
            />
          ) : (
            <div
              key={worker.id}
              className={cn(
                "border-s border-border transition-[width]",
                SIDE_TONE[states[index]],
              )}
              style={{ width: depths.worker }}
            />
          ),
        )}
        {lane.more === 0 ? null : (
          <div
            className="flex items-center overflow-hidden border-s border-border transition-[width]"
            style={{ width: depths.more, backgroundImage: SIDE_HATCH }}
          >
            {open ? (
              <span className="mx-1.5 truncate rounded-sm bg-background px-1 text-ui-xs text-foreground">
                {`${String(lane.more)} more`}
              </span>
            ) : null}
          </div>
        )}
        {lane.archived === 0 ? null : (
          <button
            type="button"
            aria-label={`List the ${String(lane.archived)} archived workers`}
            aria-pressed={props.archivedListed}
            data-testid="bots-depth-archived"
            className={cn(
              "pointer-events-auto relative flex cursor-pointer items-center overflow-hidden border-s border-border outline-none transition-[width] hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
              props.archivedListed && "ring-2 ring-ring",
            )}
            style={{ width: depths.archived, backgroundImage: SIDE_HATCH }}
            onClick={props.onListArchived}
          >
            {open ? (
              <span className="mx-1.5 truncate rounded-sm bg-background px-1 text-ui-xs text-foreground">
                {`${String(lane.archived)} archived`}
              </span>
            ) : null}
          </button>
        )}
      </div>
    </div>
  );
}

/** A worker's named block in an open lane: a press opens it, a drag places it. */
function LaneWorker(props: {
  readonly worker: TaskChatRow;
  readonly state: WorkerState;
  readonly width: number;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}): ReactNode {
  const { worker } = props;
  const { setNodeRef, onPointerDown, cursorClass, isDragging } =
    useTaskChatNameDrag({
      chatId: worker.id,
      hostId: worker.hostId,
      jump: null,
    });
  return (
    <button
      type="button"
      data-testid="bots-depth-lane-worker"
      data-worker-id={worker.id}
      ref={setNodeRef}
      className={cn(
        "pointer-events-auto flex min-w-0 cursor-pointer items-center gap-1.5 overflow-hidden border-s border-border px-1.5 outline-none transition-[width] hover:ring-2 hover:ring-ring/50 hover:ring-inset focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
        SIDE_TONE[props.state],
        cursorClass,
        isDragging && "opacity-60",
      )}
      style={{ width: props.width }}
      onPointerDown={onPointerDown}
      onClick={props.onOpen}
      // A middle press is no click: it reaches the placement as one.
      onAuxClick={(event) => {
        if (event.button === 1) props.onOpen(event);
      }}
    >
      <WorkerMark className="size-3.5" />
      <span className="min-w-0 truncate text-ui-xs text-foreground">
        {displayTitle(worker.title, "agent")}
      </span>
    </button>
  );
}

/** One row of the front face: a bot's or a thread's, as the panel draws it. */
function FrontRow(props: {
  readonly epicId: string;
  readonly row: DepthRow;
  readonly selected: boolean;
  readonly dimmed: boolean;
  readonly onSelect: () => void;
}): ReactNode {
  const { row } = props;
  const elbowLeft =
    19 + (Math.min(row.level, THREAD_INDENT_LEVELS) - 1) * THREAD_LEVEL_INDENT;
  return (
    <>
      {row.elbowFrom === null ? null : (
        <span
          aria-hidden
          className="pointer-events-none absolute w-2.25 rounded-es-md border-s-[1.5px] border-b-[1.5px] border-border"
          style={{
            left: elbowLeft,
            top: row.elbowFrom,
            height: row.top + row.height / 2 - row.elbowFrom,
          }}
        />
      )}
      <button
        type="button"
        aria-pressed={props.selected}
        data-testid="bots-depth-row"
        data-row-id={row.id}
        className={cn(
          "absolute right-1 flex min-w-0 cursor-pointer items-center text-start outline-none transition-opacity hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
          row.kind === "bot"
            ? "gap-2.5 rounded-lg px-2"
            : "gap-2 rounded-md px-2 text-ui-xs",
          props.selected && "bg-foreground/6",
          props.dimmed && "opacity-70",
        )}
        style={{
          top: row.top + 1,
          height: row.height - 2,
          left: row.kind === "bot" ? 4 : elbowLeft + 10,
        }}
        onClick={props.onSelect}
      >
        {row.thread === null ? (
          <BotRowBody row={row} epicId={props.epicId} />
        ) : (
          <ThreadRowBody epicId={props.epicId} row={row} thread={row.thread} />
        )}
      </button>
    </>
  );
}
