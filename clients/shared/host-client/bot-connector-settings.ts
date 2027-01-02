// Runs in desktop main, the phone's shell, or a browser shell: traycer-server's
// CORS list does not take the app renderer. Sent once, following no redirect;
// nothing here throws, logs or answers with any part of the server's body.
import { z } from "zod";
import {
  connectorServiceNameQuerySchema,
  connectorServiceNameRefusalSchema,
  connectorServiceNameResponseReaderSchema,
  connectorServiceNameUpdateSchema,
  type ConnectorServiceName,
} from "@traycer/protocol/environment/connector-service-name";
import {
  CONNECTOR_CHANNELS_MAY_CHANGE_CAPABILITY,
  CONNECTOR_FAILED_SERVICES_CAPABILITY,
  CONNECTOR_TRIGGER_ANSWERS_CAPABILITY,
  CONNECTOR_USAGE_APPEARANCE_CAPABILITY,
  CONNECTOR_USAGE_MORE_CAPABILITY,
  CONNECTOR_USAGE_WEBHOOKS_CAPABILITY,
  CONNECTOR_USAGE_JIRA_DISCONNECT_TRIGGERS_CAPABILITY,
  CONNECTOR_USAGE_COMPUTER_CAPABILITY,
  CONNECTOR_USAGE_GITHUB_BOTS_CAPABILITY,
  CONNECTOR_USAGE_ONLY_GITHUB_CAPABILITY,
  CONNECTOR_USAGE_WITHOUT_GITHUB_CAPABILITY,
  CONNECTOR_USAGE_PAUSED_CAPABILITY,
  CONNECTOR_USAGE_ACTIVITY_CAPABILITY,
  CONNECTOR_USAGE_AFFECTED_BOTS_CAPABILITY,
  CONNECTOR_USAGE_TRIGGERS_CAPABILITY,
  CONNECTOR_USAGE_UNNAMED_CAPABILITY,
  connectorUsageResponseSchema,
  type ConnectorBotComputer,
  type ConnectorUsageResponse,
} from "@traycer/protocol/environment/connector-bindings";
import {
  connectorBotAudienceQuerySchema,
  connectorBotAudienceResponseReaderSchema,
  connectorBotAudienceWriteSchema,
  connectorServiceAudienceQuerySchema,
  connectorServiceAudienceResponseReaderSchema,
  connectorServiceAudienceWriteSchema,
  type ConnectorBotAudienceResponse,
  type ConnectorServiceAudienceResponse,
} from "@traycer/protocol/environment/connector-bot-audience";
import {
  connectorBotPeopleQuerySchema,
  connectorBotPeopleResponseReaderSchema,
  connectorBotPersonRemoveQuerySchema,
  type ConnectorBotPeopleResponse,
} from "@traycer/protocol/environment/connector-bot-people";
import {
  CONNECTOR_BINDING_LIMIT,
  CONNECTOR_BINDING_STALE,
  CONNECTOR_FILTER_REFUSED,
  CONNECTOR_NOT_CONNECTED,
  CONNECTOR_BOT_SETTINGS_STALE,
  botChannelAnswerReaderSchema,
  botChannelRefusalBodySchema,
  botChannelWriteSchema,
  botChannelsResponseReaderSchema,
  connectorBindingDetailsAnswerReaderSchema,
  connectorBindingDetailsListResponseReaderSchema,
  connectorBindingListQuerySchema,
  connectorBindingAllowRequestSchema,
  connectorBindingAllowResponseReaderSchema,
  type ConnectorProposalDecision,
  connectorBindingOptionsQuerySchema,
  connectorBindingOptionsResponseReaderSchema,
  connectorBindingRemoveQuerySchema,
  connectorBindingRemoveResponseReaderSchema,
  connectorBindingRestoreSchema,
  connectorBindingStateWriteSchema,
  connectorBindingWriteSchema,
  connectorBotKeySchema,
  connectorBotListQuerySchema,
  connectorBotListResponseReaderSchema,
  connectorCountsQuerySchema,
  connectorCountsResponseReaderSchema,
  connectorReceivedQuerySchema,
  connectorReceivedResponseReaderSchema,
  connectorStandingAnswerReaderSchema,
  connectorStandingListResponseReaderSchema,
  connectorStandingWriteSchema,
  type ConnectorBindingOptionsResponse,
  type ConnectorBindingDetails,
  type ConnectorBotKey,
  type ConnectorEditableBot,
  type ConnectorReceivedResponse,
  type ConnectorScopeCounts,
  type ConnectorStandingRow,
  type BotChannel,
  type ConnectedBotChannel,
  type SlackChannelRefusal,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorBotPicturePendingReaderSchema,
  connectorBotPictureResponseReaderSchema,
  connectorBotPictureUploadSchema,
  connectorBotPictureWriteSchema,
  type ConnectorBotPicturePending,
  type ConnectorBotPictureResponse,
} from "@traycer/protocol/environment/connector-bot-picture";
import {
  connectorInUseQuerySchema,
  connectorInUseRemoveSchema,
  connectorInUseResponseReaderSchema,
  type ConnectorInUseItem,
} from "@traycer/protocol/environment/connector-in-use";
import {
  chatServiceAnswerReaderSchema,
  chatServicesEntryOf,
  chatServicesResponseReaderSchema,
  chatServiceWriteSchema,
  waitingBotsResponseReaderSchema,
  type ChatService,
  type ChatServicesOfBot,
  type WaitingBot,
} from "@traycer/protocol/environment/connector-chat-services";
import {
  linearActionSchema,
  linearAppChangeSchema,
  linearAppReplyReaderSchema,
  type Reply as LinearAppReply,
} from "@traycer/protocol/environment/connector-linear-app";
import {
  jiraAppBotsResponseReaderSchema,
  jiraAppConfirmSchema,
  jiraAppDisconnectSchema,
  jiraAppResponseReaderSchema,
  type JiraAppBotsResponse,
  type JiraAppState,
} from "@traycer/protocol/environment/connector-jira-app";
import {
  discordBotAddResponseReaderSchema,
  discordBotAddSchema,
  discordBotRemoveResponseReaderSchema,
  discordBotRemoveSchema,
  discordDisconnectSchema,
  discordServersQuerySchema,
  discordServersResponseReaderSchema,
  type DiscordBotAddResponse,
  type DiscordBotRemoveResponse,
  type DiscordServersResponse,
} from "@traycer/protocol/environment/connector-discord-bots";
import {
  connectorPlaceAnswerReaderSchema,
  connectorPlaceRefusalBodySchema,
  connectorPlacesPauseAnswerReaderSchema,
  connectorPlacesPauseWriteSchema,
  connectorPlacesQuerySchema,
  connectorPlacesResponseReaderSchema,
  connectorPlaceWriteSchema,
  type ConnectorPlaceRow,
  type ConnectorPlacesPauseAnswer,
  type ConnectorPlacesResponse,
} from "@traycer/protocol/environment/connector-places";
import {
  slackAppDisconnectSchema,
  slackAppResponseReaderSchema,
  type SlackAppState,
} from "@traycer/protocol/environment/connector-slack-app";
import {
  teamsAppChoicesResponseReaderSchema,
  teamsAppDisconnectSchema,
  teamsAppResponseReaderSchema,
  teamsAppTeamsWriteSchema,
  type TeamsAppChoices,
  type TeamsAppResponse,
} from "@traycer/protocol/environment/connector-teams-app";
import {
  TELEGRAM_ALREADY_CONNECTED,
  telegramAttachAnswerReaderSchema,
  telegramAttachRequestSchema,
  telegramBotLimitBodySchema,
  telegramBotsResponseReaderSchema,
  telegramChannelResponseReaderSchema,
  telegramClaimAnswerReaderSchema,
  telegramClaimRequestSchema,
  telegramDismissRequestSchema,
  telegramGroupsAnswerReaderSchema,
  telegramInstallRequestSchema,
  telegramRemoveRequestSchema,
  telegramSetupRequestSchema,
  telegramStateAnswerReaderSchema,
  telegramTicketParamsSchema,
  telegramTicketResponseReaderSchema,
  type TelegramBotsResponse,
  type TelegramChannelResponse,
  type TelegramClaimAnswer,
  type TelegramGroupsAnswer,
  type TelegramState,
  type TelegramTicketResponse,
} from "@traycer/protocol/environment/connector-telegram";
import {
  connectorTriggerDescriptorsResponseReaderSchema,
  type ConnectorTriggerDescriptors,
} from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  CONNECTOR_MENTION_CONFLICT,
  CONNECTOR_MENTION_STALE,
  connectorChatMentionSchema,
  connectorMentionChoiceSchema,
  connectorMentionNameCheckResponseSchema,
  connectorMentionNameQuerySchema,
  connectorMentionNameResponseSchema,
  connectorMentionNameUpdateSchema,
  connectorMentionsResponseSchema,
  connectorMentionUpdateSchema,
  type ConnectorChatMention,
  type ConnectorMentionChoice,
  type ConnectorMentionNameResponse,
  type ConnectorMentionsResponse,
  type ConnectorMentionUpdate,
} from "@traycer/protocol/environment/connector-mentions";
import {
  GITLAB_NAME_INVALID,
  GITLAB_UNAVAILABLE,
  gitlabBotAddSchema,
  gitlabBotMentionsSchema,
  gitlabBotQuerySchema,
  gitlabBotRenameSchema,
  gitlabBotResponseReaderSchema,
  gitlabNameTakenSchema,
  type GitlabBotResponse,
} from "@traycer/protocol/environment/gitlab-bots";
import {
  connectorWebhookAnswerReaderSchema,
  connectorWebhookConflictBodySchema,
  connectorWebhookCreateSchema,
  connectorWebhookKeyChangeSchema,
  connectorWebhookKeyRevealResponseReaderSchema,
  connectorWebhookParamsSchema,
  connectorWebhookRequestAnswerReaderSchema,
  connectorWebhookRequestCursorSchema,
  connectorWebhookRequestParamsSchema,
  connectorWebhookRequestsResponseReaderSchema,
  connectorWebhookUpdateSchema,
  connectorWebhooksResponseReaderSchema,
  type ConnectorWebhook,
  type ConnectorWebhookConflict,
  type ConnectorWebhookRequest,
} from "@traycer/protocol/environment/connector-webhooks";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import {
  CAPABILITIES_HEADER,
  type EnvironmentHttpMethod,
  type EnvironmentTransport,
} from "../environment/environment-cloud";

/** The routes run on the server's `standard` forward tier (60 s); the margin lets its own answer arrive first. */
const BOT_CONNECTOR_SETTINGS_TIMEOUT_MS = 70_000;

// IPC and HTTP both validate the call. The normalized target carries null,
// while the server's GET omits the scope outside GitLab.
const mentionNameTarget = z.preprocess((value) => {
  if (
    value &&
    typeof value === "object" &&
    "scopeKey" in value &&
    value.scopeKey === null
  ) {
    const { scopeKey: _, ...target } = value;
    return target;
  }
  return value;
}, connectorMentionNameQuerySchema);

// A Discord channel without a configured level hears mentions. Normalize the
// explicit null before the general reader discards rows with unknown levels.
const discordChannelPage = z
  .looseObject({
    places: z.array(
      z
        .unknown()
        .transform((row) =>
          row !== null &&
          typeof row === "object" &&
          "thread" in row &&
          row.thread === null &&
          "level" in row &&
          row.level === null
            ? { ...row, level: "mentions" }
            : row,
        ),
    ),
  })
  .pipe(connectorPlacesResponseReaderSchema);

const mentionAnswer = z.object({
  mention: z.union([connectorMentionChoiceSchema, connectorChatMentionSchema]),
});

/** One call to a bot's settings routes. Every bot is named by its full key. */
export const botConnectorSettingsRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("options.list"),
    query: connectorBindingOptionsQuerySchema,
  }),
  z.strictObject({
    op: z.literal("bindings.list"),
    bot: connectorBindingListQuerySchema,
  }),
  z.strictObject({
    op: z.literal("bindings.allow"),
    write: connectorBindingAllowRequestSchema,
  }),
  z.strictObject({
    op: z.literal("bindings.create"),
    binding: connectorBindingWriteSchema,
  }),
  z.strictObject({
    op: z.literal("bindings.update"),
    binding: connectorBindingWriteSchema,
  }),
  z.strictObject({
    op: z.literal("bindings.state"),
    write: connectorBindingStateWriteSchema,
  }),
  z.strictObject({
    op: z.literal("bindings.remove"),
    query: connectorBindingRemoveQuerySchema,
  }),
  z.strictObject({
    op: z.literal("bindings.restore"),
    write: connectorBindingRestoreSchema,
  }),
  z.strictObject({
    op: z.literal("bots.list"),
    query: connectorBotListQuerySchema,
  }),
  z.strictObject({
    op: z.literal("counts.list"),
    query: connectorCountsQuerySchema,
  }),
  z.strictObject({
    op: z.literal("received.list"),
    query: connectorReceivedQuerySchema,
  }),
  z.strictObject({
    op: z.literal("standing.list"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("standing.allow"),
    write: connectorStandingWriteSchema,
  }),
  z.strictObject({
    op: z.literal("standing.remove"),
    query: connectorStandingWriteSchema,
  }),
  z.strictObject({
    op: z.literal("channels.list"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("channels.update"),
    write: botChannelWriteSchema,
  }),
  z.strictObject({
    op: z.literal("telegram.get"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("telegram.claim"),
    write: telegramClaimRequestSchema,
  }),
  z.strictObject({
    op: z.literal("telegram.cancel"),
    write: telegramSetupRequestSchema,
  }),
  z.strictObject({
    op: z.literal("telegram.finish"),
    write: telegramSetupRequestSchema,
  }),
  z.strictObject({
    op: z.literal("telegram.dismiss"),
    write: telegramDismissRequestSchema,
  }),
  z.strictObject({
    op: z.literal("telegram.remove"),
    write: telegramRemoveRequestSchema,
  }),
  z.strictObject({
    op: z.literal("telegram.enable-groups"),
    write: telegramInstallRequestSchema,
  }),
  telegramTicketParamsSchema.extend({ op: z.literal("telegram.ticket") }),
  z.strictObject({
    op: z.literal("telegram.attach"),
    write: telegramAttachRequestSchema,
  }),
  z.strictObject({
    op: z.literal("slack-app.get"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("slack-app.connect"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("slack-app.disconnect"),
    write: slackAppDisconnectSchema,
  }),
  z.strictObject({
    op: z.literal("linear-app.get"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("linear-app.connect"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("linear-app.change"),
    action: linearActionSchema.exclude(["connect"]),
    write: linearAppChangeSchema,
  }),
  z.strictObject({
    op: z.literal("jira-app.get"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("jira-app.connect"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("jira-app.confirm"),
    write: jiraAppConfirmSchema,
  }),
  z.strictObject({
    op: z.literal("jira-app.disconnect"),
    write: jiraAppDisconnectSchema,
  }),
  z.strictObject({
    op: z.literal("jira-apps.list"),
    environmentId: z.string().min(1),
  }),
  z.strictObject({
    op: z.literal("discord.servers"),
    query: discordServersQuerySchema,
  }),
  z.strictObject({
    op: z.literal("discord.add"),
    write: discordBotAddSchema,
  }),
  z.strictObject({
    op: z.literal("discord.remove"),
    write: discordBotRemoveSchema,
  }),
  z.strictObject({
    op: z.literal("discord.disconnect"),
    write: discordDisconnectSchema,
  }),
  z.strictObject({
    op: z.literal("teams-app.get"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("teams-app.choices"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("teams-app.teams"),
    write: teamsAppTeamsWriteSchema,
  }),
  z.strictObject({
    op: z.literal("teams-app.submit"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("teams-app.disconnect"),
    write: teamsAppDisconnectSchema,
  }),
  z.strictObject({
    op: z.literal("chat-services.list"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("chat-services.task"),
    taskId: connectorBotKeySchema.shape.taskId,
  }),
  z.strictObject({
    op: z.literal("chat-services.waiting"),
    environmentId: z.string().min(1),
  }),
  z.strictObject({
    op: z.literal("chat-services.update"),
    write: chatServiceWriteSchema,
  }),
  z.strictObject({
    op: z.literal("places.list"),
    query: connectorPlacesQuerySchema,
  }),
  z.strictObject({
    op: z.literal("places.pause"),
    write: connectorPlacesPauseWriteSchema,
  }),
  z.strictObject({
    op: z.literal("places.update"),
    write: connectorPlaceWriteSchema,
  }),
  z.strictObject({
    op: z.literal("mentions.list"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("mentions.update"),
    write: connectorMentionUpdateSchema,
  }),
  z.strictObject({
    op: z.literal("github.remove"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("service-name.get"),
    query: connectorServiceNameQuerySchema,
  }),
  z.strictObject({
    op: z.literal("service-name.update"),
    write: connectorServiceNameUpdateSchema,
  }),
  z.strictObject({
    op: z.literal("mention-name.get"),
    query: mentionNameTarget,
  }),
  z.strictObject({
    op: z.literal("mention-name.check"),
    write: connectorMentionNameUpdateSchema,
  }),
  z.strictObject({
    op: z.literal("mention-name.update"),
    write: connectorMentionNameUpdateSchema,
  }),
  z.strictObject({
    op: z.literal("audience.get"),
    bot: connectorBotAudienceQuerySchema,
  }),
  z.strictObject({
    op: z.literal("audience.update"),
    write: connectorBotAudienceWriteSchema,
  }),
  z.strictObject({
    op: z.literal("service-audience.get"),
    query: connectorServiceAudienceQuerySchema,
  }),
  z.strictObject({
    op: z.literal("service-audience.update"),
    write: connectorServiceAudienceWriteSchema,
  }),
  z.strictObject({
    op: z.literal("people.list"),
    query: connectorBotPeopleQuerySchema,
  }),
  z.strictObject({
    op: z.literal("people.remove"),
    query: connectorBotPersonRemoveQuerySchema,
  }),
  z.strictObject({
    op: z.literal("picture.get"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("picture.stage"),
    upload: connectorBotPictureUploadSchema,
  }),
  z.strictObject({
    op: z.literal("picture.update"),
    write: connectorBotPictureWriteSchema,
  }),
  z.strictObject({
    op: z.literal("usage.list"),
    part: z.enum(["github", "others"]),
    environmentId: z.string().min(1),
  }),
  z.strictObject({
    op: z.literal("bots.telegram"),
    environmentId: z.string().min(1),
    /** Also when each bot was last active there, which takes longer to read. */
    activity: z.boolean(),
  }),
  z.strictObject({
    op: z.literal("descriptors.list"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({ op: z.literal("gitlab.get"), bot: gitlabBotQuerySchema }),
  z.strictObject({ op: z.literal("gitlab.add"), write: gitlabBotAddSchema }),
  z.strictObject({
    op: z.literal("gitlab.rename"),
    write: gitlabBotRenameSchema,
  }),
  z.strictObject({
    op: z.literal("gitlab.mentions"),
    write: gitlabBotMentionsSchema,
  }),
  z.strictObject({ op: z.literal("gitlab.remove"), bot: gitlabBotQuerySchema }),
  z.strictObject({
    op: z.literal("in-use.list"),
    query: connectorInUseQuerySchema,
  }),
  z.strictObject({
    op: z.literal("in-use.remove"),
    write: connectorInUseRemoveSchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.list"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.create"),
    write: connectorWebhookCreateSchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.update"),
    ...connectorWebhookParamsSchema.shape,
    write: connectorWebhookUpdateSchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.key.reveal"),
    ...connectorWebhookParamsSchema.shape,
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.key.change"),
    ...connectorWebhookParamsSchema.shape,
    write: connectorWebhookKeyChangeSchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.address.replace"),
    ...connectorWebhookParamsSchema.shape,
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.test"),
    ...connectorWebhookParamsSchema.shape,
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.requests"),
    before: connectorWebhookRequestCursorSchema.optional(),
    ...connectorWebhookParamsSchema.shape,
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.requests.send"),
    ...connectorWebhookRequestParamsSchema.shape,
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("webhooks.remove"),
    ...connectorWebhookParamsSchema.shape,
    bot: connectorBotKeySchema,
  }),
]);

export type BotConnectorSettingsRequest = z.infer<
  typeof botConnectorSettingsRequestSchema
>;

/** Where a bot answers to its name, with the names known for its places. */
export type ListedMentionChoice = Omit<ConnectorMentionChoice, "scopes"> & {
  readonly scopes: readonly (ConnectorMentionChoice["scopes"][number] & {
    readonly label?: string;
  })[];
};

/** The writes that answer with the webhook as it is after them. */
type ChangedWebhookAnswer = {
  readonly [
    Op in
      | "webhooks.create"
      | "webhooks.update"
      | "webhooks.key.change"
      | "webhooks.address.replace"
      | "webhooks.test"
  ]: { readonly op: Op; readonly webhook: ConnectorWebhook };
}[
  | "webhooks.create"
  | "webhooks.update"
  | "webhooks.key.change"
  | "webhooks.address.replace"
  | "webhooks.test"];

export type BotConnectorSettingsAnswer =
  | {
      readonly op: "options.list";
      readonly page: ConnectorBindingOptionsResponse;
    }
  | {
      readonly op: "bindings.list";
      readonly bindings: ReadonlyArray<ConnectorBindingDetails>;
      readonly supportsPause: boolean;
      readonly proposalDecision?: ConnectorProposalDecision;
      /** The bot's own, where the server says it. */
      readonly computer?: ConnectorBotComputer | undefined;
    }
  | {
      readonly op: "bindings.allow";
      readonly binding: ConnectorBindingDetails;
      readonly alreadyAdded: boolean;
    }
  | {
      readonly op: "bindings.create";
      readonly binding: ConnectorBindingDetails;
    }
  | {
      readonly op: "bindings.update";
      readonly binding: ConnectorBindingDetails;
    }
  | { readonly op: "bindings.state"; readonly binding: ConnectorBindingDetails }
  | {
      readonly op: "bindings.remove";
      /** `bindings.restore` can bring the trigger back. */
      readonly restorable?: true | undefined;
    }
  | {
      readonly op: "bindings.restore";
      readonly binding: ConnectorBindingDetails;
    }
  | {
      readonly op: "bots.list";
      readonly bots: ReadonlyArray<ConnectorEditableBot>;
    }
  | {
      readonly op: "counts.list";
      /** One entry for each scope asked about, in the order asked. */
      readonly counts: ReadonlyArray<ConnectorScopeCounts>;
    }
  | {
      readonly op: "received.list";
      readonly page: ConnectorReceivedResponse;
    }
  | {
      readonly op: "standing.list";
      readonly standing: ReadonlyArray<ConnectorStandingRow>;
    }
  | { readonly op: "standing.allow"; readonly row: ConnectorStandingRow }
  | { readonly op: "standing.remove" }
  | {
      readonly op: "channels.list";
      readonly failed?: readonly string[] | undefined;
      readonly channels: ReadonlyArray<BotChannel>;
      /** Absent from a server that doesn't say; only a refused write does then. */
      readonly mayChange?: boolean | undefined;
    }
  | {
      readonly op: "channels.update";
      readonly channel: ConnectedBotChannel;
    }
  | {
      readonly op: "telegram.get";
      readonly telegram: TelegramChannelResponse;
    }
  | { readonly op: "telegram.claim"; readonly code: TelegramClaimAnswer }
  | { readonly op: "telegram.cancel"; readonly state: TelegramState }
  | { readonly op: "telegram.finish"; readonly state: TelegramState }
  | { readonly op: "telegram.dismiss"; readonly state: TelegramState }
  | { readonly op: "telegram.remove"; readonly state: TelegramState }
  | ({ readonly op: "telegram.enable-groups" } & TelegramGroupsAnswer)
  | {
      readonly op: "telegram.ticket";
      readonly choice: TelegramTicketResponse;
    }
  | { readonly op: "telegram.attach"; readonly url: string }
  | {
      readonly op: "slack-app.get";
      readonly slackApp: SlackAppState;
    }
  | {
      readonly op: "slack-app.connect";
      readonly slackApp: SlackAppState;
    }
  | {
      readonly op: "slack-app.disconnect";
      readonly slackApp: SlackAppState;
    }
  | ({ readonly op: "teams-app.get" } & TeamsAppResponse)
  | { readonly op: "teams-app.choices"; readonly choices: TeamsAppChoices }
  | ({ readonly op: "teams-app.teams" } & TeamsAppResponse)
  | ({ readonly op: "teams-app.submit" } & TeamsAppResponse)
  | ({ readonly op: "teams-app.disconnect" } & TeamsAppResponse)
  | ({ readonly op: "linear-app.get" } & LinearAppReply)
  | ({ readonly op: "linear-app.connect" } & LinearAppReply)
  | ({ readonly op: "linear-app.change" } & LinearAppReply)
  | {
      readonly op: "jira-app.get";
      readonly jiraApp: JiraAppState;
    }
  | {
      readonly op: "jira-app.connect";
      readonly jiraApp: JiraAppState;
    }
  | {
      readonly op: "jira-app.confirm";
      readonly jiraApp: JiraAppState;
    }
  | {
      readonly op: "jira-app.disconnect";
      readonly jiraApp: JiraAppState;
    }
  | ({ readonly op: "jira-apps.list" } & JiraAppBotsResponse)
  | {
      readonly op: "discord.servers";
      /** Null when this server puts no bots into Discord servers. */
      readonly discord: DiscordServersResponse | null;
    }
  | { readonly op: "discord.add"; readonly added: DiscordBotAddResponse }
  | {
      readonly op: "discord.remove" | "discord.disconnect";
      readonly state: DiscordBotRemoveResponse["state"];
    }
  | {
      readonly op: "chat-services.list";
      /** Null when this server does not serve them: rows draw from the channel list. */
      readonly failed?: readonly string[] | undefined;
      readonly services: readonly ChatService[] | null;
    }
  | {
      readonly op: "chat-services.task";
      /** Null when this server does not serve them. */
      readonly bots: readonly ChatServicesOfBot[] | null;
    }
  | {
      readonly op: "chat-services.waiting";
      /** Null when this server does not serve them. */
      readonly bots: readonly WaitingBot[] | null;
    }
  | {
      readonly op: "chat-services.update";
      readonly service: ChatService;
      /** The service's page to open for the person, if the press needs one. */
      readonly openUrl: string | null;
    }
  | {
      readonly op: "places.list";
      /** Null when this server does not serve them: no panel is offered. */
      readonly page: ConnectorPlacesResponse | null;
    }
  | {
      readonly op: "places.pause";
      readonly paused: ConnectorPlacesPauseAnswer["paused"];
    }
  | {
      readonly op: "places.update";
      readonly place: ConnectorPlaceRow;
    }
  | {
      readonly op: "mentions.list";
      readonly failed?: readonly string[] | undefined;
      readonly mentions: readonly ListedMentionChoice[];
      /** Null when this server's bots do not answer by name in chat. */
      readonly chatMentions: readonly ConnectorChatMention[] | null;
      /** The services where the bot's name is still being registered. */
      readonly waitingNames: readonly string[];
      /** The bot was taken off GitHub. False from a server that doesn't say. */
      readonly githubRemoved: boolean;
      /** False for a bot's owner who may not change what it is connected to. */
      readonly canEdit: boolean;
    }
  | {
      readonly op: "mentions.update";
      readonly mention: ConnectorMentionChoice | ConnectorChatMention;
    }
  | {
      readonly op: "service-name.get";
      readonly name: ConnectorServiceName | null;
    }
  | { readonly op: "service-name.update"; readonly name: ConnectorServiceName }
  | {
      readonly op: "mention-name.get";
      readonly name: ConnectorMentionNameResponse;
    }
  | { readonly op: "mention-name.check"; readonly available: true }
  | { readonly op: "github.remove" }
  | {
      readonly op: "mention-name.update";
      readonly name: ConnectorMentionNameResponse;
    }
  | {
      readonly op: "audience.get";
      readonly audience: ConnectorBotAudienceResponse;
    }
  | {
      readonly op: "audience.update";
      readonly audience: ConnectorBotAudienceResponse;
    }
  | {
      readonly op: "service-audience.get";
      readonly audience: ConnectorServiceAudienceResponse;
    }
  | {
      readonly op: "service-audience.update";
      readonly audience: ConnectorServiceAudienceResponse;
    }
  | {
      readonly op: "people.list";
      readonly people: ConnectorBotPeopleResponse["people"];
    }
  | { readonly op: "people.remove" }
  | {
      readonly op: "picture.get";
      readonly picture: ConnectorBotPictureResponse;
    }
  | {
      readonly op: "picture.stage";
      readonly pending: ConnectorBotPicturePending;
    }
  | {
      readonly op: "picture.update";
      readonly picture: ConnectorBotPictureResponse;
    }
  | {
      readonly op: "usage.list";
      readonly usage: ConnectorUsageResponse;
    }
  | {
      readonly op: "bots.telegram";
      readonly telegram: TelegramBotsResponse;
    }
  | {
      readonly op: "descriptors.list";
      readonly descriptors: ConnectorTriggerDescriptors;
    }
  | { readonly op: "gitlab.get"; readonly gitlab: GitlabBotResponse }
  | { readonly op: "gitlab.add"; readonly gitlab: GitlabBotResponse }
  | { readonly op: "gitlab.rename"; readonly gitlab: GitlabBotResponse }
  | { readonly op: "gitlab.mentions"; readonly gitlab: GitlabBotResponse }
  | { readonly op: "gitlab.remove"; readonly gitlab: GitlabBotResponse }
  | {
      readonly op: "in-use.list";
      readonly items: ReadonlyArray<ConnectorInUseItem>;
    }
  | { readonly op: "in-use.remove" }
  | {
      readonly op: "webhooks.list";
      readonly webhooks: ReadonlyArray<ConnectorWebhook>;
    }
  | ChangedWebhookAnswer
  | { readonly op: "webhooks.key.reveal"; readonly key: string }
  | {
      readonly op: "webhooks.requests";
      readonly nextCursor?: string;
      readonly requests: ReadonlyArray<ConnectorWebhookRequest>;
    }
  | {
      readonly op: "webhooks.requests.send";
      readonly request: ConnectorWebhookRequest;
    }
  | { readonly op: "webhooks.remove" };

/**
 * A non-`ok` answer:
 *  - `unauthorized`     — the session was rejected (401).
 *  - `forbidden`        — signed in, but without write access where the bot lives (403).
 *  - `not_found`        — the bot is not visible or editable to this person, or
 *                         the server serves no such route (404), or it has
 *                         webhooks switched off (400 on their list).
 *  - `stale`            — a versioned write lost to a newer one, or a Telegram
 *                         Remove named a connection another has replaced; read
 *                         again (409).
 *  - `duplicate`        — the bot already has the trigger that was sent (409 on
 *                         a trigger's create or update).
 *  - `channel_refused`  — Slack refused the handle for a known reason (409 on
 *                         a Slack channel write).
 *  - `place_refused`    — a place's level cannot be set; `message` is the
 *                         server's sentence for the person (409 on a place).
 *  - `not_connected`    — the install a channel write named is gone or no
 *                         longer the environment's current one (409).
 *  - `filter_refused`   — the service doesn't take a trigger's filter; `message`
 *                         is the sentence for the person (400).
 *  - `telegram_limit`   — Telegram lets the person make no more bots; `count`
 *                         is how many they have (409 on a Telegram claim).
 *  - `telegram_connected` — the bot has its Telegram bot already; read again
 *                         (409 on a Telegram claim or attach).
 *  - `webhook_refused`  — a webhook call that cannot be done, and why (409 on
 *                         a webhook call).
 *  - `invalid`          — the server will not take this picture: not a PNG it
 *                         accepts, or too large (400, 413 on a picture call).
 *  - `unsupported`      — an older server, which holds one audience for the
 *                         whole bot and none for a service (400 on that read).
 *  - `gitlab_name_taken`   — somebody on GitLab has `username` (409).
 *  - `gitlab_name_invalid` — GitLab takes this name from nobody (422).
 *  - `gitlab_unavailable`  — GitLab didn't answer (503). Retryable.
 *  - `unavailable`      — transport, timeout, 5xx, or an answer this build
 *                         cannot read. Retryable.
 */
export type BotConnectorSettingsFailure =
  | { readonly kind: "unauthorized" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  | { readonly kind: "stale" }
  | { readonly kind: "duplicate" }
  | { readonly kind: "mention_taken" }
  | {
      readonly kind: "service_name_refused";
      readonly code: z.infer<typeof connectorServiceNameRefusalSchema>["code"];
      readonly targetIndex?: number | undefined;
      readonly retryAfterSeconds?: number | undefined;
      readonly partial?: true | undefined;
    }
  | { readonly kind: "binding_limit" }
  | { readonly kind: "channel_refused"; readonly code: SlackChannelRefusal }
  | { readonly kind: "place_refused"; readonly message: string }
  | { readonly kind: "not_connected" }
  | { readonly kind: "filter_refused"; readonly message: string }
  | { readonly kind: "telegram_limit"; readonly count: number }
  | { readonly kind: "telegram_connected" }
  | {
      readonly kind: "webhook_refused";
      readonly code: ConnectorWebhookConflict;
    }
  | { readonly kind: "invalid" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "gitlab_name_taken"; readonly username: string }
  | { readonly kind: "gitlab_name_invalid" }
  | { readonly kind: "gitlab_unavailable" }
  | { readonly kind: "unavailable" };

export type BotConnectorSettingsResult =
  | { readonly kind: "ok"; readonly answer: BotConnectorSettingsAnswer }
  | BotConnectorSettingsFailure;

interface RouteCall {
  readonly root: "connector-bindings" | "connector-avatars";
  readonly method: EnvironmentHttpMethod;
  readonly path: string;
  /** A list is sent as one repeated key. */
  readonly query: Readonly<Record<string, string | readonly string[]>> | null;
  readonly body: unknown;
}

const githubRemoveAnswer = z.object({ removed: z.literal(true) });
const staleBodySchema = z.object({
  code: z.enum([CONNECTOR_BOT_SETTINGS_STALE, CONNECTOR_BINDING_STALE]),
});
const bindingDuplicateBodySchema = z.object({
  code: z.literal("CONNECTOR_BINDING_DUPLICATE"),
});
const invalidRequestBodySchema = z.object({
  code: z.literal("INVALID_REQUEST"),
});
const notConnectedBodySchema = z.object({
  code: z.literal(CONNECTOR_NOT_CONNECTED),
});
const filterRefusedBodySchema = z.object({
  code: z.literal(CONNECTOR_FILTER_REFUSED),
  error: z.string().min(1),
});
const telegramConnectedBodySchema = z.object({
  code: z.literal(TELEGRAM_ALREADY_CONNECTED),
});

const TELEGRAM_WRITE_PATHS = {
  "telegram.claim": "claim",
  "telegram.cancel": "cancel",
  "telegram.finish": "finish",
  "telegram.dismiss": "dismiss",
  "telegram.remove": "remove",
  "telegram.enable-groups": "groups/enable",
  "telegram.attach": "attach",
} as const;

function botQuery(bot: ConnectorBotKey): Record<string, string> {
  return {
    taskId: bot.taskId,
    botOwnerKey: bot.botOwnerKey,
    botChatId: bot.botChatId,
  };
}

function webhookRoute(
  method: EnvironmentHttpMethod,
  path: string,
  sent:
    | { readonly query: ConnectorBotKey; readonly before?: string }
    | { readonly body: unknown },
): RouteCall {
  return {
    root: "connector-bindings",
    method,
    path: path === "" ? "webhooks" : `webhooks/${path}`,
    query:
      "query" in sent
        ? {
            ...botQuery(sent.query),
            ...(sent.before !== undefined && { before: sent.before }),
          }
        : null,
    body: "body" in sent ? sent.body : null,
  };
}

function routeOf(request: BotConnectorSettingsRequest): RouteCall {
  switch (request.op) {
    case "options.list": {
      const { scopeKey, cursor, ...rest } = request.query;
      return {
        root: "connector-bindings",
        method: "GET",
        path: "options",
        query: {
          ...rest,
          ...(scopeKey !== undefined && { scopeKey }),
          ...(cursor !== undefined && { cursor }),
        },
        body: null,
      };
    }
    case "bindings.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "",
        query:
          request.bot.proposalRef === undefined
            ? botQuery(request.bot)
            : {
                ...botQuery(request.bot),
                proposalRef: request.bot.proposalRef,
              },
        body: null,
      };
    case "bindings.allow":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "from-proposal",
        query: null,
        body: request.write,
      };
    case "bindings.create":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "",
        query: null,
        body: request.binding,
      };
    case "bindings.update":
      return {
        root: "connector-bindings",
        method: "PUT",
        path: "",
        query: null,
        body: request.binding,
      };
    case "bindings.state":
      return {
        root: "connector-bindings",
        method: "PUT",
        path: "state",
        query: null,
        body: request.write,
      };
    case "bindings.remove":
      return {
        root: "connector-bindings",
        method: "DELETE",
        path: "",
        query: {
          ...botQuery(request.query),
          bindingId: request.query.bindingId,
        },
        body: null,
      };
    case "bindings.restore":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "restore",
        query: null,
        body: request.write,
      };
    case "bots.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "bots",
        query: request.query,
        body: null,
      };
    case "counts.list": {
      const { scopeKeys, levels, serviceIds, priorityIds, ...rest } =
        request.query;
      return {
        root: "connector-bindings",
        method: "GET",
        path: "counts",
        query: {
          ...rest,
          scopeKey: scopeKeys,
          ...(levels === undefined ? {} : { level: levels }),
          ...(serviceIds === undefined ? {} : { serviceId: serviceIds }),
          ...(priorityIds === undefined ? {} : { priorityId: priorityIds }),
        },
        body: null,
      };
    }
    case "received.list": {
      const { before, ...rest } = request.query;
      return {
        root: "connector-bindings",
        method: "GET",
        path: "received",
        query: before === undefined ? rest : { ...rest, before },
        body: null,
      };
    }
    case "standing.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "standing",
        query: request.bot,
        body: null,
      };
    case "standing.allow":
      return {
        root: "connector-bindings",
        method: "PUT",
        path: "standing",
        query: null,
        body: request.write,
      };
    case "standing.remove":
      return {
        root: "connector-bindings",
        method: "DELETE",
        path: "standing",
        // It ends whatever connection the yes was for.
        query: {
          ...botQuery(request.query),
          provider: request.query.provider,
          action: request.query.action,
        },
        body: null,
      };
    case "channels.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "channels",
        query: botQuery(request.bot),
        body: null,
      };
    case "channels.update":
      return {
        root: "connector-bindings",
        method: "PUT",
        path: "channels",
        query: null,
        body: request.write,
      };
    case "telegram.get":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "channels/telegram",
        query: botQuery(request.bot),
        body: null,
      };
    case "telegram.claim":
    case "telegram.cancel":
    case "telegram.finish":
    case "telegram.dismiss":
    case "telegram.remove":
    case "telegram.enable-groups":
    case "telegram.attach":
      return {
        root: "connector-bindings",
        method: "POST",
        path: `channels/telegram/${TELEGRAM_WRITE_PATHS[request.op]}`,
        query: null,
        body: request.write,
      };
    case "telegram.ticket":
      return {
        root: "connector-bindings",
        method: "GET",
        path: `telegram/ticket/${request.ticket}`,
        query: null,
        body: null,
      };
    case "slack-app.get":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "channels/slack-app",
        query: botQuery(request.bot),
        body: null,
      };
    case "slack-app.connect":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/slack-app/connect",
        query: null,
        body: request.bot,
      };
    case "slack-app.disconnect":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/slack-app/disconnect",
        query: null,
        body: request.write,
      };
    case "linear-app.get":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "channels/linear-app",
        query: botQuery(request.bot),
        body: null,
      };
    case "linear-app.connect":
    case "linear-app.change": {
      const action =
        request.op === "linear-app.connect" ? "connect" : request.action;
      return {
        root: "connector-bindings",
        method: "POST",
        path: `channels/linear-app/${action === "copy" ? "admin-link" : action}`,
        query: null,
        body: request.op === "linear-app.connect" ? request.bot : request.write,
      };
    }
    case "jira-app.get":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "channels/jira-app",
        query: botQuery(request.bot),
        body: null,
      };
    case "jira-app.connect":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/jira-app/connect",
        query: null,
        body: request.bot,
      };
    case "jira-app.confirm":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/jira-app/confirm",
        query: null,
        body: request.write,
      };
    case "jira-apps.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "jira-apps",
        query: { environmentId: request.environmentId },
        body: null,
      };
    case "jira-app.disconnect":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/jira-app/disconnect",
        query: null,
        body: request.write,
      };
    case "discord.servers":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "channels/discord/servers",
        query: request.query,
        body: null,
      };
    case "discord.add":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/discord/add",
        query: null,
        body: request.write,
      };
    case "discord.remove":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/discord/remove",
        query: null,
        body: request.write,
      };
    case "discord.disconnect":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/discord/disconnect",
        query: null,
        body: request.write,
      };
    case "teams-app.get":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "channels/teams-app",
        query: botQuery(request.bot),
        body: null,
      };
    case "teams-app.choices":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "channels/teams-app/teams",
        query: botQuery(request.bot),
        body: null,
      };
    case "teams-app.teams":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/teams-app/teams",
        query: null,
        body: request.write,
      };
    case "teams-app.submit":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/teams-app/submit",
        query: null,
        body: request.bot,
      };
    case "teams-app.disconnect":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "channels/teams-app/disconnect",
        query: null,
        body: request.write,
      };
    case "chat-services.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "chat-services",
        query: botQuery(request.bot),
        body: null,
      };
    case "chat-services.task":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "chat-services",
        query: { taskId: request.taskId },
        body: null,
      };
    case "chat-services.waiting":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "chat-services",
        query: { environmentId: request.environmentId },
        body: null,
      };
    case "places.pause":
      return {
        root: "connector-bindings",
        method: "PUT",
        path: "places/pause",
        query: null,
        body: request.write,
      };
    case "chat-services.update":
    case "places.update":
      return {
        root: "connector-bindings",
        method: "PUT",
        path: request.op === "places.update" ? "places" : "chat-services",
        query: null,
        body: request.write,
      };
    case "places.list": {
      const { cursor, ...rest } = request.query;
      return {
        root: "connector-bindings",
        method: "GET",
        path: "places",
        query: cursor === undefined ? rest : { ...rest, cursor },
        body: null,
      };
    }
    case "mentions.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "mentions",
        query: botQuery(request.bot),
        body: null,
      };
    case "service-name.get":
    case "service-name.update":
      return {
        root: "connector-bindings",
        method: request.op === "service-name.get" ? "GET" : "PUT",
        path: "service-name",
        query: request.op === "service-name.get" ? request.query : null,
        body: request.op === "service-name.update" ? request.write : null,
      };
    case "mention-name.get": {
      const { scopeKey, ...query } = request.query;
      return {
        root: "connector-bindings",
        method: "GET",
        path: "mention-name",
        query: scopeKey === null ? query : { ...query, scopeKey },
        body: null,
      };
    }
    case "mentions.update":
    case "mention-name.update":
      return {
        root: "connector-bindings",
        method: "PUT",
        path: request.op === "mentions.update" ? "mentions" : "mention-name",
        query: null,
        body: request.write,
      };
    case "github.remove":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "github/remove",
        query: null,
        body: botQuery(request.bot),
      };
    case "mention-name.check":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "mention-name/check",
        query: null,
        body: request.write,
      };
    case "audience.get":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "audience",
        query: botQuery(request.bot),
        body: null,
      };
    case "service-audience.get":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "audience",
        query: request.query,
        body: null,
      };
    case "people.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "people",
        query: request.query,
        body: null,
      };
    case "people.remove":
      return {
        root: "connector-bindings",
        method: "DELETE",
        path: "people",
        query: request.query,
        body: null,
      };
    case "audience.update":
    case "service-audience.update":
      return {
        root: "connector-bindings",
        method: "PUT",
        path: "audience",
        query: null,
        body: request.write,
      };
    case "picture.get":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "picture",
        query: botQuery(request.bot),
        body: null,
      };
    case "picture.stage":
      return {
        root: "connector-avatars",
        method: "POST",
        path: "pending",
        query: null,
        body: request.upload,
      };
    case "picture.update":
      return {
        root: "connector-bindings",
        method: "PUT",
        path: "picture",
        query: null,
        body: request.write,
      };
    case "usage.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "usage",
        query: { environmentId: request.environmentId },
        body: null,
      };
    case "bots.telegram":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "telegram/bots",
        query: { environmentId: request.environmentId },
        body: null,
      };
    case "descriptors.list":
      return {
        root: "connector-bindings",
        method: "GET",
        path: "descriptors",
        query: botQuery(request.bot),
        body: null,
      };
    case "gitlab.get":
    case "gitlab.remove":
      return {
        root: "connector-bindings",
        method: request.op === "gitlab.get" ? "GET" : "DELETE",
        path: "gitlab",
        query: botQuery(request.bot),
        body: null,
      };
    case "gitlab.add":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "gitlab",
        query: null,
        body: request.write,
      };
    case "gitlab.rename":
    case "gitlab.mentions":
      return {
        root: "connector-bindings",
        method: "PUT",
        path:
          request.op === "gitlab.rename" ? "gitlab/name" : "gitlab/mentions",
        query: null,
        body: request.write,
      };
    case "in-use.list": {
      const { botChatId, ...owner } = request.query;
      return {
        root: "connector-bindings",
        method: "GET",
        path: "in-use",
        query: botChatId === undefined ? owner : { ...owner, botChatId },
        body: null,
      };
    }
    case "in-use.remove":
      return {
        root: "connector-bindings",
        method: "POST",
        path: "in-use/remove",
        query: null,
        body: request.write,
      };
    case "webhooks.list":
      return webhookRoute("GET", "", { query: request.bot });
    case "webhooks.create":
      return webhookRoute("POST", "", { body: request.write });
    case "webhooks.update":
      return webhookRoute("PATCH", request.bindingId, { body: request.write });
    case "webhooks.key.reveal":
      return webhookRoute("POST", `${request.bindingId}/key/reveal`, {
        body: request.bot,
      });
    case "webhooks.key.change":
      return webhookRoute("POST", `${request.bindingId}/key`, {
        body: request.write,
      });
    case "webhooks.address.replace":
      return webhookRoute("POST", `${request.bindingId}/address`, {
        body: request.bot,
      });
    case "webhooks.test":
      return webhookRoute("POST", `${request.bindingId}/test`, {
        body: request.bot,
      });
    case "webhooks.requests":
      return webhookRoute("GET", `${request.bindingId}/requests`, {
        query: request.bot,
        before: request.before,
      });
    case "webhooks.requests.send":
      return webhookRoute(
        "POST",
        `${request.bindingId}/requests/${request.requestId}/send`,
        { body: request.bot },
      );
    case "webhooks.remove":
      return webhookRoute("DELETE", request.bindingId, { query: request.bot });
  }
}

/** Puts each name the server keeps for a place on that place. */
function withScopeNames(
  mentions: readonly ConnectorMentionChoice[],
  names: ConnectorMentionsResponse["scopeNames"],
): readonly ListedMentionChoice[] {
  const byPlace = new Map(
    names?.map(({ installKey, scopeKey, name }) => [
      JSON.stringify([installKey, scopeKey]),
      name,
    ]),
  );
  return mentions.map((choice) => ({
    ...choice,
    scopes: choice.scopes.map((scope) => {
      const label = byPlace.get(
        JSON.stringify([scope.installKey, scope.scopeKey]),
      );
      return label === undefined ? scope : { ...scope, label };
    }),
  }));
}

function savedMention(
  write: ConnectorMentionUpdate,
  choice: ConnectorMentionChoice | ConnectorChatMention,
): boolean {
  if (choice.provider !== write.provider) return false;
  if (!("scopes" in choice))
    return (
      choice.installKey === write.installKey &&
      choice.state === (write.scopeKeys.length ? "everywhere" : "removed")
    );
  if (!write.scopeKeys.length || write.scopeKeys.includes("all"))
    return (
      choice.state === (write.scopeKeys.length ? "everywhere" : "removed") &&
      choice.scopes.length === 0
    );
  const desired = new Set(
    [write, ...(write.otherInstalls ?? [])].flatMap((group) =>
      group.scopeKeys.map((key) => JSON.stringify([group.installKey, key])),
    ),
  );
  return (
    choice.state === "narrowed" &&
    choice.scopes.length === desired.size &&
    choice.scopes.every((scope) =>
      desired.delete(JSON.stringify([scope.installKey, scope.scopeKey])),
    )
  );
}

function answerOf(
  request: BotConnectorSettingsRequest,
  body: unknown,
): BotConnectorSettingsAnswer | null {
  switch (request.op) {
    case "options.list": {
      const parsed =
        connectorBindingOptionsResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, page: parsed.data } : null;
    }
    case "bindings.list": {
      const parsed =
        connectorBindingDetailsListResponseReaderSchema.safeParse(body);
      if (!parsed.success) return null;
      return parsed.data.bindings.every((binding) =>
        sameBot(binding, request.bot),
      )
        ? { op: request.op, ...parsed.data }
        : null;
    }
    case "bindings.allow": {
      const parsed = connectorBindingAllowResponseReaderSchema.safeParse(body);
      return parsed.success &&
        sameBot(parsed.data.binding, request.write) &&
        parsed.data.binding.installKey === request.write.installKey
        ? { op: request.op, ...parsed.data }
        : null;
    }
    case "bindings.create":
    case "bindings.update": {
      const parsed = connectorBindingDetailsAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.binding.id === request.binding.id &&
        sameBot(parsed.data.binding, request.binding)
        ? request.op === "bindings.create"
          ? { op: "bindings.create", binding: parsed.data.binding }
          : { op: "bindings.update", binding: parsed.data.binding }
        : null;
    }
    case "bindings.state": {
      const parsed = connectorBindingDetailsAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.binding.id === request.write.bindingId &&
        parsed.data.binding.paused === request.write.paused &&
        sameBot(parsed.data.binding, request.write)
        ? { op: request.op, binding: parsed.data.binding }
        : null;
    }
    case "bindings.remove": {
      // The trigger is gone whatever the body says.
      const parsed = connectorBindingRemoveResponseReaderSchema.safeParse(body);
      return { op: request.op, ...(parsed.success && parsed.data) };
    }
    case "bindings.restore": {
      const parsed = connectorBindingDetailsAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.binding.id === request.write.bindingId &&
        sameBot(parsed.data.binding, request.write)
        ? { op: request.op, binding: parsed.data.binding }
        : null;
    }
    case "bots.list": {
      const parsed = connectorBotListResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, bots: parsed.data.bots } : null;
    }
    case "counts.list": {
      const parsed = connectorCountsResponseReaderSchema.safeParse(body);
      if (!parsed.success) return null;
      return {
        op: request.op,
        counts: request.query.scopeKeys.map(
          (scopeKey) =>
            parsed.data.counts.find((row) => row.scopeKey === scopeKey) ?? {
              scopeKey,
              week: null,
              byLevel: null,
              open: null,
            },
        ),
      };
    }
    case "received.list": {
      const parsed = connectorReceivedResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, page: parsed.data } : null;
    }
    case "standing.list": {
      const parsed = connectorStandingListResponseReaderSchema.safeParse(body);
      return parsed.success
        ? { op: request.op, standing: parsed.data.standing }
        : null;
    }
    case "standing.allow": {
      const parsed = connectorStandingAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.row.provider === request.write.provider &&
        parsed.data.row.action === request.write.action &&
        parsed.data.row.installKey === request.write.installKey
        ? { op: request.op, row: parsed.data.row }
        : null;
    }
    case "standing.remove":
      return { op: request.op };
    case "channels.list": {
      const parsed = botChannelsResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, ...parsed.data } : null;
    }
    case "channels.update": {
      const parsed = botChannelAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.channel.provider === request.write.provider &&
        parsed.data.channel.installKey === request.write.installKey &&
        parsed.data.channel.enabled === request.write.enabled
        ? { op: request.op, channel: parsed.data.channel }
        : null;
    }
    case "telegram.get": {
      const parsed = telegramChannelResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, telegram: parsed.data } : null;
    }
    case "telegram.claim": {
      const parsed = telegramClaimAnswerReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, code: parsed.data } : null;
    }
    case "telegram.cancel":
    case "telegram.finish":
    case "telegram.dismiss":
    case "telegram.remove": {
      const parsed = telegramStateAnswerReaderSchema.safeParse(body);
      return parsed.success
        ? { op: request.op, state: parsed.data.state }
        : null;
    }
    case "telegram.enable-groups": {
      const parsed = telegramGroupsAnswerReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, ...parsed.data } : null;
    }
    case "telegram.ticket": {
      const parsed = telegramTicketResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, choice: parsed.data } : null;
    }
    case "telegram.attach": {
      const parsed = telegramAttachAnswerReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, url: parsed.data.url } : null;
    }
    case "slack-app.get":
    case "slack-app.connect":
    case "slack-app.disconnect": {
      const parsed = slackAppResponseReaderSchema.safeParse(body);
      return parsed.success
        ? { op: request.op, slackApp: parsed.data.slackApp }
        : null;
    }
    case "linear-app.get":
    case "linear-app.connect":
    case "linear-app.change": {
      const parsed = linearAppReplyReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, ...parsed.data } : null;
    }
    case "jira-app.get":
    case "jira-app.connect":
    case "jira-app.confirm":
    case "jira-app.disconnect": {
      const parsed = jiraAppResponseReaderSchema.safeParse(body);
      return parsed.success
        ? { op: request.op, jiraApp: parsed.data.jiraApp }
        : null;
    }
    case "jira-apps.list": {
      const parsed = jiraAppBotsResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, ...parsed.data } : null;
    }
    case "discord.servers": {
      const parsed = discordServersResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, discord: parsed.data } : null;
    }
    case "discord.add": {
      const parsed = discordBotAddResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, added: parsed.data } : null;
    }
    case "discord.remove":
    case "discord.disconnect": {
      const parsed = discordBotRemoveResponseReaderSchema.safeParse(body);
      return parsed.success
        ? { op: request.op, state: parsed.data.state }
        : null;
    }
    case "teams-app.get":
    case "teams-app.teams":
    case "teams-app.submit":
    case "teams-app.disconnect": {
      const parsed = teamsAppResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, ...parsed.data } : null;
    }
    case "teams-app.choices": {
      const parsed = teamsAppChoicesResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, choices: parsed.data } : null;
    }
    case "chat-services.list": {
      const parsed = chatServicesResponseReaderSchema.safeParse(body);
      if (!parsed.success) return null;
      const entry = chatServicesEntryOf(parsed.data.bots, request.bot);
      return {
        op: request.op,
        services: entry?.services ?? [],
        failed: entry?.failed,
      };
    }
    case "chat-services.task": {
      const parsed = chatServicesResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, bots: parsed.data.bots } : null;
    }
    case "chat-services.waiting": {
      const parsed = waitingBotsResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, bots: parsed.data.bots } : null;
    }
    case "chat-services.update": {
      const parsed = chatServiceAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.service.provider === request.write.provider
        ? { op: request.op, ...parsed.data }
        : null;
    }
    case "places.list": {
      const reader =
        request.query.provider === "discord" && request.query.view === "all"
          ? discordChannelPage
          : connectorPlacesResponseReaderSchema;
      const parsed = reader.safeParse(body);
      return parsed.success ? { op: request.op, page: parsed.data } : null;
    }
    case "places.pause": {
      const parsed = connectorPlacesPauseAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        (parsed.data.paused !== null) === request.write.paused
        ? { op: request.op, ...parsed.data }
        : null;
    }
    case "places.update": {
      const parsed = connectorPlaceAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.place.place === request.write.place &&
        parsed.data.place.thread === request.write.thread &&
        parsed.data.place.level === request.write.level
        ? { op: request.op, place: parsed.data.place }
        : null;
    }
    case "mentions.list": {
      const parsed = connectorMentionsResponseSchema.safeParse(body);
      if (!parsed.success) return null;
      const { mentions, scopeNames, chatMentions, removed, waitingNames } =
        parsed.data;
      return new Set(mentions.map((choice) => choice.provider)).size ===
        mentions.length
        ? {
            op: request.op,
            failed: parsed.data.failed,
            mentions: withScopeNames(mentions, scopeNames),
            chatMentions: chatMentions ?? null,
            waitingNames: waitingNames ?? [],
            githubRemoved: removed === true,
            canEdit: parsed.data.canEdit !== false,
          }
        : null;
    }
    case "mentions.update": {
      const parsed = mentionAnswer.safeParse(body);
      return parsed.success && savedMention(request.write, parsed.data.mention)
        ? { op: request.op, mention: parsed.data.mention }
        : null;
    }
    case "service-name.get":
    case "service-name.update": {
      const parsed = connectorServiceNameResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, name: parsed.data } : null;
    }
    case "mention-name.get":
    case "mention-name.update": {
      const parsed = connectorMentionNameResponseSchema.safeParse(body);
      if (!parsed.success) return null;
      if (request.op === "mention-name.get")
        return { op: request.op, name: parsed.data };
      return parsed.data.mentionName === request.write.mentionName &&
        !parsed.data.followsDisplayName
        ? { op: request.op, name: parsed.data }
        : null;
    }
    case "github.remove":
      return githubRemoveAnswer.safeParse(body).success
        ? { op: request.op }
        : null;
    case "mention-name.check":
      return connectorMentionNameCheckResponseSchema.safeParse(body).success
        ? { op: request.op, available: true }
        : null;
    case "audience.get":
    case "audience.update": {
      const parsed = connectorBotAudienceResponseReaderSchema.safeParse(body);
      if (!parsed.success) return null;
      return request.op === "audience.get"
        ? { op: "audience.get", audience: parsed.data }
        : { op: "audience.update", audience: parsed.data };
    }
    case "service-audience.get":
    case "service-audience.update": {
      const parsed =
        connectorServiceAudienceResponseReaderSchema.safeParse(body);
      if (!parsed.success) return null;
      return request.op === "service-audience.get"
        ? { op: "service-audience.get", audience: parsed.data }
        : { op: "service-audience.update", audience: parsed.data };
    }
    case "people.list": {
      const parsed = connectorBotPeopleResponseReaderSchema.safeParse(body);
      return parsed.success
        ? { op: request.op, people: parsed.data.people }
        : null;
    }
    case "people.remove":
      return { op: request.op };
    case "picture.get": {
      const parsed = connectorBotPictureResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, picture: parsed.data } : null;
    }
    case "picture.stage": {
      // The server binds exactly the version the upload named.
      const parsed = connectorBotPicturePendingReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.expectedUpdatedAt === request.upload.expectedUpdatedAt
        ? { op: request.op, pending: parsed.data }
        : null;
    }
    case "picture.update": {
      const parsed = connectorBotPictureResponseReaderSchema.safeParse(body);
      return parsed.success && parsed.data.pictureId === request.write.pictureId
        ? { op: request.op, picture: parsed.data }
        : null;
    }
    case "usage.list": {
      const parsed = connectorUsageResponseSchema.safeParse(body);
      return parsed.success &&
        parsed.data.environmentId === request.environmentId
        ? { op: request.op, usage: parsed.data }
        : null;
    }
    case "bots.telegram": {
      const parsed = telegramBotsResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, telegram: parsed.data } : null;
    }
    case "descriptors.list": {
      const parsed =
        connectorTriggerDescriptorsResponseReaderSchema.safeParse(body);
      return parsed.success
        ? { op: request.op, descriptors: parsed.data }
        : null;
    }
    case "gitlab.get":
    case "gitlab.add":
    case "gitlab.rename":
    case "gitlab.mentions":
    case "gitlab.remove": {
      const parsed = gitlabBotResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, gitlab: parsed.data } : null;
    }
    case "in-use.list": {
      const parsed = connectorInUseResponseReaderSchema.safeParse(body);
      const { botChatId } = request.query;
      return parsed.success &&
        (botChatId === undefined ||
          parsed.data.items.every((item) => item.botChatId === botChatId))
        ? { op: request.op, items: parsed.data.items }
        : null;
    }
    case "in-use.remove":
      return { op: request.op };
    case "webhooks.list": {
      const parsed = connectorWebhooksResponseReaderSchema.safeParse(body);
      return parsed.success
        ? { op: request.op, webhooks: parsed.data.webhooks }
        : null;
    }
    case "webhooks.create":
    case "webhooks.update":
    case "webhooks.key.change":
    case "webhooks.address.replace":
    case "webhooks.test": {
      const parsed = connectorWebhookAnswerReaderSchema.safeParse(body);
      const named =
        request.op === "webhooks.create"
          ? request.write.bindingId
          : request.bindingId;
      return parsed.success && parsed.data.webhook.bindingId === named
        ? { op: request.op, webhook: parsed.data.webhook }
        : null;
    }
    case "webhooks.key.reveal": {
      const parsed =
        connectorWebhookKeyRevealResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, key: parsed.data.key } : null;
    }
    case "webhooks.requests": {
      const parsed =
        connectorWebhookRequestsResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, ...parsed.data } : null;
    }
    case "webhooks.requests.send": {
      const parsed = connectorWebhookRequestAnswerReaderSchema.safeParse(body);
      return parsed.success && parsed.data.request.id === request.requestId
        ? { op: request.op, request: parsed.data.request }
        : null;
    }
    case "webhooks.remove":
      return { op: request.op };
  }
}

function sameBot(
  binding: Pick<
    ConnectorBindingDetails,
    "taskId" | "botOwnerKey" | "botChatId"
  >,
  bot: ConnectorBotKey,
): boolean {
  return (
    binding.taskId === bot.taskId &&
    binding.botOwnerKey === bot.botOwnerKey &&
    binding.botChatId === bot.botChatId
  );
}

function parsedText(text: string | null): unknown {
  if (text === null || text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The conflicts only GitLab answers. */
function gitlabConflictOf(
  request: BotConnectorSettingsRequest,
  body: unknown,
): BotConnectorSettingsFailure | null {
  if (request.op !== "gitlab.rename") return null;
  const taken = gitlabNameTakenSchema.safeParse(body);
  if (taken.success)
    return {
      kind: "gitlab_name_taken",
      username: taken.data.details.username,
    };
  return z.object({ code: z.literal(CONNECTOR_MENTION_STALE) }).safeParse(body)
    .success
    ? { kind: "stale" }
    : null;
}

/** The conflicts only Telegram answers. */
function telegramConflictOf(
  request: BotConnectorSettingsRequest,
  body: unknown,
): BotConnectorSettingsFailure | null {
  if (request.op === "telegram.claim") {
    const limit = telegramBotLimitBodySchema.safeParse(body);
    if (limit.success)
      return { kind: "telegram_limit", count: limit.data.details.count };
  }
  if (
    (request.op === "telegram.claim" || request.op === "telegram.attach") &&
    telegramConnectedBodySchema.safeParse(body).success
  )
    return { kind: "telegram_connected" };
  return request.op === "telegram.remove" ? { kind: "stale" } : null;
}

function conflictOf(
  request: BotConnectorSettingsRequest,
  body: unknown,
): BotConnectorSettingsFailure {
  if (
    request.op === "mention-name.update" ||
    request.op === "mention-name.check"
  ) {
    if (
      z.object({ code: z.literal(CONNECTOR_MENTION_CONFLICT) }).safeParse(body)
        .success
    )
      return { kind: "mention_taken" };
    if (
      z.object({ code: z.literal(CONNECTOR_MENTION_STALE) }).safeParse(body)
        .success
    )
      return { kind: "stale" };
  }
  const own =
    gitlabConflictOf(request, body) ?? telegramConflictOf(request, body);
  if (own !== null) return own;
  if (staleBodySchema.safeParse(body).success) return { kind: "stale" };
  if (
    request.op === "mentions.update" &&
    z.object({ code: z.literal(CONNECTOR_BINDING_LIMIT) }).safeParse(body)
      .success
  )
    return { kind: "binding_limit" };
  if (request.op === "places.update") {
    const refused = connectorPlaceRefusalBodySchema.safeParse(body);
    if (refused.success)
      return { kind: "place_refused", message: refused.data.message };
  }
  if (notConnectedBodySchema.safeParse(body).success) {
    return { kind: "not_connected" };
  }
  if (
    (request.op === "bindings.create" || request.op === "bindings.update") &&
    bindingDuplicateBodySchema.safeParse(body).success
  ) {
    return { kind: "duplicate" };
  }
  if (request.op.startsWith("webhooks.")) {
    const refused = connectorWebhookConflictBodySchema.safeParse(body);
    return refused.success
      ? { kind: "webhook_refused", code: refused.data.code }
      : { kind: "unavailable" };
  }
  const refusal = botChannelRefusalBodySchema.safeParse(body);
  if (
    refusal.success &&
    request.op === "channels.update" &&
    request.write.provider === "slack"
  ) {
    return { kind: "channel_refused", code: refusal.data.code };
  }
  return { kind: "unavailable" };
}

const gitlabFailureBodySchema = z.object({
  code: z.enum([GITLAB_NAME_INVALID, GITLAB_UNAVAILABLE]),
});

function gitlabFailureOf(
  status: number,
  body: unknown,
): BotConnectorSettingsFailure | null {
  const parsed = gitlabFailureBodySchema.safeParse(body);
  if (!parsed.success) return null;
  const { code } = parsed.data;
  if (status === 422 && code === GITLAB_NAME_INVALID)
    return { kind: "gitlab_name_invalid" };
  return status === 503 && code === GITLAB_UNAVAILABLE
    ? { kind: "gitlab_unavailable" }
    : null;
}

function isPictureCall(request: BotConnectorSettingsRequest): boolean {
  return request.op === "picture.stage" || request.op === "picture.update";
}

function failureOf(
  request: BotConnectorSettingsRequest,
  status: number,
  body: unknown,
): BotConnectorSettingsFailure {
  if (
    request.op === "service-name.update" &&
    status !== 401 &&
    status !== 403
  ) {
    const refusal = connectorServiceNameRefusalSchema.safeParse(body);
    if (refusal.success)
      return {
        kind: "service_name_refused",
        code: refusal.data.code,
        ...refusal.data.details,
      };
  }
  if ((status === 400 || status === 413) && isPictureCall(request)) {
    return { kind: "invalid" };
  }
  if (status === 400 && request.op === "service-audience.get") {
    return { kind: "unsupported" };
  }
  // The list itself is always well-formed: a server refuses it as a request
  // only while it does not offer webhooks.
  if (
    status === 400 &&
    request.op === "webhooks.list" &&
    invalidRequestBodySchema.safeParse(body).success
  ) {
    return { kind: "not_found" };
  }
  switch (status) {
    case 400: {
      const refusal = filterRefusedBodySchema.safeParse(body);
      return refusal.success
        ? { kind: "filter_refused", message: refusal.data.error }
        : { kind: "unavailable" };
    }
    case 401:
      return { kind: "unauthorized" };
    case 403:
      return { kind: "forbidden" };
    case 404:
      return { kind: "not_found" };
    case 409:
      return conflictOf(request, body);
    default:
      return gitlabFailureOf(status, body) ?? { kind: "unavailable" };
  }
}

/**
 * A read of a route that an older server does not have, as its own answer. One
 * that has the route but not this query of it answers 400.
 */
function notOfferedAnswer(
  request: BotConnectorSettingsRequest,
  status: number,
): BotConnectorSettingsAnswer | null {
  if (
    status === 400 &&
    request.op === "service-name.get" &&
    request.query.provider === "linear"
  )
    return { op: request.op, name: null };
  if (status === 400 && request.op === "chat-services.waiting")
    return { op: request.op, bots: null };
  if (status !== 404) return null;
  switch (request.op) {
    case "service-name.get":
      return { op: request.op, name: null };
    case "slack-app.get":
      return { op: request.op, slackApp: { state: "unavailable" } };
    case "linear-app.get":
      return {
        op: request.op,
        linearApp: {
          state: "unavailable",
          ref: null,
          workspaceName: null,
          workspaceUrl: null,
          name: null,
          number: null,
          expiresAt: null,
          actions: [],
        },
      };
    case "jira-app.get":
      return { op: request.op, jiraApp: { state: "unavailable" } };
    case "discord.servers":
      return { op: request.op, discord: null };
    case "teams-app.get":
      return {
        op: request.op,
        teamsApp: { state: "unavailable" },
        environmentId: null,
        botAddress: null,
      };
    case "chat-services.list":
      return { op: request.op, services: null };
    case "chat-services.task":
    case "chat-services.waiting":
      return { op: request.op, bots: null };
    case "places.list":
      return { op: request.op, page: null };
    default:
      return null;
  }
}

function urlOf(serverBaseUrl: string, call: RouteCall): string {
  const base = serverBaseUrl.endsWith("/")
    ? serverBaseUrl
    : `${serverBaseUrl}/`;
  const url = new URL(
    call.path.length === 0
      ? `api/${call.root}`
      : `api/${call.root}/${call.path}`,
    base,
  );
  if (call.query !== null) {
    for (const [key, value] of Object.entries(call.query)) {
      if (typeof value === "string") url.searchParams.set(key, value);
      else for (const item of value) url.searchParams.append(key, item);
    }
  }
  return url.toString();
}

/** What a read names so that the server answers fields older apps refuse. */
function capabilityOf(request: BotConnectorSettingsRequest): string | null {
  switch (request.op) {
    case "usage.list":
      return [
        CONNECTOR_USAGE_APPEARANCE_CAPABILITY,
        CONNECTOR_USAGE_MORE_CAPABILITY,
        CONNECTOR_USAGE_UNNAMED_CAPABILITY,
        CONNECTOR_USAGE_WEBHOOKS_CAPABILITY,
        CONNECTOR_USAGE_JIRA_DISCONNECT_TRIGGERS_CAPABILITY,
        CONNECTOR_USAGE_TRIGGERS_CAPABILITY,
        CONNECTOR_USAGE_PAUSED_CAPABILITY,
        CONNECTOR_USAGE_ACTIVITY_CAPABILITY,
        CONNECTOR_USAGE_AFFECTED_BOTS_CAPABILITY,
        CONNECTOR_USAGE_GITHUB_BOTS_CAPABILITY,
        CONNECTOR_USAGE_COMPUTER_CAPABILITY,
        CONNECTOR_TRIGGER_ANSWERS_CAPABILITY,
        request.part === "github"
          ? CONNECTOR_USAGE_ONLY_GITHUB_CAPABILITY
          : CONNECTOR_USAGE_WITHOUT_GITHUB_CAPABILITY,
      ].join(",");
    case "bots.telegram":
      return request.activity ? CONNECTOR_USAGE_ACTIVITY_CAPABILITY : null;
    case "bindings.list":
      return [
        CONNECTOR_USAGE_COMPUTER_CAPABILITY,
        CONNECTOR_TRIGGER_ANSWERS_CAPABILITY,
      ].join(",");
    case "channels.list":
      return [
        CONNECTOR_CHANNELS_MAY_CHANGE_CAPABILITY,
        CONNECTOR_FAILED_SERVICES_CAPABILITY,
      ].join(",");
    case "descriptors.list":
    case "mentions.list":
    case "chat-services.list":
    case "chat-services.task":
      return CONNECTOR_FAILED_SERVICES_CAPABILITY;
    default:
      return null;
  }
}

/**
 * One call to traycer-server's bot settings routes under the person's
 * session. The request is checked against the wire before anything is sent,
 * so a shell that forwards a renderer's request sends only a well-formed one.
 * `proxyToken`: the IAP id-token a staging desktop's main mints, sent as
 * `Proxy-Authorization`; every other caller passes `null`.
 */
export async function botConnectorSettingsViaHttp(
  serverBaseUrl: string,
  bearerToken: string,
  proxyToken: string | null,
  transport: EnvironmentTransport,
  request: BotConnectorSettingsRequest,
): Promise<BotConnectorSettingsResult> {
  const checked = botConnectorSettingsRequestSchema.safeParse(request);
  if (!checked.success) {
    return { kind: "unavailable" };
  }
  const call = routeOf(checked.data);
  const headers: Record<string, string> =
    proxyToken === null
      ? {}
      : { "Proxy-Authorization": `Bearer ${proxyToken}` };
  headers.Authorization = `Bearer ${bearerToken}`;
  headers.Accept = "application/json";
  if (call.body !== null) headers["Content-Type"] = "application/json";
  const capability = capabilityOf(checked.data);
  if (capability !== null) headers[CAPABILITIES_HEADER] = capability;
  const abort = composeRequestAbort(null, BOT_CONNECTOR_SETTINGS_TIMEOUT_MS);
  let answer: { readonly status: number; readonly text: string | null };
  try {
    answer = await untilAborted(
      transport({
        url: urlOf(serverBaseUrl, call),
        method: call.method,
        headers,
        body: call.body,
        signal: abort.signal,
      }),
      abort.signal,
    );
  } catch {
    return { kind: "unavailable" };
  } finally {
    abort.clear();
  }
  const body = parsedText(answer.text);
  const notOffered = notOfferedAnswer(checked.data, answer.status);
  if (notOffered !== null) return { kind: "ok", answer: notOffered };
  if (answer.status < 200 || answer.status >= 300) {
    return failureOf(request, answer.status, body);
  }
  const parsed = answerOf(checked.data, body);
  return parsed === null
    ? { kind: "unavailable" }
    : { kind: "ok", answer: parsed };
}
