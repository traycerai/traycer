import { ThreadMark } from "@/components/task-bots/thread-mark";
import type { ReactNode } from "react";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { displayTitle } from "@/lib/display-title";
import { useThreadStart } from "@/components/courier/use-thread-start";
import { CourierEmptyStart } from "@/components/courier/courier-empty-start";
import { useShallow } from "zustand/react/shallow";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ThreadStart } from "@traycer/protocol/host/epic/thread-starts";
import type { ThreadStartTile } from "@/components/courier/thread-start-tile-context";
import { CourierThreadPath } from "@/components/courier/courier-thread-path";
import { useThreadPath } from "@/components/courier/thread-path";

const BOT_NAME_FALLBACK = "Bot";

interface ThreadStartFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botAppearance: ChatAppearance | null;
  readonly title: string;
  readonly createdAt: number;
  readonly anchorMessageId: string | null;
  readonly anchorAt: number | null;
  /** Whether it was started from a chat other than its bot. */
  readonly fromThread: boolean;
}

/**
 * The top of a thread's conversation: its title and how it started, over a
 * rule. A thread started from another thread rather than from a message
 * names where it was started, from its bot down, when the tile shows that
 * thread as the task holds it. A thread with nothing in it yet says what it
 * is, in the middle of the conversation. Nothing for any other chat.
 */
export function CourierThreadStart(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly sessionHostId: string | null;
  readonly hasMessages: boolean;
  /** The tile the thread is drawn in; `null` outside one, with no path. */
  readonly tile: ThreadStartTile | null;
}): ReactNode {
  const facts = useEpicStore(
    useShallow((s) => threadStartFacts(s, props.chatId)),
  );
  const start = useThreadStart(props.chatId);
  const path = useThreadPath({
    taskId: props.taskId,
    chatId: props.chatId,
    tile: props.tile,
    asked:
      facts !== null &&
      facts.fromThread &&
      facts.anchorMessageId === null &&
      props.hasMessages,
  });
  if (facts === null) return null;
  if (facts.anchorMessageId === null && !props.hasMessages) {
    return (
      <CourierEmptyStart
        botChatId={facts.botChatId}
        appearance={facts.botAppearance}
        title={`New thread with ${facts.botName}`}
        note="The same bot, in a side conversation. It starts without the messages from your other threads."
      />
    );
  }
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-6 pb-4">
      <div className="flex flex-col items-start gap-1.5 border-b border-input pb-3.5">
        <span className="flex size-12 items-center justify-center rounded-full bg-foreground/6 text-muted-foreground">
          <ThreadMark className="size-5" />
        </span>
        <h2 className="m-0 mt-1.5 text-title-md font-bold text-foreground">
          {displayTitle(facts.title, "thread")}
        </h2>
        <p className="m-0 text-ui-sm text-muted-foreground">
          <StartedLine facts={facts} start={start} />
          {path === null ? null : ", from"}
        </p>
        {path === null || props.tile === null ? null : (
          <CourierThreadPath
            taskId={props.taskId}
            chatId={props.chatId}
            tile={props.tile}
            path={path}
          />
        )}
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
    fromThread: (chat.originThreadId ?? null) !== null,
  };
}
