import type { ReactNode } from "react";
import {
  JiraAppStandingButtons,
  JiraSites,
} from "@/components/task-bots/bot-channels/jira-app-channel";
import {
  JIRA_ROW_TONE,
  jiraAppRefused,
  jiraAppStanding,
  type JiraAppRights,
} from "@/components/task-bots/bot-channels/jira-app-view";
import { ServiceStatusLine } from "@/components/task-bots/bot-channels/service-row";
import { openBotTab } from "@/components/task-bots/bot-settings-dialog-store";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotJiraApp,
  useJiraAppWatch,
  type BotJiraApp,
} from "@/hooks/bot-connectors/use-bot-jira-app";
import { cn } from "@/lib/utils";
import type { ServiceRowProps, ServiceRowView } from "./service-row-view";

/** What ✕ ends or clears: an app on its way, or why there is none. */
function leaveOf(
  jiraApp: BotJiraApp,
  may: JiraAppRights,
): ServiceRowView["leave"] {
  const { data } = jiraApp.query;
  if (may.add && jiraAppRefused(jiraApp))
    return {
      label: "Dismiss",
      disabled: false,
      run: () => {
        jiraApp.dismiss();
        return Promise.resolve(true);
      },
    };
  if (!may.remove || data === undefined || !("installKey" in data)) return null;
  const { installKey } = data;
  return {
    label: "Cancel",
    disabled: jiraApp.writing === "disconnect",
    run: () => jiraApp.disconnect(installKey) ?? Promise.resolve(false),
  };
}

/** A bot's Jira row, the one of its Channels, in the bot's chat. */
export function JiraRowInChat({
  bot,
  canEdit,
  locked,
  look,
  children,
}: ServiceRowProps): ReactNode {
  const { key } = bot;
  const viewer = useBotConnectorViewer();
  const jiraApp = useBotJiraApp({
    bot: key,
    saved: bot.saved,
    canEdit: canEdit && viewer.ready,
  });
  useJiraAppWatch(jiraApp);
  const { data, isError } = jiraApp.query;
  const openChannels = (): void =>
    openBotTab(key.taskId, key.botChatId, "channels");
  const rest = { standing: null, leave: null };
  // A server that can't put bots in Jira, or can't say, leaves it to Channels.
  if (data?.state === "unavailable" || (data === undefined && isError))
    return children({
      ...rest,
      added: null,
      add: locked ? null : openChannels,
    });
  if (data === undefined) return children({ ...rest, added: null, add: null });
  if (data.state === "connected")
    return children({
      ...rest,
      added: { name: data.name, url: data.siteUrl },
      add: null,
    });
  const may = { add: canEdit && !locked, remove: canEdit };
  if (isIdle(jiraApp))
    return children({
      ...rest,
      added: null,
      add: locked ? null : jiraApp.connect,
    });
  return children({
    added: null,
    add: null,
    leave: leaveOf(jiraApp, may),
    standing: <JiraStanding jiraApp={jiraApp} may={may} look={look} />,
  });
}

/** Nothing under way and nothing to say: the bot can be added. */
function isIdle({ query, trouble, writing }: BotJiraApp): boolean {
  return (
    query.data?.state === "none" && trouble === null && writing !== "connect"
  );
}

function JiraStanding(props: {
  readonly jiraApp: BotJiraApp;
  readonly may: JiraAppRights;
  readonly look: ServiceRowProps["look"];
}): ReactNode {
  const { jiraApp, may } = props;
  const { tone, line } = jiraAppStanding(jiraApp, may, false);
  const inLine = props.look === "line";
  return (
    <>
      <ServiceStatusLine
        id={undefined}
        status={{ text: line, tone: JIRA_ROW_TONE[tone] }}
        className={cn(
          "flex-auto",
          inLine && "text-ui-sm",
          inLine && tone === "plain" && "text-foreground",
        )}
      />
      {may.add ? (
        <>
          <JiraAppStandingButtons jiraApp={jiraApp} />
          <div className="basis-full empty:hidden">
            <JiraSites jiraApp={jiraApp} />
          </div>
        </>
      ) : null}
    </>
  );
}
