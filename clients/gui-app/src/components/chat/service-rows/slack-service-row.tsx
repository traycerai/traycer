import type { UseQueryResult } from "@tanstack/react-query";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { UnreadServiceRow } from "@/components/task-bots/bot-channels/unread-service-row";
import type { ReactNode } from "react";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import { ReturnCodeEntry } from "@/components/settings/environment/connector-attempt";
import {
  needsConnection,
  needsPermissions,
  type SlackRowState,
} from "@/components/task-bots/bot-channels/slack-row-model";
import {
  SlackRowButtons,
  SlackWaysOn,
} from "@/components/task-bots/bot-channels/slack-row";
import { botDraftStamp } from "@/components/task-bots/bot-channels/use-bot-channels-form";
import {
  useCodeEntry,
  useSlackRow,
  type CodeEntry,
  type SlackRow,
} from "@/components/task-bots/bot-channels/use-slack-row";
import { openBotTab } from "@/components/task-bots/bot-settings-dialog-store";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { sendBotPicture } from "@/hooks/bot-connectors/bot-picture-upload";
import {
  type BotChannelsRead,
  useBotChannelsQuery,
  useMayChangeBotChannels,
} from "@/hooks/bot-connectors/use-bot-channels-query";
import {
  useBotSlackApp,
  useSlackAppArrivalRefresh,
} from "@/hooks/bot-connectors/use-bot-slack-app";
import {
  serviceStanding,
  type ServiceRowProps,
  type ServiceRowView,
} from "./service-row-view";
import { StandingStatus } from "./standing-status";

function unreadSlack(
  channels: UseQueryResult<BotChannelsRead>,
  slack: SlackRow,
  added: ServiceRowView["added"],
): ServiceRowView | null {
  const unread = serviceUnread(channels.data, "slack");
  if (slack.statusUnread || (unread && added === null)) {
    return {
      added,
      standing: (
        <UnreadServiceRow
          provider="slack"
          fetching={channels.isFetching || slack.statusFetching}
          onRetry={() => {
            if (unread) void channels.refetch();
            if (slack.statusUnread) slack.retryStatus();
          }}
        />
      ),
      add: null,
      leave: { label: "Dismiss", disabled: true, run: slack.leaveAll },
    };
  }
  return null;
}

/** A bot's Slack row, the one of its Channels, in the bot's chat. */
export function SlackRowInChat(props: ServiceRowProps): ReactNode {
  const { bot, locked, look, children } = props;
  const { key, name, saved } = bot;
  const viewer = useBotConnectorViewer();
  const channels = useBotChannelsQuery(key);
  const mayChange = useMayChangeBotChannels(key);
  const canEdit = props.canEdit && mayChange;
  const slackApp = useBotSlackApp({
    bot: key,
    botName: name,
    stamp: botDraftStamp(key, viewer),
    canEdit: canEdit && viewer.ready,
    channels: channels.data,
    connectPicture: () =>
      sendBotPicture({ viewer, bot: key, saved, wanted: () => true }),
  });
  useSlackAppArrivalRefresh(slackApp);
  const openChannels = (): void =>
    openBotTab(key.taskId, key.botChatId, "channels");
  const slack = useSlackRow({
    bot: key,
    botName: name,
    hostId: bot.hostId,
    slackApp,
    canEdit,
    onRename: () => openBotTab(key.taskId, key.botChatId, "profile"),
    onHandle: openChannels,
  });
  const state = stateInChat(slack, look);
  const code = useCodeEntry(state === null ? null : state.attempt);
  const { app } = slackApp;
  const added =
    app?.state === "connected" ? { name: app.name, url: app.openUrl } : null;
  const failure = unreadSlack(channels, slack, added);
  if (failure !== null) return children(failure);
  if (channels.isPending || (state !== null && isReading(state)))
    return children({ added, standing: null, add: null, leave: null });
  if (state === null || (added !== null && isFine(state, slack.service))) {
    // A bot that answers in Slack with its handle is set up in its Channels.
    const addAction = slackApp.own ? () => slack.press("add") : openChannels;
    return children({
      added,
      standing: null,
      add: locked || !slack.canAdd ? null : addAction,
      leave: null,
    });
  }
  return children({
    added,
    ...slackStanding({ slack, state, code, locked, look }),
    add: null,
    leave: leaveOf(slack, state),
  });
}

/** How the row stands where somebody else has to connect Slack. */
function connectedByOthers(service: ChatService): SlackRowState | null {
  return service.whoCanConnect === null ? null : needsConnection(service);
}

/** A card needs no press to say whom to ask before the bot can be added. */
function stateInChat(
  { service, state }: SlackRow,
  look: ServiceRowProps["look"],
): SlackRowState | null {
  if (look === "line" && service?.removed) return null;
  if (state !== null || look === "line") return state;
  if (service === null) return null;
  return service.canEdit === false
    ? needsConnection(service)
    : connectedByOthers(service);
}

function leaveOf(
  slack: SlackRow,
  { leave, attempt }: SlackRowState,
): ServiceRowView["leave"] {
  if (leave === null) return null;
  return {
    label: leave,
    disabled: slack.busy || !slack.canLeave || attempt?.cancelling === true,
    run: slack.leaveAll,
  };
}

/** Nothing is under way: the row only waits for its first answer. */
function isReading({ status, leave }: SlackRowState): boolean {
  return status.tone === "waiting" && leave === null;
}

/** What a bot that is in Slack has standing asks for nobody. */
function isFine(
  { status }: SlackRowState,
  service: SlackRow["service"],
): boolean {
  return status.tone !== "failed" && !needsPermissions(service);
}

/** Only what there is to do, with no button drawn as the next step. */
function asLine(state: SlackRowState): SlackRowState {
  const buttons = state.buttons
    .filter(({ press }) => press !== "open")
    .map((shown) => ({ ...shown, next: false }));
  return { ...state, buttons };
}

function slackStanding(props: {
  readonly code: CodeEntry;
  readonly slack: SlackRow;
  readonly state: SlackRowState;
  readonly locked: boolean;
  readonly look: ServiceRowProps["look"];
}): Pick<ServiceRowView, "standing" | "below"> {
  const { slack, code } = props;
  const entry =
    code.view === null ? null : (
      <ReturnCodeEntry
        view={code.view}
        look="row"
        name="Slack"
        onBack={code.close}
        locked={props.locked}
      />
    );
  const state = props.look === "line" ? asLine(props.state) : props.state;
  return serviceStanding(
    code,
    <>
      <StandingStatus status={state.status} look={props.look} />
      <SlackRowButtons slack={slack} state={state} locked={props.locked} />
      <SlackWaysOn
        slack={slack}
        state={state}
        onEnterCode={code.open}
        locked={props.locked}
        cancelLocked={props.locked}
      />
    </>,
    entry,
  );
}
