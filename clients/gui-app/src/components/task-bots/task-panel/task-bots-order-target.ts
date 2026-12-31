import type { ThreadDrop } from "./use-thread-drop";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { botOrderEntriesSchema } from "@traycer/protocol/host/organization/schemas";
import {
  SIDEBAR_NODE_DND_TYPE,
  TASK_BOT_ORDER_DROP_TARGET_TYPE,
  getPaneScopedDndId,
  type EpicCanvasDragSourceData,
  type PointLike,
  type RectLike,
  type TaskBotOrderDrop,
  type TaskBotOrderDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  claimDragCancel,
  useEpicDndStore,
} from "@/components/epic-canvas/dnd/dnd-store";
import type { TaskBotOrderEdit } from "@/hooks/organization/organization-bot-orders";
import {
  movedBotOrder,
  ownBotRankKey,
  sortedDropBotOrder,
  teammateBotRankKey,
} from "@/lib/bots-in-tasks/bot-order";
import type { BotsOrdering } from "@/lib/bots-in-tasks/bots-ordering";
import {
  botOrderDropAt,
  type BotOrderListBlock,
  type MeasuredListRow,
} from "./task-bots-order-drop";

/** A bot of the list a dragged bot can be put before or after. */
export interface BotOrderTargetBlock extends BotOrderListBlock {
  readonly name: string;
  /**
   * Whether the bot itself may be moved now: not one being moved to another
   * computer or set aside. Any bot can stand beside the moved one.
   */
  readonly movable: boolean;
}

/**
 * What a row of a Bots list knows of the list: whether it takes reorders
 * now, and how it says a reorder dragged from it was cancelled.
 */
export interface BotOrderListValue {
  readonly reorders: boolean;
  readonly announceCancelled: () => void;
}

export const BotOrderListContext = createContext<BotOrderListValue>({
  reorders: false,
  announceCancelled: () => undefined,
});

/**
 * A bot row's drag, as a reorder of its list: once a drag of a row that can
 * be reordered (`movable`) starts while the list takes reorders, a
 * cancellation (Escape) is announced by that list, once, wherever the
 * pointer is then and whatever the list takes by then.
 */
export function useBotOrderCancelClaim(
  isDragging: boolean,
  movable: boolean,
): void {
  const list = use(BotOrderListContext);
  const reorders = useRef(list.reorders);
  useLayoutEffect(() => {
    if (!isDragging) reorders.current = list.reorders;
  });
  const claims = isDragging && movable;
  useEffect(() => {
    if (claims && reorders.current) claimDragCancel(list.announceCancelled);
  }, [claims, list.announceCancelled]);
}

/** One announcement, told apart from an earlier one with the same words. */
export interface BotOrderSaid {
  readonly text: string;
  readonly nonce: number;
}

/** Where a drag over the list would land, and the order it would save. */
interface Landing {
  readonly drop: TaskBotOrderDrop;
  readonly moved: string;
  readonly entries: ReadonlyArray<string>;
}

/** The droppable a list registers, drawn by `BotOrderDropZone`. */
export interface BotOrderDropZoneProps {
  readonly id: string;
  readonly data: TaskBotOrderDropTargetData;
  readonly disabled: boolean;
  /** The list's scroller, the droppable's box. */
  readonly element: HTMLElement | null;
}

/**
 * The Bots list accepts thread drops on a parent row and bot drops between bots.
 *
 * It takes a drag of one of its own live bot rows, the person's own or a
 * teammate's, while the person may reorder the task both as the drag began
 * (`edit`, the order shown then, kept for the whole drag) and now
 * (`liveEdit`), and while that bot may be moved: not an archived
 * row, a bot still opening, or a row that can only be mentioned. Its box is
 * the list's scroller, so the space below a short list is part of it, and
 * only the part of the scroller the rows are seen in counts.
 *
 * Where a drag lands is ONE computation (`landing`): from the mounted rows
 * (`botOrderDropAt`) and the order shown when the drag began
 * (`movedBotOrder`), or, on a list drawn in a sort, the bots as drawn
 * (`sortedDropBotOrder`). The line is drawn from it as the pointer moves, and
 * again when the list's rows or what it takes change. A release saves the
 * place the line was showing, and only if a fresh look at the release point
 * lands there, inside the list: anything else cancels.
 *
 * What it tells the list's polite live region (`said`): where the bot went,
 * or that the reorder was cancelled.
 */
export function useBotOrderDropTarget(input: {
  readonly epicId: string;
  readonly tabId: string;
  /** This mounted list's own id, which its rows' lines are drawn by. */
  readonly listId: string;
  readonly blocks: ReadonlyArray<BotOrderTargetBlock>;
  readonly threadDrop: ThreadDrop;
  /** Every row of the list, in order. */
  readonly rowKeys: ReadonlyArray<string>;
  readonly edit: TaskBotOrderEdit | null;
  readonly liveEdit: TaskBotOrderEdit | null;
  /** The ordering `blocks` are drawn in, kept for the whole drag. */
  readonly ordering: BotsOrdering;
}): {
  readonly setRegion: (element: HTMLDivElement | null) => void;
  /** What the list's live region says now. */
  readonly said: BotOrderSaid | null;
  readonly announceCancelled: () => void;
  readonly dropZone: BotOrderDropZoneProps;
} {
  const { epicId, tabId, listId } = input;
  const [region, setRegionElement] = useState<HTMLDivElement | null>(null);
  const latest = useRef({ ...input, region });
  useLayoutEffect(() => {
    latest.current = { ...input, region };
  });
  const [said, setSaid] = useState<BotOrderSaid | null>(null);
  const say = useCallback((text: string) => {
    setSaid((current) => ({ text, nonce: (current?.nonce ?? 0) + 1 }));
  }, []);
  const announceCancelled = useCallback(() => {
    say(REORDER_CANCELLED);
  }, [say]);
  // The drag over the list, and where the pointer last was.
  const over = useRef<{
    readonly source: EpicCanvasDragSourceData;
    readonly point: PointLike;
  } | null>(null);
  const movedKey = useCallback(
    (source: EpicCanvasDragSourceData): string | null => {
      const current = latest.current;
      if (
        current.edit === null ||
        current.liveEdit === null ||
        source.kind !== SIDEBAR_NODE_DND_TYPE ||
        source.epicId !== epicId ||
        source.viewTabId !== tabId
      )
        return null;
      const key = rankKeyOfRow(source);
      return key !== null &&
        current.blocks.some((block) => block.rankKey === key && block.movable)
        ? key
        : null;
    },
    [epicId, tabId],
  );
  const landing = useCallback(
    (source: EpicCanvasDragSourceData, point: PointLike): Landing | null => {
      const current = latest.current;
      const moved = movedKey(source);
      const list = current.region;
      if (moved === null || current.edit === null || list === null) return null;
      const view = listViewport(list);
      if (view === null || !insideRect(point, view)) return null;
      const drop = botOrderDropAt({
        blocks: current.blocks,
        rowKeys: current.rowKeys,
        mounted: mountedRows(list),
        viewTop: view.top,
        viewBottom: view.top + view.height,
        y: point.y,
      });
      if (drop === null) return null;
      const move = {
        entries: current.edit.entries,
        shown: current.blocks.map((block) => block.rankKey),
        moved,
        before: drop.before,
      };
      const entries =
        current.ordering === null
          ? movedBotOrder(move)
          : sortedDropBotOrder(move);
      return entries === null ? null : { drop, moved, entries };
    },
    [movedKey],
  );
  const preview = useCallback(
    (
      source: EpicCanvasDragSourceData,
      point: PointLike,
    ): TaskBotOrderDrop | null => {
      if (source.kind !== SIDEBAR_NODE_DND_TYPE || source.rowKind !== "thread")
        return landing(source, point)?.drop ?? null;
      const { region, threadDrop } = latest.current;
      if (!region) return null;
      const view = listViewport(region);
      if (!view || !insideRect(point, view)) return null;
      const row = mountedRows(region).find(
        (box) => point.y >= box.top && point.y < box.bottom,
      );
      if (!row || !threadDrop.canDrop(source, row.key)) return null;
      return { lineEdge: "inside", lineRowKey: row.key, before: null };
    },
    [landing],
  );
  const data = useMemo(
    (): TaskBotOrderDropTargetData => ({
      kind: TASK_BOT_ORDER_DROP_TARGET_TYPE,
      viewTabId: tabId,
      epicId,
      listId,
      accepts: (source) =>
        movedKey(source) !== null || latest.current.threadDrop.accepts(source),
      viewport: () =>
        latest.current.region === null
          ? null
          : listViewport(latest.current.region),
      preview: (source, point) => {
        over.current = { source, point };
        return preview(source, point);
      },
      drop: (source, displayed, point) => {
        over.current = null;
        const current = latest.current;
        if (
          source.kind === SIDEBAR_NODE_DND_TYPE &&
          source.rowKind === "thread"
        ) {
          const next = point && preview(source, point);
          if (displayed && next && sameDrop(next, displayed))
            current.threadDrop.move(source, next.lineRowKey);
          return;
        }
        const landed = point === null ? null : landing(source, point);
        if (
          landed === null ||
          displayed === null ||
          current.edit === null ||
          current.liveEdit === null ||
          !sameDrop(landed.drop, displayed)
        ) {
          say(REORDER_CANCELLED);
          return;
        }
        if (!botOrderEntriesSchema.safeParse(landed.entries).success) {
          toast.error(ORDER_FULL);
          say(REORDER_CANCELLED);
          return;
        }
        current.liveEdit.save(
          current.edit,
          landed.entries,
          current.ordering !== null,
        );
        const placed = landed.entries.filter((key) =>
          current.blocks.some((block) => block.rankKey === key),
        );
        const name =
          current.blocks.find((block) => block.rankKey === landed.moved)
            ?.name ?? "";
        say(
          `Moved ${name} to ${String(placed.indexOf(landed.moved) + 1)} of ${String(placed.length)}`,
        );
      },
      leave: () => {
        over.current = null;
      },
    }),
    [epicId, landing, listId, movedKey, preview, say, tabId],
  );
  // The list's rows, or what it takes, changed under a drag over it: the
  // line goes where the same computation puts it now.
  useLayoutEffect(() => {
    const current = over.current;
    if (current === null) return;
    const store = useEpicDndStore.getState();
    if (store.activeSource === null) return;
    const next = preview(current.source, current.point);
    store.dropPreviewChanged(
      next === null
        ? null
        : {
            kind: TASK_BOT_ORDER_DROP_TARGET_TYPE,
            viewTabId: tabId,
            listId,
            ...next,
          },
    );
  }, [
    input.blocks,
    input.rowKeys,
    input.liveEdit,
    input.threadDrop,
    preview,
    listId,
    tabId,
  ]);
  return {
    setRegion: setRegionElement,
    said,
    announceCancelled,
    dropZone: {
      // Keyed by the mounted list, as a row's drag is by the mounted row:
      // one task's list can be drawn twice in a view tab.
      id: getPaneScopedDndId(tabId, `task-bot-order:${listId}`),
      data,
      disabled: false,
      element: region?.parentElement ?? null,
    },
  };
}

const REORDER_CANCELLED = "Reorder cancelled";
const ORDER_FULL = "Bot order not saved: this task's order is at its limit.";

/** The rank key a dragged Bots list row is placed by, `null` for no bot row. */
function rankKeyOfRow(source: EpicCanvasDragSourceData): string | null {
  if (source.kind !== SIDEBAR_NODE_DND_TYPE) return null;
  if (source.rowKind === "teammate-bot")
    return teammateBotRankKey(source.nodeId);
  if (source.rowKind === "bot" && source.chatRow && !source.mentionOnly)
    return ownBotRankKey(source.nodeId);
  return null;
}

function sameDrop(left: TaskBotOrderDrop, right: TaskBotOrderDrop): boolean {
  return (
    left.before === right.before &&
    left.lineRowKey === right.lineRowKey &&
    left.lineEdge === right.lineEdge
  );
}

function insideRect(point: PointLike, rect: RectLike): boolean {
  return (
    point.x >= rect.left &&
    point.x < rect.left + rect.width &&
    point.y >= rect.top &&
    point.y < rect.top + rect.height
  );
}

/**
 * Where the list's rows are seen: its scroller's box, below whatever is held
 * at the scroller's top over the rows scrolled under it (the search bar).
 */
function listViewport(list: HTMLElement): RectLike | null {
  const scroller = list.parentElement;
  if (scroller === null) return null;
  const box = scroller.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return null;
  let top = box.top + scroller.clientTop;
  for (const child of scroller.children) {
    if (child === list) break;
    if (getComputedStyle(child).position !== "sticky") continue;
    top = Math.max(top, child.getBoundingClientRect().bottom);
  }
  const bottom = box.top + scroller.clientTop + scroller.clientHeight;
  if (bottom <= top) return null;
  return { left: box.left, top, width: box.width, height: bottom - top };
}

function mountedRows(list: HTMLElement): MeasuredListRow[] {
  return [...list.querySelectorAll<HTMLElement>("[data-row-key]")].flatMap(
    (row) => {
      const key = row.dataset.rowKey;
      if (key === undefined) return [];
      const rect = row.getBoundingClientRect();
      return [{ key, top: rect.top, bottom: rect.bottom }];
    },
  );
}
