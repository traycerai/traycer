import { z } from "zod";
import { connectorServiceActionSnapshotSchema } from "./connector-installs";
import { triggerInstallSnapshotSchema } from "./connector-trigger-descriptors";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";
import {
  connectorBindingSchema,
  connectorProviderIdSchema,
  triggerProposalRuleSchema,
} from "./connector-bindings";

/**
 * The user-session bot settings routes of traycer-server
 * (`/api/connector-bindings/**`). A client names a bot only by its full key;
 * the server resolves the bot's current environment itself, so no request
 * here carries an environment id. Server serializers are strict; readers
 * project the known fields of an answer that may gain more.
 */

const identifier = lazySchema(() => z.string().min(1).max(255));

export const connectorBotKeySchema = lazySchema(() =>
  z.strictObject({
    taskId: identifier,
    botOwnerKey: identifier,
    botChatId: identifier,
  }),
);
export type ConnectorBotKey = z.infer<typeof connectorBotKeySchema>;

const proposalRef = lazySchema(() => z.string().trim().min(1).max(64));

export const connectorBindingListQuerySchema = lazySchema(() =>
  connectorBotKeySchema.extend({ proposalRef: proposalRef.optional() }),
);

/** Allow names the card and the install the person selected. The server owns origin. */
export const connectorBindingAllowRequestSchema = lazySchema(() =>
  connectorBotKeySchema
    .extend({
      proposalRef,
      installKey: identifier,
      installSnapshot: triggerInstallSnapshotSchema,
      ...triggerProposalRuleSchema.shape,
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

const connectorBindingOptionSchema = lazySchema(() =>
  z.strictObject({
    key: identifier,
    label: z.string().max(255),
  }),
);
export const connectorBindingOptionsResponseSchema = lazySchema(() =>
  z.strictObject({
    options: z.array(connectorBindingOptionSchema).max(1_000),
    nextCursor: z.string().min(1).max(2_048).nullable(),
    /** The saved Teams or Discord destination, only on the page that lists it. */
    selectedScopeKey: identifier.optional(),
  }),
);
export const connectorBindingOptionsResponseReaderSchema = lazySchema(() =>
  connectorBindingOptionsResponseSchema.strip().extend({
    options: z.array(connectorBindingOptionSchema.strip()).max(1_000),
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
  }),
);
export type ConnectorBindingDetails = z.infer<
  typeof connectorBindingDetailsReaderSchema
>;

/** Only an explicit unseen decision lets a reopened card offer Allow. */
const proposalDecisionSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({ state: z.literal("unseen") }),
    z.object({ state: z.literal("removed") }),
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

/** An empty list means no platform is offered for this bot; at most one entry per platform otherwise. */
export const botChannelsResponseSchema = lazySchema(() =>
  z.strictObject({
    channels: channelList,
  }),
);
/**
 * A variant's keys stay strict: a reader that dropped an unknown key could
 * turn a state this build does not know into one it does.
 */
export const botChannelsResponseReaderSchema = lazySchema(() =>
  z.object({
    channels: channelList,
  }),
);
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

/**
 * `POST /api/connector-bindings/channels/telegram/claim` answers the link
 * that asks Telegram to make this bot its own Telegram bot; the person
 * confirms in Telegram. Only a Telegram link is followed.
 */
export const botTelegramClaimAnswerSchema = lazySchema(() =>
  z.strictObject({
    url: z.url({ protocol: /^https$/, hostname: /^t\.me$/ }).max(2_048),
  }),
);
export const botTelegramClaimAnswerReaderSchema = lazySchema(() =>
  z.object({
    url: botTelegramClaimAnswerSchema.shape.url,
  }),
);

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
      /** Absent from a server that doesn't list them yet. */
      choices: z
        .array(
          unnamedBotChoiceSchema
            .strip()
            .extend({ bot: connectorBotKeySchema.strip() }),
        )
        .optional(),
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
