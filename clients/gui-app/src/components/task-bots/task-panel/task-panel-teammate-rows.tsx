import { use, useCallback, type ReactNode } from "react";
import { Lock } from "lucide-react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { lockedRowCopy } from "@/components/epic-canvas/sidebar/epic-sidebar-cloud-chat-row";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import {
  openInBotsPane,
  openInSidePane,
} from "@/lib/bots-in-tasks/open-task-pane";
import {
  cloudChatOpensLive,
  makeCloudChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { cloudChatLastActiveAt } from "@/lib/chats/unified-chat-list";
import { poolChatOpenerRef } from "@/lib/commands/sources/open/chats-subpage";
import { displayTitle } from "@/lib/display-title";
import { useHostBinding } from "@/lib/host";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useSampledNow } from "@/lib/relative-time";
import { PanelGroupHeading, PanelRow } from "./task-panel-parts";
import { panelTimeLabel } from "./task-thread-state";
import type { TeammateTaskBot } from "./teammate-task-chats";
import { useInFrontOnCanvas } from "./use-task-bots";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";

type TeammateChatPane = "bots" | "side";

/**
 * Opens a teammate's chat as the side list opens it: live where its owner is
 * reachable, else the copy its owner last published, decided when the row is
 * pressed. A bot goes to the bots pane and a thread to the side pane, as the
 * person's own do.
 */
function useOpenTeammateChat(
  epicId: string,
): (chat: CloudChatSummaryV13, name: string, pane: TeammateChatPane) => void {
  const sessionHostId = useEpicSessionHostId() ?? UNKNOWN_HOST_PLACEHOLDER;
  const servingWitnessPresent = use(ChatServingWitnessContext) !== null;
  const directory = useHostBinding()?.directory ?? null;
  return useCallback(
    (chat, name, pane) => {
      const ref =
        poolChatOpenerRef({
          chat,
          name,
          directory,
          readingHostId: sessionHostId,
          servingWitnessPresent,
        }) ??
        makeCloudChatOpenTileRef({
          chat,
          name,
          opensLive: cloudChatOpensLive(
            readHostDirectoryEntry(chat.ownerHostId),
            servingWitnessPresent,
          ),
          sessionHostId,
        });
      if (pane === "bots") openInBotsPane(epicId, ref);
      else openInSidePane(epicId, ref);
    },
    [directory, epicId, servingWitnessPresent, sessionHostId],
  );
}

/**
 * The side list's words for a teammate's chat: on whose computer it is, and
 * that it opens read-only.
 */
function useTeammateChatLine(
  epicId: string,
  chat: CloudChatSummaryV13,
): string {
  const name = useCollaboratorDisplayName(epicId, chat.identity.ownerUserId);
  return lockedRowCopy("", null, { name }).tooltip;
}

/**
 * A teammate's bots, after the person's own in the Bots list: read-only,
 * marked as theirs. Nothing on them acts: no settings, no new thread, no drag,
 * and no state, since nothing here knows whether they need anyone or work.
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
  const open = useOpenTeammateChat(props.epicId);
  return props.bots.map((bot) => (
    <TeammateBotRow
      key={bot.key}
      epicId={props.epicId}
      chat={bot.chat}
      open={open}
    />
  ));
}

function TeammateBotRow(props: {
  readonly epicId: string;
  readonly chat: CloudChatSummaryV13;
  readonly open: (
    chat: CloudChatSummaryV13,
    name: string,
    pane: TeammateChatPane,
  ) => void;
}): ReactNode {
  const { chat } = props;
  const title = displayTitle(chat.title ?? "", "bot");
  const line = useTeammateChatLine(props.epicId, chat);
  const inFront = useInFrontOnCanvas([chat.identity.chatId]);
  return (
    <PanelRow
      drag={null}
      testId="task-panel-teammate-bot-row"
      nodeId={null}
      lead={
        <BotMascot chatId={chat.identity.chatId} appearance={null} size="sm" />
      }
      title={title}
      bold={false}
      subtitle={<TeammateLine line={line} />}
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
 * person's own groups. Not among "My threads": the person follows none of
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
  const open = useOpenTeammateChat(props.epicId);
  const now = useSampledNow();
  return props.bots.map((bot) => (
    <div key={bot.key} className="flex flex-col">
      <PanelGroupHeading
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
    pane: TeammateChatPane,
  ) => void;
}): ReactNode {
  const { chat } = props;
  const title = chat.title ?? "";
  const line = useTeammateChatLine(props.epicId, chat);
  const inFront = useInFrontOnCanvas([chat.identity.chatId]);
  return (
    <PanelRow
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

function TeammateLine(props: { readonly line: string }): ReactNode {
  return (
    <span className="flex min-w-0 items-start gap-1.5">
      <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span className="min-w-0">{props.line}</span>
    </span>
  );
}
