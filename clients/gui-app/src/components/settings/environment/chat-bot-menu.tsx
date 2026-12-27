import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useBotChatServicesQuery } from "@/hooks/bot-connectors/use-bot-chat-services";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { botTelegramQueryOptions } from "@/hooks/bot-connectors/use-bot-telegram";
import { Trash2 } from "lucide-react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { ChannelService } from "@/components/task-bots/bot-channels/channel-row";
import { servicePauseAction } from "@/components/task-bots/bot-channels/service-pause-action";
import {
  ServiceRowActions,
  type ServiceRowAction,
} from "@/components/task-bots/bot-channels/service-row";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { botJiraAppQueryOptions } from "@/hooks/bot-connectors/use-bot-jira-app";
import { botTeamsAppQueryOptions } from "@/hooks/bot-connectors/use-bot-teams-app";
import { botSlackAppQueryOptions } from "@/hooks/bot-connectors/use-bot-slack-app";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import { GitlabUsingBotMenu } from "./gitlab-using-bot";
import type { ConnectorUse } from "./connector-list-model";
import { ChatRemoval } from "./chat-removal";
import { useChannelRemoval, type RemovalAccess } from "./use-channel-removal";
import { useUsageBotLinks } from "./use-usage-bot-links";

interface Props {
  readonly bot: ConnectorUsageBot;
  readonly provider: ChannelService;
  readonly usedBy: ConnectorUse;
  readonly pause: ServicePause;
}

type Target = "app" | "shared" | "channels" | "reading" | null;

type MenuProps = Props & {
  readonly provider: Exclude<ChannelService, "gitlab">;
  readonly access: RemovalAccess;
  readonly botKey: ConnectorBotKey;
};

export function ChatBotMenu(props: Props): ReactNode {
  if (props.provider === "gitlab")
    return <GitlabUsingBotMenu bot={props.bot} pause={props.pause} />;
  return <RemovalMenu {...props} provider={props.provider} />;
}

function RemovalMenu(
  props: Props & { readonly provider: Exclude<ChannelService, "gitlab"> },
): ReactNode {
  const { taskId, botOwnerKey, botChatId } = props.bot;
  const botKey = { taskId, botOwnerKey, botChatId };
  const access = useChannelRemoval(
    botKey,
    props.provider,
    props.usedBy.installKey,
  );
  const menu = { ...props, botKey, access };
  switch (props.provider) {
    case "jira":
      return <JiraMenu {...menu} />;
    case "teams":
      return <TeamsMenu {...menu} />;
    case "slack":
      return <SlackMenu {...menu} />;
    case "telegram":
      return <TelegramMenu {...menu} />;
    case "linear":
      return <ChatMenu {...menu} target={access.shared ? "shared" : null} />;
    case "discord":
      return (
        <ChatMenu
          {...menu}
          target={props.usedBy.discordServer ? "app" : "channels"}
        />
      );
    case "github":
      return <ChatMenu {...menu} target="app" />;
  }
}

function appOrMention(
  connected: boolean,
  pending: boolean,
  access: RemovalAccess,
): Target {
  if (pending) return "reading";
  if (connected) return "app";
  return access.shared ? "shared" : null;
}

function JiraMenu(props: MenuProps): ReactNode {
  const jira = useQuery({
    ...botJiraAppQueryOptions(useBotConnectorViewer(), props.botKey),
    enabled: props.access.allowed,
  });
  const target = appOrMention(
    jira.data?.state === "connected",
    jira.isPending,
    props.access,
  );
  return <ChatMenu {...props} target={target} />;
}

function TeamsMenu(props: MenuProps): ReactNode {
  const teams = useQuery({
    ...botTeamsAppQueryOptions(useBotConnectorViewer(), props.botKey),
    enabled: props.access.allowed,
  });
  const target = appOrMention(
    teams.data?.teamsApp.state === "connected",
    teams.isPending,
    props.access,
  );
  return <ChatMenu {...props} target={target} />;
}

function SlackMenu(props: MenuProps): ReactNode {
  const slack = useQuery(
    botSlackAppQueryOptions({
      viewer: useBotConnectorViewer(),
      bot: props.botKey,
      botName: props.bot.title,
      renamed: null,
      holder: null,
      enabled: props.access.allowed,
    }),
  );
  const own = slack.data?.state === "connected";
  const status = useBotChatServicesQuery(
    props.botKey,
    props.access.allowed && own,
  );
  const service = status.data?.services.find((row) => row.provider === "slack");
  // A shared Slack handle is edited together with its channel bindings.
  let target: Target = own ? "app" : "channels";
  if (slack.isPending || (own && status.isPending)) target = "reading";
  if (
    own &&
    (status.isError ||
      serviceUnread(status.data, "slack") ||
      service?.canEdit === false)
  )
    target = null;
  return <ChatMenu {...props} target={target} />;
}

function TelegramMenu(props: MenuProps): ReactNode {
  const telegram = useQuery(
    botTelegramQueryOptions({
      viewer: useBotConnectorViewer(),
      bot: props.botKey,
      offered: props.access.allowed,
      writing: false,
    }),
  );
  const connected =
    telegram.data?.state.kind === "connected" && telegram.data.canEdit;
  const target = connected ? "app" : null;
  return (
    <ChatMenu {...props} target={telegram.isPending ? "reading" : target} />
  );
}

function ChatMenu(props: MenuProps & { readonly target: Target }): ReactNode {
  const { bot, provider, usedBy, pause, access, botKey: key } = props;
  const links = useUsageBotLinks();
  const [asked, setAsked] = useState<{ opener: HTMLElement | null } | null>(
    null,
  );
  const available = access.allowed ? props.target : null;
  const target = access.reading ? "reading" : available;
  const name = connectorProviderLabel(provider);
  const busy = pause.pending || access.busy || asked !== null;
  const action = pause.paused ? null : servicePauseAction(name, pause, busy);
  const actions: ServiceRowAction[] = action ? [action] : [];
  if (target === "reading") {
    if (!action)
      actions.push({
        icon: null,
        label: "Loading…",
        external: false,
        destructive: false,
        disabled: true,
        onSelect: () => {},
      });
  } else if (target !== null)
    actions.push({
      icon: Trash2,
      label: `Remove from ${name}`,
      external: false,
      destructive: true,
      disabled: busy || usedBy.discordServer?.busy === true,
      onSelect: (opener) => {
        if (target === "channels") links.edit(bot, "channels", opener, null);
        else if (target === "shared") void access.shared?.();
        else setAsked({ opener });
      },
    });
  return (
    <>
      {actions.length > 0 ? (
        <ServiceRowActions
          provider={provider}
          handle={bot.title}
          botTitle={bot.title}
          actions={actions}
          setButton={undefined}
          onOpen={access.onOpen}
        />
      ) : null}
      {asked && access.allowed && provider !== "linear" ? (
        <ChatRemoval
          bot={key}
          entry={bot}
          provider={provider}
          usedBy={usedBy}
          opener={asked.opener}
          close={() => setAsked(null)}
          canEdit={access.allowed}
          channels={access.channels}
        />
      ) : null}
    </>
  );
}
