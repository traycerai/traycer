import { use, type ReactNode } from "react";
import { Lock } from "lucide-react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { TooltipsSuppressedContext } from "@/components/ui/tooltip-wrapper";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { CHAT_POWERS_ROW_LINE } from "@/lib/bots-in-tasks/chat-powers";
import { olderComputerNotice } from "@/lib/bots-in-tasks/older-computer";
import {
  useHostReportsCurrentTraycer,
  useHostReportsOlderTraycer,
} from "@/lib/bots-in-tasks/older-computer-version";
import {
  NOT_UPDATED_ROW_LINE,
  ownUnlabelledNotice,
  teammateUnlabelledNotice,
} from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { cloudChatOpensLive } from "@/lib/chats/chat-open-tile-ref";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { hostNameFromLabel } from "@/lib/host/host-name";
import { cloudChatLastActiveAt } from "@/lib/chats/unified-chat-list";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import { PanelGroupHeading, PanelRow } from "./task-panel-parts";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { panelTimeLabel } from "./task-thread-state";
import type { TeammateTaskBot } from "./teammate-task-chats";
import {
  useOpenCloudTaskChat,
  useTeammateChatLine,
  type CloudChatPane,
} from "./use-open-cloud-task-chat";
import { useInFrontOnCanvas } from "./use-task-bots";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";

/**
 * A teammate's bots, after the person's own in the Bots list: read-only,
 * marked as theirs. Nothing on them acts: no settings, no new thread, no drag,
 * and no state, since nothing here knows whether they need anyone or work.
 * One their computer has not labelled yet says so, and what makes it a bot.
 */
export function TeammateBotRows(props: { readonly epicId: string }): ReactNode {
  const bots = use(TeammateTaskBotsContext);
  if (bots.length === 0) return null;
  return <TeammateBotList epicId={props.epicId} bots={bots} />;
}

function TeammateBotList(props: {
  readonly epicId: string;
  readonly bots: ReadonlyArray<TeammateTaskBot>;
}): ReactNode {
  const open = useOpenCloudTaskChat(props.epicId);
  return props.bots.map((bot) => (
    <TeammateBotRow key={bot.key} epicId={props.epicId} bot={bot} open={open} />
  ));
}

/** A teammate's bot, as the Bots list draws it. */
export function TeammateBotRow(props: {
  readonly epicId: string;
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
  const words = useNotUpdatedWords(props.epicId, chat, unlabelled);
  return (
    <PanelRow
      notice={words === null || inDrawer ? null : words.notice}
      subtitleLines={words !== null && inDrawer ? "all" : "two"}
      drag={null}
      testId="task-panel-teammate-bot-row"
      nodeId={null}
      lead={
        <BotMascot chatId={chat.identity.chatId} appearance={null} size="sm" />
      }
      title={title}
      bold={false}
      subtitle={
        words === null ? (
          <TeammateChatLine epicId={props.epicId} chat={chat} />
        ) : (
          <NotUpdatedLine words={words} inDrawer={inDrawer} />
        )
      }
      right={null}
      active={inFront}
      onClick={() => {
        props.open(chat, title, "bots");
      }}
    />
  );
}

/**
 * A teammate's threads under "All threads", grouped by their bot after the
 * person's own groups. Not among "My threads": the person started none of
 * them.
 */
export function TeammateThreadGroups(props: {
  readonly epicId: string;
}): ReactNode {
  const bots = use(TeammateTaskBotsContext).filter(
    (bot) => bot.threads.length > 0,
  );
  if (bots.length === 0) return null;
  return <TeammateThreadList epicId={props.epicId} bots={bots} />;
}

function TeammateThreadList(props: {
  readonly epicId: string;
  readonly bots: ReadonlyArray<TeammateTaskBot>;
}): ReactNode {
  const open = useOpenCloudTaskChat(props.epicId);
  const now = useSampledNow();
  return props.bots.map((bot) => (
    <div key={bot.key} className="flex flex-col">
      <PanelGroupHeading
        lead={
          <BotMascot
            chatId={bot.chat.identity.chatId}
            appearance={null}
            size="xs"
          />
        }
        label={displayTitle(bot.chat.title ?? "", "bot")}
        count={bot.threads.length}
        add={null}
        end={null}
      />
      {bot.threads.map((thread) => (
        <TeammateThreadRow
          key={`${bot.key}:${thread.identity.chatId}`}
          epicId={props.epicId}
          chat={thread}
          time={panelTimeLabel(cloudChatLastActiveAt(thread), now)}
          open={open}
        />
      ))}
    </div>
  ));
}

function TeammateThreadRow(props: {
  readonly epicId: string;
  readonly chat: CloudChatSummaryV13;
  readonly time: string;
  readonly open: (
    chat: CloudChatSummaryV13,
    name: string,
    pane: CloudChatPane,
  ) => void;
}): ReactNode {
  const { chat } = props;
  const title = chat.title ?? "";
  const line = useTeammateChatLine(props.epicId, chat);
  const inFront = useInFrontOnCanvas([chat.identity.chatId]);
  return (
    <PanelRow
      notice={null}
      subtitleLines="two"
      drag={null}
      testId="task-panel-teammate-thread-row"
      nodeId={null}
      lead={<Lock className="size-3.5" aria-hidden />}
      title={title}
      bold={false}
      subtitle={line}
      right={<span>{props.time}</span>}
      active={inFront}
      onClick={() => {
        props.open(chat, title, "side");
      }}
    />
  );
}

/** The side list's words for a teammate's chat, on its row. */
export function TeammateChatLine(props: {
  readonly epicId: string;
  readonly chat: CloudChatSummaryV13;
}): ReactNode {
  return <TeammateLine line={useTeammateChatLine(props.epicId, props.chat)} />;
}

/** What a row says of a chat its own computer has not labelled yet. */
export interface NotUpdatedWords {
  /** The row's short line. */
  readonly line: string;
  /** Why, and what makes it a bot or an agent of one. */
  readonly notice: string;
}

/**
 * The words for a cloud-listed chat's row while its own computer has not
 * labelled it (`unlabelled`), else `null`.
 *
 * A teammate's names its owner and both steps, since their computer's version
 * is not visible from here. The person's own names its computer and says only
 * the step that applies: on an older Traycer by the computers list, the update
 * there ({@link olderComputerNotice}); offline and on a current Traycer,
 * opening the task there, since its copy opens here; otherwise no step, since
 * opening it here reaches its computer, which labels it then, or nothing says
 * which step it needs.
 */
export function useNotUpdatedWords(
  epicId: string,
  chat: CloudChatSummaryV13,
  unlabelled: boolean,
): NotUpdatedWords | null {
  const theirs = !chat.isOwnedByViewer;
  const ownerName = useCollaboratorDisplayName(
    unlabelled && theirs ? epicId : "",
    chat.identity.ownerUserId,
  );
  const hostId = unlabelled && !theirs ? chat.ownerHostId : null;
  const entry = useHostDirectoryEntry(hostId);
  const older = useHostReportsOlderTraycer(hostId);
  const current = useHostReportsCurrentTraycer(hostId);
  const servingWitnessPresent = use(ChatServingWitnessContext) !== null;
  if (!unlabelled) return null;
  if (theirs) {
    return {
      line: NOT_UPDATED_ROW_LINE,
      notice: teammateUnlabelledNotice(ownerName),
    };
  }
  const computerName = hostNameFromLabel(
    entry?.label ?? null,
    chat.ownerHostId,
  );
  if (older) {
    return {
      line: CHAT_POWERS_ROW_LINE.older,
      notice: olderComputerNotice(computerName, "chat"),
    };
  }
  return {
    line: NOT_UPDATED_ROW_LINE,
    notice: ownUnlabelledNotice({
      computerName,
      opensCopy: !cloudChatOpensLive(entry, servingWitnessPresent),
      current,
    }),
  };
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
      {props.inDrawer ? (
        <span className="min-w-0">{words.notice}</span>
      ) : tooltipsOff ? (
        <span className="sr-only">{words.notice}</span>
      ) : null}
    </span>
  );
}

export function TeammateLine(props: { readonly line: string }): ReactNode {
  return (
    <span className="flex min-w-0 items-start gap-1.5">
      <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span className="min-w-0">{props.line}</span>
    </span>
  );
}
