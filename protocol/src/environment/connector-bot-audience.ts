import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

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
