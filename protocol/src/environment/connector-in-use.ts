import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorProviderIdSchema } from "@traycer/protocol/environment/connector-bindings";
import { connectorBotKeySchema } from "@traycer/protocol/environment/connector-bot-settings";

const identifier = lazySchema(() => z.string().min(1).max(255));

/**
 * `GET /api/connector-bindings/in-use`: what an archive takes out of a bot.
 * Without `botChatId` it is what reaches every bot of that owner in the task,
 * which is how a computer asks before it archives by itself. Only the second
 * counts a choice of repositories on GitHub, which stays with an archived bot.
 * A failed read says nothing about any bot; it is never an empty answer.
 */
export const connectorInUseQuerySchema = lazySchema(() =>
  connectorBotKeySchema.extend({ botChatId: identifier.optional() }),
);
export type ConnectorInUseQuery = z.infer<typeof connectorInUseQuerySchema>;

const inUseItemSchema = lazySchema(() =>
  z.strictObject({
    botChatId: identifier,
    provider: connectorProviderIdSchema,
    /** Null for a channel, which is a setting and not a rule. */
    bindingId: identifier.nullable(),
    name: z.string().min(1).max(255),
    kind: z.enum(["channel", "trigger"]),
    /** Set on the line of the bot's own app in Jira. Removing it takes the
     * app, and every trigger on it, with the bot. */
    ownApp: z.literal(true).optional(),
    /** The username of the bot's own Telegram bot, which nothing here deletes. */
    stays: identifier.optional(),
  }),
);
export type ConnectorInUseItem = z.infer<typeof inUseItemSchema>;

export const connectorInUseResponseSchema = lazySchema(() =>
  z.strictObject({ items: z.array(inUseItemSchema).max(5_000) }),
);
export const connectorInUseResponseReaderSchema = lazySchema(() =>
  z.object({ items: z.array(inUseItemSchema.strip()).max(5_000) }),
);

/**
 * `POST /api/connector-bindings/in-use/remove`: takes the listed items and no
 * others from the bot. An item that is already gone counts as removed, so the
 * same call can be sent again after a failure. 204 once all are gone, except a
 * choice of repositories on GitHub, which stays.
 */
export const connectorInUseRemoveSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    items: z
      .array(
        inUseItemSchema.pick({ provider: true, bindingId: true, kind: true }),
      )
      .min(1)
      .max(1_000),
  }),
);
export type ConnectorInUseRemove = z.infer<typeof connectorInUseRemoveSchema>;
