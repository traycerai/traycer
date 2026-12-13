import { useDraggable } from "@dnd-kit/core";
import {
  useId,
  useMemo,
  type PointerEvent as ReactPointerEvent,
  type PointerEventHandler,
} from "react";
import {
  TASK_PANEL_CHAT_DND_TYPE,
  getTaskPanelChatDragId,
  type EpicCanvasTaskPanelChatDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useVirtualRowPin } from "@/components/epic-canvas/sidebar/virtual-row-pins";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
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
 * A task panel bot or thread row as a drag source whose only drop is a
 * message box, where it becomes an @mention of the chat.
 *
 * Pointer only: the row takes the pointer sensor's press and never the
 * keyboard sensor's, so Enter and Space reach the row's own buttons as they
 * always have. A coarse pointer gets no drag at all (`useDragSourceDisabled`).
 * A control inside the row that must keep its press stops it from reaching
 * the row ({@link stopRowDrag}). A chat read-only or set aside while the
 * task's chats are updated is no drag source: a mention offers it work it
 * cannot take.
 */
export function useTaskPanelChatDrag(input: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly sessionHostId: string;
  readonly chat: TaskChatRow;
  readonly rowKind: "bot" | "thread";
  readonly label: string;
  readonly pinKey: string | null;
}): TaskPanelChatDrag {
  const { epicId, viewTabId, sessionHostId, chat, rowKind, label } = input;
  const occurrenceId = useId();
  const deviceHasNoDrag = useDragSourceDisabled();
  const powers = useChatPowers(chat.id, chat.hostId);
  const dragDisabled = deviceHasNoDrag || powers !== "full";
  const data = useMemo<EpicCanvasTaskPanelChatDragData>(
    () => ({
      kind: TASK_PANEL_CHAT_DND_TYPE,
      epicId,
      viewTabId,
      chatId: chat.id,
      ownerUserId: chat.userId,
      hostId: chat.hostId ?? sessionHostId,
      occurrenceId,
      rowKind,
      label,
    }),
    [
      chat.hostId,
      chat.id,
      chat.userId,
      epicId,
      label,
      occurrenceId,
      rowKind,
      sessionHostId,
      viewTabId,
    ],
  );
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: getTaskPanelChatDragId(occurrenceId),
    disabled: dragDisabled,
    data,
  });
  useVirtualRowPin(input.pinKey ?? `${rowKind}:${chat.id}`, isDragging);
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
