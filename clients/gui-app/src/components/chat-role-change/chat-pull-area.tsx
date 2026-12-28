import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { GripVertical } from "lucide-react";
import { AskBeforeChange } from "@/components/chat-role-change/ask-before-change";
import {
  followPress,
  type PointerAt,
} from "@/components/chat-role-change/follow-press";
import { useDropPlaces } from "@/components/chat-role-change/use-drop-places";
import {
  useChatOnComputer,
  type ChatOnComputer,
} from "@/components/chat-role-change/use-offered-places";
import {
  chatWithAllUnder,
  type BeforeNowChat,
  type NowGroup,
} from "@/components/migration-lesson/before-now-pairs";
import {
  ChatMark,
  type NowPull,
} from "@/components/migration-lesson/before-now-view";
import { cn } from "@/lib/utils";

interface Pull {
  readonly chatId: string;
  readonly from: PointerAt;
}

/** What is shown of a pull, as the pointer moves it. */
interface ShownPull {
  readonly move: (at: PointerAt) => void;
  /** Whether the chat is dropped when it is let go there. */
  readonly isDrop: (at: PointerAt) => boolean;
}

/**
 * Where the chats under Now can be pulled, apart from the drag area of the app.
 * A drop is only another way to choose from the list of a row.
 */
export function ChatPullArea(props: {
  /** All that stands under Now. */
  readonly groups: readonly NowGroup[];
  /** Runs when the change of a drop is sent. `null` where nothing waits for it. */
  readonly onSay: (() => void) | null;
  readonly children: (pull: NowPull) => ReactNode;
}): ReactNode {
  const [pull, setPull] = useState<Pull | null>(null);
  const [droppedId, setDroppedId] = useState<string | null>(null);
  const shown = useRef<ShownPull>(null);
  const endPress = useRef<(() => void) | null>(null);
  /** The pointer that pulled last, until it presses anew. */
  const pulledBy = useRef<number | null>(null);
  const isClickOfPull = useRef(false);
  const end = (): void => {
    endPress.current?.();
  };
  useEffect(
    () => () => {
      endPress.current?.();
    },
    [],
  );
  const press = ({
    currentTarget,
    nativeEvent,
  }: ReactPointerEvent<HTMLDivElement>): void => {
    const { pointerId } = nativeEvent;
    // A finger can press while the mouse that pulled is still down.
    if (pointerId === pulledBy.current) pulledBy.current = null;
    const chatId = pulledChatOf(nativeEvent);
    if (chatId === null) return;
    end();
    endPress.current = followPress(nativeEvent, currentTarget, {
      start: (from) => {
        pulledBy.current = pointerId;
        setPull({ chatId, from });
      },
      move: (at) => {
        shown.current?.move(at);
      },
      drop: (at) => {
        if (shown.current?.isDrop(at) === true) setDroppedId(chatId);
      },
      end: () => {
        setPull(null);
      },
    });
  };
  const pulled =
    pull === null ? [] : chatWithAllUnder(props.groups, pull.chatId);
  return (
    <>
      <div
        className="contents"
        onPointerDown={press}
        onPointerUpCapture={({ pointerId }) => {
          isClickOfPull.current = pointerId === pulledBy.current;
        }}
        onClickCapture={(event) => {
          // The press was a pull, so it picks no row. A key has no `detail`.
          if (isClickOfPull.current && event.detail > 0)
            event.stopPropagation();
        }}
      >
        {props.children({
          grip,
          pulled: pulled.map(({ id }) => id),
          overHeading:
            pull === null ? null : (
              <PulledChat
                ref={shown}
                pull={pull}
                chat={pulled.at(0) ?? null}
                onEnd={end}
              />
            ),
        })}
      </div>
      {droppedId === null ? null : (
        <DroppedChat
          chatId={droppedId}
          onSay={props.onSay}
          onEnd={() => {
            setDroppedId(null);
          }}
        />
      )}
    </>
  );
}

/**
 * The chat of the row that was pressed, `null` where nothing is pulled: the grip
 * of a row that can be pulled carries its id. A finger scrolls the list.
 */
function pulledChatOf(press: PointerEvent): string | null {
  const { button, isPrimary, pointerType, target } = press;
  if (!isPrimary || button !== 0 || pointerType === "touch") return null;
  if (!(target instanceof Element)) return null;
  const grip = target.closest("button")?.querySelector("[data-pull]");
  return grip?.getAttribute("data-pull") ?? null;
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

interface PulledProps {
  readonly ref: Ref<ShownPull>;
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
  const { ref, pull, chat, row, onEnd } = props;
  const places = useDropPlaces(row);
  const strip = useRef<HTMLDivElement>(null);
  const [{ x, y, isOver }, setAt] = useState({
    ...pull.from,
    isOver: false,
  });
  const wasSeenLit = useRef(false);
  useLayoutEffect(() => {
    if (!isOver) return undefined;
    const callOff = oncePainted(() => {
      wasSeenLit.current = true;
    });
    return () => {
      callOff();
      wasSeenLit.current = false;
    };
  }, [isOver]);
  useImperativeHandle(ref, () => ({
    move: (at) => {
      // At once: a strip that was left takes nothing, also in the same frame.
      flushSync(() => {
        setAt({ ...at, isOver: isOn(strip.current, at) });
      });
    },
    isDrop: (at) => wasSeenLit.current && isOn(strip.current, at),
  }));
  if (places === null) return <EndOfPull onEnd={onEnd} />;
  return (
    <>
      {places.includes("bot") ? (
        <div className="absolute inset-0 flex bg-popover px-3 py-1.5 @2xl:px-5">
          <div
            ref={strip}
            className={cn(
              "grid min-w-0 flex-1 place-items-center rounded-md border-[1.5px] border-dashed border-info text-center font-medium",
              isOver && "border-solid bg-info/14",
            )}
          >
            Drop here to make it a bot
          </div>
        </div>
      ) : null}
      {createPortal(
        <div
          style={
            {
              "--x": `${String(x + 14)}px`,
              "--y": `${String(y + 20)}px`,
            } as CSSProperties
          }
          className="pointer-events-none fixed top-0 left-0 z-50 flex translate-x-[clamp(var(--safe-area-gutter-left),var(--x),100vw-100%-var(--safe-area-gutter-right))] translate-y-[clamp(var(--safe-area-gutter-top),var(--y),100vh-100%-var(--safe-area-gutter-bottom))] items-center gap-2 rounded-lg bg-popover px-3 py-1.5 text-ui-sm font-medium whitespace-nowrap text-popover-foreground shadow-xl ring-1 ring-foreground/10"
        >
          <ChatMark chat={chat} />
          <span className="max-w-52 truncate">{chat.name}</span>
          {isOver ? (
            <span className="font-normal text-muted-foreground">
              becomes a bot
            </span>
          ) : null}
        </div>,
        document.body,
      )}
    </>
  );
}

/** The question before the chat is changed. */
function DroppedChat(props: {
  readonly chatId: string;
  readonly onSay: (() => void) | null;
  readonly onEnd: () => void;
}): ReactNode {
  const row = useChatOnComputer(props.chatId);
  return row === null ? (
    <EndOfPull onEnd={props.onEnd} />
  ) : (
    <AskBeforeChange
      {...row}
      place={{ kind: "bot" }}
      returnFocusTo={null}
      onSay={props.onSay}
      onClose={props.onEnd}
    />
  );
}

/** Asked of the page each time: the strip can move, and its corners are round. */
function isOn(element: Element | null, { x, y }: PointerAt): boolean {
  return element?.contains(document.elementFromPoint(x, y)) ?? false;
}

/** Calls `act` in the frame after the one that paints what the page has now. */
function oncePainted(act: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(act);
  });
  return () => {
    cancelAnimationFrame(frame);
  };
}

/** The chat went, or cannot be pulled any more. */
function EndOfPull(props: { readonly onEnd: () => void }): ReactNode {
  const end = useEffectEvent(props.onEnd);
  useEffect(() => {
    end();
  }, []);
  return null;
}
