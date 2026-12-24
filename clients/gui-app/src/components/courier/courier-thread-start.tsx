import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import type { ReactNode } from "react";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { displayTitle } from "@/lib/display-title";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { useThreadStart } from "@/components/courier/use-thread-start";
import { CourierEmptyStart } from "@/components/courier/courier-empty-start";
import {
  NEW_THREAD_NOTE,
  newThreadTitle,
} from "@/components/courier/new-thread-words";
import { useShallow } from "zustand/react/shallow";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ThreadStart } from "@traycer/protocol/host/epic/thread-starts";

const BOT_NAME_FALLBACK = "Bot";

interface ThreadStartFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botAppearance: ChatAppearance | null;
  readonly title: string;
  readonly createdAt: number;
  readonly anchorMessageId: string | null;
  readonly anchorAt: number | null;
}

/**
 * The top of a thread's conversation: its title and how it started, over a
 * rule. A thread with nothing in it yet says what it is, in the middle of the
 * conversation. Nothing for any other chat.
 */
export function CourierThreadStart(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly sessionHostId: string | null;
  readonly hasMessages: boolean;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const facts = useEpicStore(
    useShallow((s) => threadStartFacts(s, props.chatId)),
  );
  const start = useThreadStart(props.chatId);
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
    <div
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
          {displayTitle(facts.title, "thread")}
        </h2>
        <p className="m-0 text-ui-sm text-muted-foreground">
          <StartedLine facts={facts} start={start} />
        </p>
      </div>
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
}): ReactNode {
  const { facts, start } = props;
  if (facts.anchorMessageId !== null && start === "removed") {
    return "Started from a deleted message";
  }
  if (facts.anchorMessageId !== null && start === "unknown") {
    return "Started from a message";
  }
  return (
    <>
      Started by <b className="font-semibold text-foreground/80">you</b>
      {startedSuffix(facts)}
    </>
  );
}

/** When the thread started, or from which message and when. */
function startedSuffix(facts: ThreadStartFacts): string {
  if (facts.anchorMessageId === null) {
    return ` at ${courierClockLabel(facts.createdAt)}`;
  }
  return facts.anchorAt === null
    ? " from a message"
    : ` from a message at ${courierClockLabel(facts.anchorAt)}`;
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
  };
}
