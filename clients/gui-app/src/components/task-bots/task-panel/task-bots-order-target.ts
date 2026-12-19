import { useDroppable } from "@dnd-kit/core";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useId,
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
import type { TaskBotOrderEdit } from "@/hooks/organization/organization-bot-orders";
import {
  BotOrderEditsContext,
  type BotOrderSave,
} from "@/hooks/organization/organization-bot-order-edits";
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

/**
 * The Bots list as the place a bot row is dropped to reorder it.
 *
 * It takes a drag of one of its own live bot rows, the person's own or a
 * teammate's, while `edit` lets the person reorder: not a thread, an archived
 * row, a bot still opening, or a row that can only be mentioned. Where a
 * release lands is read from the rows the list has mounted, within the part
 * of its scroller they are seen in (`botOrderDropAt`), and a release that
 * would move nothing shows no line.
 *
 * `edit` is the order the person was shown when the drag began, kept for the
 * whole drag; `liveEdit` is whether they may still reorder now. A release
 * checks again that the list takes the row and lands it somewhere, then
 * sends the whole new order at the version shown.
 *
 * What it tells the list's polite live region (`said`): where the bot went,
 * or that the reorder was cancelled.
 */
export function useBotOrderDropTarget(input: {
  readonly epicId: string;
  readonly tabId: string;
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
  const { epicId, tabId } = input;
  const region = useRef<HTMLDivElement | null>(null);
  const latest = useRef(input);
  useLayoutEffect(() => {
    latest.current = input;
  });
  const [said, setSaid] = useState<BotOrderSaid | null>(null);
  // The save this list's last drop sent: once the person leaves the task (the
  // list goes, or shows another task), its lists stop holding the dropped
  // order, and the save keeps the task locked until its outcome.
  const edits = use(BotOrderEditsContext)?.edits ?? null;
  const sent = useRef<BotOrderSave | null>(null);
  useEffect(
    () => () => {
      if (sent.current !== null) edits?.leave(sent.current);
      sent.current = null;
    },
    [edits, epicId],
  );
  const say = useCallback((text: string) => {
    setSaid((current) => ({ text, nonce: (current?.nonce ?? 0) + 1 }));
  }, []);
  const data = useMemo((): TaskBotOrderDropTargetData => {
    const movedKey = (source: EpicCanvasDragSourceData): string | null => {
      const current = latest.current;
      if (
        current.edit === null ||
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
    };
    const landing = (
      source: EpicCanvasDragSourceData,
      point: PointLike,
    ): {
      readonly drop: TaskBotOrderDrop;
      readonly moved: string;
      readonly entries: ReadonlyArray<string>;
    } | null => {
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
    };
    return {
      kind: TASK_BOT_ORDER_DROP_TARGET_TYPE,
      viewTabId: tabId,
      epicId,
      accepts: (source) => movedKey(source) !== null,
      viewport: () =>
        region.current === null ? null : listViewport(region.current),
      preview: (source, point) => landing(source, point)?.drop ?? null,
      drop: (source, point) => {
        const current = latest.current;
        const landed = landing(source, point);
        if (
          landed === null ||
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
        sent.current = current.liveEdit.save(
          current.edit.version,
          landed.entries,
        );
        const shown = landed.entries.filter((key) =>
          current.blocks.some((block) => block.rankKey === key),
        );
        const name =
          current.blocks.find((block) => block.rankKey === landed.moved)
            ?.name ?? "";
        say(
          `Moved ${name} to ${String(shown.indexOf(landed.moved) + 1)} of ${String(shown.length)}`,
        );
      },
      cancel: () => {
        say(REORDER_CANCELLED);
      },
    };
  }, [epicId, say, tabId]);
  // Keyed by the mounted list, as a row's drag is by the mounted row: one
  // task's list can be drawn twice in a view tab.
  const occurrenceId = useId();
  const { setNodeRef } = useDroppable({
    id: getPaneScopedDndId(tabId, `task-bot-order:${occurrenceId}`),
    disabled: input.edit === null,
    data,
  });
  const setRegion = useCallback(
    (element: HTMLDivElement | null) => {
      region.current = element;
      setNodeRef(element);
    },
    [setNodeRef],
  );
  return { setRegion, said };
}

/** One announcement, told apart from an earlier one with the same words. */
export interface BotOrderSaid {
  readonly text: string;
  readonly nonce: number;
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
