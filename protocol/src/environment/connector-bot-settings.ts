import { z } from "zod";
import { connectorServiceActionSnapshotSchema } from "./connector-installs";
import { triggerInstallSnapshotSchema } from "./connector-trigger-descriptors";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  connectorBindingSchema,
  failedServicesReader,
  connectorProviderIdSchema,
  CONNECTOR_TRIGGER_ANSWERS_MAX,
  connectorBotComputerSchema,
  connectorTriggerAnswersSchema,
  connectorTriggerInstructionSchema,
  triggerProposalRuleSchema,
  type ConnectorProviderId,
} from "./connector-bindings";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";

/**
 * The user-session bot settings routes of traycer-server
 * (`/api/connector-bindings/**`). A client names a bot only by its full key;
 * the server resolves the bot's current environment itself, so no request
 * here carries an environment id. Server serializers are strict; readers
 * project the known fields of an answer that may gain more.
 */

const identifier = lazySchema(() => z.string().min(1).max(255));
const httpsUrl = lazySchema(() => z.url({ protocol: /^https$/ }).max(2_048));

export const connectorBotKeySchema = lazySchema(() =>
  z.strictObject({
    taskId: identifier,
    botOwnerKey: identifier,
    botChatId: identifier,
  }),
);
export type ConnectorBotKey = z.infer<typeof connectorBotKeySchema>;
/**
 * The one id authn knows a bot by. A client has it only from the server, and
 * authn asks whose it is before it keeps it.
 */
export const connectorBotAddressSchema = lazySchema(() =>
  z.string().min(1).max(36),
);

const proposalRef = lazySchema(() => z.string().trim().min(1).max(64));

export const connectorBindingListQuerySchema = lazySchema(() =>
  connectorBotKeySchema.extend({ proposalRef: proposalRef.optional() }),
);

/**
 * Allow names the card and the install the person selected, and who gets the
 * events when that is one of the bot's agents. The server owns origin.
 */
export const connectorBindingAllowRequestSchema = lazySchema(() =>
  connectorBotKeySchema
    .extend({
      proposalRef,
      installKey: identifier,
      installSnapshot: triggerInstallSnapshotSchema,
      ...triggerProposalRuleSchema.shape,
      /** What the card says to do with each event. */
      instruction: connectorTriggerInstructionSchema.optional(),
      /** The agent the card's `to` names; left out when that is the bot. */
      to: z.strictObject({ chatId: identifier }).optional(),
      /**
       * The trigger the card's `replaces` names, which is changed in its place,
       * and the version of it that the card showed. The Allow of a card that
       * showed another one is refused: it named other events, or lost some.
       */
      replaces: z
        .strictObject({
          bindingId: identifier,
          updatedAt: connectorBindingSchema.shape.updatedAt,
        })
        .optional(),
    })
    .refine(
      ({ installKey, installSnapshot }) =>
        installSnapshot.state === "disconnected" ||
        installSnapshot.installKeys.includes(installKey),
      "Choose an installation offered on the card",
    ),
);
export type ConnectorBindingAllowRequest = z.infer<
  typeof connectorBindingAllowRequestSchema
>;

export const connectorBindingOptionsQuerySchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: connectorProviderIdSchema,
    installKey: identifier,
    /** A kind of scope, or a trigger filter such as Linear's `status`. */
    scopeKind: identifier,
    /** Only for a trigger filter: the scope whose values it can take. */
    scopeKey: identifier.optional(),
    cursor: z.string().min(1).max(2_048).optional(),
  }),
);
export type ConnectorBindingOptionsQuery = z.infer<
  typeof connectorBindingOptionsQuerySchema
>;

const connectorOptionProjectSchema = lazySchema(() =>
  z.strictObject({ key: identifier, name: z.string().min(1).max(255) }),
);
const connectorBindingOptionSchema = lazySchema(() =>
  z.strictObject({
    key: identifier,
    label: z.string().max(255),
    /**
     * Whether a Sentry alert rule sends to Traycer. Absent when the server
     * couldn't tell, and for every other kind of option.
     */
    sendsToTraycer: z.boolean().optional(),
    /** The projects a Sentry alert rule watches. Absent as `sendsToTraycer` is. */
    projects: z.array(connectorOptionProjectSchema).max(100).optional(),
    /** The service's ids behind an option listed by its name. */
    ids: z.array(identifier).max(5_000).optional(),
  }),
);
/** Answers `scopeKind: "alert"` too, with a Sentry organization's alert rules. */
export const connectorBindingOptionsResponseSchema = lazySchema(() =>
  z.strictObject({
    options: z.array(connectorBindingOptionSchema).max(1_000),
    nextCursor: z.string().min(1).max(2_048).nullable(),
    /** The saved Teams or Discord destination, only on the page that lists it. */
    selectedScopeKey: identifier.optional(),
    /** Where a person changes these options in the service. */
    manageUrl: httpsUrl.optional(),
  }),
);
export const connectorBindingOptionsResponseReaderSchema = lazySchema(() =>
  connectorBindingOptionsResponseSchema.strip().extend({
    options: z
      .array(
        connectorBindingOptionSchema.strip().extend({
          sendsToTraycer: z.boolean().optional().catch(undefined),
          projects: z
            .array(connectorOptionProjectSchema.strip())
            .optional()
            .catch(undefined),
          ids: z.array(identifier).optional().catch(undefined),
        }),
      )
      .max(1_000),
    manageUrl: httpsUrl.optional().catch(undefined),
  }),
);
export type ConnectorBindingOptionsResponse = z.infer<
  typeof connectorBindingOptionsResponseSchema
>;

/** A binding as a client writes it: the server fills the environment. */
export const connectorBindingWriteSchema = lazySchema(() =>
  connectorBindingSchema.omit({
    environmentId: true,
  }),
);
export type ConnectorBindingWrite = z.infer<typeof connectorBindingWriteSchema>;

/** A binding as a client reads it; the server may add the resolved environment. */
const connectorBindingReaderSchema = lazySchema(() =>
  connectorBindingWriteSchema.strip(),
);
export type ConnectorBindingRead = z.infer<typeof connectorBindingReaderSchema>;

export const connectorBindingListResponseReaderSchema = lazySchema(() =>
  z.object({
    bindings: z.array(connectorBindingReaderSchema).max(1_000),
  }),
);
export const connectorBindingAnswerReaderSchema = lazySchema(() =>
  z.object({
    binding: connectorBindingReaderSchema,
  }),
);

/** Older editors spread their read into a strict write. Only opt-in readers
 * receive these server-owned fields, including defaults for older servers. */
export const connectorBindingDetailsReaderSchema = lazySchema(() =>
  connectorBindingReaderSchema.extend({
    paused: z.boolean().default(false),
    origin: z.enum(["manual", "chat"]).default("manual"),
    originRef: proposalRef.nullish(),
    /**
     * The chat this trigger's events go to. Null or absent is the bot itself.
     * No write takes it: only the bot chooses who gets its events.
     */
    receiverChatId: identifier.nullish(),
    /**
     * The name `scopeKey` had when it was saved, for when the service can't be
     * asked any more. Null when none was saved.
     */
    scopeName: z.string().max(255).nullable().optional().catch(undefined),
    /** Absent from an older server. */
    answers: connectorTriggerAnswersSchema.optional().catch(undefined),
    /** Absent when it has none, and from an older server. */
    instruction: connectorTriggerInstructionSchema.optional().catch(undefined),
  }),
);
export type ConnectorBindingDetails = z.infer<
  typeof connectorBindingDetailsReaderSchema
>;

/** Only an explicit unseen decision lets a reopened card offer Allow. */
const proposalDecisionSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({ state: z.literal("unseen") }),
    z.object({
      state: z.literal("removed"),
      /** The bot set another trigger in its place; nobody stopped it. */
      replaced: z.boolean().optional().catch(undefined),
      /** A person changed the trigger this proposal added. It is still there. */
      edited: z
        .object({
          bindingId: identifier,
          createdAt: connectorBindingWriteSchema.shape.createdAt,
        })
        .optional()
        .catch(undefined),
    }),
    z.object({ state: z.literal("disconnected") }),
    z.object({
      state: z.literal("bound"),
      bindingId: identifier,
      createdAt: connectorBindingWriteSchema.shape.createdAt,
    }),
  ]),
);
export type ConnectorProposalDecision = z.infer<typeof proposalDecisionSchema>;

export const connectorBindingDetailsListResponseReaderSchema = lazySchema(() =>
  z
    .object({
      bindings: z.array(connectorBindingDetailsReaderSchema).max(1_000),
      supportsPause: z.boolean().default(false),
      proposalDecision: proposalDecisionSchema.optional(),
      /** Absent from an older server, and when it couldn't be read. */
      computer: connectorBotComputerSchema.optional().catch(undefined),
    })
    .refine(({ bindings, proposalDecision }) => {
      if (proposalDecision?.state !== "bound") return true;
      const matches = bindings.filter(
        (binding) => binding.id === proposalDecision.bindingId,
      );
      return (
        matches.length === 1 &&
        matches[0]?.createdAt === proposalDecision.createdAt
      );
    }, "A bound proposal must identify one visible binding"),
);
export const connectorBindingDetailsAnswerReaderSchema = lazySchema(() =>
  z.object({
    binding: connectorBindingDetailsReaderSchema,
  }),
);

export const connectorBindingAllowResponseReaderSchema = lazySchema(() =>
  connectorBindingDetailsAnswerReaderSchema.extend({
    alreadyAdded: z.boolean(),
  }),
);

export const connectorBindingRemoveQuerySchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    bindingId: identifier,
  }),
);
export type ConnectorBindingRemoveQuery = z.infer<
  typeof connectorBindingRemoveQuerySchema
>;

/** `DELETE /api/connector-bindings`. An older server's body says nothing. */
export const connectorBindingRemoveResponseSchema = lazySchema(() =>
  z.strictObject({
    /** Whether `POST /restore` can bring the trigger back. */
    restorable: z.literal(true).optional(),
  }),
);
export const connectorBindingRemoveResponseReaderSchema = lazySchema(() =>
  z.object({ restorable: z.literal(true).optional().catch(undefined) }),
);

/**
 * `POST /api/connector-bindings/restore`: brings a removed trigger back under
 * its own id, with its receiver. Answers it as a details read does.
 */
export const connectorBindingRestoreSchema = connectorBindingRemoveQuerySchema;
export type ConnectorBindingRestore = z.infer<
  typeof connectorBindingRestoreSchema
>;

/** PUT /state compares the version the editor read with the stored row. */
export const connectorBindingStateWriteSchema = lazySchema(() =>
  connectorBindingRemoveQuerySchema.extend({
    paused: z.boolean(),
    updatedAt: connectorBindingWriteSchema.shape.updatedAt,
  }),
);
export type ConnectorBindingStateWrite = z.infer<
  typeof connectorBindingStateWriteSchema
>;

/** Why Slack would not create or rename a bot's handle. */
export const SLACK_CHANNEL_REFUSALS = [
  "paid_plan_required",
  "admin_usergroups_required",
  "handle_taken",
] as const;
export const slackChannelRefusalSchema = lazySchema(() =>
  z.enum(SLACK_CHANNEL_REFUSALS),
);
export type SlackChannelRefusal = z.infer<typeof slackChannelRefusalSchema>;

/**
 * A handle the server accepts for a bot; Slack may still refuse one. The
 * `traycer-retired-` prefix names handles the server has retired.
 */
export const slackHandleSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, "not a Slack handle")
    .refine(
      (handle) => !handle.startsWith("traycer-retired-"),
      "a retired handle",
    ),
);

/** The chat platforms a bot's Channels list, in the order it lists them. */
const BOT_CHANNEL_PROVIDERS = [
  "slack",
  "discord",
  "telegram",
  "teams",
] as const;
const botChannelProviderSchema = lazySchema(() =>
  z.enum(BOT_CHANNEL_PROVIDERS),
);
export type BotChannelProvider = z.infer<typeof botChannelProviderSchema>;

/**
 * The platform is offered here, but the bot has no live install of it: for
 * Slack, Discord and Teams the environment has none; for Telegram this bot
 * has no Telegram bot yet.
 */
const notConnectedChannelSchema = lazySchema(() =>
  z.strictObject({
    provider: botChannelProviderSchema,
    state: z.literal("not_connected"),
  }),
);

/**
 * The environment's one live Slack install, as this bot uses it. While
 * `enabled`, `handle` and `groupId` name the handle Slack holds; both are
 * null otherwise. `refusal` is the last typed reason Slack would not.
 */
const slackConnectedChannelSchema = lazySchema(() =>
  z.strictObject({
    provider: z.literal("slack"),
    state: z.literal("connected"),
    installKey: identifier,
    enabled: z.boolean(),
    handle: slackHandleSchema.nullable(),
    groupId: identifier.nullable(),
    refusal: slackChannelRefusalSchema.nullable(),
  }),
);

/** The environment's live Discord or Teams install, as this bot uses it. */
const installConnectedChannelSchema = lazySchema(() =>
  z.strictObject({
    provider: z.enum(["discord", "teams"]),
    state: z.literal("connected"),
    installKey: identifier,
    enabled: z.boolean(),
  }),
);

/**
 * This bot's own Telegram bot. `handle` is its Telegram username, which
 * Telegram holds; nothing here names or carries its token.
 */
const telegramConnectedChannelSchema = lazySchema(() =>
  z.strictObject({
    provider: z.literal("telegram"),
    state: z.literal("connected"),
    installKey: identifier,
    enabled: z.boolean(),
    handle: z.string().min(1).max(64),
  }),
);

const connectedChannelSchema = lazySchema(() =>
  z.union([
    slackConnectedChannelSchema,
    installConnectedChannelSchema,
    telegramConnectedChannelSchema,
  ]),
);

const botChannelSchema = lazySchema(() =>
  z.union([notConnectedChannelSchema, connectedChannelSchema]),
);
export type BotChannel = z.infer<typeof botChannelSchema>;
export type ConnectedBotChannel = z.infer<typeof connectedChannelSchema>;
export type SlackConnectedChannel = z.infer<typeof slackConnectedChannelSchema>;

const channelList = lazySchema(() =>
  z
    .array(botChannelSchema)
    .max(BOT_CHANNEL_PROVIDERS.length)
    .refine(
      (channels) =>
        new Set(channels.map((channel) => channel.provider)).size ===
        channels.length,
      "one entry per platform",
    ),
);

const channelsAnswer = lazySchema(() =>
  z.object({
    channels: channelList,
    failed: z.array(botChannelProviderSchema).optional(),
    /**
     * Whether the server would take this person's change to the bot's
     * channels. Only a caller that names
     * `CONNECTOR_CHANNELS_MAY_CHANGE_CAPABILITY` is told; absent, only a
     * refused write says so.
     * It is also true for a bot whose computer was removed, where the server
     * lets only turning a channel off through.
     */
    mayChange: z.boolean().optional(),
  }),
);

/** An empty list means no platform is offered for this bot; at most one entry per platform otherwise. */
export const botChannelsResponseSchema = lazySchema(() =>
  channelsAnswer.strict().refine(distinctChannels),
);
/**
 * A variant's keys stay strict: a reader that dropped an unknown key could
 * turn a state this build does not know into one it does.
 */
export const botChannelsResponseReaderSchema = lazySchema(() =>
  channelsAnswer
    .extend({ failed: failedServicesReader(BOT_CHANNEL_PROVIDERS) })
    .refine(distinctChannels),
);
function distinctChannels({
  channels,
  failed,
}: z.infer<typeof channelsAnswer>): boolean {
  return channels.every(({ provider }) => !failed?.includes(provider));
}
export type BotChannelsResponse = z.infer<typeof botChannelsResponseSchema>;

/** Slack: enabling or renaming names the handle; disabling retires it with null. */
const slackChannelWriteSchema = lazySchema(() =>
  connectorBotKeySchema
    .extend({
      provider: z.literal("slack"),
      installKey: identifier,
      enabled: z.boolean(),
      handle: slackHandleSchema.nullable(),
    })
    .refine(
      (write) => write.enabled === (write.handle !== null),
      "an enabled channel names a handle; a disabled one names none",
    ),
);

/** Telegram, and any disable: turning the bot on or off for its install. */
const installChannelWriteSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: z.enum(["discord", "telegram", "teams"]),
    installKey: identifier,
    enabled: z.boolean(),
  }),
);

/**
 * Enabling the bot on Discord names the one channel it answers in, an
 * option's key; the server holds that channel for this bot.
 */
const discordEnableWriteSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: z.literal("discord"),
    installKey: identifier,
    enabled: z.literal(true),
    scopeKey: identifier,
  }),
);

/**
 * Enabling the bot on Teams names the team, then the one channel of it the
 * bot answers in. Other bots can also bind the same channel.
 */
const teamsEnableWriteSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: z.literal("teams"),
    installKey: identifier,
    enabled: z.literal(true),
    teamKey: identifier,
    scopeKey: identifier,
  }),
);

export const botChannelWriteSchema = lazySchema(() =>
  z.union([
    slackChannelWriteSchema,
    discordEnableWriteSchema,
    teamsEnableWriteSchema,
    installChannelWriteSchema.refine(
      (write) => write.provider === "telegram" || !write.enabled,
      "enabling Discord or Teams names its channel",
    ),
  ]),
);
export type BotChannelWrite = z.infer<typeof botChannelWriteSchema>;

/**
 * A write answers only once the platform holds (or has dropped) the bot:
 * for Slack, once Slack holds or has retired the handle.
 */
export const botChannelAnswerSchema = lazySchema(() =>
  z.strictObject({
    channel: z.union([
      slackConnectedChannelSchema.refine(
        (channel) =>
          channel.enabled === (channel.handle !== null) &&
          channel.enabled === (channel.groupId !== null),
        "an answered channel is settled",
      ),
      installConnectedChannelSchema,
      telegramConnectedChannelSchema,
    ]),
  }),
);
export const botChannelAnswerReaderSchema = lazySchema(() =>
  z.object({
    channel: botChannelAnswerSchema.shape.channel,
  }),
);

/** The 409 body of a channel write Slack refused for a known reason. */
export const botChannelRefusalBodySchema = lazySchema(() =>
  z.object({
    code: slackChannelRefusalSchema,
  }),
);

/** The 409 code of a channel write whose install is gone or not the environment's current one. */
export const CONNECTOR_NOT_CONNECTED = "CONNECTOR_NOT_CONNECTED";

/** The 409 codes a versioned write answers when the version it read is no longer current. */
export const CONNECTOR_BOT_SETTINGS_STALE = "CONNECTOR_BOT_SETTINGS_STALE";
export const CONNECTOR_BINDING_STALE = "CONNECTOR_BINDING_STALE";
/** 400: a trigger filter the service doesn't take. `error` is the sentence for the person. */
export const CONNECTOR_FILTER_REFUSED = "CONNECTOR_FILTER_REFUSED";

const unnamedBotChoiceSchema = lazySchema(() =>
  z.strictObject({
    bot: connectorBotKeySchema,
    name: z.string().min(1).max(1_000),
    /** The chosen mascot. Absent when the bot has none this build can read. */
    appearance: chatAppearanceSchema.optional().catch(undefined),
  }),
);
export type ConnectorUnnamedBotChoice = z.infer<typeof unnamedBotChoiceSchema>;

const unnamedBotSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("bot"),
    bot: connectorBotKeySchema,
    name: z.string().min(1).max(1_000),
    /** False for the oldest bot: nobody chose, or the chosen one can't be called. */
    stored: z.boolean(),
    canChange: z.boolean(),
    /** The bots that can be chosen, this one included, the oldest first. */
    choices: z.array(unnamedBotChoiceSchema).max(2_000),
  }),
);
const unnamedNobodySchema = lazySchema(() =>
  z.strictObject({ kind: z.literal("nobody"), canChange: z.boolean() }),
);
const unnamedNoneSchema = lazySchema(() =>
  z.strictObject({ kind: z.literal("none"), canChange: z.boolean() }),
);
/**
 * GET /api/connector-bindings/unnamed-bot. `bot` is named also to a reader who
 * can't open its task. `nobody`: two or more teams use the workspace. `none`:
 * the environment has no bot, so there is nothing to choose.
 */
export const connectorUnnamedBotQuerySchema = lazySchema(() =>
  z.strictObject({
    environmentId: identifier,
    provider: z.literal("linear"),
  }),
);
export const connectorUnnamedBotResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    unnamedBotSchema,
    unnamedNobodySchema,
    unnamedNoneSchema,
  ]),
);
export const connectorUnnamedBotResponseReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    unnamedBotSchema.strip().extend({
      bot: connectorBotKeySchema.strip(),
      choices: z
        .array(
          unnamedBotChoiceSchema
            .strip()
            .extend({ bot: connectorBotKeySchema.strip() }),
        )
        .max(2_000),
    }),
    unnamedNobodySchema.strip(),
    unnamedNoneSchema.strip(),
  ]),
);
export type ConnectorUnnamedBotResponse = z.infer<
  typeof connectorUnnamedBotResponseSchema
>;

/** PUT /api/v3/environments/:environmentId/connectors/linear/unnamed-bot, at authn. */
export const connectorUnnamedBotBodySchema = lazySchema(() =>
  z.strictObject({
    bot: connectorBotKeySchema,
    actionSnapshot: connectorServiceActionSnapshotSchema,
  }),
);
export type ConnectorUnnamedBotBody = z.infer<
  typeof connectorUnnamedBotBodySchema
>;
export const connectorUnnamedBotSavedSchema = lazySchema(() =>
  z.strictObject({ status: z.literal("saved") }),
);
export const connectorUnnamedBotSavedReaderSchema = lazySchema(() =>
  connectorUnnamedBotSavedSchema.strip(),
);

/** A bot has no room for more rules. */
export const CONNECTOR_BINDING_LIMIT = "CONNECTOR_BINDING_LIMIT";

/**
 * `PUT /api/connector-bindings/answers`: a bot says where one trigger's answers
 * go. The server makes one line of it. Null, or nothing but spaces, clears it.
 * It leaves the trigger's version alone, so an open form stays current.
 */
export const connectorTriggerAnswersWriteSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    bindingId: identifier,
    answers: z.string().max(CONNECTOR_TRIGGER_ANSWERS_MAX).nullable(),
  }),
);
export type ConnectorTriggerAnswersWrite = z.infer<
  typeof connectorTriggerAnswersWriteSchema
>;
export const connectorTriggerAnswersResponseSchema = lazySchema(() =>
  z.strictObject({ answers: connectorTriggerAnswersSchema }),
);

/**
 * `GET /api/connector-bindings/received`: what one service sent a bot, newest
 * first. `before` is the last page's `next`.
 */
export const connectorReceivedQuerySchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    environmentId: identifier,
    provider: connectorProviderIdSchema,
    installKey: identifier,
    before: z.string().min(1).max(255).optional(),
  }),
);
export type ConnectorReceivedQuery = z.infer<
  typeof connectorReceivedQuerySchema
>;
const connectorReceivedEventSchema = lazySchema(() =>
  z.strictObject({
    /** The same id is on the message the computer stored for it. */
    deliveryId: identifier,
    at: z.string().datetime({ offset: true }),
    title: z.string().min(1).max(2_048),
    /** What happened, as a trigger names it: "incident.resolved". Absent where
     * a service's events aren't told apart by it, and from an older server. */
    kind: identifier.optional(),
    /** Set on a message about events their bot couldn't be told of in time: how
     * many, and how many of them still need someone. Absent from an older server. */
    missed: z
      .object({
        count: z.number().int().positive(),
        open: z.number().int().nonnegative(),
      })
      .optional(),
    /** The service's own words: "high" and "checkout-api". */
    level: z.string().min(1).max(64).nullable(),
    place: z.string().min(1).max(255).nullable(),
    /** The chat it went to. Absent when this reader can't open it. */
    chatId: identifier.optional(),
  }),
);
export type ConnectorReceivedEvent = z.infer<
  typeof connectorReceivedEventSchema
>;
export const connectorReceivedResponseSchema = lazySchema(() =>
  z.strictObject({
    received: z.array(connectorReceivedEventSchema).max(100),
    /** Null when there is nothing older. */
    next: z.string().min(1).max(255).nullable(),
  }),
);
export const connectorReceivedResponseReaderSchema = lazySchema(() =>
  z.object({
    received: z.array(connectorReceivedEventSchema.strip()).max(100),
    next: connectorReceivedResponseSchema.shape.next,
  }),
);
export type ConnectorReceivedResponse = z.infer<
  typeof connectorReceivedResponseSchema
>;

/** The value at which a count stops: this many or more. */
export const CONNECTOR_COUNT_LIMIT = 1_000;
/** The most scopes one read may ask about. */
export const CONNECTOR_COUNT_SCOPES = 20;

/**
 * `GET /api/connector-bindings/counts`: how much the service saw in each scope.
 * `scopeKey` is repeated in the address, once for each scope, and `level` once
 * for each level.
 */
export const connectorCountsQuerySchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: connectorProviderIdSchema,
    installKey: identifier,
    scopeKeys: z.array(identifier).min(1).max(CONNECTOR_COUNT_SCOPES),
    /**
     * `week` is what was created in the last seven days, `levels` the same by
     * level, `open` what is unresolved now.
     */
    want: z.enum(["week", "levels", "open"]),
    /** Counts only these levels for `week` and `open`. Left out: every level. */
    levels: z.array(identifier).min(1).max(10).optional(),
    /**
     * PagerDuty: a trigger's own services and priorities, as its parameters
     * hold them. Left out: every one. Its levels are its urgencies.
     */
    serviceIds: z.array(identifier).min(1).max(64).optional(),
    priorityIds: z.array(identifier).min(1).max(100).optional(),
  }),
);
export type ConnectorCountsQuery = z.infer<typeof connectorCountsQuerySchema>;

const countSchema = lazySchema(() =>
  z.number().int().min(0).max(CONNECTOR_COUNT_LIMIT),
);
const countNameSchema = lazySchema(() => z.enum(["week", "byLevel", "open"]));
/** A number is null when it wasn't asked for or couldn't be read, never 0. */
const connectorScopeCountsSchema = lazySchema(() =>
  z.strictObject({
    scopeKey: identifier,
    week: countSchema.nullable(),
    byLevel: z.record(identifier, countSchema.nullable()).nullable(),
    open: countSchema.nullable(),
    /**
     * The numbers that are a lower bound, because the service gave no complete
     * count. Left out when every number is complete.
     */
    orMore: z.array(countNameSchema).min(1).max(3).optional(),
  }),
);
export type ConnectorScopeCounts = z.infer<typeof connectorScopeCountsSchema>;
export const connectorCountsResponseSchema = lazySchema(() =>
  z.strictObject({
    counts: z.array(connectorScopeCountsSchema).max(CONNECTOR_COUNT_SCOPES),
  }),
);
/** Reads any number, so a server that counts further loses the app nothing. */
export const connectorCountsResponseReaderSchema = lazySchema(() => {
  const count = z.number().int().min(0).nullable();
  const orMore = z.array(z.unknown()).transform((names) => {
    const known = names.flatMap((name) => {
      const read = countNameSchema.safeParse(name);
      return read.success ? [read.data] : [];
    });
    return known.length === 0 ? undefined : known;
  });
  return z.object({
    counts: z.array(
      z.object({
        scopeKey: identifier,
        week: count,
        byLevel: z.record(identifier, count).nullable(),
        open: count,
        orMore: orMore.optional().catch(undefined),
      }),
    ),
  });
});
export type ConnectorCountsResponse = z.infer<
  typeof connectorCountsResponseSchema
>;

/**
 * One entry of a Sentry trigger's `rules`: an alert rule by its ID, with the
 * name it had when it was chosen, so that a rule deleted since can be named.
 */
export function sentryRuleById(id: string, name: string): string {
  return `id:${id}:${name}`;
}

/**
 * An entry of `rules` as it was saved. One without an `id` is a name typed
 * before rules were saved by ID; one without a `name` carries the ID alone.
 */
export function readSentryRule(entry: string): {
  readonly id: string | null;
  readonly name: string | null;
} {
  const saved = /^id:([^:\s]+)(?::([\s\S]*))?$/.exec(entry);
  return saved === null
    ? { id: null, name: entry }
    : { id: saved[1], name: saved[2] || null };
}

/**
 * What a bot may do in a service without asking. `/api/connector-bindings/
 * standing` reads, allows and ends it, one action at a time.
 */
export const connectorStandingActionSchema = lazySchema(() =>
  z.strictObject({
    provider: connectorProviderIdSchema,
    /** `resolve`, `set_up`, or `tool:<name>` for one of the service's tools. */
    action: identifier,
    /** The account this counts for, where {@link setUpIsPerAccount}. */
    installKey: identifier.optional(),
  }),
);
export type ConnectorStandingAction = z.infer<
  typeof connectorStandingActionSchema
>;
/**
 * The action that lets a bot set itself up in a service: its triggers there,
 * and in Discord the servers it joins.
 */
export const CONNECTOR_SET_UP_ACTION = "set_up";
/**
 * Whether a yes to {@link CONNECTOR_SET_UP_ACTION} counts only for the account
 * it was given for, and so names its `installKey`. Elsewhere it stays whatever
 * is connected.
 */
export function setUpIsPerAccount(provider: ConnectorProviderId): boolean {
  return provider === "pagerduty";
}
/** That action's `label`, for every service. */
export function connectorSetUpLabel(service: string): string {
  return `Set up in ${service}`;
}

export const connectorStandingWriteSchema = lazySchema(() =>
  connectorBotKeySchema.extend(connectorStandingActionSchema.shape),
);
export type ConnectorStandingWrite = z.infer<
  typeof connectorStandingWriteSchema
>;

const connectorStandingRowSchema = lazySchema(() =>
  connectorStandingActionSchema.extend({
    /** Such as "Resolve issues in Sentry". The server writes it. */
    label: z.string().min(1).max(255),
    /**
     * The account ID of who allowed it, which the app turns into a name. Null
     * when it is no longer known.
     */
    allowedBy: identifier.nullable(),
  }),
);
export type ConnectorStandingRow = z.infer<typeof connectorStandingRowSchema>;
export const connectorStandingListResponseSchema = lazySchema(() =>
  z.strictObject({ standing: z.array(connectorStandingRowSchema).max(1_000) }),
);
/** Leaves out a row this build can't read, such as one of a service added later. */
export const connectorStandingListResponseReaderSchema = lazySchema(() => {
  const row = connectorStandingRowSchema.strip();
  return z.object({
    standing: z.array(z.unknown()).transform((rows) =>
      rows.flatMap((entry) => {
        const read = row.safeParse(entry);
        return read.success ? [read.data] : [];
      }),
    ),
  });
});
/** `PUT` answers the row as the list shows it. */
export const connectorStandingAnswerSchema = lazySchema(() =>
  z.strictObject({ row: connectorStandingRowSchema }),
);
export const connectorStandingAnswerReaderSchema = lazySchema(() =>
  z.object({ row: connectorStandingRowSchema.strip() }),
);

/** `GET /api/connector-bindings/bots`: the bots this person may change. */
export const connectorBotListQuerySchema = lazySchema(() =>
  z.strictObject({ environmentId: identifier }),
);
const connectorEditableBotSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    title: z.string().min(1).max(1_000),
    /** The mascot its owner chose; absent draws the one the chat id gives. */
    appearance: chatAppearanceSchema.optional(),
    taskTitle: z.string().max(1_000),
  }),
);
export type ConnectorEditableBot = z.infer<typeof connectorEditableBotSchema>;
export const connectorBotListResponseSchema = lazySchema(() =>
  z.strictObject({ bots: z.array(connectorEditableBotSchema).max(2_000) }),
);
export const connectorBotListResponseReaderSchema = lazySchema(() =>
  z.object({
    bots: z.array(
      connectorEditableBotSchema.strip().extend({
        appearance: chatAppearanceSchema.optional().catch(undefined),
      }),
    ),
  }),
);
