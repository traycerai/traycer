import { ThreadMark } from "@/components/task-bots/thread-mark";
import type { ReactNode } from "react";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import {
  useThreadAnchorRemoved,
  useThreadAnchorText,
} from "@/components/courier/use-thread-anchor-text";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { useShallow } from "zustand/react/shallow";
import { useEpicStore } from "@/hooks/use-epic-store";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const BOT_NAME_FALLBACK = "Bot";

interface ThreadStartFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botAppearance: ChatAppearance | null;
  readonly botHostId: string | null;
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
  const facts = useEpicStore(
    useShallow((s) => threadStartFacts(s, props.chatId, props.sessionHostId)),
  );
  const anchorSource = {
    taskId: props.taskId,
    botChatId: facts?.botChatId ?? props.chatId,
    botHostId: facts?.botHostId ?? null,
    anchorMessageId: facts?.anchorMessageId ?? null,
  };
  const anchorText = useThreadAnchorText(anchorSource);
  const anchorRemoved = useThreadAnchorRemoved(anchorSource);
  if (facts === null) return null;
  if (facts.anchorMessageId === null && !props.hasMessages) {
    return (
      <div className="my-auto flex w-full flex-col items-center gap-2.5 px-4 pb-15 text-center">
        <BotMascot
          chatId={facts.botChatId}
          appearance={facts.botAppearance}
          size="lg"
        />
        <b className="text-ui font-bold text-foreground">
          New thread with {facts.botName}
        </b>
        <p className="m-0 max-w-100 text-ui-sm text-muted-foreground">
          The same bot, with what it has learned. It starts without the messages
          from your other threads.
        </p>
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-6 pb-4">
      <div className="flex flex-col items-start gap-1.5 border-b border-input pb-3.5">
        <span className="flex size-12 items-center justify-center rounded-full bg-foreground/6 text-muted-foreground">
          <ThreadMark className="size-5" />
        </span>
        <h2 className="m-0 mt-1.5 text-title-md font-bold text-foreground">
          {threadDisplayTitle(facts.title, anchorText)}
        </h2>
        <p className="m-0 text-ui-sm text-muted-foreground">
          Started by <b className="font-semibold text-foreground/80">you</b>
          {startedSuffix(facts, anchorRemoved)}
        </p>
      </div>
    </div>
  );
}

/**
 * How the thread started: when, for a fresh one; else from which message,
 * unless that message is known to be gone from the bot's chat.
 */
function startedSuffix(
  facts: ThreadStartFacts,
  anchorRemoved: boolean,
): string {
  if (facts.anchorMessageId === null) {
    return ` at ${courierClockLabel(facts.createdAt)}`;
  }
  if (anchorRemoved) return " from a message that was since removed";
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
    botAppearance: bot?.appearance ?? null,
    botHostId: bot?.hostId ?? sessionHostId,
    title: chat.title,
    createdAt: chat.createdAt,
    anchorMessageId: chat.anchorMessageId ?? null,
    anchorAt: chat.anchorAt ?? null,
  };
}
