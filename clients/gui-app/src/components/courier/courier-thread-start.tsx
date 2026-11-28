import type { ReactNode } from "react";
import { MessagesSquare } from "lucide-react";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { useThreadAnchorText } from "@/components/courier/use-thread-anchor-text";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { useShallow } from "zustand/react/shallow";
import { useEpicStore } from "@/hooks/use-epic-store";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const BOT_NAME_FALLBACK = "Bot";

interface ThreadStartFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botHostId: string | null;
  readonly title: string;
  readonly createdAt: number;
  readonly anchorMessageId: string | null;
  readonly anchorAt: number | null;
}

/**
 * The top of a thread's conversation: how it started and, for one opened
 * from a bot message, that message quoted. A thread with nothing in it yet
 * says what it is. Nothing for any other chat.
 */
export function CourierThreadStart(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly sessionHostId: string | null;
  readonly hasMessages: boolean;
}): ReactNode {
  const facts = useEpicStore(
    useShallow((s) => threadStartFacts(s, props.chatId, props.sessionHostId)),
  );
  const anchorText = useThreadAnchorText({
    taskId: props.taskId,
    botChatId: facts?.botChatId ?? props.chatId,
    botHostId: facts?.botHostId ?? null,
    anchorMessageId: facts?.anchorMessageId ?? null,
  });
  if (facts === null) return null;
  if (facts.anchorMessageId === null && !props.hasMessages) {
    return (
      <div className="flex w-full flex-col items-center gap-2.5 px-4 pt-16 pb-6 text-center">
        <TaskChatTabMascot chatId={facts.botChatId} />
        <b className="text-ui-lg font-semibold text-foreground">
          New thread with {facts.botName}
        </b>
        <p className="m-0 max-w-sm text-ui-sm text-muted-foreground">
          The same bot, with what it has learned. It starts without the messages
          from your other threads.
        </p>
      </div>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pt-6 pb-4">
      <div className="flex flex-col items-start gap-1.5">
        <span className="flex size-10 items-center justify-center rounded-xl bg-foreground/6 text-muted-foreground">
          <MessagesSquare className="size-5" aria-hidden />
        </span>
        <h2 className="m-0 text-ui-lg font-semibold text-foreground">
          {threadDisplayTitle(facts.title, anchorText)}
        </h2>
        <p className="m-0 text-ui-sm text-muted-foreground">
          Started by <b className="font-semibold text-foreground">you</b>
          {startedSuffix(facts)}
        </p>
      </div>
      {anchorText === null ? null : (
        <blockquote className="m-0 flex flex-col gap-1 border-l-2 border-border pl-3 text-ui-sm">
          <b className="font-semibold text-foreground">{facts.botName}</b>
          <span className="line-clamp-4 whitespace-pre-wrap text-muted-foreground">
            {anchorText}
          </span>
        </blockquote>
      )}
    </div>
  );
}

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
  sessionHostId: string | null,
): ThreadStartFacts | null {
  const chats = s.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const chat = chats[chatId];
  const botChatId = chat.threadOf;
  if (botChatId === undefined) return null;
  const bot = Object.hasOwn(chats, botChatId) ? chats[botChatId] : null;
  return {
    botChatId,
    botName:
      bot === null || bot.title.length === 0 ? BOT_NAME_FALLBACK : bot.title,
    botHostId: bot?.hostId ?? sessionHostId,
    title: chat.title,
    createdAt: chat.createdAt,
    anchorMessageId: chat.anchorMessageId ?? null,
    anchorAt: chat.anchorAt ?? null,
  };
}
