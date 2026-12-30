import { Fragment, use, useCallback, useState, type ReactNode } from "react";
import { ChatBlockNavigationAnchor } from "@/components/chat/chat-navigation-highlight";
import { Bot, ChevronRight } from "lucide-react";
import { useOpenAgentConversation } from "@/components/agent-conversation/use-open-agent-conversation";
import {
  exchangeLineFailure,
  exchangeLineWords,
  namedExchangePeers,
  type CourierExchange,
} from "@/components/courier/courier-bot-exchanges";
import {
  courierPeerNameIn,
  useCourierPeerName,
} from "@/components/courier/courier-peer-name";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { useClickNotDrag } from "@/components/chat/use-click-not-drag";
import { chatRow } from "@/components/task-bots/chat-rows";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { cn } from "@/lib/utils";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * Where a bot messaged other bots or threads, or heard from them, in its
 * conversation: one quiet activity row on the bot's side, as the Detailed
 * view draws the work a turn did ("Read 2 files"), naming each chat by its
 * mark and name, a bot by its mascot and a thread by the thread mark, so a
 * glance says which bot it was: "Messaged A",
 * "A and B", "A, B and C", "A, B and 2 others". A back and forth with one
 * chat is one line counting its messages (`exchangeLineWords`). It has no
 * time and no actions; a name opens that chat. The row never wraps: names
 * shorten instead, so on touch each name's taller hit area covers only that
 * name. A row is itself a button, behind its names, opening the tab of this
 * chat's conversation with the chat it names, at the row's first message,
 * or with several chats a menu of those conversations; its caret says so,
 * on hover as every activity row's does, and always on touch.
 */
export function CourierBotExchangeLine(props: {
  readonly exchange: CourierExchange;
  /** Its names, which find reads; the words around them it does not. */
  readonly findUnitId: string;
}): ReactNode {
  const { direction, peers, messageId, receiptPeer } = props.exchange;
  const words = exchangeLineWords(props.exchange);
  const failure = exchangeLineFailure(props.exchange);
  // The drawn words count what did not arrive; the row's spoken name also
  // says which chats, when it names several.
  const failedNames = useChatNamesPhrase(
    failure === null || peers.length === 1
      ? NO_CHATS
      : props.exchange.failedPeers,
  );
  const failureLabel =
    failure === null
      ? null
      : [failure, failedNames].filter((part) => part !== "").join(" to ");
  const named = namedExchangePeers(props.exchange);
  const others = peers.length - named.length;
  const scope = useCourierChatScope();
  const openConversation = useOpenAgentConversation();
  const open =
    scope === null
      ? null
      : (peer: string, index: number) => {
          const receipt =
            index === 0 && messageId !== null && receiptPeer !== undefined
              ? {
                  kind: "receipt" as const,
                  messageId,
                  receiverAgentId:
                    receiptPeer.direction === "sent"
                      ? receiptPeer.agentId
                      : scope.chatId,
                  senderAgentId:
                    receiptPeer.direction === "sent"
                      ? scope.chatId
                      : receiptPeer.agentId,
                }
              : null;
          openConversation({
            epicId: scope.taskId,
            from: scope.chatId,
            to: peer,
            ...(receipt === null ? {} : { receipt }),
            messageId: index === 0 ? messageId : null,
          });
        };
  const line = (
    <div
      data-courier-exchange-line={direction}
      // On touch each name gets a finger-sized hit area, the line's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      // On touch the names' taller hit areas reach past the line into the
      // bubble drawn after it, so the line stands above that bubble there.
      className="relative flex w-full justify-start py-0.5 pointer-coarse:z-10"
    >
      {/* What a reader's place holds on to when the line is at the top of
          the view: the line's own box, with no words, since its words change
          as the run grows and a place is held by the words it was read at. */}
      <span aria-hidden className="pointer-events-none absolute inset-0" />
      <div className="group/exchange relative flex max-w-full min-w-0">
        {/* The whole line opens the conversation, or with several chats a
            menu of them; the names, drawn above it, open their own chats. */}
        {open === null || scope === null ? null : (
          <ExchangeLineOpener
            ownChatId={scope.chatId}
            peers={peers}
            open={open}
            label={
              failureLabel === null
                ? "Read these messages"
                : `Read these messages, ${failureLabel}`
            }
          />
        )}
        <p
          data-chat-find-unit={props.findUnitId}
          className={cn(
            "m-0 flex max-w-full min-w-0 items-center gap-x-1 px-1 py-1 text-left text-ui-sm whitespace-nowrap text-muted-foreground",
            open !== null && "pointer-events-none",
          )}
        >
          {/* On a narrow screen the words around the names give way first,
              to an ellipsis: each name keeps room for its mark and a little
              of its title, so no mark slides over the next one. */}
          <span data-find-skip="" className="min-w-0 shrink truncate">
            {words.before}
          </span>
          {named.map((peer, index) => {
            const last = index === named.length - 1;
            // A comma after every name but the last two, and "and" before
            // the last; past three, a comma after each name before the count.
            const comma = others === 0 ? index < named.length - 2 : !last;
            return (
              <Fragment key={peer}>
                {index > 0 && last && others === 0 ? (
                  <span data-find-skip="" className="shrink-0">
                    and
                  </span>
                ) : null}
                <span className="pointer-events-auto inline-flex min-w-8 items-center">
                  <ExchangePeerName chatId={peer} />
                  {comma ? (
                    <span data-find-skip="" className="shrink-0">
                      ,
                    </span>
                  ) : null}
                </span>
              </Fragment>
            );
          })}
          {others === 0 ? null : (
            <span data-find-skip="" className="min-w-0 shrink truncate">
              and {others} others
            </span>
          )}
          {words.after === null ? null : (
            <span data-find-skip="" className="min-w-0 shrink truncate">
              {words.after}
            </span>
          )}
          {failure === null ? null : (
            // Said once: by the row's name where the row is a button, by
            // these words otherwise. The words and the caret keep their room.
            <span
              data-find-skip=""
              aria-hidden={open === null ? undefined : true}
              className="shrink-0 text-destructive"
            >
              <span aria-hidden>·</span> {failure}
            </span>
          )}
          {open === null ? null : (
            <ChevronRight
              className="size-3.5 shrink-0 -translate-x-1 opacity-0 transition-[opacity,transform] group-hover/exchange:translate-x-0 group-hover/exchange:opacity-100 group-has-focus-visible/exchange:translate-x-0 group-has-focus-visible/exchange:opacity-100 pointer-coarse:translate-x-0 pointer-coarse:opacity-100"
              aria-hidden
            />
          )}
        </p>
      </div>
    </div>
  );
  return withJoinedSendAnchor(props.exchange, line);
}

function withJoinedSendAnchor(
  { send }: CourierExchange,
  line: ReactNode,
): ReactNode {
  if (!send) return line;
  return (
    <ChatBlockNavigationAnchor blockId={send.id} segment={send}>
      {line}
    </ChatBlockNavigationAnchor>
  );
}

/**
 * The button a line is, behind its names: with one chat it opens that
 * conversation; with several it offers one entry per conversation.
 */
function ExchangeLineOpener(props: {
  readonly ownChatId: string;
  readonly peers: ReadonlyArray<string>;
  readonly open: (peer: string, index: number) => void;
  /** The row's spoken name, which says what did not arrive. */
  readonly label: string;
}): ReactNode {
  const { ownChatId, peers, open, label } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const single = peers.length === 1;
  const button = (
    <Button
      type="button"
      variant="muted"
      size="activity-row"
      // The menu opens on a finished click, as the single line does: a touch
      // that is cancelled or becomes a swipe opens nothing, and a click with
      // no pointer (assistive technology) opens it too. Its keys stay the
      // menu's own.
      onPointerDown={
        single
          ? undefined
          : (event) => {
              event.preventDefault();
            }
      }
      onClick={() => {
        if (single) open(peers[0], 0);
        else setMenuOpen((wasOpen) => !wasOpen);
      }}
      aria-label={label}
      className="absolute inset-0"
    />
  );
  if (single) return button;
  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {peers.map((peer, index) => (
          <DropdownMenuItem
            key={peer}
            onSelect={() => {
              open(peer, index);
            }}
          >
            <ExchangeMark chatId={ownChatId} />
            <ConversationName chatId={ownChatId} />
            <span aria-label="and">⇄</span>
            <ExchangeMark chatId={peer} />
            <ConversationName chatId={peer} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One side of a conversation in the line's menu: its name. */
function ConversationName(props: { readonly chatId: string }): ReactNode {
  const name = useCourierPeerName(props.chatId);
  return <span className="min-w-0 truncate">{name}</span>;
}

/** A chat's mark and name, which opens it as a mention of it does. */
function ExchangePeerName(props: { readonly chatId: string }): ReactNode {
  const { chatId } = props;
  const taskId = useCourierChatScope()?.taskId ?? null;
  const mobileTarget = use(MobileTileOpenTargetContext);
  const name = useCourierPeerName(chatId);
  const press = useClickNotDrag(() => {
    if (taskId !== null) openTaskChat(taskId, chatId, mobileTarget);
  });
  const { setNodeRef, onPointerDown, cursorClass } = useTaskChatNameDrag({
    chatId: taskId === null ? null : chatId,
    hostId: null,
    jump: null,
  });
  return (
    <Button
      ref={setNodeRef}
      onPointerDown={onPointerDown}
      type="button"
      variant="plain-link"
      size="inline"
      data-find-include="true"
      {...press}
      // Room for the mark, the gap and an ellipsis of the title.
      className={cn("relative max-w-48 min-w-7 shrink", cursorClass)}
    >
      <ExchangeMark chatId={chatId} />
      <span className="min-w-0 truncate font-normal text-foreground/75">
        {name}
      </span>
    </Button>
  );
}

/**
 * A chat's own mark, as the Bots panel draws it: a bot's mascot, a thread's
 * thread mark.
 */
function ExchangeMark(props: { readonly chatId: string }): ReactNode {
  const { chatId } = props;
  const hostId = useMaybeEpicStore(
    useCallback(
      (state: OpenEpicState) =>
        chatRow(state.chats.byId, chatId)?.hostId ?? null,
      [chatId],
    ),
    null,
  );
  return (
    <TaskChatMark
      chat={{ chatId, ownerUserId: null, hostId }}
      className="size-3.5"
      fallback={<Bot className="size-3.5" aria-hidden />}
      mascotSize={14}
    />
  );
}

const NO_CHATS: ReadonlyArray<string> = [];
const NAME_SEPARATOR = "\u0000";

/** Chats' names as a phrase, "A", "A and B", "A, B and C"; "" for none. */
function useChatNamesPhrase(chatIds: ReadonlyArray<string>): string {
  const key = chatIds.join(NAME_SEPARATOR);
  const names = useMaybeEpicStore(
    useCallback(
      (state: OpenEpicState) =>
        key.length === 0
          ? ""
          : key
              .split(NAME_SEPARATOR)
              .map((chatId) => courierPeerNameIn(state, chatId))
              .join(NAME_SEPARATOR),
      [key],
    ),
    "",
  );
  const list = names.length === 0 ? [] : names.split(NAME_SEPARATOR);
  if (list.length < 2) return list.join("");
  return `${list.slice(0, -1).join(", ")} and ${list.at(-1) ?? ""}`;
}
