import { useDraggable, type DraggableSyntheticListeners } from "@dnd-kit/core";
import {
  useId,
  useMemo,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
  type TouchEventHandler,
} from "react";
import { useShallow } from "zustand/react/shallow";
import {
  SIDEBAR_NODE_DND_TYPE,
  TOUCH_HOLD_DRAG_TOLERANCE,
  getPaneScopedDndId,
  getTaskPanelChatDragId,
  type ChatNameJump,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useVirtualRowPin } from "@/components/task-bots/task-panel/task-panel-virtual-row-pins";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import {
  pointerDragSource,
  type PointerDragSource,
} from "@/components/epic-canvas/dnd/use-pointer-drag-source";
import { closeRowMenu } from "@/components/epic-canvas/sidebar/close-row-menu";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { taskChatIdentity } from "@/components/task-bots/chat-authority";
import { taskChatRole } from "@/components/task-bots/chat-rows";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { recordedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { useChatsDrawnAhead } from "@/providers/open-chat-rows-context";
import type { TaskChatRow } from "./task-bots-model";

/** A Bots list row's drag: a mouse's press, or a finger's hold. */
export interface RowDragSource extends PointerDragSource {
  /** The touch sensor's press; `undefined` while there is no drag. */
  readonly onTouchStart: TouchEventHandler<HTMLElement> | undefined;
  /** Closes the menu the hold opened, once the finger moves the row. */
  readonly onTouchMove: TouchEventHandler<HTMLElement>;
}

/**
 * A Bots list row's listeners. A mouse drags on a press, as everywhere. A
 * finger drags after the hold that opens the row's menu
 * (`EpicCanvasTouchSensor`), and the menu closes once that drag moves, so the
 * row follows the finger. On a touch-primary device only a mouse's press
 * reaches the pointer sensor: a pen's press there starts a scroll, and drags
 * nothing.
 */
function useRowDragSource(
  listeners: DraggableSyntheticListeners,
  setNodeRef: (element: HTMLElement | null) => void,
  isDragging: boolean,
): RowDragSource {
  const touchPrimary = useDragSourceDisabled();
  const pressRef = useRef<{ readonly x: number; readonly y: number } | null>(
    null,
  );
  const pointer = pointerDragSource(listeners, setNodeRef, isDragging, false);
  const pressed = pointer.onPointerDown;
  const touchStart: unknown = listeners?.onTouchStart;
  return {
    ...pointer,
    onPointerDown:
      pressed === undefined
        ? undefined
        : (event: ReactPointerEvent<HTMLElement>) => {
            if (touchPrimary && event.pointerType !== "mouse") return;
            pressed(event);
          },
    onTouchStart:
      typeof touchStart === "function"
        ? (event: ReactTouchEvent<HTMLElement>) => {
            const touch = event.touches.item(0);
            pressRef.current =
              touch === null ? null : { x: touch.clientX, y: touch.clientY };
            Reflect.apply(touchStart, undefined, [event]);
          }
        : undefined,
    onTouchMove: (event: ReactTouchEvent<HTMLElement>) => {
      const press = pressRef.current;
      const touch = event.touches.item(0);
      if (!isDragging || press === null || touch === null) return;
      if (
        Math.hypot(touch.clientX - press.x, touch.clientY - press.y) >
        TOUCH_HOLD_DRAG_TOLERANCE
      ) {
        pressRef.current = null;
        closeRowMenu(event.currentTarget);
      }
    },
  };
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
 * (`mentionOnly`). A row drawn ahead of the task's list does not drag: every
 * place it could be dropped on asks the task for the chat.
 *
 * The row takes the pointer sensor's press and the touch sensor's hold
 * ({@link useRowDragSource}), and never the keyboard sensor's, so Enter and
 * Space reach the row's own buttons as they always have.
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
}): RowDragSource {
  const { epicId, viewTabId, sessionHostId, chat, rowKind, opens } = input;
  const occurrenceId = useId();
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
    disabled: useChatsDrawnAhead(),
    data,
  });
  useVirtualRowPin(`${rowKind}:${chat.id}`, isDragging);
  return useRowDragSource(listeners, setNodeRef, isDragging);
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
}): PointerDragSource {
  const { chatId } = input;
  const viewTabId = useEpicViewTabId();
  const epicId = useMaybeOpenEpicId();
  const sessionHostId = useEpicSessionHostId();
  const chat = useMaybeEpicStore(
    useShallow((state) => {
      if (chatId === null || taskChatRole(state, chatId) === null) return null;
      const listed = taskChatIdentity(state.chats.byId[chatId], sessionHostId);
      if (listed.hostId === null) return null;
      // A name says which chat by its id alone, and the row the task lists
      // under that id can be another person's.
      const address = { id: chatId, hostId: listed.hostId };
      return { ...address, ownerUserId: recordedChatOwner(state, address) };
    }),
    null,
  );
  const hostId = chat?.hostId ?? null;
  const ownerUserId = chat?.ownerUserId ?? null;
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
  const ahead = useChatsDrawnAhead();
  const disabled =
    touchPointer ||
    ahead ||
    data === undefined ||
    (input.hostId !== null && input.hostId !== hostId);
  const occurrenceId = useId();
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: getTaskPanelChatDragId(occurrenceId),
    disabled,
    data,
  });
  useVirtualRowPin(chatId ?? "", isDragging);
  return pointerDragSource(listeners, setNodeRef, isDragging, disabled);
}

/**
 * A teammate's bot row as a drag that only reorders the person's Bots list
 * (`teammate-bot`): it is never mentioned, opened or put in a tab, so the
 * row has no drag at all while the list takes no reorder (`reorders`), as
 * before reordering. A press or a hold, as a bot row's own.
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
}): RowDragSource | null {
  const { epicId, viewTabId, chatId, ownerUserId, ownerHostId, title } = input;
  const occurrenceId = useId();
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
  const disabled = !input.reorders;
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: getPaneScopedDndId(viewTabId, getTaskPanelChatDragId(occurrenceId)),
    disabled,
    data,
  });
  useVirtualRowPin(input.rowKey, isDragging);
  const source = useRowDragSource(listeners, setNodeRef, isDragging);
  return disabled && !isDragging ? null : source;
}

/**
 * Keeps a control's press inside a draggable row from starting the drag: a
 * mouse's press, or the touch a finger's hold begins with.
 */
export function stopRowDrag(event: ReactPointerEvent | ReactTouchEvent): void {
  event.stopPropagation();
}
