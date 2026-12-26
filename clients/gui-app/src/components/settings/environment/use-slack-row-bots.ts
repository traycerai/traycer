import { slackDisconnectReach } from "@traycer/protocol/environment/connector-list";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  connectorUsageBots,
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { taskPanelChatList } from "@/components/task-bots/chat-rows";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import {
  useSlackWait,
  type SlackWait,
} from "@/hooks/environment/use-slack-wait";
import { useWaitingBotsQuery } from "@/hooks/environment/use-waiting-bots-query";
import {
  useActiveEpicHostId,
  useActiveEpicProjection,
} from "@/lib/commands/sources/open/use-active-epic-projection";
import { displayTitle } from "@/lib/display-title";
import { isEditableRole } from "@/lib/epic-permissions";
import { useActiveEpicId } from "@/stores/epics/canvas/canvas-selectors";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import { slackStanding, type ConnectorListing } from "./connector-list-model";
import type { ConnectorListPage } from "./connector-settled-row";
import { useKnownConfigurationName } from "./mcp-servers-model";

/** The open task's bots that a person can add to Slack. Never empty. */
export interface SlackPick {
  readonly task: string;
  readonly bots: readonly ConnectorUsageBot[];
}

/** What Slack's row can do about bots, for a person who may change it. */
export interface SlackRowBots {
  readonly pick: SlackPick | null;
  /** "Disconnect for Acme Team". */
  readonly disconnect: string;
  /** What Disconnect does to the bots. Null when not all of them are known. */
  readonly reach: string | null;
  /** The bots that wait for the workspace's admins. */
  readonly wait: SlackWait | null;
}

/** The person's own bots of the open task, on a computer or sandbox of this
 * environment. */
function taskBotsHere(
  taskId: string | null,
  state: OpenEpicState | null,
  sessionHostId: string | null,
  hosts: ConnectorListPage["overrideHosts"],
): readonly ConnectorUsageBot[] {
  if (taskId === null || state === null) return [];
  return state.chats.allIds.flatMap((botChatId) => {
    const chat = state.chats.byId[botChatId];
    const hostId = chat.hostId ?? sessionHostId;
    if (
      !chat.ownedByViewer ||
      chat.userId === null ||
      hostId === null ||
      !hosts.has(hostId) ||
      taskPanelChatList(state, botChatId) !== "bots"
    )
      return [];
    return [
      {
        taskId,
        botOwnerKey: chat.userId,
        botChatId,
        title: displayTitle(chat.title, "bot"),
        appearance: chat.appearance ?? undefined,
      },
    ];
  });
}

/** The bots in Slack here. Null while they are read, and when they couldn't be. */
function botsInSlack(
  service: EnvironmentConnectorSummary | undefined,
  usage: ConnectorUsageRead,
): readonly ConnectorUsageBot[] | null {
  return service === undefined || usage === "loading"
    ? null
    : connectorUsageBots(service, usage);
}

/** What can be added: the task's bots that are neither in Slack nor on the way. */
function pickOf(
  task: OpenEpicState | null,
  own: readonly ConnectorUsageBot[],
  taken: readonly ConnectorUsageBot[],
): SlackPick | null {
  const keys = new Set(taken.map(usageBotKey));
  const bots = own.filter((bot) => !keys.has(usageBotKey(bot)));
  return task !== null &&
    bots.length > 0 &&
    isEditableRole(actingPermissionRole(task))
    ? { task: displayTitle(task.epic.title, "epic"), bots }
    : null;
}

function namesOf(bots: readonly ConnectorUsageBot[]): string | null {
  const names = new Map(bots.map((bot) => [usageBotKey(bot), bot.title]));
  return names.size === 0 ? null : slackDisconnectReach([...names.values()]);
}

export function useSlackRowBots(
  listing: ConnectorListing,
  page: ConnectorListPage,
): SlackRowBots {
  const taskId = useActiveEpicId();
  const task = useActiveEpicProjection(taskId);
  const sessionHostId = useActiveEpicHostId(taskId);
  const environment = useKnownConfigurationName();
  const waits = useWaitingBotsQuery(page.canEdit ? page.environmentId : null);
  const waiting = (waits ?? []).filter(({ provider }) => provider === "slack");
  const forWorkspace = waiting.flatMap((bot) => {
    const { taskId, botOwnerKey, botChatId } = bot;
    return bot.for === "workspace" && bot.canEdit
      ? [{ taskId, botOwnerKey, botChatId }]
      : [];
  });
  const wait = useSlackWait(page.environmentId ?? "", forWorkspace, (all) =>
    page.onIssue(
      all
        ? null
        : { kind: "refused", line: "Couldn't update Slack. Try again." },
    ),
  );
  const slack = slackStanding(listing, page.slack);
  const there = botsInSlack(listing.service, page.usage);
  const addable =
    page.canEdit &&
    there !== null &&
    waits !== undefined &&
    !slack.connectAgain;
  return {
    pick: addable
      ? pickOf(
          task,
          taskBotsHere(taskId, task, sessionHostId, page.overrideHosts),
          [...there, ...waiting],
        )
      : null,
    disconnect:
      environment === null ? "Disconnect" : `Disconnect for ${environment}`,
    reach:
      there === null || waits === undefined || waits === null
        ? null
        : namesOf([...there, ...waiting]),
    wait:
      page.canEdit && slack.request !== null && forWorkspace.length > 0
        ? wait
        : null,
  };
}
