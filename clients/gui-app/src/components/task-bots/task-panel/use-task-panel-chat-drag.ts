import { useDraggable } from "@dnd-kit/core";
import {
  useId,
  useMemo,
  type PointerEvent as ReactPointerEvent,
  type PointerEventHandler,
} from "react";
import {
  SIDEBAR_NODE_DND_TYPE,
  getPaneScopedDndId,
  getTaskPanelChatDragId,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useVirtualRowPin } from "@/components/task-bots/task-panel/task-panel-virtual-row-pins";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import type { TaskChatRow } from "./task-bots-model";

/** What a draggable panel row puts on its element. */
export interface TaskPanelChatDrag {
  readonly setNodeRef: (element: HTMLElement | null) => void;
  /** The pointer sensor's press; `undefined` where the device has no drag. */
  readonly onPointerDown: PointerEventHandler<HTMLElement> | undefined;
  readonly isDragging: boolean;
  /** The grab cursor, or `null` where the device has no drag. */
  readonly cursorClass: string | null;
}

/**
 * A task panel bot or thread row as a sidebar row drag (`chatRow`). On a
 * message box it becomes the chip the box's @-menu gives for the chat, and is
 * refused where that menu does not offer it. On the canvas it lands as an
 * artifact row does, opening the tile a click on the row opens: split beside
 * a pane, a tab in a pane or its tab strip, or a new header tab, and an
 * already open tab moves there. A row whose click opens nothing (`opens`
 * false: set aside, or a bot being moved) drags to a message box only
 * (`mentionOnly`).
 *
 * Pointer only: the row takes the pointer sensor's press and never the
 * keyboard sensor's, so Enter and Space reach the row's own buttons as they
 * always have. A coarse pointer gets no drag at all (`useDragSourceDisabled`).
 * A control inside the row that must keep its press stops it from reaching
 * the row ({@link stopRowDrag}). The drag id is the mounted row's own: the
 * same chat can have a row in the Bots and in the Threads list at once.
 */
export function useTaskPanelChatDrag(input: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly sessionHostId: string;
  readonly chat: TaskChatRow;
  readonly rowKind: "bot" | "thread";
  /** Whether a click on the row opens its chat. */
  readonly opens: boolean;
}): TaskPanelChatDrag {
  const { epicId, viewTabId, sessionHostId, chat, rowKind, opens } = input;
  const occurrenceId = useId();
  const dragDisabled = useDragSourceDisabled();
  const data = useMemo<EpicCanvasSidebarNodeDragData>(
    () => ({
      kind: SIDEBAR_NODE_DND_TYPE,
      epicId,
      viewTabId,
      hostId: chat.hostId ?? sessionHostId,
      nodeId: chat.id,
      ownerUserId: chat.userId,
      chatRow: true,
      mentionOnly: !opens,
    }),
    [
      chat.hostId,
      chat.id,
      chat.userId,
      epicId,
      opens,
      sessionHostId,
      viewTabId,
    ],
  );
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: getPaneScopedDndId(viewTabId, getTaskPanelChatDragId(occurrenceId)),
    disabled: dragDisabled,
    data,
  });
  useVirtualRowPin(`${rowKind}:${chat.id}`, isDragging);
  const pointerDown: unknown = listeners?.onPointerDown;
  const onPointerDown =
    typeof pointerDown === "function"
      ? (event: ReactPointerEvent<HTMLElement>) => {
          Reflect.apply(pointerDown, undefined, [event]);
        }
      : undefined;
  const grabCursor = isDragging ? "cursor-grabbing" : "cursor-grab";
  return {
    setNodeRef,
    onPointerDown,
    isDragging,
    cursorClass: dragDisabled ? null : grabCursor,
  };
}

/** Keeps a control's press inside a draggable row from starting the drag. */
export function stopRowDrag(event: ReactPointerEvent): void {
  event.stopPropagation();
}
