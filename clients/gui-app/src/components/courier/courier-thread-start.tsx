import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { MessagesSquare } from "lucide-react";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { useShallow } from "zustand/react/shallow";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const NEW_THREAD_TITLE = "New thread";
const BOT_NAME_FALLBACK = "Bot";

interface ThreadStartFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botHostId: string | null;
  readonly title: string;
  readonly anchorMessageId: string | null;
  readonly anchorAt: number | null;
}

/**
 * The top of a thread's conversation: how it started and, for one opened
 * from a bot message, that message quoted. A fresh thread says what it is.
 * Nothing for any other chat.
 */
export function CourierThreadStart(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly sessionHostId: string | null;
}): ReactNode {
  const facts = useEpicStore(
    useShallow((s) => threadStartFacts(s, props.chatId, props.sessionHostId)),
  );
  if (facts === null) return null;
  if (facts.anchorMessageId === null) {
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
          {facts.title.length === 0 ? NEW_THREAD_TITLE : facts.title}
        </h2>
        <p className="m-0 text-ui-sm text-muted-foreground">
          Started by <b className="font-semibold text-foreground">you</b>
          {facts.anchorAt === null
            ? " from a message"
            : ` from a message at ${courierClockLabel(facts.anchorAt)}`}
        </p>
      </div>
      <CourierThreadAnchorQuote
        taskId={props.taskId}
        facts={facts}
        anchorMessageId={facts.anchorMessageId}
      />
    </div>
  );
}

/** The anchor message, while the bot's own conversation is open in this window. */
function CourierThreadAnchorQuote(props: {
  readonly taskId: string;
  readonly facts: ThreadStartFacts;
  readonly anchorMessageId: string;
}): ReactNode {
  const { facts, anchorMessageId } = props;
  const handle = useExistingChatSessionHandle(
    props.taskId,
    facts.botChatId,
    facts.botHostId,
  );
  const subscribe = useCallback(
    (listener: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(listener),
    [handle],
  );
  const getSnapshot = useCallback(
    () =>
      handle === null
        ? null
        : anchorTextIn(handle.store.getState().messages, anchorMessageId),
    [anchorMessageId, handle],
  );
  const text = useSyncExternalStore(subscribe, getSnapshot, () => null);
  if (text === null) return null;
  return (
    <blockquote className="m-0 flex flex-col gap-1 border-l-2 border-border pl-3 text-ui-sm">
      <b className="font-semibold text-foreground">{facts.botName}</b>
      <span className="line-clamp-4 whitespace-pre-wrap text-muted-foreground">
        {text}
      </span>
    </blockquote>
  );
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
    anchorMessageId: chat.anchorMessageId ?? null,
    anchorAt: chat.anchorAt ?? null,
  };
}

/** The bot message's text: a send's message, or a text block's text. */
function anchorTextIn(
  messages: ReadonlyArray<OpenMessage>,
  anchorMessageId: string,
): string | null {
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const block = message.blocks.find(
      (candidate) => candidate.blockId === anchorMessageId,
    );
    if (block === undefined) continue;
    if (block.type === "text") return block.text;
    if (block.type === "tool_call") {
      return block.agentMessageSend?.message ?? null;
    }
    return null;
  }
  return null;
}
