import { use, type ReactNode } from "react";
import { Bot } from "lucide-react";
import {
  isConnectionNote,
  slackSenderName,
} from "@/components/chat/external-sender-label";
import { CourierRowAuthorsContext } from "@/components/courier/courier-thread-context";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { courierPeerName } from "@/components/courier/courier-bot-exchanges";
import { CourierOtherPersonContext } from "@/components/courier/courier-other-person";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { courierPersonName } from "@/components/courier/courier-reply-quote";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import { PersonAvatar } from "@/components/identity/person-avatar";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import { usePersonIdentityResolver } from "@/hooks/identity/use-person-identity";
import { useEpicStore } from "@/hooks/use-epic-store";
import { cn } from "@/lib/utils";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** Another person's face and name, as their row shows them. */
interface PersonFace {
  readonly userId: string;
  readonly name: string;
  readonly avatarUrl: string | null;
}

/**
 * Who another person's row shows: a Slack author as their card names them;
 * a member, or a writer from another service, by the name their row carries
 * or, for an answer the host delivered, by `memberId`; "Teammate" for one the
 * chat cannot name.
 */
function usePersonFace(
  message: ChatMessage,
  memberId: string | null,
): PersonFace {
  const identify = usePersonIdentityResolver();
  const slack = message.slackMessage;
  if (slack !== undefined) {
    return {
      userId: slack.author.traycerUserId ?? slack.author.slackUserId,
      name: slackSenderName(slack),
      avatarUrl: null,
    };
  }
  if (message.senderUserId !== undefined) {
    return {
      userId: message.senderUserId,
      name: courierPersonName(message.senderLabel, message.senderUserId),
      avatarUrl: message.senderAvatarUrl ?? null,
    };
  }
  const identity = memberId === null ? null : identify(memberId);
  return {
    userId: memberId ?? message.id,
    name: courierPersonName(identity?.displayName ?? null, memberId),
    avatarUrl: identity?.avatarUrl ?? null,
  };
}

/** Whose row it is, as the row marks it: the bot's, another person's, or no one's. */
function authorMark(
  bot: boolean,
  other: boolean,
): "bot" | "person" | undefined {
  if (bot) return "bot";
  return other ? "person" : undefined;
}

/**
 * Whether a row stands beside the face column: in a group chat, the bot's and
 * other people's rows do, and so does a webhook's request, which is no one's,
 * for its box to line up with their bubbles.
 */
function besideFaces(
  group: boolean,
  message: ChatMessage,
  mark: "bot" | "person" | undefined,
): boolean {
  if (mark !== undefined) return true;
  return group && message.externalMessage?.webhook !== undefined;
}

/** The 24px face column. */
export const FACE_COLUMN = "w-6 shrink-0";

/** The column a row's content stands in. */
const CONTENT_COLUMN = "flex min-w-0 flex-1 flex-col";

/**
 * A row of a bot's conversation. In a chat where more than one person wrote,
 * the bot's rows and other people's sit beside a column that holds the
 * author's face on the row each of their runs opens with, and another
 * person's run opens with their name. In a personal chat only a message from
 * a connected service does, beside its writer's face. The viewer's own rows,
 * and every row of a chat only the viewer wrote in, are drawn as they are.
 *
 * Every row keeps the same elements whether the chat is a group chat or not,
 * the face column hidden where it holds nothing, so a chat becoming one
 * remounts nothing a row holds: a field being typed in keeps its text and
 * its focus.
 */
export function CourierRowAuthor(props: {
  readonly rowKey: string;
  readonly message: ChatMessage;
  readonly marks: CourierThreadMarks;
  readonly children: ReactNode;
}): ReactNode {
  const { rowKey, message, marks, children } = props;
  // The bot says it, on a row that ends the run before it and joins none.
  const note = isConnectionNote(message);
  const bot = marks.group && (note || message.role === "assistant");
  const author = useRowAuthor(message.id);
  const other = marks.otherPersonRows.has(rowKey);
  const mark = authorMark(bot, other);
  const opensRun = note || marks.authorStart.has(rowKey);
  const botOpens = bot && opensRun;
  const memberId = marks.otherPersonRows.get(rowKey) ?? null;
  // The card of a message from Slack or another service names its author itself.
  const named =
    other &&
    opensRun &&
    message.slackMessage === undefined &&
    message.externalMessage === undefined;
  return (
    <div className="flex w-full min-w-0 gap-2" data-courier-author={mark}>
      <div
        className={cn(
          FACE_COLUMN,
          !besideFaces(marks.group, message, mark) && "hidden",
        )}
      >
        {botOpens ? <CourierRowBotFace author={author} /> : null}
        {other && opensRun ? (
          <CourierPersonAvatar
            message={message}
            memberId={memberId}
            named={named}
          />
        ) : null}
      </div>
      <div className={CONTENT_COLUMN}>
        {named ? (
          <CourierPersonNameLine message={message} memberId={memberId} />
        ) : null}
        {botOpens ? <CourierChatNameLine chatId={author} /> : null}
        <CourierOtherPersonContext value={other}>
          {children}
        </CourierOtherPersonContext>
      </div>
    </div>
  );
}

/**
 * Another person's picture on the row their run opens with, beside the name
 * line when there is one. Their name says who it is, so it is hidden from a
 * screen reader.
 */
export function CourierPersonAvatar(props: {
  readonly message: ChatMessage;
  readonly memberId: string | null;
  readonly named: boolean;
}): ReactNode {
  const face = usePersonFace(props.message, props.memberId);
  return (
    <div aria-hidden className={props.named ? "pt-5" : undefined}>
      <PersonAvatar
        userId={face.userId}
        name={face.name}
        avatarUrl={face.avatarUrl}
        size="sm"
      />
    </div>
  );
}

/** In a conversation between two chats, the chat that wrote a row. */
function useRowAuthor(messageId: string): string | null {
  return use(CourierRowAuthorsContext)?.get(messageId) ?? null;
}

/**
 * The face a bot's run opens with: the conversation's bot, or in a
 * conversation between two chats, the mark of the chat that wrote it.
 */
function CourierRowBotFace(props: {
  readonly author: string | null;
}): ReactNode {
  if (props.author === null) return <CourierBotFace />;
  return (
    <TaskChatMark
      chat={{ chatId: props.author, ownerUserId: null, hostId: null }}
      className="size-6"
      fallback={<Bot className="size-6 text-muted-foreground" aria-hidden />}
      mascotSize="sm"
    />
  );
}

/**
 * A chat's name over the run it opens, in a conversation between two chats;
 * nothing in a bot's own chat, whose runs its face names.
 */
function CourierChatNameLine(props: {
  readonly chatId: string | null;
}): ReactNode {
  if (props.chatId === null) return null;
  return <CourierChatName chatId={props.chatId} />;
}

function CourierChatName(props: { readonly chatId: string }): ReactNode {
  const chat = useEpicStore((state) => chatRow(state.chats.byId, props.chatId));
  const parent = useEpicStore((state) =>
    chat?.threadOf === undefined || chat.threadOf.length === 0
      ? null
      : chatRow(state.chats.byId, chat.threadOf),
  );
  const kind = useChatTitleKind(props.chatId);
  const name = courierPeerName(
    props.chatId,
    chat?.title ?? "",
    kind === "thread" ? "thread" : "bot",
  );
  // A thread of another bot is named with its bot: "Changelog bot · Feed
  // history".
  const label =
    parent === null
      ? name
      : `${courierPeerName(parent.id, parent.title, "bot")} · ${name}`;
  return (
    <span
      data-courier-author-name=""
      className="truncate px-1 pb-1 text-ui-xs text-muted-foreground"
    >
      {label}
    </span>
  );
}

/** Another person's name above the row their run opens with. */
function CourierPersonNameLine(props: {
  readonly message: ChatMessage;
  readonly memberId: string | null;
}): ReactNode {
  const face = usePersonFace(props.message, props.memberId);
  return (
    <span
      data-courier-author-name=""
      className="truncate px-1 pb-1 text-ui-xs text-muted-foreground"
    >
      {face.name}
    </span>
  );
}

/**
 * The bot's greeting, the same way: beside the face column, which holds the
 * bot's mascot, in a group chat, and the column hidden in any other.
 */
export function CourierBotColumn(props: {
  readonly group: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className="flex w-full min-w-0 gap-2"
      data-courier-author={props.group ? "bot" : undefined}
    >
      <div className={cn(FACE_COLUMN, !props.group && "hidden")}>
        {props.group ? <CourierBotFace /> : null}
      </div>
      <div className={CONTENT_COLUMN}>{props.children}</div>
    </div>
  );
}

/**
 * The bot's mascot, a thread's drawn as its bot's, and the bot's name for a
 * screen reader, which reads it before the run the mascot opens.
 */
function CourierBotFace(): ReactNode {
  const scope = useCourierChatScope();
  const botChatId = scope?.botChatId ?? null;
  const appearance = useEpicStore((state) =>
    botChatId === null
      ? null
      : (chatRow(state.chats.byId, botChatId)?.appearance ?? null),
  );
  if (scope === null || botChatId === null) return null;
  return (
    <>
      <span className="sr-only">{scope.botName}</span>
      <BotMascot
        chatId={botChatId}
        appearance={appearance}
        taskId={null}
        size="sm"
      />
    </>
  );
}
