import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorProviderIdSchema } from "./connector-bindings";

export const connectorBotAudienceSchema = lazySchema(() =>
  z.enum(["bot_access", "environment"]),
);

/** Who may message a bot, as it is stored and saved. */
export const connectorBotWhoCanMessageSchema = lazySchema(() =>
  z.enum(["bot_access", "environment", "anyone"]),
);
export type ConnectorBotWhoCanMessage = z.infer<
  typeof connectorBotWhoCanMessageSchema
>;

const identifier = lazySchema(() => z.string().min(1).max(255));
const version = lazySchema(() =>
  z.string().datetime({ offset: true }).nullable(),
);

export const connectorBotAudienceQuerySchema = lazySchema(() =>
  z.strictObject({
    taskId: identifier,
    botOwnerKey: identifier,
    botChatId: identifier,
  }),
);
export type ConnectorBotAudienceQuery = z.infer<
  typeof connectorBotAudienceQuerySchema
>;

/**
 * `whoCanMessage` is the stored choice. `audience` answers "environment" for
 * "anyone", for an app that does not know that choice; a server that does not
 * know it sends no `whoCanMessage`.
 */
export const connectorBotAudienceResponseSchema = lazySchema(() =>
  z.strictObject({
    audience: connectorBotAudienceSchema,
    whoCanMessage: connectorBotWhoCanMessageSchema.optional(),
    updatedAt: version,
  }),
);
/** Strip additive fields when reading the unversioned session response. */
export const connectorBotAudienceResponseReaderSchema = lazySchema(() =>
  z.object({
    audience: connectorBotAudienceSchema,
    whoCanMessage: connectorBotWhoCanMessageSchema.optional(),
    updatedAt: version,
  }),
);
export type ConnectorBotAudienceResponse = z.infer<
  typeof connectorBotAudienceResponseSchema
>;

export const connectorBotAudienceWriteSchema = lazySchema(() =>
  connectorBotAudienceQuerySchema.extend({
    audience: connectorBotWhoCanMessageSchema,
    updatedAt: version,
  }),
);
export type ConnectorBotAudienceWrite = z.infer<
  typeof connectorBotAudienceWriteSchema
>;

/**
 * Whom a bot helps in one service. `anyone`: the bot decides. `approved`: only
 * people its team said yes to. Every message reaches the bot either way.
 */
export const connectorServiceAudienceSchema = lazySchema(() =>
  z.enum(["anyone", "approved"]),
);
export type ConnectorServiceAudience = z.infer<
  typeof connectorServiceAudienceSchema
>;

/** With `provider`, the same route reads and saves one service's choice. An older server refuses it. */
export const connectorServiceAudienceQuerySchema = lazySchema(() =>
  connectorBotAudienceQuerySchema.extend({
    provider: connectorProviderIdSchema,
  }),
);
export type ConnectorServiceAudienceQuery = z.infer<
  typeof connectorServiceAudienceQuerySchema
>;

/** `updatedAt` is null while nobody chose for this service. */
export const connectorServiceAudienceResponseSchema = lazySchema(() =>
  z.strictObject({
    audience: connectorServiceAudienceSchema,
    updatedAt: version,
  }),
);
export const connectorServiceAudienceResponseReaderSchema = lazySchema(() =>
  z.object({
    audience: connectorServiceAudienceSchema,
    updatedAt: version,
  }),
);
export type ConnectorServiceAudienceResponse = z.infer<
  typeof connectorServiceAudienceResponseSchema
>;

export const connectorServiceAudienceWriteSchema = lazySchema(() =>
  connectorServiceAudienceQuerySchema.extend({
    audience: connectorServiceAudienceSchema,
    updatedAt: version,
  }),
);
export type ConnectorServiceAudienceWrite = z.infer<
  typeof connectorServiceAudienceWriteSchema
>;
