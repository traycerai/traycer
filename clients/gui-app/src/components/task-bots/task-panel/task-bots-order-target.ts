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
  type TaskBotLift,
  type TaskBotOrderDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  claimDragCancel,
  sameBotOrder,
  useEpicDndStore,
} from "@/components/epic-canvas/dnd/dnd-store";
import type { TaskBotOrderEdit } from "@/hooks/organization/organization-bot-orders";
import {
  ownBotRankKey,
  teammateBotRankKey,
} from "@/lib/bots-in-tasks/bot-order";
import { useMotionPreference } from "@/lib/animation/use-motion-enabled";
import type { BotsOrdering } from "@/lib/bots-in-tasks/bots-ordering";
import {
  createBotLiftProjector,
  liftedHeadTop,
  type BotOrderListBlock,
  type BotOrderLayout,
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

export const BotLiftContext = createContext<"lift" | "dim" | null>(null);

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
 * A fresh projection on release must still agree with the displayed place.
 * The dragged head follows the pointer independently of the store, so
 * moving within one gap doesn't re-render the list.
 *
 * What it tells the list's polite live region (`said`): where the bot went,
 * or that the reorder was cancelled.
 */
export function useBotOrderDropTarget(input: {
  readonly epicId: string;
  readonly tabId: string;
  /** This mounted list's own id, which owns its preview. */
  readonly listId: string;
  readonly blocks: ReadonlyArray<BotOrderTargetBlock>;
  readonly threadDrop: ThreadDrop;
  readonly edit: TaskBotOrderEdit | null;
  readonly liveEdit: TaskBotOrderEdit | null;
  /** The ordering `blocks` are drawn in, kept for the whole drag. */
  readonly ordering: BotsOrdering;
}): {
  readonly botOrder: {
    readonly listId: string;
    readonly onLayout: (layout: BotOrderLayout) => void;
  };
  readonly setRegion: (element: HTMLDivElement | null) => void;
  /** What the list's live region says now. */
  readonly said: BotOrderSaid | null;
  readonly announceCancelled: () => void;
  readonly dropZone: BotOrderDropZoneProps;
} {
  const { epicId, tabId, listId } = input;
  const [region, setRegionElement] = useState<HTMLDivElement | null>(null);
  const motion = useMotionPreference();
  const [projectBotLift] = useState(createBotLiftProjector);
  const latest = useRef({
    ...input,
    region,
    motion,
    layout: null as BotOrderLayout | null,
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
  const movableRow = useCallback(
    (source: EpicCanvasDragSourceData) => {
      const current = latest.current;
      if (
        current.edit === null ||
        current.liveEdit === null ||
        source.kind !== SIDEBAR_NODE_DND_TYPE ||
        !source.botGrab ||
        source.epicId !== epicId ||
        source.viewTabId !== tabId
      )
        return null;
      const grab = source.botGrab;
      const key = rankKeyOfRow(source);
      return current.blocks.some(
        (block) =>
          block.rankKey === key &&
          block.rowKeys[0] === grab.rowKey &&
          block.movable,
      )
        ? grab
        : null;
    },
    [epicId, tabId],
  );
  const landing = useCallback(
    (
      source: EpicCanvasDragSourceData,
      point: PointLike,
      previous: TaskBotLift | null,
    ) => {
      const current = latest.current;
      const grab = movableRow(source);
      const list = current.region;
      if (!grab || !current.edit || !list || !current.layout) return null;
      const view = listViewport(list);
      if (!view || !insideRect(point, view)) return null;
      const origin = list.getBoundingClientRect().top;
      return projectBotLift({
        blocks: current.blocks,
        layout: current.layout,
        rowKey: grab.rowKey,
        grab: grab.offset,
        viewTop: view.top - origin,
        viewBottom: view.top + view.height - origin,
        y: point.y - origin,
        previous,
        entries: current.edit.entries,
        sorted: current.ordering !== null,
      });
    },
    [movableRow, projectBotLift],
  );
  const preview = useCallback(
    (
      source: EpicCanvasDragSourceData,
      point: PointLike,
    ): TaskBotOrderDrop | null => {
      if (
        source.kind !== SIDEBAR_NODE_DND_TYPE ||
        source.rowKind !== "thread"
      ) {
        const previous = currentLift(listId);
        const next = landing(source, point, previous);
        if (!next) return null;
        const style = latest.current.region?.style;
        style?.setProperty("--bot-lift-y", `${String(next.translate)}px`);
        style?.setProperty(
          "--bot-slide",
          latest.current.motion ? "160ms" : "0ms",
        );
        return next.drop;
      }
      const { region, threadDrop } = latest.current;
      if (!region) return null;
      const view = listViewport(region);
      if (!view || !insideRect(point, view)) return null;
      const row = mountedRows(region).find(
        (box) => point.y >= box.top && point.y < box.bottom,
      );
      if (!row || !threadDrop.canDrop(source, row.key)) return null;
      return { type: "thread", rowKey: row.key };
    },
    [landing, listId],
  );
  const save = useCallback(
    (
      source: EpicCanvasDragSourceData,
      displayed: TaskBotLift,
      point: PointLike,
    ) => {
      const current = latest.current;
      const landed = landing(source, point, displayed);
      if (
        !landed?.entries ||
        !landed.drop.canSave ||
        displayed.rowKey !== landed.drop.rowKey ||
        !sameBotOrder(displayed.order, landed.drop.order) ||
        current.edit === null ||
        current.liveEdit === null
      ) {
        say(REORDER_CANCELLED);
        return;
      }
      if (!botOrderEntriesSchema.safeParse(landed.entries).success) {
        toast.error(ORDER_FULL);
        say(REORDER_CANCELLED);
        return;
      }
      // The order publishes synchronously. Removing the shifts must not
      // animate the neighbours a second time from their new homes.
      current.region?.style.setProperty("--bot-slide", "0ms");
      current.liveEdit.save(
        current.edit,
        landed.entries,
        current.ordering !== null,
      );
      const placed = landed.entries.filter((key) =>
        current.blocks.some((block) => block.rankKey === key),
      );
      const name =
        current.blocks.find((block) => block.rowKeys[0] === displayed.rowKey)
          ?.name ?? "";
      say(
        `Moved ${name} to ${String(placed.indexOf(landed.moved) + 1)} of ${String(placed.length)}`,
      );
    },
    [landing, say],
  );
  const data = useMemo(
    (): TaskBotOrderDropTargetData => ({
      kind: TASK_BOT_ORDER_DROP_TARGET_TYPE,
      viewTabId: tabId,
      epicId,
      listId,
      accepts: (source) =>
        movableRow(source) !== null ||
        latest.current.threadDrop.accepts(source),
      viewport: () =>
        latest.current.region === null
          ? null
          : listViewport(latest.current.region),
      follow: (point) => {
        const active = over.current;
        const { region, layout } = latest.current;
        if (!active || !region || !layout) return;
        const { source } = active;
        if (source.kind !== SIDEBAR_NODE_DND_TYPE || !source.botGrab) return;
        // A layout or scroll between capture and the sensor effect must
        // refresh from this same point.
        over.current = { source, point };
        const lift = currentLift(listId);
        const view = listViewport(region);
        if (!lift || !view || !insideRect(point, view)) return;
        const head = layout.row(lift.rowKey);
        if (!head) return;
        const origin = region.getBoundingClientRect().top;
        const top = liftedHeadTop(
          point.y - origin - source.botGrab.offset,
          head.bottom - head.top,
          {
            layout,
            viewTop: view.top - origin,
            viewBottom: view.top + view.height - origin,
          },
        );
        const slot = head.top + (lift.offsets.get(lift.rowKey) ?? 0);
        region.style.setProperty("--bot-lift-y", String(top - slot) + "px");
      },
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
          if (
            displayed?.type === "thread" &&
            next?.type === "thread" &&
            next.rowKey === displayed.rowKey
          )
            current.threadDrop.move(source, next.rowKey);
          return;
        }
        if (!point || displayed?.type !== "bot" || !displayed.canSave) {
          say(REORDER_CANCELLED);
          return;
        }
        save(source, displayed, point);
      },
      leave: () => {
        over.current = null;
      },
    }),
    [epicId, listId, movableRow, preview, save, say, tabId],
  );
  const refresh = useCallback(() => {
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
  }, [preview, listId, tabId]);
  // The child's layout effect runs before the parent's. Publish its geometry
  // and the inputs that rendered those rows together, then refresh once.
  const onLayout = (layout: BotOrderLayout) => {
    latest.current = { ...input, region, motion, layout };
    refresh();
  };
  useLayoutEffect(() => {
    const scroller = region?.parentElement;
    if (!scroller) return;
    // A wheel over another copy of the list doesn't scroll the source.
    const onScroll = () => {
      const source = over.current?.source;
      if (source?.kind === SIDEBAR_NODE_DND_TYPE && source.botGrab) refresh();
    };
    scroller.addEventListener("scroll", onScroll);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      over.current = null;
      const store = useEpicDndStore.getState();
      if (
        store.dropPreview?.kind === TASK_BOT_ORDER_DROP_TARGET_TYPE &&
        store.dropPreview.listId === listId
      )
        store.dropPreviewChanged(null);
    };
  }, [region, refresh, listId]);
  return {
    botOrder: { listId, onLayout },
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

function currentLift(listId: string): TaskBotLift | null {
  const shown = useEpicDndStore.getState().dropPreview;
  return shown?.kind === TASK_BOT_ORDER_DROP_TARGET_TYPE &&
    shown.listId === listId &&
    shown.type === "bot"
    ? shown
    : null;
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

function mountedRows(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLElement>("[data-row-key]")].flatMap(
    (row) => {
      const key = row.dataset.rowKey;
      if (key === undefined) return [];
      const rect = row.getBoundingClientRect();
      return [{ key, top: rect.top, bottom: rect.bottom }];
    },
  );
}
