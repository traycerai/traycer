import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type { ChannelService } from "@/components/task-bots/bot-channels/channel-row";
import { ChannelRemovalDialog } from "@/components/task-bots/bot-channels/channel-removal-dialog";
import { GithubRemoveQuestion } from "@/components/task-bots/bot-channels/github/github-channel";
import { RemoveJiraAppDialog } from "@/components/task-bots/bot-channels/jira-app-channel";
import { mentionText } from "@/components/task-bots/bot-channels/mention-model";
import { botDraftStamp } from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { useTeamsAppReach } from "@/components/task-bots/bot-channels/use-teams-row";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import type { BotChannelsRead } from "@/hooks/bot-connectors/use-bot-channels-query";
import { useBotJiraApp } from "@/hooks/bot-connectors/use-bot-jira-app";
import { useBotSlackApp } from "@/hooks/bot-connectors/use-bot-slack-app";
import { useBotTeamsApp } from "@/hooks/bot-connectors/use-bot-teams-app";
import { chatMascot } from "@/lib/task-bots/mascot-mark";
import { RemoveTelegram } from "./bot-service-removal";
import type { ConnectorUse } from "./connector-list-model";

interface Props {
  readonly bot: ConnectorBotKey;
  readonly entry: ConnectorUsageBot;
  readonly usedBy: ConnectorUse;
  readonly opener: HTMLElement | null;
  readonly close: () => void;
  readonly canEdit: boolean;
  readonly channels: BotChannelsRead | undefined;
}

/** Only the bot whose Remove was pressed reads the cost of removal. */
export function ChatRemoval({
  provider,
  ...props
}: Props & {
  readonly provider: Exclude<ChannelService, "linear" | "gitlab">;
}): ReactNode {
  switch (provider) {
    case "discord":
      return <RemoveDiscord {...props} />;
    case "github":
      return <RemoveGithub {...props} />;
    case "jira":
      return <RemoveJira {...props} />;
    case "slack":
      return <RemoveSlack {...props} />;
    case "teams":
      return <RemoveTeams {...props} />;
    case "telegram":
      return (
        <RemoveTelegram bot={props.bot} name={props.entry.title} menu={props} />
      );
  }
}

function Reading(props: {
  readonly loading: boolean;
  readonly close: () => void;
}): ReactNode {
  return props.loading ? (
    <MutedAgentSpinner />
  ) : (
    <>
      <span role="alert">Couldn't load it.</span>
      <Button type="button" variant="outline" size="sm" onClick={props.close}>
        Dismiss
      </Button>
    </>
  );
}

function RemoveDiscord({
  bot,
  entry,
  usedBy,
  opener,
  close,
}: Props): ReactNode {
  const discord = usedBy.discordServer;
  const row = discord?.server.bots.find(
    (item) => usageBotKey(item) === usageBotKey(bot),
  );
  if (!discord || !row?.canEdit) return null;
  return (
    <ChannelRemovalDialog
      opener={opener}
      close={close}
      blocked={false}
      busy={discord.busy}
      action={{
        provider: "discord",
        name: entry.title,
        server: discord.server.name,
        remove: () => discord.remove(bot, row.id),
      }}
    />
  );
}

function RemoveGithub({ bot, entry, opener, close }: Props): ReactNode {
  const names =
    entry.github?.mentions.flatMap(({ name }) => (name ? [name] : [])) ?? [];
  const addresses = (names.length ? names : [entry.title]).flatMap(
    (name) => mentionText("github", name) ?? [],
  );
  return (
    <GithubRemoveQuestion
      bot={bot}
      opener={opener}
      botName={entry.title}
      triggers={entry.github?.triggers?.length ?? null}
      addresses={[...new Set(addresses)]}
      close={close}
    />
  );
}

function RemoveJira({ bot, entry, opener, close, canEdit }: Props): ReactNode {
  const appearance = entry.appearance ?? null;
  const jiraApp = useBotJiraApp({
    bot,
    canEdit,
    saved: { appearance, look: chatMascot(bot.botChatId, appearance) },
  });
  const { data, isPending } = jiraApp.query;
  return data?.state === "connected" ? (
    <RemoveJiraAppDialog
      jiraApp={jiraApp}
      app={data}
      opener={opener}
      onClose={close}
    />
  ) : (
    <Reading loading={isPending} close={close} />
  );
}

function RemoveSlack({
  bot,
  entry,
  opener,
  close,
  canEdit,
  channels,
}: Props): ReactNode {
  const viewer = useBotConnectorViewer();
  const slack = useBotSlackApp({
    bot,
    botName: entry.title,
    stamp: botDraftStamp(bot, viewer),
    canEdit,
    channels,
    connectPicture: async () => {},
  });
  const { app, status } = slack;
  if (slack.query.isLoading || status.isLoading)
    return <Reading loading close={close} />;
  const service =
    status.data?.services.find((item) => item.provider === "slack") ?? null;
  if (
    app?.state !== "connected" ||
    status.isError ||
    serviceUnread(status.data, "slack") ||
    service?.canEdit === false
  )
    return <Reading loading={false} close={close} />;
  return (
    <ChannelRemovalDialog
      opener={opener}
      close={close}
      blocked={false}
      busy={slack.holder !== null}
      action={{
        provider: "slack",
        handle: `@${app.name}`,
        service,
        remove: () => slack.disconnect(app.installKey),
      }}
    />
  );
}

function RemoveTeams({ bot, opener, close, canEdit }: Props): ReactNode {
  const teams = useBotTeamsApp({
    bot,
    canEdit,
    connectPicture: async () => {},
  });
  const reach = useTeamsAppReach(teams);
  const app = teams.query.data?.teamsApp;
  if (app?.state !== "connected")
    return <Reading loading={teams.query.isPending} close={close} />;
  return (
    <ChannelRemovalDialog
      opener={opener}
      close={close}
      blocked={false}
      busy={teams.pending.length > 0}
      action={{
        provider: "teams",
        app,
        appStays: reach.appStays,
        send: teams.send,
      }}
    />
  );
}
