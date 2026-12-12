import type { ReactNode } from "react";
import { CourierOtherPersonContext } from "@/components/courier/courier-other-person";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import { PersonAvatar } from "@/components/identity/person-avatar";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** Another person's face and name, as their row shows them. */
interface PersonFace {
  readonly userId: string;
  readonly name: string;
  readonly avatarUrl: string | null;
  /** Whether the row draws the name itself, as a Slack message's card does. */
  readonly namedInRow: boolean;
}

function personFace(message: ChatMessage): PersonFace {
  const slack = message.slackMessage;
  if (slack !== undefined) {
    const name = slack.author.displayName?.trim() ?? "";
    return {
      userId: slack.author.traycerUserId ?? slack.author.slackUserId,
      name: name.length > 0 ? name : "Slack user",
      avatarUrl: null,
      namedInRow: true,
    };
  }
  return {
    userId: message.senderUserId ?? message.id,
    name: message.senderLabel ?? "",
    avatarUrl: message.senderAvatarUrl ?? null,
    namedInRow: false,
  };
}

/** The 24px face column beside a group chat's bot and other people's rows. */
const FACE_COLUMN = "w-6 shrink-0";

/**
 * A row of a bot's conversation, in a chat where more than one person wrote:
 * the bot's rows and other people's sit beside a column that holds the
 * author's face on the row each of their runs opens with, and another
 * person's run opens with their name. The viewer's own rows, and every row of
 * a chat only the viewer wrote in, are drawn as they are.
 */
export function CourierRowAuthor(props: {
  readonly rowKey: string;
  readonly message: ChatMessage;
  readonly marks: CourierThreadMarks;
  readonly children: ReactNode;
}): ReactNode {
  const { rowKey, message, marks, children } = props;
  if (!marks.group) return children;
  const opensRun = marks.authorStart.has(rowKey);
  if (message.role === "assistant") {
    return <CourierBotColumn face={opensRun}>{children}</CourierBotColumn>;
  }
  if (!marks.otherPersonRows.has(rowKey)) return children;
  const author = personFace(message);
  const named = opensRun && !author.namedInRow;
  return (
    <div className="flex w-full min-w-0 gap-2" data-courier-author="person">
      <div className={FACE_COLUMN}>
        {opensRun ? (
          <div className={named ? "pt-5" : undefined}>
            <PersonAvatar
              userId={author.userId}
              name={author.name}
              avatarUrl={author.avatarUrl}
              size="sm"
            />
          </div>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {named ? (
          <span className="truncate px-1 pb-1 text-ui-xs text-muted-foreground">
            {author.name}
          </span>
        ) : null}
        <CourierOtherPersonContext value>{children}</CourierOtherPersonContext>
      </div>
    </div>
  );
}

/**
 * The bot's bubbles in a group chat, beside the face column, which holds the
 * bot's mascot where `face` says a run of them opens.
 */
export function CourierBotColumn(props: {
  readonly face: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex w-full min-w-0 gap-2" data-courier-author="bot">
      <div className={FACE_COLUMN}>
        {props.face ? <CourierBotFace /> : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">{props.children}</div>
    </div>
  );
}

/** The bot's mascot, a thread's drawn as its bot's. */
function CourierBotFace(): ReactNode {
  const scope = useCourierChatScope();
  const botChatId = scope?.botChatId ?? null;
  const appearance = useEpicStore((state) =>
    botChatId === null
      ? null
      : (chatRow(state.chats.byId, botChatId)?.appearance ?? null),
  );
  if (botChatId === null) return null;
  return <BotMascot chatId={botChatId} appearance={appearance} size="sm" />;
}
