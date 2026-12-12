import { z } from "zod";
import {
  connectorBindingSchema,
  connectorProviderIdSchema,
} from "./connector-bindings";

/**
 * The user-session bot settings routes of traycer-server
 * (`/api/connector-bindings/**`). A client names a bot only by its full key;
 * the server resolves the bot's current environment itself, so no request
 * here carries an environment id. Server serializers are strict; readers
 * project the known fields of an answer that may gain more.
 */

const identifier = z.string().min(1).max(255);

export const connectorBotKeySchema = z.strictObject({
  taskId: identifier,
  botOwnerKey: identifier,
  botChatId: identifier,
});
export type ConnectorBotKey = z.infer<typeof connectorBotKeySchema>;

export const connectorBindingOptionsQuerySchema = connectorBotKeySchema.extend({
  provider: connectorProviderIdSchema,
  installKey: identifier,
  scopeKind: identifier,
  cursor: z.string().min(1).max(2_048).optional(),
});
export type ConnectorBindingOptionsQuery = z.infer<
  typeof connectorBindingOptionsQuerySchema
>;

const connectorBindingOptionSchema = z.strictObject({
  key: identifier,
  label: z.string().max(255),
});
export const connectorBindingOptionsResponseSchema = z.strictObject({
  options: z.array(connectorBindingOptionSchema).max(1_000),
  nextCursor: z.string().min(1).max(2_048).nullable(),
});
export const connectorBindingOptionsResponseReaderSchema =
  connectorBindingOptionsResponseSchema.strip().extend({
    options: z.array(connectorBindingOptionSchema.strip()).max(1_000),
  });
export type ConnectorBindingOptionsResponse = z.infer<
  typeof connectorBindingOptionsResponseSchema
>;

/** A binding as a client writes it: the server fills the environment. */
export const connectorBindingWriteSchema = connectorBindingSchema.omit({
  environmentId: true,
});
export type ConnectorBindingWrite = z.infer<typeof connectorBindingWriteSchema>;

/** A binding as a client reads it; the server may add the resolved environment. */
const connectorBindingReaderSchema = connectorBindingWriteSchema.strip();
export type ConnectorBindingRead = z.infer<typeof connectorBindingReaderSchema>;

export const connectorBindingListResponseReaderSchema = z.object({
  bindings: z.array(connectorBindingReaderSchema).max(1_000),
});
export const connectorBindingAnswerReaderSchema = z.object({
  binding: connectorBindingReaderSchema,
});

export const connectorBindingRemoveQuerySchema = connectorBotKeySchema.extend({
  bindingId: identifier,
});
export type ConnectorBindingRemoveQuery = z.infer<
  typeof connectorBindingRemoveQuerySchema
>;

/** Why Slack would not create or rename a bot's handle. */
export const SLACK_CHANNEL_REFUSALS = [
  "paid_plan_required",
  "admin_usergroups_required",
  "handle_taken",
] as const;
export const slackChannelRefusalSchema = z.enum(SLACK_CHANNEL_REFUSALS);
export type SlackChannelRefusal = z.infer<typeof slackChannelRefusalSchema>;

/**
 * A handle the server accepts for a bot; Slack may still refuse one. The
 * `traycer-retired-` prefix names handles the server has retired.
 */
export const slackHandleSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "not a Slack handle")
  .refine(
    (handle) => !handle.startsWith("traycer-retired-"),
    "a retired handle",
  );

/** Slack is offered here, but the bot's environment has no live install. */
const slackNotConnectedChannelSchema = z.strictObject({
  provider: z.literal("slack"),
  state: z.literal("not_connected"),
});

/**
 * The environment's one live Slack install, as this bot uses it. While
 * `enabled`, `handle` and `groupId` name the handle Slack holds; both are
 * null otherwise. `refusal` is the last typed reason Slack would not.
 */
const slackConnectedChannelSchema = z.strictObject({
  provider: z.literal("slack"),
  state: z.literal("connected"),
  installKey: identifier,
  enabled: z.boolean(),
  handle: slackHandleSchema.nullable(),
  groupId: identifier.nullable(),
  refusal: slackChannelRefusalSchema.nullable(),
});

export const slackBotChannelSchema = z.discriminatedUnion("state", [
  slackNotConnectedChannelSchema,
  slackConnectedChannelSchema,
]);
export type SlackBotChannel = z.infer<typeof slackBotChannelSchema>;
export type SlackConnectedChannel = z.infer<typeof slackConnectedChannelSchema>;

/** An empty list means Slack is not offered for this bot; at most one entry otherwise. */
export const botChannelsResponseSchema = z.strictObject({
  channels: z.array(slackBotChannelSchema).max(1),
});
/**
 * A variant's keys stay strict: a reader that dropped an unknown key could
 * turn a state this build does not know into one it does.
 */
export const botChannelsResponseReaderSchema = z.object({
  channels: z.array(slackBotChannelSchema).max(1),
});
export type BotChannelsResponse = z.infer<typeof botChannelsResponseSchema>;

/** Enabling or renaming names the handle; disabling retires it with null. */
export const botChannelWriteSchema = connectorBotKeySchema
  .extend({
    provider: z.literal("slack"),
    installKey: identifier,
    enabled: z.boolean(),
    handle: slackHandleSchema.nullable(),
  })
  .refine(
    (write) => write.enabled === (write.handle !== null),
    "an enabled channel names a handle; a disabled one names none",
  );
export type BotChannelWrite = z.infer<typeof botChannelWriteSchema>;

/** A write answers only once Slack holds (or has retired) the handle. */
export const botChannelAnswerSchema = z.strictObject({
  channel: slackConnectedChannelSchema.refine(
    (channel) =>
      channel.enabled === (channel.handle !== null) &&
      channel.enabled === (channel.groupId !== null),
    "an answered channel is settled",
  ),
});
export const botChannelAnswerReaderSchema = z.object({
  channel: botChannelAnswerSchema.shape.channel,
});

/** The 409 body of a channel write Slack refused for a known reason. */
export const botChannelRefusalBodySchema = z.object({
  code: slackChannelRefusalSchema,
});

/** The 409 code of a channel write whose install is gone or not the environment's current one. */
export const CONNECTOR_NOT_CONNECTED = "CONNECTOR_NOT_CONNECTED";

/** The 409 codes a versioned write answers when the version it read is no longer current. */
export const CONNECTOR_BOT_SETTINGS_STALE = "CONNECTOR_BOT_SETTINGS_STALE";
export const CONNECTOR_BINDING_STALE = "CONNECTOR_BINDING_STALE";
