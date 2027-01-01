import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import { BotStateMarks } from "./bot-state-marks";
import { use, type ReactNode } from "react";
import { Lock } from "lucide-react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { TooltipsSuppressedContext } from "@/components/ui/tooltip-wrapper";
import { displayTitle } from "@/lib/display-title";
import { PanelRow } from "./task-panel-parts";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import type { TeammateTaskBot } from "./teammate-task-chats";
import {
  useNotUpdatedWords,
  type NotUpdatedWords,
} from "./use-not-updated-words";
import {
  useTeammateChatLine,
  type CloudChatPane,
  type TeammateChatWords,
} from "./use-open-cloud-task-chat";
import { useInFrontOnCanvas } from "./use-task-bots";
import { useTeammateBotOrderDrag } from "./use-task-panel-chat-drag";
import {
  BotLiftContext,
  BotOrderListContext,
  useBotOrderCancelClaim,
} from "./task-bots-order-target";

/**
 * A teammate's bot in the Bots list, marked as theirs or as the team's. Nothing on
 * it acts on the bot: no settings, no new thread, and no state, since nothing
 * here knows whether it needs anyone or works. One their computer has not
 * labelled yet says so, and what makes it a bot. While the list takes
 * reorders, the row drags to a place in it, and nowhere else.
 */
export function TeammateBotRow(props: {
  readonly epicId: string;
  /** The panel's view tab, which the row's reorder drag belongs to. */
  readonly tabId: string;
  readonly bot: TeammateTaskBot;
  readonly open: (
    chat: CloudChatSummaryV13,
    name: string,
    pane: CloudChatPane,
  ) => void;
}): ReactNode {
  const { chat, unlabelled } = props.bot;
  const title = displayTitle(chat.title ?? "", "bot");
  const inFront = useInFrontOnCanvas([chat.identity.chatId]);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const move = useChatRowMove(props.epicId, chat.identity.chatId);
  const notUpdated = useNotUpdatedWords(props.epicId, chat, unlabelled);
  const words = move ? null : notUpdated;
  const drag = useTeammateBotOrderDrag({
    epicId: props.epicId,
    viewTabId: props.tabId,
    rowKey: `teammate:${props.bot.key}`,
    chatId: chat.identity.chatId,
    ownerUserId: chat.identity.ownerUserId,
    ownerHostId: chat.ownerHostId,
    title,
    reorders: use(BotOrderListContext).reorders,
  });
  useBotOrderCancelClaim(drag?.isDragging === true, true);
  const lift = use(BotLiftContext);
  let subtitle: ReactNode;
  if (move) {
    subtitle = (
      <BotStateMarks
        state={move.state}
        activity={move.activity}
        pausedService={null}
        className={undefined}
      />
    );
  } else if (words) {
    subtitle = <NotUpdatedLine words={words} inDrawer={inDrawer} />;
  } else {
    subtitle = <TeammateChatLine epicId={props.epicId} chat={chat} />;
  }
  return (
    <PanelRow
      notice={words === null || inDrawer ? null : words.notice}
      subtitleLines={words !== null && inDrawer ? "all" : "two"}
      drag={drag && lift ? { ...drag, isDragging: lift === "dim" } : drag}
      testId="task-panel-teammate-bot-row"
      nodeId={null}
      lead={
        <BotMascot
          chatId={chat.identity.chatId}
          appearance={null}
          taskId={props.epicId}
          size="sm"
        />
      }
      title={title}
      bold={false}
      subtitle={subtitle}
      right={null}
      active={inFront}
      onClick={() => {
        props.open(chat, title, "bots");
      }}
    />
  );
}

/** The side list's words for a teammate's chat, on its row. */
export function TeammateChatLine(props: {
  readonly epicId: string;
  readonly chat: CloudChatSummaryV13;
}): ReactNode {
  return <TeammateLine {...useTeammateChatLine(props.epicId, props.chat)} />;
}

/**
 * A row's mark for a chat its own computer has not labelled yet: a lock and
 * its short line, and the notice once: under it where there is no hover (the
 * phone's drawer); else carried by the row's own tooltip on hover and focus
 * (`PanelRow`'s `notice`), which a screen reader hears as the row's
 * description, or read out here where tooltips are off.
 */
export function NotUpdatedLine(props: {
  readonly words: NotUpdatedWords;
  readonly inDrawer: boolean;
}): ReactNode {
  const { words } = props;
  const tooltipsOff = use(TooltipsSuppressedContext);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span
        className="flex min-w-0 items-start gap-1.5"
        data-testid="task-panel-not-updated"
      >
        <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
        <span className="min-w-0">{words.line}</span>
      </span>
      {notUpdatedNotice(words.notice, props.inDrawer, tooltipsOff)}
    </span>
  );
}

/** The notice in the row's own text: shown in the drawer, read out where tooltips are off. */
function notUpdatedNotice(
  notice: string,
  inDrawer: boolean,
  tooltipsOff: boolean,
): ReactNode {
  if (inDrawer) return <span className="min-w-0">{notice}</span>;
  if (tooltipsOff) return <span className="sr-only">{notice}</span>;
  return null;
}

export function TeammateLine(props: TeammateChatWords): ReactNode {
  return (
    <span className="flex min-w-0 items-start gap-1.5">
      {props.locked ? (
        <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
      ) : null}
      <span className="min-w-0">{props.line}</span>
    </span>
  );
}
