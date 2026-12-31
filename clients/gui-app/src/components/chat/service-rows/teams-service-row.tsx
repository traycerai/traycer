import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { UnreadServiceRow } from "@/components/task-bots/bot-channels/unread-service-row";
import type { ReactNode } from "react";
import {
  addedTeams,
  type TeamsRow,
} from "@/components/task-bots/bot-channels/teams-row";
import { TEAMS_ROW_COPY as COPY } from "@/components/task-bots/bot-channels/teams-row-copy";
import {
  pendingTeamWait,
  standingParts,
  tripParts,
  unreadParts,
  type TeamsRowParts,
} from "@/components/task-bots/bot-channels/teams-row-parts";
import {
  useCodeEntry,
  type CodeEntry,
} from "@/components/task-bots/bot-channels/use-slack-row";
import {
  useTeamsAppReach,
  useTeamsRow,
  type TeamsRowControl,
} from "@/components/task-bots/bot-channels/use-teams-row";
import {
  openBotTab,
  openBotTeamsList,
} from "@/components/task-bots/bot-settings-dialog-store";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { sendBotPicture } from "@/hooks/bot-connectors/bot-picture-upload";
import {
  useBotChannelsQuery,
  useMayChangeBotChannels,
} from "@/hooks/bot-connectors/use-bot-channels-query";
import { useBotTeamsApp } from "@/hooks/bot-connectors/use-bot-teams-app";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { ServiceRowProps, ServiceRowView } from "./service-row-view";
import { StandingStatus } from "./standing-status";

/**
 * A bot's Teams row, the one of its Channels, in the bot's chat. The teams to
 * choose from are listed in its Channels alone.
 */
export function TeamsRowInChat(props: ServiceRowProps): ReactNode {
  const { bot, locked, look, children } = props;
  const { key, name, saved } = bot;
  // This read is what tells whether the server takes this person's changes,
  // so until it has answered the row offers and sends nothing.
  const channels = useBotChannelsQuery(key);
  const read = channels.data !== undefined;
  const mayChange = useMayChangeBotChannels(key);
  const canEdit = props.canEdit && read && mayChange;
  const viewer = useBotConnectorViewer();
  const description = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, key.botChatId)?.description ?? null,
    null,
  );
  const teamsApp = useBotTeamsApp({
    bot: key,
    canEdit: canEdit && viewer.ready,
    connectPicture: () =>
      sendBotPicture({ viewer, bot: key, saved, wanted: () => true }),
  });
  const reach = useTeamsAppReach(teamsApp);
  const teams = useTeamsRow({
    reach,
    teamsApp,
    bot: key,
    named: { name, description },
    canEdit,
    removalsOnly: false,
    everythingIn: [],
    openedPanel: null,
    onOpenPanel: () => undefined,
    onPick: () => openBotTeamsList(key.taskId, key.botChatId),
    onRename: () => openBotTab(key.taskId, key.botChatId, "profile"),
  });
  const code = useCodeEntry(teams.trip);
  const added = addedView(teams);
  const readOnly = showsProgressOnly(teams, look);
  if (!read && !readOnly)
    return children({ added, standing: null, add: null, leave: null });
  const parts = partsInChat({ teams, code, added, locked, look });
  if (parts === null) {
    if (!teamsApp.own && serviceUnread(channels.data, "teams"))
      return children({
        added,
        standing: (
          <UnreadServiceRow
            provider="teams"
            fetching={channels.isFetching}
            onRetry={() => void channels.refetch()}
          />
        ),
        add: null,
        leave: null,
      });
    const openChannels = () =>
      openBotTab(key.taskId, key.botChatId, "channels");
    const waits = locked || teamsApp.query.isPending || !teams.canAdd;
    return children({
      added,
      standing: null,
      add: waits ? null : (teams.add ?? openChannels),
      leave: null,
    });
  }
  return children({
    added,
    readOnly,
    standing:
      code.view === null ? (
        <>
          <StandingStatus status={parts.status} look={look} />
          {parts.buttons}
          {parts.below}
        </>
      ) : (
        <div className="min-w-0 flex-1">{parts.below}</div>
      ),
    add: null,
    leave: readOnly ? null : parts.end,
  });
}

/** During setup or cancellation, dismissing could hide a later failure. */
function showsProgressOnly(
  { trip, connectedApp, row }: TeamsRowControl,
  look: ServiceRowProps["look"],
): boolean {
  if (row?.cancelling) return true;
  return (
    look === "card" &&
    trip === null &&
    row !== null &&
    row.action === null &&
    row.request === null &&
    connectedApp !== null &&
    connectedApp.teams.some((team) => team.state === "adding") &&
    !connectedApp.teams.some((team) => team.state === "failed")
  );
}

function addedView({ connectedApp }: TeamsRowControl): ServiceRowView["added"] {
  if (
    connectedApp === null ||
    connectedApp.teams.length === 0 ||
    connectedApp.teams.some((team) => team.state !== "added")
  )
    return null;
  return { name: connectedApp.name, url: connectedApp.openUrl };
}

/** Null while nothing waits for anybody there. */
function partsInChat(args: {
  readonly teams: TeamsRowControl;
  readonly code: CodeEntry;
  readonly added: ServiceRowView["added"];
  readonly locked: boolean;
  readonly look: ServiceRowProps["look"];
}): TeamsRowParts | null {
  const { teams } = args;
  const { row, trip, unread, connectedApp } = teams;
  const leads = args.look === "card";
  if (trip !== null)
    return tripParts(teams, trip, args.code, { leads, locked: args.locked });
  if (!leads && connectedApp?.removedInTeams) return null;
  if (row === null) return unread === null ? null : unreadParts(unread);
  if (args.added !== null && isFine(row)) return null;
  const status: TeamsRow =
    row.note !== null && isFine(row)
      ? {
          ...row,
          line: row.note,
          detail: null,
          note: pendingTeamWait(row),
          tone: "waiting",
        }
      : row;
  // A line has room for one thing to do. The request to copy stays in Edit bot.
  const nextOnly = !leads && row.action !== null;
  const parts = standingParts({
    teams,
    row: nextOnly ? { ...status, request: null } : status,
    openUrl: leads ? teamLink(teams) : null,
    disabled: args.locked,
    leads,
  });
  return leads ? parts : asLine(status, parts);
}

/** A working team still has its link while another waits or needs a retry. */
function teamLink({ connectedApp }: TeamsRowControl): string | null {
  return connectedApp !== null && addedTeams(connectedApp).length > 0
    ? connectedApp.openUrl
    : null;
}

/** What a bot that is in Teams has standing asks for nobody. */
function isFine({ tone, request, action }: TeamsRow): boolean {
  return tone === "plain" && request === null && action === null;
}

/** What a line says where Edit bot, under the service's name, says less. */
const LINE_TEXT: ReadonlyMap<string, string> = new Map([
  [COPY.noTeamYet, COPY.approvedNoTeamYet],
  [COPY.approved, COPY.approvedForTeams],
]);

/**
 * The parts of a line under the bot's messages, which has a mark of its own.
 * Where ✕ in Edit bot only stops adding the bot, or would take back what was
 * approved, it puts the line away here.
 */
function asLine(row: TeamsRow, parts: TeamsRowParts): TeamsRowParts {
  const { status } = parts;
  const { end, line } = row;
  const waits = status.tone === "asked" || status.tone === "done";
  return {
    ...parts,
    below: null,
    status: {
      ...status,
      text: LINE_TEXT.get(line) ?? line,
      tone: waits ? "plain" : status.tone,
    },
    end: LINE_TEXT.has(line) || end?.step.kind === "leave" ? null : parts.end,
  };
}
