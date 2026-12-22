import { useDraggable, type DraggableSyntheticListeners } from "@dnd-kit/core";
import {
  useId,
  useMemo,
  type PointerEvent as ReactPointerEvent,
  type PointerEventHandler,
} from "react";
import { useShallow } from "zustand/react/shallow";
import {
  SIDEBAR_NODE_DND_TYPE,
  getPaneScopedDndId,
  getTaskPanelChatDragId,
  type ChatNameJump,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useVirtualRowPin } from "@/components/task-bots/task-panel/task-panel-virtual-row-pins";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { taskChatIdentity } from "@/components/task-bots/chat-authority";
import { taskChatRole } from "@/components/task-bots/chat-rows";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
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
 * A task panel bot or thread row as a sidebar row drag (`chatRow`), which
 * says which of the two it is (`rowKind`). On a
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
      rowKind,
      title: null,
    }),
    [
      chat.hostId,
      chat.id,
      chat.userId,
      epicId,
      opens,
      rowKind,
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
  return rowDrag(listeners, setNodeRef, isDragging, dragDisabled);
}

/**
 * A chat of the open task as a drag from its name outside the task panel's
 * lists: a worker list, an agent named in a message. It lands as a bot or
 * thread row's drag does ({@link useTaskPanelChatDrag}), on the chat a click on
 * the name opens, at `jump` when that click goes to a message in it.
 *
 * No drag while a drop would open nothing: no `chatId`, a chat this task does
 * not hold as the person's own or that does not open yet, or one on another
 * computer than `hostId` where the name knows it (`null` where it does not).
 */
export function useTaskChatNameDrag(input: {
  readonly chatId: string | null;
  readonly hostId: string | null;
  readonly jump: ChatNameJump | null;
}): TaskPanelChatDrag {
  const { chatId } = input;
  const viewTabId = useEpicViewTabId();
  const epicId = useMaybeOpenEpicId();
  const sessionHostId = useEpicSessionHostId();
  const chat = useMaybeEpicStore(
    useShallow((state) =>
      chatId === null || taskChatRole(state, chatId) === null
        ? null
        : taskChatIdentity(state.chats.byId[chatId], sessionHostId),
    ),
    null,
  );
  const hostId = chat?.hostId ?? null;
  const ownerUserId = chat?.userId ?? null;
  // From the fields, not the caller's object, which is new every render.
  const jumpKind = input.jump?.kind;
  const jumpMessageId = input.jump?.messageId;
  const data = useMemo<EpicCanvasSidebarNodeDragData | undefined>(() => {
    if (
      epicId === null ||
      viewTabId === null ||
      chatId === null ||
      hostId === null
    ) {
      return undefined;
    }
    return {
      kind: SIDEBAR_NODE_DND_TYPE,
      epicId,
      viewTabId,
      hostId,
      nodeId: chatId,
      ownerUserId,
      chatRow: true,
      mentionOnly: false,
      rowKind: null,
      title: null,
      jump:
        jumpKind === undefined || jumpMessageId === undefined
          ? undefined
          : { kind: jumpKind, messageId: jumpMessageId },
    };
  }, [chatId, epicId, hostId, jumpKind, jumpMessageId, ownerUserId, viewTabId]);
  const touchPointer = useDragSourceDisabled();
  const disabled =
    touchPointer ||
    data === undefined ||
    (input.hostId !== null && input.hostId !== hostId);
  const occurrenceId = useId();
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: getTaskPanelChatDragId(occurrenceId),
    disabled,
    data,
  });
  useVirtualRowPin(chatId ?? "", isDragging);
  return rowDrag(listeners, setNodeRef, isDragging, disabled);
}

/**
 * A teammate's bot row as a drag that only reorders the person's Bots list
 * (`teammate-bot`): it is never mentioned, opened or put in a tab, so the
 * row has no drag at all while the list takes no reorder (`reorders`), as
 * before reordering. Pointer only, and none on a coarse pointer, as a bot
 * row's own.
 */
export function useTeammateBotOrderDrag(input: {
  readonly epicId: string;
  readonly viewTabId: string;
  /** The row's key in the list, which keeps it mounted while dragged. */
  readonly rowKey: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly ownerHostId: string;
  readonly title: string;
  readonly reorders: boolean;
}): TaskPanelChatDrag | null {
  const { epicId, viewTabId, chatId, ownerUserId, ownerHostId, title } = input;
  const occurrenceId = useId();
  const dragDisabled = useDragSourceDisabled();
  const data = useMemo<EpicCanvasSidebarNodeDragData>(
    () => ({
      kind: SIDEBAR_NODE_DND_TYPE,
      epicId,
      viewTabId,
      hostId: ownerHostId,
      nodeId: chatId,
      ownerUserId,
      chatRow: false,
      mentionOnly: false,
      rowKind: "teammate-bot",
      title,
    }),
    [chatId, epicId, ownerHostId, ownerUserId, title, viewTabId],
  );
  const disabled = dragDisabled || !input.reorders;
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: getPaneScopedDndId(viewTabId, getTaskPanelChatDragId(occurrenceId)),
    disabled,
    data,
  });
  useVirtualRowPin(input.rowKey, isDragging);
  return disabled && !isDragging
    ? null
    : rowDrag(listeners, setNodeRef, isDragging, dragDisabled);
}

function rowDrag(
  listeners: DraggableSyntheticListeners,
  setNodeRef: (element: HTMLElement | null) => void,
  isDragging: boolean,
  dragDisabled: boolean,
): TaskPanelChatDrag {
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
