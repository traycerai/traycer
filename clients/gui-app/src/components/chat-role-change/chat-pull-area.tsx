import {
  useEffect,
  useEffectEvent,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  DndContext,
  useDndMonitor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
} from "@dnd-kit/core";
import { GripVertical } from "lucide-react";
import {
  ChatPullSensor,
  pulledChatAt,
} from "@/components/chat-role-change/chat-pull-sensor";
import { useChangeTo } from "@/components/chat-role-change/use-change-to";
import { useDropPlaces } from "@/components/chat-role-change/use-drop-places";
import type { ChatOnComputer } from "@/components/chat-role-change/use-offered-places";
import {
  chatWithAllUnder,
  type BeforeNowChat,
  type NowGroup,
} from "@/components/migration-lesson/before-now-pairs";
import {
  ChatMark,
  type NowPull,
} from "@/components/migration-lesson/before-now-view";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useEpicStore } from "@/hooks/use-epic-store";
import { cn } from "@/lib/utils";

const PULL_OPTIONS = { activationConstraint: { distance: 5 } };

/**
 * Only a mouse or a pen pulls, and all of it is seen. So what the library would
 * tell a screen reader stays out of the page.
 */
const NOT_SPOKEN = { container: document.createElement("div") };

/** Measured at each move: what takes a chat can scroll during the pull. */
const underPointer: CollisionDetection = ({
  droppableContainers,
  pointerCoordinates: at,
}) =>
  droppableContainers.flatMap(({ id, node }) => {
    const box = node.current?.getBoundingClientRect();
    return at !== null &&
      box !== undefined &&
      at.x >= box.left &&
      at.x <= box.right &&
      at.y >= box.top &&
      at.y <= box.bottom
      ? [{ id }]
      : [];
  });

interface Pull {
  readonly chatId: string;
  /** Where the pointer was when it began. */
  readonly x: number;
  readonly y: number;
}

/**
 * The drag area of the chats under Now, apart from the one of the app. A drop
 * is only another way to choose from the list of a row.
 */
export function ChatPullArea(props: {
  /** All that stands under Now. */
  readonly groups: readonly NowGroup[];
  readonly onPull: (chatId: string) => void;
  readonly children: (pull: NowPull) => ReactNode;
}): ReactNode {
  const { groups, onPull } = props;
  const sensors = useSensors(useSensor(ChatPullSensor, PULL_OPTIONS));
  const [pull, setPull] = useState<Pull | null>(null);
  const pulled = pull === null ? [] : chatWithAllUnder(groups, pull.chatId);
  return (
    <DndContext
      sensors={sensors}
      autoScroll={false}
      collisionDetection={underPointer}
      accessibility={NOT_SPOKEN}
      onDragStart={({ activatorEvent }) => {
        const chatId = pulledChatAt(activatorEvent.target);
        if (chatId === null || !(activatorEvent instanceof PointerEvent))
          return;
        const { clientX: x, clientY: y } = activatorEvent;
        setPull({ chatId, x, y });
        onPull(chatId);
      }}
    >
      <PressedRows>
        {props.children({
          grip,
          pulled: new Set(pulled.map(({ id }) => id)),
          overHeading:
            pull === null ? null : (
              <PulledChat
                pull={pull}
                chat={pulled.at(0) ?? null}
                onEnd={() => {
                  setPull(null);
                }}
              />
            ),
        })}
      </PressedRows>
    </DndContext>
  );
}

/** One source for all rows, so a pull goes on when its row is drawn elsewhere. */
function PressedRows(props: { readonly children: ReactNode }): ReactNode {
  const { setNodeRef, listeners } = useDraggable({ id: "chat" });
  return (
    <div ref={setNodeRef} className="contents" {...listeners}>
      {props.children}
    </div>
  );
}

function grip(chat: BeforeNowChat): ReactNode {
  return <Grip chatId={chat.id} />;
}

function Grip(props: { readonly chatId: string }): ReactNode {
  const row = useChatOnComputer(props.chatId);
  return row === null ? null : <GripOf {...row} />;
}

function GripOf(row: ChatOnComputer): ReactNode {
  return useDropPlaces(row) === null ? null : (
    <GripVertical
      aria-hidden
      data-pull={row.chat.id}
      className="absolute left-0 size-3 text-muted-foreground opacity-0 group-hover/chat-row:opacity-100 @2xl:-left-2.5"
    />
  );
}

function useChatOnComputer(chatId: string): ChatOnComputer | null {
  const epicId = useEpicStore((state) => state.epicId);
  const chat = useEpicStore((state) => chatRow(state.chats.byId, chatId));
  const hostId = chat?.hostId ?? null;
  return chat === null || hostId === null ? null : { epicId, chat, hostId };
}

interface PulledProps {
  readonly pull: Pull;
  readonly onEnd: () => void;
}

function PulledChat(
  props: PulledProps & { readonly chat: BeforeNowChat | null },
): ReactNode {
  const { chat } = props;
  const row = useChatOnComputer(props.pull.chatId);
  return chat === null || row === null ? (
    <EndOfPull onEnd={props.onEnd} />
  ) : (
    <PulledRow {...props} chat={chat} row={row} />
  );
}

/** The strip over the heading of Now, and the label at the pointer. */
function PulledRow(
  props: PulledProps & {
    readonly chat: BeforeNowChat;
    readonly row: ChatOnComputer;
  },
): ReactNode {
  const { row, onEnd } = props;
  const places = useDropPlaces(row);
  const changeTo = useChangeTo(row);
  const { setNodeRef, isOver } = useDroppable({ id: "bot" });
  useDndMonitor({
    onDragEnd: ({ over }) => {
      onEnd();
      if (over !== null) changeTo({ kind: "bot" });
    },
    onDragCancel: onEnd,
  });
  if (places === null) return <EndOfPull onEnd={onEnd} />;
  return (
    <>
      {places.includes("bot") ? (
        <div className="absolute inset-0 flex bg-popover px-3 py-1.5 @2xl:px-5">
          <div
            ref={setNodeRef}
            className={cn(
              "grid min-w-0 flex-1 place-items-center rounded-md border-[1.5px] border-dashed border-info text-center font-medium",
              isOver && "border-solid bg-info/14",
            )}
          >
            Drop here to make it a bot
          </div>
        </div>
      ) : null}
      <Label {...props}>{isOver ? "becomes a bot" : null}</Label>
    </>
  );
}

/** The chat beside the pointer. It also sees how a pull ends without a drop. */
function Label(
  props: PulledProps & {
    readonly chat: BeforeNowChat;
    /** What the chat becomes where the pointer is. */
    readonly children: string | null;
  },
): ReactNode {
  const { chat, pull } = props;
  const [{ x, y }, setPointer] = useState<{ x: number; y: number }>(pull);
  const end = useEffectEvent(props.onEnd);
  useEffect(() => {
    const listening = new AbortController();
    const { signal } = listening;
    window.addEventListener(
      "pointermove",
      ({ buttons, clientX, clientY }) => {
        // It was let go where the app does not hear it.
        if (buttons === 0) end();
        else setPointer({ x: clientX, y: clientY });
      },
      { signal },
    );
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        // The window around would close.
        event.stopPropagation();
        end();
      },
      { capture: true, signal },
    );
    window.addEventListener(
      "blur",
      () => {
        end();
      },
      { signal },
    );
    return () => {
      listening.abort();
    };
  }, []);
  return createPortal(
    <div
      style={
        {
          "--x": `${String(x + 14)}px`,
          "--y": `${String(y + 20)}px`,
        } as CSSProperties
      }
      className="pointer-events-none fixed top-0 left-0 z-50 flex translate-x-[min(var(--x),100vw-100%-0.5rem)] translate-y-[min(var(--y),100vh-100%-0.5rem)] items-center gap-2 rounded-lg bg-popover px-3 py-1.5 text-ui-sm font-medium whitespace-nowrap text-popover-foreground shadow-xl ring-1 ring-foreground/10"
    >
      <ChatMark chat={chat} />
      <span className="max-w-52 truncate">{chat.name}</span>
      {props.children === null ? null : (
        <span className="font-normal text-muted-foreground">
          {props.children}
        </span>
      )}
    </div>,
    document.body,
  );
}

function EndOfPull(props: { readonly onEnd: () => void }): ReactNode {
  const end = useEffectEvent(props.onEnd);
  useEffect(() => {
    end();
  }, []);
  return null;
}
