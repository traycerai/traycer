import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  type RefObject,
} from "react";
import type { BotLinearApp } from "@/hooks/bot-connectors/use-bot-linear-app";
import { useJiraTriggerProjects } from "@/hooks/bot-connectors/use-jira-app-triggers";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import {
  takeChannelOpening,
  useBotSettingsDialogStore,
  type ChannelOpening,
} from "../bot-settings-dialog-store";
import type { ChannelService } from "./channel-row";
import type { BotChannelsForm } from "./use-bot-channels-form";
import type { BotMentionsForm } from "./use-bot-mentions";
import type { DiscordRows } from "./discord/use-discord-rows";
import type { GithubInChannels } from "./github/use-github-channel";
import type { GitlabChannel } from "./gitlab/use-gitlab-channel";
import type { TeamsAppReach } from "./use-teams-row";
import { linearHandle } from "./linear-row-model";
import type { TelegramChannel } from "./telegram-channel";

interface Destination {
  readonly request: ChannelOpening;
  readonly mayAsk: boolean;
}
export const ChannelDestination = createContext<Destination | undefined>(
  undefined,
);

interface Reads {
  readonly form: BotChannelsForm;
  readonly mentions: BotMentionsForm;
  readonly linearApp: BotLinearApp;
  readonly reach: TeamsAppReach;
  readonly discord: DiscordRows;
  readonly github: GithubInChannels;
  readonly gitlab: GitlabChannel;
}

/** A failed refresh can leave the old row on screen. It cannot authorize a question. */
function readStatus(reading: boolean, failed: boolean) {
  if (reading) return "reading";
  return failed ? "failed" : "ready";
}

/** Slack can finish the shared read before Linear knows whether it needs it. */
function linearRead(
  { query }: BotLinearApp,
  chatWaiting: boolean,
  chatFailed: boolean,
) {
  const live = query.isSuccess && linearHandle(query.data) !== null;
  return readStatus(
    query.isFetching || (live && chatWaiting),
    query.isError || chatFailed,
  );
}

/** Only wait for the requested service. A missing row is final once its read settles. */
function serviceRead(
  provider: ChannelOpening["provider"],
  { form, linearApp, discord, github, gitlab, reach }: Reads,
  telegram: TelegramChannel,
) {
  const { slackApp, teamsApp, jiraApp } = form;
  // Slack and Linear observe the same bot's chat-services.list.
  const chat = slackApp.status;
  const waiting = chat.isPending || chat.isFetching;
  switch (provider) {
    case "discord":
      return readStatus(discord.reading, false);
    case "github":
      return github.removalRead;
    case "gitlab":
      return readStatus(gitlab.reading, gitlab.readFailed);
    case "telegram":
      return telegram.removalRead;
    case "teams":
      return readStatus(
        teamsApp.query.isFetching || reach.reading,
        teamsApp.query.isError,
      );
    case "jira":
      return readStatus(jiraApp.query.isFetching, jiraApp.query.isError);
    case "slack":
      return readStatus(
        slackApp.query.isFetching || (slackApp.own && waiting),
        slackApp.query.isError || chat.isError,
      );
    case "linear":
      return linearRead(linearApp, waiting, chat.isError);
    default:
      return "failed";
  }
}

function openingRead(
  reads: Reads,
  telegram: TelegramChannel,
  destination: ChannelOpening | undefined,
) {
  if (!destination) return undefined;
  const { form, mentions } = reads;
  if (
    form.channels.isPending ||
    form.channels.isFetching ||
    mentions.canEditUnread ||
    mentions.pending
  )
    return undefined;
  const service = serviceRead(destination.provider, reads, telegram);
  if (service === "reading") return undefined;
  const mayAsk =
    form.channels.isSuccess &&
    form.canEdit &&
    mentions.canEdit &&
    !mentions.failed &&
    !mentions.unread(destination.provider) &&
    service === "ready";
  return { request: destination, mayAsk };
}

function triggerImpact(
  { form, github, gitlab }: Reads,
  provider: ChannelOpening["provider"] | null,
) {
  const jira = form.jiraApp.query.data;
  const installKey =
    provider === "jira" && jira?.state === "connected" ? jira.installKey : null;
  const needed =
    installKey !== null ||
    (provider === "github" && github.hasAccounts) ||
    (provider === "gitlab" && gitlab.view.kind === "on");
  return { needed, installKey };
}

/** The impact line depends on the bot's triggers, and on Jira's project names. */
function useRemovalImpact(reads: Reads, opening: Destination | undefined) {
  const { form } = reads;
  const { needed, installKey } = triggerImpact(
    reads,
    opening?.mayAsk ? opening.request.provider : null,
  );
  const bindings = useBotConnectorBindings(needed ? form.bot : null);
  const { projects } = useJiraTriggerProjects(
    form.bot,
    installKey,
    installKey === null ? undefined : bindings.data,
  );
  if (!needed) return "ready";
  if (
    bindings.isPending ||
    bindings.isFetching ||
    projects.refreshing ||
    projects.status === "loading"
  )
    return "reading";
  return bindings.isError ||
    projects.status === "unavailable" ||
    projects.status === "not_connected"
    ? "failed"
    : "ready";
}

export function useChannelOpening(
  reads: Reads,
  telegram: TelegramChannel,
): Destination | undefined {
  const { bot } = reads.form;
  const destination = useBotSettingsDialogStore(({ target }) =>
    target?.taskId === bot.taskId && target.botChatId === bot.botChatId
      ? target.removeFrom
      : undefined,
  );
  const opening = openingRead(reads, telegram, destination);
  const impact = useRemovalImpact(reads, opening);
  const settled = impact === "reading" ? undefined : opening?.request;
  // A mounted row claims this opening during layout. No matching action, an
  // unavailable service or a refusal must not leave it armed for a refresh.
  useEffect(() => {
    if (settled) takeChannelOpening(settled);
  }, [settled]);
  if (!opening || !settled) return undefined;
  return { request: settled, mayAsk: opening.mayAsk && impact === "ready" };
}

export function useChannelDestination(
  provider: ChannelService,
  installKey: string | null,
  opener: RefObject<HTMLElement | null>,
  ask: ((button: HTMLElement | null) => void) | undefined,
): void {
  const opening = use(ChannelDestination);
  useLayoutEffect(() => {
    if (
      opening?.request.provider !== provider ||
      opening.request.installKey !== installKey
    )
      return;
    if (!opener.current || !takeChannelOpening(opening.request)) return;
    opener.current.focus();
    if (opening.mayAsk) ask?.(opener.current);
  }, [opening, provider, installKey, opener, ask]);
}
