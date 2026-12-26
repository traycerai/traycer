import { use, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import type { PlacesProvider } from "@/hooks/bot-connectors/use-bot-places";
import { postsIn24h } from "@/components/chat/external-sender-label";
import { LeaveBotSettingsContext } from "@/components/task-bots/bot-settings-leave";
import { chatRow, taskChatRole } from "@/components/task-bots/chat-rows";
import {
  placeGroup,
  rowTitle,
  threadPlace,
} from "@/components/task-bots/bot-channels/listening/listening-names";
import { listeningWords } from "@/components/task-bots/bot-channels/listening/listening-words";
import {
  ResolvedTaskChatMarkIcon,
  TaskChatMark,
} from "@/components/task-bots/task-chat-mark-icon";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { useOpenCloudTaskChat } from "@/components/task-bots/task-panel/use-open-cloud-task-chat";
import { useTaskCloudChats } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import type { ResolvedTaskChatMark } from "@/components/task-bots/use-task-chat-mark";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  statedChatTitleKind,
  type ChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";

/**
 * What `row` shows after its receiver: what came in, or where a thread is when
 * its title doesn't say. Telegram names who set the level there instead, and
 * one line has no room for a count as well.
 */
function besideReceiver(
  row: ConnectorPlaceRow,
  provider: PlacesProvider,
): string | null {
  // An issue's key already says which project it is in.
  if (provider === "jira") return null;
  const { posts } = row;
  const inPlace = threadPlace(row);
  if (inPlace !== null)
    return listeningWords(provider).threadOf === null ? `in ${inPlace}` : null;
  return posts === null || provider === "telegram" ? null : postsIn24h(posts);
}

/** Who set `row`'s level: "Set by Mia Chen". */
function setterOf({ setBy }: ConnectorPlaceRow, names: boolean): string | null {
  if (setBy === null) return null;
  const who = names && setBy.you === true ? "you" : setBy.name;
  return `${setBy.how === "set" ? "Set by" : "Asked by"} ${who}`;
}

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
  /** Who set the level, where the service says it on this line. */
  readonly setter: string | null;
}): ReactNode {
  const { bot, thread, setter } = props;
  const chatId = props.receiverChatId ?? bot.botChatId;
  const role = useMaybeEpicStore((state) => taskChatRole(state, chatId), null);
  const title = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, chatId)?.title ?? "",
    "",
  );
  const beside = [props.beside, setter]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <div className="mt-0.5 flex min-w-0 items-center text-ui-xs text-muted-foreground">
      {role === null ? (
        <SharedReceiver
          bot={bot}
          chatId={chatId}
          thread={thread}
          threadWord={props.threadWord}
        />
      ) : (
        <>
          <TaskChatMark
            chat={{ chatId, ownerUserId: null, hostId: null }}
            className="size-3.5"
            fallback={null}
            mascotSize={14}
          />
          <ReceiverLink
            thread={thread}
            onOpen={() => openTaskChat(bot.taskId, chatId, null)}
          >
            {role === "thread"
              ? props.threadWord
              : displayTitle(title, role === "bot" ? "bot" : "agent")}
          </ReceiverLink>
        </>
      )}
      {beside === "" ? null : (
        <span
          className={cn(
            "whitespace-pre",
            thread || setter !== null ? "min-w-0 truncate" : "shrink-0",
          )}
        >
          {` · ${beside}`}
        </span>
      )}
    </div>
  );
}

/**
 * A row's first line. A group's name is cut before the place's own, so two
 * channels of one long-named team still differ.
 */
function Title(props: {
  readonly row: ConnectorPlaceRow;
  readonly provider: PlacesProvider;
  readonly group: string | null;
}): ReactNode {
  const { row, group } = props;
  const title = rowTitle(row, props.provider);
  if (group === null)
    return <div className="truncate text-ui-sm text-foreground">{title}</div>;
  return (
    <div className="flex min-w-0 text-ui-sm text-foreground">
      <span className="min-w-0 truncate">{group}</span>
      <span className="shrink-0 whitespace-pre"> › </span>
      <span className="max-w-[calc(100%-4rem)] shrink-0 truncate">{title}</span>
    </div>
  );
}

/**
 * A receiver the viewer didn't start, by the name the task's shared chats
 * have. A worker the bot made for an outside message is nobody's own chat.
 */
function SharedReceiver(props: {
  readonly bot: ConnectorBotKey;
  readonly chatId: string;
  readonly thread: boolean;
  readonly threadWord: string;
}): ReactNode {
  const { bot, chatId, thread } = props;
  const open = useOpenCloudTaskChat(bot.taskId, null);
  const chat = useTaskCloudChats(bot.taskId)?.find(
    ({ identity }) =>
      identity.chatId === chatId && identity.ownerUserId === bot.botOwnerKey,
  );
  if (chat === undefined) return <span className="shrink-0">Another chat</span>;
  const kind = statedChatTitleKind(chat);
  const name = displayTitle(chat.title ?? "", kind);
  return (
    <>
      <ResolvedTaskChatMarkIcon
        mark={sharedMark(kind, chatId)}
        taskId={bot.taskId}
        className="size-3.5"
        fallback={null}
        mascotSize={14}
      />
      <ReceiverLink
        thread={thread}
        onOpen={() => open(chat, name, kind === "bot" ? "bots" : "side")}
      >
        {kind === "thread" ? props.threadWord : name}
      </ReceiverLink>
    </>
  );
}

/** The shared chats don't say how a bot looks. */
function sharedMark(
  kind: ChatTitleKind,
  chatId: string,
): ResolvedTaskChatMark | null {
  if (kind === "chat") return null;
  return kind === "bot" ? { kind, chatId, appearance: null } : { kind };
}

function ReceiverLink(props: {
  readonly thread: boolean;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const leaveSettings = use(LeaveBotSettingsContext);
  return (
    <button
      type="button"
      className={cn(
        "ml-1.5 min-w-0 truncate text-foreground underline decoration-foreground/35 underline-offset-3 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-1",
        // A count alone is never cut, and a thread's place is cut before its
        // receiver, which leaves room for its mark alone.
        props.thread && "max-w-[calc(100%-1.25rem)] shrink-0",
      )}
      onClick={(event) => leaveSettings(props.onOpen, event.currentTarget)}
    >
      {props.children}
    </button>
  );
}

/**
 * A place or a thread the bot hears, and beside it what `children` draws for
 * its level. A place nobody set shows its name alone: the bot gets it, at the
 * level every place starts on.
 */
export function ListeningRow(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly row: ConnectorPlaceRow;
  /** Closer to its neighbours, in a long list under its group's heading. */
  readonly dense: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { bot, provider, row } = props;
  const oneLine = provider === "telegram";
  const setter = setterOf(row, oneLine);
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
        <Title
          row={row}
          provider={provider}
          group={props.dense ? null : placeGroup(row)}
        />
        {untouched ? null : (
          <Receiver
            bot={bot}
            receiverChatId={row.receiverChatId}
            thread={row.thread !== null}
            threadWord={listeningWords(provider).receiverThread}
            beside={besideReceiver(row, provider)}
            setter={oneLine ? setter : null}
          />
        )}
        {setter === null || oneLine ? null : (
          <div className="mt-0.5 truncate text-ui-xs text-muted-foreground">
            {setter}
          </div>
        )}
      </div>
      {props.children}
    </li>
  );
}
