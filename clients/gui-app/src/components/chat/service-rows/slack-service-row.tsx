import type { ReactNode } from "react";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import { ReturnCodeEntry } from "@/components/settings/environment/connector-attempt";
import { CopyRequestButton } from "@/components/task-bots/bot-channels/copy-request-button";
import { ServiceStatusLine } from "@/components/task-bots/bot-channels/service-row";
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
  slackIn,
  useCodeEntry,
  useSlackRow,
  type SlackRow,
} from "@/components/task-bots/bot-channels/use-slack-row";
import { openBotTab } from "@/components/task-bots/bot-settings-dialog-store";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { sendBotPicture } from "@/hooks/bot-connectors/bot-picture-upload";
import { useBotChannelsQuery } from "@/hooks/bot-connectors/use-bot-channels-query";
import { useBotChatServicesQuery } from "@/hooks/bot-connectors/use-bot-chat-services";
import {
  useBotSlackApp,
  useSlackAppArrivalRefresh,
} from "@/hooks/bot-connectors/use-bot-slack-app";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { cn } from "@/lib/utils";
import type {
  ServiceRequestReaderProps,
  ServiceRowProps,
} from "./service-row-view";

/** A bot's Slack row, the one of its Channels, in the bot's chat. */
export function SlackRowInChat({
  bot,
  canEdit,
  locked,
  look,
  children,
}: ServiceRowProps): ReactNode {
  const { key, name, saved } = bot;
  const viewer = useBotConnectorViewer();
  const channels = useBotChannelsQuery(key, false);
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
  const { app } = slackApp;
  const added =
    app?.state === "connected" ? { name: app.name, url: app.openUrl } : null;
  if (channels.isPending || (state !== null && isReading(state)))
    return children({ added, standing: null, add: null, leave: null });
  if (state === null || (added !== null && isFine(state, slack.service))) {
    // A bot that answers in Slack with its handle is set up in its Channels.
    const addAction = slackApp.own ? () => slack.press("add") : openChannels;
    return children({
      added,
      standing: null,
      add: locked ? null : addAction,
      leave: null,
    });
  }
  return children({
    added,
    standing: (
      <SlackStanding slack={slack} state={state} locked={locked} look={look} />
    ),
    add: null,
    leave:
      state.leave === null
        ? null
        : {
            label: state.leave,
            disabled:
              slack.busy ||
              !slack.canLeave ||
              state.attempt?.cancelling === true,
            run: slack.leaveAll,
          },
  });
}

/** Who can connect Slack, and the request to copy, for somebody who can't change the bot. */
export function SlackRequestReader({
  bot,
  children,
}: ServiceRequestReaderProps): ReactNode {
  const phone = useBotEditorSheet();
  const service = slackIn(useBotChatServicesQuery(bot, true).data);
  const state = service === null ? null : connectedByOthers(service);
  return children(
    service === null || state === null ? null : (
      <>
        <ServiceStatusLine
          id={undefined}
          status={state.status}
          className="flex-auto"
        />
        {state.buttons.map(({ press, next }) => (
          <CopyRequestButton
            key={press}
            text={service.requestText ?? ""}
            next={next}
            size={phone ? "touch" : "sm"}
          />
        ))}
      </>
    ),
  );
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
  if (state !== null || look === "line") return state;
  if (service === null) return null;
  return service.canEdit === false
    ? needsConnection(service)
    : connectedByOthers(service);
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

function SlackStanding(props: {
  readonly slack: SlackRow;
  readonly state: SlackRowState;
  readonly locked: boolean;
  readonly look: ServiceRowProps["look"];
}): ReactNode {
  const { slack } = props;
  const line = props.look === "line";
  const state = line ? asLine(props.state) : props.state;
  const code = useCodeEntry(state.attempt);
  if (code.view !== null)
    return (
      <div className="min-w-0 flex-1">
        <ReturnCodeEntry
          view={code.view}
          look="row"
          name="Slack"
          onBack={code.close}
          locked={props.locked}
        />
      </div>
    );
  return (
    <>
      <ServiceStatusLine
        id={undefined}
        status={state.status}
        className={cn(
          "flex-auto",
          line && "text-ui-sm",
          line && state.status.tone === "plain" && "text-foreground",
        )}
      />
      <SlackRowButtons slack={slack} state={state} locked={props.locked} />
      <SlackWaysOn
        slack={slack}
        state={state}
        onEnterCode={code.open}
        locked={props.locked}
        cancelLocked={props.locked}
      />
    </>
  );
}
