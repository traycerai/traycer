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

/** What `row` shows after its receiver (`ListeningWords.beside`). */
function besideReceiver(
  row: ConnectorPlaceRow,
  provider: PlacesProvider,
): string | null {
  // An issue’s key already says which project it is in.
  if (provider === "jira") return null;
  const { posts } = row;
  switch (listeningWords(provider).beside) {
    case "setter":
      return setterOf(row, true);
    case "today":
      return posts === null
        ? null
        : `${posts.count.toLocaleString()}${posts.more ? "+" : ""} today`;
    case "posts": {
      const inPlace = threadPlace(row);
      if (inPlace !== null) {
        if (provider === "github")
          return [inPlace, row.thread].filter(Boolean).join(" ");
        return listeningWords(provider).threadOf === null
          ? `in ${inPlace}`
          : null;
      }
      return posts === null ? null : postsIn24h(posts);
    }
  }
}

/** The setter stands on the line of a service that has `oneLine`. */
function besideCut(row: ConnectorPlaceRow, oneLine: boolean): BesideCut {
  if (row.thread !== null) return "first";
  return oneLine ? "alike" : "never";
}

/** Who set `row`'s level: "Set by Mia Chen". */
function setterOf({ setBy }: ConnectorPlaceRow, names: boolean): string | null {
  if (setBy === null) return null;
  const who = names && setBy.you === true ? "you" : setBy.name;
  return `${setBy.how === "set" ? "Set by" : "Asked by"} ${who}`;
}

/**
 * What gives way on a line that is too narrow: a count never does, a place
 * does before the receiver, and a person's name does along with it.
 */
type BesideCut = "never" | "first" | "alike";

/** Who gets the messages, by the name the task's own chat list has. */
export function ReceiverLine(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  /** Null for the bot itself. */
  readonly receiverChatId: string | null;
  readonly beside: string | null;
  readonly cut: BesideCut;
}): ReactNode {
  const { bot, provider, beside, cut } = props;
  const chatId = props.receiverChatId ?? bot.botChatId;
  const role = useMaybeEpicStore((state) => taskChatRole(state, chatId), null);
  const title = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, chatId)?.title ?? "",
    "",
  );
  return (
    <div className="mt-0.5 flex min-w-0 items-center text-ui-xs text-muted-foreground">
      {role === null ? (
        <SharedReceiver
          bot={bot}
          provider={provider}
          chatId={chatId}
          cut={cut}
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
            cut={cut}
            onOpen={() => openTaskChat(bot.taskId, chatId, null)}
          >
            {role === "thread"
              ? listeningWords(provider).receiverThread
              : displayTitle(title, role === "bot" ? "bot" : "agent")}
          </ReceiverLink>
        </>
      )}
      {beside === null ? null : (
        <span
          className={cn(
            "whitespace-pre",
            cut === "never" ? "shrink-0" : "min-w-0 truncate",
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
  readonly provider: PlacesProvider;
  readonly chatId: string;
  readonly cut: BesideCut;
}): ReactNode {
  const { bot, provider, chatId, cut } = props;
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
        cut={cut}
        onOpen={() => open(chat, name, kind === "bot" ? "bots" : "side")}
      >
        {kind === "thread" ? listeningWords(provider).receiverThread : name}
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
  readonly cut: BesideCut;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const leaveSettings = use(LeaveBotSettingsContext);
  return (
    <button
      type="button"
      className={cn(
        "ml-1.5 min-w-0 truncate text-foreground underline decoration-foreground/35 underline-offset-3 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-1",
        // Room for its mark alone.
        props.cut === "first" && "max-w-[calc(100%-1.25rem)] shrink-0",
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
  const words = listeningWords(provider);
  const setter = words.beside === "posts" ? setterOf(row, false) : null;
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
          <ReceiverLine
            bot={bot}
            provider={provider}
            receiverChatId={row.receiverChatId}
            beside={besideReceiver(row, provider)}
            cut={besideCut(row, words.beside === "setter")}
          />
        )}
        {setter === null ? null : (
          <div className="mt-0.5 truncate text-ui-xs text-muted-foreground">
            {setter}
          </div>
        )}
      </div>
      {props.children}
    </li>
  );
}
