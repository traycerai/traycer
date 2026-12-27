import { useEffect, useState, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  GITHUB_BOT_COPY,
  githubBotRemoveLine,
} from "@traycer/protocol/environment/connector-github-bot";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type { ChannelService } from "@/components/task-bots/bot-channels/channel-row";
import { discordRemovalLine } from "@/components/task-bots/bot-channels/discord/discord-row-model";
import { RemoveJiraAppDialog } from "@/components/task-bots/bot-channels/jira-app-channel";
import { mentionText } from "@/components/task-bots/bot-channels/mention-model";
import { slackRemovalLine } from "@/components/task-bots/bot-channels/slack-row-model";
import { teamsRemovalLine } from "@/components/task-bots/bot-channels/teams-row";
import { TEAMS_ROW_COPY } from "@/components/task-bots/bot-channels/teams-row-copy";
import { TelegramRemoveQuestion } from "@/components/task-bots/bot-channels/telegram-row";
import { botDraftStamp } from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { useTeamsAppReach } from "@/components/task-bots/bot-channels/use-teams-row";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { useBotChannelsQuery } from "@/hooks/bot-connectors/use-bot-channels-query";
import { useDiscordRemove } from "@/hooks/bot-connectors/use-bot-discord";
import { useBotJiraApp } from "@/hooks/bot-connectors/use-bot-jira-app";
import { useBotSlackApp } from "@/hooks/bot-connectors/use-bot-slack-app";
import { useBotTeamsApp } from "@/hooks/bot-connectors/use-bot-teams-app";
import { useBotTelegram } from "@/hooks/bot-connectors/use-bot-telegram";
import { useGithubBotRemove } from "@/hooks/bot-connectors/use-github-bot-writes";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { chatMascot } from "@/lib/task-bots/mascot-mark";
import type { ConnectorUse } from "./connector-list-model";

interface Props {
  readonly bot: ConnectorBotKey;
  readonly entry: ConnectorUsageBot;
  readonly usedBy: ConnectorUse;
  readonly opener: HTMLElement | null;
  readonly close: () => void;
}

/** Only the bot whose Remove was pressed reads its app and the cost of removal. */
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
      return <RemoveTelegram {...props} />;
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

function Question(
  props: Pick<Props, "opener" | "close"> & {
    readonly title: string;
    readonly description: string | null;
    readonly remove: () => Promise<boolean | void>;
    readonly failure?: string;
  },
): ReactNode {
  const slot = useWriteSlot<"remove">();
  const [failed, setFailed] = useState(false);
  const confirm = async () => {
    const release = slot.take("remove");
    if (!release) return;
    setFailed(false);
    const removed = await props
      .remove()
      .catch(() => false)
      .finally(release);
    if (removed === false) setFailed(true);
    else props.close();
  };
  return (
    <ConfirmDestructiveDialog
      open
      returnFocusTo={props.opener}
      onOpenChange={props.close}
      title={props.title}
      description={props.description}
      cascadeSummary={null}
      blockedReason={null}
      actionLabel="Remove"
      isPending={slot.holder !== null}
      onConfirm={() => void confirm()}
    >
      {failed ? (
        <p role="alert" className="px-5 pb-5 text-ui-sm text-destructive">
          {props.failure ?? "Couldn't remove it. Try again."}
        </p>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}

function RemoveDiscord({ bot, entry, usedBy, ...dialog }: Props): ReactNode {
  const remove = useDiscordRemove(usedBy.environmentId);
  const server = usedBy.discordServer;
  const row = server?.bots.find(
    (item) => usageBotKey(item) === usageBotKey(bot),
  );
  if (!server || !row?.canEdit)
    return <Reading loading={false} close={dialog.close} />;
  return (
    <Question
      {...dialog}
      title={`Remove ${entry.title} from Discord?`}
      description={discordRemovalLine(server.name)}
      remove={() => remove.mutateAsync({ ...bot, id: row.id })}
    />
  );
}

function RemoveGithub({ bot, entry, close, opener }: Props): ReactNode {
  const remove = useGithubBotRemove(bot);
  const names =
    entry.github?.mentions.flatMap(({ name }) => (name ? [name] : [])) ?? [];
  const addresses = (names.length ? names : [entry.title]).flatMap(
    (name) => mentionText("github", name) ?? [],
  );
  return (
    <Question
      opener={opener}
      close={close}
      title={GITHUB_BOT_COPY.removeTitle(entry.title)}
      description={githubBotRemoveLine(entry.github?.triggers?.length ?? null, [
        ...new Set(addresses),
      ])}
      failure={GITHUB_BOT_COPY.removeFailed(entry.title)}
      remove={() => remove.mutateAsync()}
    />
  );
}

function RemoveJira({ bot, entry, opener, close }: Props): ReactNode {
  const appearance = entry.appearance ?? null;
  const jiraApp = useBotJiraApp({
    bot,
    canEdit: true,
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

function RemoveSlack({ bot, entry, opener, close }: Props): ReactNode {
  const viewer = useBotConnectorViewer();
  const channels = useBotChannelsQuery(bot);
  const slack = useBotSlackApp({
    bot,
    botName: entry.title,
    stamp: botDraftStamp(bot, viewer),
    canEdit: true,
    channels: channels.data,
    connectPicture: async () => {},
  });
  const { app, status } = slack;
  if (channels.isPending || slack.query.isLoading || status.isLoading)
    return <Reading loading close={close} />;
  if (
    app?.state !== "connected" ||
    channels.isError ||
    status.isError ||
    serviceUnread(status.data, "slack")
  )
    return <Reading loading={false} close={close} />;
  const service =
    status.data?.services.find((item) => item.provider === "slack") ?? null;
  return (
    <Question
      opener={opener}
      close={close}
      title={`Remove @${app.name} from Slack?`}
      description={slackRemovalLine(service)}
      remove={() => slack.disconnect(app.installKey)}
    />
  );
}

function RemoveTeams({ bot, opener, close }: Props): ReactNode {
  const teams = useBotTeamsApp({
    bot,
    canEdit: true,
    connectPicture: async () => {},
  });
  const reach = useTeamsAppReach(teams);
  const app = teams.query.data?.teamsApp;
  if (app?.state !== "connected")
    return <Reading loading={teams.query.isPending} close={close} />;
  return (
    <Question
      opener={opener}
      close={close}
      title={TEAMS_ROW_COPY.removeTitle(app.name)}
      description={teamsRemovalLine(app, reach.appStays)}
      remove={() =>
        teams.send({ op: "disconnect", installKey: app.installKey })
      }
    />
  );
}

function RemoveTelegram({ bot, entry, opener, close }: Props): ReactNode {
  const [question, setQuestion] = useState<"asked" | "confirmed">("asked");
  const telegram = useBotTelegram({
    bot,
    canEdit: true,
    offered: true,
    listedLook: null,
  });
  const { standing, canEdit, reading } = telegram;
  useEffect(() => {
    if (question === "confirmed" && !telegram.removing) close();
  }, [question, telegram.removing, close]);
  if (standing?.kind !== "connected" || !canEdit)
    return <Reading loading={reading} close={close} />;
  return (
    <TelegramRemoveQuestion
      botName={entry.title}
      connected={standing}
      telegram={telegram}
      opener={opener}
      question={question}
      setQuestion={(next) => (next === "closed" ? close() : setQuestion(next))}
    />
  );
}
