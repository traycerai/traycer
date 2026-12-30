import { workerActivity } from "@/components/courier/courier-worker-lists";
import type {
  RowWorkers,
  TaskBotSummary,
  TaskChatRow,
  TaskThreadSummary,
} from "@/components/task-bots/task-panel/task-bots-model";
import { newestStartedFirst } from "@/components/task-bots/task-panel/task-thread-state";
import { threadDisplayRows } from "@/components/task-bots/task-panel/thread-display-rows";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { displayTitle } from "@/lib/display-title";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";

/**
 * The Bots list drawn as the front face of a block seen from above and to the
 * right: a row's workers run back from it as depth, so they show past the
 * list's right edge and over its top, and never cover a row.
 */

const ISO_COS = Math.cos(Math.PI / 6);
const ISO_SIN = 0.5;

/** The front face: the list's width, and its rows' heights as the panel's. */
export const FRONT_WIDTH = 264;
export const HEADING_HEIGHT = 30;
const BOT_ROW_HEIGHT = 44;
const THREAD_ROW_HEIGHT = 28;
const FRONT_FOOT = 8;
/** One level of a bot's thread tree, as the panel indents it. */
export const THREAD_LEVEL_INDENT = 27;
/**
 * The deepest level a thread is indented to, as the desktop panel stops at:
 * a thread started further down stands at this level, so its name keeps its
 * room on the front face.
 */
export const THREAD_INDENT_LEVELS = 4;

/** How thick the list itself is, before any worker. */
export const SLAB_DEPTH = 10;
/** One worker's depth in a row at rest, and in an opened one, where it is named. */
const WORKER_DEPTH = 18;
const OPEN_WORKER_DEPTH = 84;
/** Live workers drawn one by one; the rest of a row's are one block with their count. */
export const DRAWN_WORKERS = 12;

export type DepthRowKind = "bot" | "thread";

/** One row of the front face, in the panel's order. */
export interface DepthRow {
  readonly id: string;
  readonly kind: DepthRowKind;
  readonly chat: TaskChatRow;
  readonly bot: TaskBotSummary;
  /** Absent on a bot's row. */
  readonly thread: TaskThreadSummary | null;
  /** 0 for a bot, 1 for a thread directly under it, and so on. */
  readonly level: number;
  /** The row it is drawn under; `null` for a bot. */
  readonly parentId: string | null;
  readonly top: number;
  readonly height: number;
  /**
   * Where its elbow starts, measured as `top` is: the foot of its parent's
   * row for the first under a parent, else the middle of the sibling above.
   * `null` on a bot's row.
   */
  readonly elbowFrom: number | null;
}

export interface DepthRows {
  readonly rows: ReadonlyArray<DepthRow>;
  /** The front face's height: its heading, rows and foot. */
  readonly height: number;
}

/** `bots`, in the order given, each followed by its threads as the panel nests them. */
export function depthRows(bots: ReadonlyArray<TaskBotSummary>): DepthRows {
  const rows: DepthRow[] = [];
  let top = HEADING_HEIGHT;
  for (const bot of bots) {
    const botRow: DepthRow = {
      id: bot.chat.id,
      kind: "bot",
      chat: bot.chat,
      bot,
      thread: null,
      level: 0,
      parentId: null,
      top,
      height: BOT_ROW_HEIGHT,
      elbowFrom: null,
    };
    rows.push(botRow);
    top += BOT_ROW_HEIGHT;
    // The row a thread at each level was last drawn under, and the last row
    // drawn at each level under the same parent.
    const open: DepthRow[] = [botRow];
    for (const line of threadDisplayRows(newestStartedFirst(bot.threads))) {
      const parent = open[line.depth - 1];
      const above = line.startsAtParent ? null : open[line.depth];
      const row: DepthRow = {
        id: line.thread.chat.id,
        kind: "thread",
        chat: line.thread.chat,
        bot,
        thread: line.thread,
        level: line.depth,
        parentId: parent.id,
        top,
        height: THREAD_ROW_HEIGHT,
        elbowFrom:
          above === null
            ? parent.top + parent.height - (parent.kind === "bot" ? 9 : 5)
            : above.top + above.height / 2,
      };
      open.length = line.depth;
      open.push(row);
      rows.push(row);
      top += THREAD_ROW_HEIGHT;
    }
  }
  return { rows, height: top + FRONT_FOOT };
}

/** `row` and every row drawn under it, in the list's order. */
export function rowTree(
  rows: ReadonlyArray<DepthRow>,
  rowId: string,
): ReadonlyArray<DepthRow> {
  const inTree = new Set<string>([rowId]);
  return rows.filter((row) => {
    if (row.parentId !== null && inTree.has(row.parentId)) inTree.add(row.id);
    return inTree.has(row.id);
  });
}

export type WorkerState = "working" | "waiting" | "failed" | "idle";

/** A live worker's state: failed first, as its row's mark is, else what it runs. */
export function workerStateOf(
  worker: TaskChatRow,
  activity: EpicAgentActivity,
  failures: ReadonlyMap<string, boolean>,
): WorkerState {
  if (
    worker.hostId !== null &&
    failures.get(chatFailureKey(worker.hostId, worker.id)) === true
  )
    return "failed";
  return workerActivity(activity, worker.id) ?? "idle";
}

/** A row's workers as its lane draws them, nearest the list first. */
export interface DepthLane {
  /** The first live workers, at most {@link DRAWN_WORKERS}. */
  readonly drawn: ReadonlyArray<TaskChatRow>;
  /** How many live workers stand in one block after them. */
  readonly more: number;
  readonly archived: number;
}

export function depthLane(workers: RowWorkers): DepthLane {
  return {
    drawn: workers.live.slice(0, DRAWN_WORKERS),
    more: Math.max(0, workers.live.length - DRAWN_WORKERS),
    archived: workers.archived.length,
  };
}

/**
 * How deep a block standing for `count` workers is: it grows with the count's
 * logarithm, so a row with hundreds archived is longer than one with ten and
 * still fits beside the list.
 */
function countBlockDepth(count: number, open: boolean): number {
  if (count === 0) return 0;
  const grow = Math.log2(1 + count);
  return open ? 64 + 12 * grow : 8 + 5 * grow;
}

/** A lane's parts along its depth, in the order they stand. */
export interface LaneDepths {
  readonly worker: number;
  readonly more: number;
  readonly archived: number;
  readonly total: number;
}

export function laneDepths(lane: DepthLane, open: boolean): LaneDepths {
  const worker = open ? OPEN_WORKER_DEPTH : WORKER_DEPTH;
  const more = countBlockDepth(lane.more, open);
  const archived = countBlockDepth(lane.archived, open);
  return {
    worker,
    more,
    archived,
    total: SLAB_DEPTH + lane.drawn.length * worker + more + archived,
  };
}

/**
 * The three faces' places on the screen, as CSS `matrix()` values applied
 * from each face's top left corner. `lift` is how far the drawing is moved
 * down so the deepest lane's far end stays inside it.
 */
export function frontFaceMatrix(lift: number): string {
  return `matrix(${ISO_COS}, ${ISO_SIN}, 0, 1, 0, ${lift})`;
}

/** A row's lane seen from the side: x runs back from the list, y down the row. */
export function sideFaceMatrix(lift: number, rowTop: number): string {
  return `matrix(${ISO_COS}, ${-ISO_SIN}, 0, 1, ${FRONT_WIDTH * ISO_COS}, ${FRONT_WIDTH * ISO_SIN + rowTop + lift})`;
}

/** A row's lane seen from above: x runs along the row, y back from the list. */
export function topFaceMatrix(lift: number, rowTop: number): string {
  return `matrix(${ISO_COS}, ${ISO_SIN}, ${ISO_COS}, ${-ISO_SIN}, 0, ${rowTop + lift})`;
}

/** The drawing's size and `lift` for lanes of the given depths. */
export function drawingBox(
  frontHeight: number,
  lanes: ReadonlyArray<{ readonly top: number; readonly depth: number }>,
): { readonly width: number; readonly height: number; readonly lift: number } {
  const deepest = Math.max(SLAB_DEPTH, ...lanes.map((lane) => lane.depth));
  const lift = Math.max(
    0,
    ...lanes.map((lane) => lane.depth * ISO_SIN - lane.top),
  );
  return {
    width: (FRONT_WIDTH + deepest) * ISO_COS,
    height: lift + frontHeight + FRONT_WIDTH * ISO_SIN,
    lift,
  };
}

export type WorkerFilter = "all" | "active" | "archived";

/** One worker in the list beside the drawing. */
export interface ListedWorker {
  readonly chat: TaskChatRow;
  readonly title: string;
  /** The row it was started under. */
  readonly row: DepthRow;
  readonly archived: boolean;
}

/** A worker in the tree, and the workers it started. */
export interface WorkerBranch {
  readonly worker: ListedWorker;
  readonly workers: ReadonlyArray<WorkerBranch>;
  /** How many workers are under it at any depth, also where only some are kept. */
  readonly below: number;
}

/**
 * `chats`, one row's live or its archived workers, each under the worker that
 * started it and in the order given. One whose starter is not among them
 * stands at the top: the row itself started it, or, of an archived one, a
 * worker that is still live.
 */
export function workerBranches(
  row: DepthRow,
  chats: ReadonlyArray<TaskChatRow>,
  archived: boolean,
): ReadonlyArray<WorkerBranch> {
  const ids = new Set(chats.map((chat) => chat.id));
  const startedBy = new Map<string | null, TaskChatRow[]>();
  for (const chat of chats) {
    const parentId =
      chat.parentId !== null && ids.has(chat.parentId) ? chat.parentId : null;
    const siblings = startedBy.get(parentId);
    if (siblings === undefined) startedBy.set(parentId, [chat]);
    else siblings.push(chat);
  }
  const under = (parentId: string | null): ReadonlyArray<WorkerBranch> =>
    (startedBy.get(parentId) ?? []).map((chat) => {
      const workers = under(chat.id);
      return {
        worker: listedWorker(row, chat, archived),
        workers,
        below: workers.reduce((sum, { below }) => sum + 1 + below, 0),
      };
    });
  return under(null);
}

/** The first `limit` workers of `branches` from the top down, each still under its starter. */
export function firstOfBranches(
  branches: ReadonlyArray<WorkerBranch>,
  limit: number,
): ReadonlyArray<WorkerBranch> {
  const kept: WorkerBranch[] = [];
  let left = limit;
  for (const branch of branches) {
    if (left <= 0) break;
    kept.push({
      ...branch,
      workers: firstOfBranches(branch.workers, left - 1),
    });
    left -= 1 + branch.below;
  }
  return kept;
}

function listedWorker(
  row: DepthRow,
  chat: TaskChatRow,
  archived: boolean,
): ListedWorker {
  return { chat, title: displayTitle(chat.title, "agent"), row, archived };
}

/**
 * Every worker under the rows of `tree`: live ones first in the rows' order,
 * then archived ones, most recently archived first across the rows.
 */
export function treeWorkers(
  tree: ReadonlyArray<DepthRow>,
  workers: ReadonlyMap<string, RowWorkers>,
): ReadonlyArray<ListedWorker> {
  const listed = (
    row: DepthRow,
    chats: ReadonlyArray<TaskChatRow>,
    archived: boolean,
  ): ListedWorker[] => chats.map((chat) => listedWorker(row, chat, archived));
  const live = tree.flatMap((row) =>
    listed(row, workers.get(row.id)?.live ?? [], false),
  );
  const archived = tree
    .flatMap((row) => listed(row, workers.get(row.id)?.archived ?? [], true))
    .sort(
      (left, right) =>
        (right.chat.archivedAt ?? right.chat.updatedAt) -
        (left.chat.archivedAt ?? left.chat.updatedAt),
    );
  return [...live, ...archived];
}

/**
 * How the list beside the drawing is ordered: `status` is {@link treeWorkers}'
 * own order, live workers then archived ones; `recent` is last active first,
 * an archived worker's time being when it was archived; `name` is A to Z.
 */
export type WorkerSort = "status" | "recent" | "name";

/** `workers` in `sort`'s order; equal workers keep the order they came in. */
export function sortedWorkers(
  workers: ReadonlyArray<ListedWorker>,
  sort: WorkerSort,
): ReadonlyArray<ListedWorker> {
  if (sort === "status") return workers;
  if (sort === "name") {
    const titleOrder = new Intl.Collator(undefined, { sensitivity: "base" });
    return workers.toSorted((left, right) =>
      titleOrder.compare(left.title, right.title),
    );
  }
  const at = ({ chat }: ListedWorker): number =>
    chat.archivedAt ?? chat.updatedAt;
  return workers.toSorted((left, right) => at(right) - at(left));
}

/** `workers` the filter keeps whose name holds `query`, case aside. */
export function filteredWorkers(
  workers: ReadonlyArray<ListedWorker>,
  filter: WorkerFilter,
  query: string,
): ReadonlyArray<ListedWorker> {
  const words = query.trim().toLowerCase();
  return workers.filter(
    (worker) =>
      (filter === "all" || (filter === "archived") === worker.archived) &&
      worker.title.toLowerCase().includes(words),
  );
}
