import {
  chatServicesOf,
  type ChatService,
  type ChatServicesOfBot,
} from "@traycer/protocol/environment/connector-chat-services";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  connectorUsageBots,
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { taskPanelChatList } from "@/components/task-bots/chat-rows";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useTaskChatServicesQuery } from "@/hooks/bot-connectors/use-task-chat-services-query";
import {
  useSlackWait,
  type SlackWait,
} from "@/hooks/environment/use-slack-wait";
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
import { slackDisconnectReach } from "./mcp-skills-copy";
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
  /** What Disconnect does to the bots. Null when they couldn't be read. */
  readonly reach: string | null;
  /** The open task's bots that wait for the workspace's admins. */
  readonly wait: SlackWait | null;
}

interface TaskBot {
  readonly bot: ConnectorUsageBot;
  readonly mine: boolean;
}

/** The open task's bots on a computer or sandbox of this environment. */
function taskBotsHere(
  taskId: string | null,
  state: OpenEpicState | null,
  sessionHostId: string | null,
  hosts: ConnectorListPage["overrideHosts"],
): readonly TaskBot[] {
  if (taskId === null || state === null) return [];
  return state.chats.allIds.flatMap((botChatId) => {
    const chat = state.chats.byId[botChatId];
    const hostId = chat.hostId ?? sessionHostId;
    if (
      chat.userId === null ||
      hostId === null ||
      !hosts.has(hostId) ||
      taskPanelChatList(state, botChatId) !== "bots"
    )
      return [];
    return [
      {
        bot: {
          taskId,
          botOwnerKey: chat.userId,
          botChatId,
          title: displayTitle(chat.title, "bot"),
          appearance: chat.appearance ?? undefined,
        },
        mine: chat.ownedByViewer,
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

function slackWaitOf(
  bot: ConnectorUsageBot,
  bots: readonly ChatServicesOfBot[],
): ChatService["waiting"] {
  const slack = chatServicesOf(bots, bot).find(
    ({ provider }) => provider === "slack",
  );
  return slack?.waiting ?? null;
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
  const services = useTaskChatServicesQuery(page.canEdit ? taskId : null).data;
  const here = taskBotsHere(taskId, task, sessionHostId, page.overrideHosts);
  const waiting = here.flatMap(({ bot }) => {
    const wait = slackWaitOf(bot, services ?? []);
    return wait === null || wait.turnedDown ? [] : [{ bot, wait }];
  });
  const forWorkspace = waiting.flatMap(({ bot, wait }) => {
    const { taskId, botOwnerKey, botChatId } = bot;
    return wait.for === "workspace" ? [{ taskId, botOwnerKey, botChatId }] : [];
  });
  const wait = useSlackWait(page.environmentId ?? "", forWorkspace, () =>
    page.onIssue({
      kind: "refused",
      line: "Couldn't update Slack. Try again.",
    }),
  );
  const slack = slackStanding(listing, page.slack);
  const there = botsInSlack(listing.service, page.usage);
  const inSlack = new Set(there?.map(usageBotKey));
  const absent = here.flatMap(({ bot, mine }) =>
    mine && !inSlack.has(usageBotKey(bot)) ? [bot] : [],
  );
  const addable =
    page.canEdit &&
    there !== null &&
    absent.length > 0 &&
    !slack.connectAgain &&
    task !== null &&
    isEditableRole(actingPermissionRole(task));
  return {
    pick: addable
      ? { task: displayTitle(task.epic.title, "epic"), bots: absent }
      : null,
    disconnect:
      environment === null ? "Disconnect" : `Disconnect for ${environment}`,
    reach:
      there === null
        ? null
        : namesOf([...there, ...waiting.map(({ bot }) => bot)]),
    wait:
      page.canEdit && slack.request !== null && forWorkspace.length > 0
        ? wait
        : null,
  };
}
