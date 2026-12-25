import { use, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import { LeaveBotSettingsContext } from "@/components/task-bots/bot-settings-leave";
import { chatRow, taskChatRole } from "@/components/task-bots/chat-rows";
import type { ListeningWords } from "@/components/task-bots/bot-channels/listening/listening-names";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";

/** Who gets the messages, by the name the task's own chat list has. */
export function Receiver(props: {
  readonly bot: ConnectorBotKey;
  /** Null for the bot itself. */
  readonly receiverChatId: string | null;
  /** In a thread, the place beside the receiver is cut before its name. */
  readonly thread: boolean;
  /** What a thread of the bot's is called. */
  readonly threadWord: string;
  readonly beside: string | null;
}): ReactNode {
  const { bot, thread, beside } = props;
  const leaveSettings = use(LeaveBotSettingsContext);
  const chatId = props.receiverChatId ?? bot.botChatId;
  const role = useMaybeEpicStore((state) => taskChatRole(state, chatId), null);
  const title = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, chatId)?.title ?? "",
    "",
  );
  return (
    <div className="mt-0.5 flex min-w-0 items-center text-ui-xs text-muted-foreground">
      <TaskChatMark
        chat={{ chatId, ownerUserId: null, hostId: null }}
        className="size-3.5"
        fallback={null}
        mascotSize={14}
      />
      {role === null ? (
        <span className="shrink-0">Another chat</span>
      ) : (
        <button
          type="button"
          className={cn(
            "ml-1.5 min-w-0 truncate text-foreground underline decoration-foreground/35 underline-offset-3 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-1",
            // A count is never cut, and a thread's place is cut before its
            // receiver, which leaves room for its mark alone.
            thread && "max-w-[calc(100%-1.25rem)] shrink-0",
          )}
          onClick={() =>
            leaveSettings(() => openTaskChat(bot.taskId, chatId, null))
          }
        >
          {role === "thread"
            ? props.threadWord
            : displayTitle(title, role === "bot" ? "bot" : "agent")}
        </button>
      )}
      {beside === null ? null : (
        <span
          className={cn(
            "whitespace-pre",
            thread ? "min-w-0 truncate" : "shrink-0",
          )}
        >
          {` · ${beside}`}
        </span>
      )}
    </div>
  );
}

/**
 * A place or a thread the bot hears, and beside it what `children` draws for
 * its level. A place nobody set shows its name alone: the bot gets it, at the
 * level every place starts on.
 */
export function ListeningRow(props: {
  readonly bot: ConnectorBotKey;
  readonly row: ConnectorPlaceRow;
  /** Closer to its neighbours, in a long list. */
  readonly dense: boolean;
  readonly words: ListeningWords;
  readonly children: ReactNode;
}): ReactNode {
  const { bot, row } = props;
  const untouched =
    row.thread === null &&
    row.receiverChatId === null &&
    row.posts === null &&
    row.setBy === null;
  return (
    <li
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1",
        props.dense ? "py-1" : "py-2.5",
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-sm text-foreground">
          {props.words.title(row)}
        </div>
        {untouched ? null : (
          <Receiver
            bot={bot}
            receiverChatId={row.receiverChatId}
            thread={row.thread !== null}
            threadWord={props.words.thread}
            beside={props.words.beside(row)}
          />
        )}
        {row.setBy === null ? null : (
          <div className="mt-0.5 truncate text-ui-xs text-muted-foreground">
            {`${row.setBy.how === "set" ? "Set by" : "Asked by"} ${row.setBy.name}`}
          </div>
        )}
      </div>
      {props.children}
    </li>
  );
}
