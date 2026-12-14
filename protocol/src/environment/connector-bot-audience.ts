import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const connectorBotAudienceSchema = lazySchema(() =>
  z.enum(["bot_access", "environment"]),
);
export type ConnectorBotAudience = z.infer<typeof connectorBotAudienceSchema>;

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

export const connectorBotAudienceResponseSchema = lazySchema(() =>
  z.strictObject({
    audience: connectorBotAudienceSchema,
    updatedAt: version,
  }),
);
/** Strip additive fields when reading the unversioned session response. */
export const connectorBotAudienceResponseReaderSchema = lazySchema(() =>
  z.object({
    audience: connectorBotAudienceSchema,
    updatedAt: version,
  }),
);
export type ConnectorBotAudienceResponse = z.infer<
  typeof connectorBotAudienceResponseSchema
>;

export const connectorBotAudienceWriteSchema = lazySchema(() =>
  connectorBotAudienceQuerySchema.extend({
    audience: connectorBotAudienceSchema,
    updatedAt: version,
  }),
);
export type ConnectorBotAudienceWrite = z.infer<
  typeof connectorBotAudienceWriteSchema
>;
