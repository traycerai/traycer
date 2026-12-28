import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import type { ReactNode } from "react";
import { THREAD_OPENING_FIND_ID } from "@/components/courier/courier-find-units";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { displayTitle } from "@/lib/display-title";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import {
  useThreadStart,
  useThreadStartMessage,
} from "@/components/courier/use-thread-start";
import { CourierThreadStartMessage } from "@/components/courier/courier-thread-start-message";
import { CourierEmptyStart } from "@/components/courier/courier-empty-start";
import {
  NEW_THREAD_NOTE,
  newThreadTitle,
} from "@/components/courier/new-thread-words";
import {
  useThreadStarter,
  type ThreadOpener,
  type ThreadStarter,
} from "@/components/courier/thread-starter";
import { useShallow } from "zustand/react/shallow";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type {
  ThreadStart,
  ThreadStartMessage,
} from "@traycer/protocol/host/epic/thread-starts";

const BOT_NAME_FALLBACK = "Bot";

interface ThreadStartFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botAppearance: ChatAppearance | null;
  readonly title: string;
  readonly createdAt: number;
  readonly anchorMessageId: string | null;
  readonly anchorAt: number | null;
  /** It held a conversation before it was a thread, as a worker made one does. */
  readonly heldOldConversation: boolean;
}

/**
 * The top of a thread's conversation: its title and how it started, over a
 * rule, and under it the message it started from, to read and quote. A thread
 * with nothing in it yet says what it is, in the middle of the conversation.
 * Nothing for any other chat.
 */
export function CourierThreadStart(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly sessionHostId: string | null;
  readonly hasMessages: boolean;
  /** Who wrote the thread's first message, where that is loaded. */
  readonly opener: ThreadOpener | null;
}): ReactNode {
  const facts = useEpicStore(
    useShallow((s) => threadStartFacts(s, props.chatId)),
  );
  const start = useThreadStart(props.chatId);
  const message = useThreadStartMessage(props.chatId);
  const starter = useThreadStarter(props.chatId, props.opener);
  if (facts === null) return null;
  if (facts.anchorMessageId === null && !props.hasMessages) {
    return (
      <CourierEmptyStart
        botChatId={facts.botChatId}
        appearance={facts.botAppearance}
        title={newThreadTitle(facts.botName)}
        note={NEW_THREAD_NOTE}
      />
    );
  }
  return (
    <ThreadOpening
      title={facts.title}
      line={<StartedLine facts={facts} start={start} starter={starter} />}
      message={message}
    />
  );
}

/**
 * The same top for a thread whose first message is on its way, from the draft
 * it was written in, so nothing moves when the thread itself opens.
 */
export function SentThreadStart(props: {
  readonly title: string;
  readonly anchorAt: number | null;
  readonly message: ThreadStartMessage;
}): ReactNode {
  return (
    <ThreadOpening
      title={props.title}
      line={
        <StartedBy
          starter={{ kind: "you" }}
          suffix={fromMessageSuffix(props.anchorAt)}
        />
      }
      message={props.message}
    />
  );
}

function ThreadOpening(props: {
  readonly title: string;
  readonly line: ReactNode;
  readonly message: ThreadStartMessage | null;
}): ReactNode {
  const { title, line, message } = props;
  const readingWidth = useReadingWidthStyle();
  return (
    <div
      data-chat-find-unit={THREAD_OPENING_FIND_ID}
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "pt-6 pb-4",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <div className="flex flex-col items-start gap-1.5 border-b border-input pb-3.5">
        <span className="flex size-12 items-center justify-center rounded-full bg-foreground/6 text-muted-foreground">
          <ThreadMark className="size-5" />
        </span>
        <h2 className="m-0 mt-1.5 text-title-md font-bold text-foreground">
          {displayTitle(title, "thread")}
        </h2>
        <p
          data-find-skip=""
          className="m-0 max-w-full text-ui-sm wrap-anywhere text-muted-foreground"
        >
          {line}
        </p>
      </div>
      {message === null ? null : (
        <CourierThreadStartMessage
          ref={null}
          message={message}
          className="pt-4"
        />
      )}
    </div>
  );
}

/**
 * How the thread started: when, for a fresh one. From a message, with when,
 * only once its bot's computer confirms that message is still there; a
 * removed one says so; while nothing confirms either, it claims neither.
 */
function StartedLine(props: {
  readonly facts: ThreadStartFacts;
  readonly start: ThreadStart;
  readonly starter: ThreadStarter | null;
}): ReactNode {
  const { facts, start, starter } = props;
  if (facts.anchorMessageId !== null && start === "removed") {
    return "Started from a deleted message";
  }
  if (facts.anchorMessageId !== null && start === "unknown") {
    return "Started from a message";
  }
  // The starter its record names is the account it ran under, not who began it.
  return (
    <StartedBy
      starter={facts.heldOldConversation ? null : starter}
      suffix={startedSuffix(facts)}
    />
  );
}

/** Names no one where the starter is not known. */
function StartedBy(props: {
  readonly starter: ThreadStarter | null;
  readonly suffix: string;
}): ReactNode {
  const { starter, suffix } = props;
  if (starter === null) return `Started${suffix}`;
  return (
    <>
      Started by{" "}
      <b className="font-semibold text-foreground/80">
        {starter.kind === "you" ? "you" : starter.name}
      </b>
      {suffix}
    </>
  );
}

/** When the thread started, or from which message and when. */
function startedSuffix(facts: ThreadStartFacts): string {
  return facts.anchorMessageId === null
    ? ` at ${courierClockLabel(facts.createdAt)}`
    : fromMessageSuffix(facts.anchorAt);
}

function fromMessageSuffix(anchorAt: number | null): string {
  return anchorAt === null
    ? " from a message"
    : ` from a message at ${courierClockLabel(anchorAt)}`;
}

function threadStartFacts(
  s: OpenEpicState,
  chatId: string,
): ThreadStartFacts | null {
  const chats = s.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const chat = chats[chatId];
  const botChatId = chat.threadOf;
  if (botChatId === undefined) return null;
  const bot = Object.hasOwn(chats, botChatId) ? chats[botChatId] : null;
  return {
    botChatId,
    botName: bot === null ? BOT_NAME_FALLBACK : displayTitle(bot.title, "bot"),
    botAppearance: bot?.appearance ?? null,
    title: chat.title,
    createdAt: chat.createdAt,
    anchorMessageId: chat.anchorMessageId ?? null,
    anchorAt: chat.anchorAt ?? null,
    heldOldConversation:
      chat.oldHistory?.state === "unfolded" ||
      chat.oldHistory?.state === "folded",
  };
}
