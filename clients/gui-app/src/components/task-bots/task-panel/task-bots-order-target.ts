import { useDroppable } from "@dnd-kit/core";
import {
  createContext,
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
  subscribeDragCancelled,
  useEpicDndStore,
} from "@/components/epic-canvas/dnd/dnd-store";
import type { TaskBotOrderEdit } from "@/hooks/organization/organization-bot-orders";
import {
  movedBotOrder,
  ownBotRankKey,
  teammateBotRankKey,
} from "@/lib/bots-in-tasks/bot-order";
import {
  botOrderDropAt,
  type BotOrderListBlock,
  type MeasuredListRow,
} from "./task-bots-order-drop";

/** A bot of the list a dragged bot can be put before or after, and its name. */
export interface BotOrderTargetBlock extends BotOrderListBlock {
  readonly name: string;
}

/** Whether the Bots list a row is drawn in takes reorders now. */
export const BotOrderReordersContext = createContext(false);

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

/** The drag over the list: what it carries, where the pointer is, and where it lands. */
interface Over {
  readonly source: EpicCanvasDragSourceData;
  readonly point: PointLike;
  readonly landing: Landing | null;
}

/**
 * The Bots list as the place a bot row is dropped to reorder it.
 *
 * It takes a drag of one of its own live bot rows, the person's own or a
 * teammate's, while the person may reorder the task both as the drag began
 * (`edit`, the order shown then, kept for the whole drag) and now
 * (`liveEdit`): not a thread, an archived row, a bot still opening, or a row
 * that can only be mentioned. Its box is the list's scroller, so the space
 * below a short list is part of it, and only the part of the scroller the
 * rows are seen in counts.
 *
 * Where a drag lands is ONE computation (`landing`), from the mounted rows
 * (`botOrderDropAt`) and the order shown when the drag began
 * (`movedBotOrder`). The line is drawn from it, it is done again whenever the
 * rows move under a still pointer (a row arriving, a thread opening, the
 * list scrolling, the text growing), and a release saves the landing the line
 * shows, once the list still takes the drag. A landing that would move
 * nothing draws no line and saves nothing.
 *
 * What it tells the list's polite live region (`said`): where the bot went,
 * or that the reorder was cancelled, by a release that moved nothing or by
 * Escape wherever the pointer was.
 */
export function useBotOrderDropTarget(input: {
  readonly epicId: string;
  readonly tabId: string;
  /** This mounted list's own id, which its rows' lines are drawn by. */
  readonly listId: string;
  readonly blocks: ReadonlyArray<BotOrderTargetBlock>;
  /** Every row of the list, in order. */
  readonly rowKeys: ReadonlyArray<string>;
  readonly edit: TaskBotOrderEdit | null;
  readonly liveEdit: TaskBotOrderEdit | null;
}): {
  readonly setRegion: (element: HTMLDivElement | null) => void;
  /** What the list's live region says now. */
  readonly said: BotOrderSaid | null;
} {
  const { epicId, tabId, listId } = input;
  const region = useRef<HTMLDivElement | null>(null);
  const latest = useRef(input);
  useLayoutEffect(() => {
    latest.current = input;
  });
  const [said, setSaid] = useState<BotOrderSaid | null>(null);
  const say = useCallback((text: string) => {
    setSaid((current) => ({ text, nonce: (current?.nonce ?? 0) + 1 }));
  }, []);
  const over = useRef<Over | null>(null);
  // Whether a drag is over the list, which watches its rows meanwhile.
  const [watching, setWatching] = useState(false);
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
        current.blocks.some((block) => block.rankKey === key)
        ? key
        : null;
    },
    [epicId, tabId],
  );
  const landing = useCallback(
    (source: EpicCanvasDragSourceData, point: PointLike): Landing | null => {
      const current = latest.current;
      const moved = movedKey(source);
      const list = region.current;
      if (moved === null || current.edit === null || list === null) return null;
      const view = listViewport(list);
      if (view === null) return null;
      const drop = botOrderDropAt({
        blocks: current.blocks,
        rowKeys: current.rowKeys,
        mounted: mountedRows(list),
        viewTop: view.top,
        viewBottom: view.top + view.height,
        y: point.y,
      });
      if (drop === null) return null;
      const entries = movedBotOrder({
        entries: current.edit.entries,
        shown: current.blocks.map((block) => block.rankKey),
        moved,
        before: drop.before,
      });
      return entries === null ? null : { drop, moved, entries };
    },
    [movedKey],
  );
  // The same computation again for a still pointer, drawn as the root
  // context draws it.
  const relocate = useCallback(() => {
    const current = over.current;
    if (current === null) return;
    const next = landing(current.source, current.point);
    over.current = { ...current, landing: next };
    const store = useEpicDndStore.getState();
    if (store.activeSource === null) return;
    store.dropPreviewChanged(
      next === null
        ? null
        : {
            kind: TASK_BOT_ORDER_DROP_TARGET_TYPE,
            viewTabId: tabId,
            listId,
            ...next.drop,
          },
    );
  }, [landing, listId, tabId]);
  const data = useMemo(
    (): TaskBotOrderDropTargetData => ({
      kind: TASK_BOT_ORDER_DROP_TARGET_TYPE,
      viewTabId: tabId,
      epicId,
      listId,
      accepts: (source) => movedKey(source) !== null,
      viewport: () =>
        region.current === null ? null : listViewport(region.current),
      preview: (source, point) => {
        const next = landing(source, point);
        over.current = { source, point, landing: next };
        setWatching(true);
        return next?.drop ?? null;
      },
      drop: (source) => {
        const shown = over.current;
        over.current = null;
        setWatching(false);
        const current = latest.current;
        const landed =
          shown !== null && sameRow(shown.source, source)
            ? shown.landing
            : null;
        if (
          landed === null ||
          current.edit === null ||
          current.liveEdit === null ||
          movedKey(source) !== landed.moved ||
          (landed.drop.before !== null &&
            !current.blocks.some(
              (block) => block.rankKey === landed.drop.before,
            ))
        ) {
          say(REORDER_CANCELLED);
          return;
        }
        if (!botOrderEntriesSchema.safeParse(landed.entries).success) {
          toast.error(ORDER_FULL);
          say(REORDER_CANCELLED);
          return;
        }
        current.liveEdit.save(current.edit, landed.entries);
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
        setWatching(false);
      },
    }),
    [epicId, landing, listId, movedKey, say, tabId],
  );
  // While a drag is over the list: its rows moving, or what it takes
  // changing, moves the line.
  useLayoutEffect(() => {
    if (watching) relocate();
  }, [input.blocks, input.rowKeys, input.liveEdit, relocate, watching]);
  useEffect(() => {
    const list = region.current;
    const scroller = list?.parentElement ?? null;
    if (!watching || list === null || scroller === null) return undefined;
    let frame: number | null = null;
    const soon = (): void => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        relocate();
      });
    };
    const resized =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(soon);
    resized?.observe(list);
    const moved = new MutationObserver(soon);
    moved.observe(list, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });
    scroller.addEventListener("scroll", soon, { passive: true });
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      resized?.disconnect();
      moved.disconnect();
      scroller.removeEventListener("scroll", soon);
    };
  }, [relocate, watching]);
  // Escape cancels a reorder of this list wherever the pointer is.
  useEffect(
    () =>
      subscribeDragCancelled((source) => {
        over.current = null;
        setWatching(false);
        if (movedKey(source) !== null) say(REORDER_CANCELLED);
      }),
    [movedKey, say],
  );
  // Keyed by the mounted list, as a row's drag is by the mounted row: one
  // task's list can be drawn twice in a view tab.
  const { setNodeRef } = useDroppable({
    id: getPaneScopedDndId(tabId, `task-bot-order:${listId}`),
    disabled: input.edit === null,
    data,
  });
  const setRegion = useCallback(
    (element: HTMLDivElement | null) => {
      region.current = element;
      setNodeRef(element?.parentElement ?? null);
    },
    [setNodeRef],
  );
  return { setRegion, said };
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

function sameRow(
  left: EpicCanvasDragSourceData,
  right: EpicCanvasDragSourceData,
): boolean {
  return (
    left.kind === SIDEBAR_NODE_DND_TYPE &&
    right.kind === SIDEBAR_NODE_DND_TYPE &&
    left.nodeId === right.nodeId &&
    left.rowKind === right.rowKind &&
    left.viewTabId === right.viewTabId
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
