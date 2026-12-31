import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  connectorBotKeySchema,
  type ConnectorBotKey,
} from "./connector-bot-settings";
import {
  CONNECTOR_PROVIDER_IDS,
  failedServicesReader,
  connectorProviderIdSchema,
  type ConnectorProviderId,
} from "./connector-bindings";

/**
 * What a bot's chat services say beyond the channel list, whose released
 * readers take no new key: `GET /api/connector-bindings/chat-services`. With a
 * bot's key it answers for that bot. With `taskId` alone it answers for every
 * bot of the task the person can see, which "Needs you" reads for
 * `permissions`, `removed`, `approved` and a `waiting` that was turned down. A
 * server without the route answers 404: the rows draw from the list alone.
 */

const label = lazySchema(() => z.string().min(1).max(512));
const httpsUrl = lazySchema(() => z.url({ protocol: /^https$/ }).max(2_048));
const count = lazySchema(() => z.number().int().nonnegative());

/**
 * What the admins decide about: Traycer in the workspace, this bot as the
 * workspace's first ("Waiting for approval of @Reviewer"), or this bot where
 * they approve every one ("Waiting for approval").
 */
const waitingFor = lazySchema(() => z.enum(["workspace", "first_bot", "bot"]));

const chatServiceWaitingSchema = lazySchema(() =>
  z.strictObject({
    for: waitingFor,
    /** A person said, or the service told us, that it was turned down. */
    turnedDown: z.boolean(),
  }),
);

/**
 * One chat service, whether the bot is in it or not. Every fact is this
 * bot's, except those of the connection to the service: `account`,
 * `whoCanConnect`, `organisationWide`, and mostly `reconnect`.
 */
export const chatServiceSchema = lazySchema(() =>
  z.strictObject({
    provider: connectorProviderIdSchema,
    /**
     * False when the asking person may not change what the bot's environment is
     * connected to: every write is refused. Absent when they may.
     */
    canEdit: z.boolean().optional(),
    /** The workspace's or organization's name. Null when none is connected. */
    account: label.nullable(),
    /**
     * "Connect Slack again": who connected it left the team, or a person has to
     * connect it again before this bot can be added.
     */
    reconnect: z.boolean(),
    /**
     * Someone who can connect it, when the asking person can't, also while it is
     * connected: "Dana Reed can connect Slack". Null when they can, or nobody is
     * known. Somebody who only sees the bot is told no account, and so nobody
     * once it is connected.
     */
    whoCanConnect: label.nullable(),
    /** The install covers a whole organisation, which isn't supported. */
    organisationWide: z.boolean(),
    waiting: chatServiceWaitingSchema.nullable(),
    /**
     * The admins said yes to what this bot asked for, and a person has to go
     * on: add the bot, now that Traycer is in the workspace (`workspace`), or
     * put the approved bot into a team (`bot`). Missing or null: nothing to do.
     */
    approved: z.enum(["workspace", "bot"]).nullable().optional(),
    /**
     * The bot needs new permissions: the service refused them (`refused`), they
     * have to be asked for (`needs_request`), or that is done (`requested`).
     */
    permissions: z.enum(["refused", "needs_request", "requested"]).nullable(),
    /**
     * True when the service's admin turned the new permissions down;
     * `permissions` stays `needs_request`. Absent otherwise.
     */
    permissionsTurnedDown: z.boolean().optional(),
    /** The service holds back this workspace's messages since then. */
    pausedSince: z.string().datetime({ offset: true }).nullable(),
    /** Someone removed the bot in the service. */
    removed: z.boolean(),
    /** What Copy request copies in the row's present state, word for word. */
    requestText: z.string().min(1).max(4_000).nullable(),
    /** The places the bot is in and the threads it follows. */
    channels: count,
    threads: count,
    /**
     * The names of the places where it hears everything, as shown ("#eng").
     * Empty for one the service gave no name.
     */
    everything: z.array(z.string().max(512)).max(1_000),
  }),
);
export type ChatService = z.infer<typeof chatServiceSchema>;

const botOfTaskSchema = lazySchema(() =>
  connectorBotKeySchema.omit({ taskId: true }),
);

function distinctServices({
  services,
  failed,
}: {
  services: ChatService[];
  failed?: ConnectorProviderId[];
}): boolean {
  return services.every(({ provider }) => !failed?.includes(provider));
}

export const chatServicesResponseSchema = lazySchema(() =>
  z.strictObject({
    bots: z.array(
      botOfTaskSchema
        .extend({
          services: z.array(chatServiceSchema).max(32),
          failed: z.array(connectorProviderIdSchema).optional(),
        })
        .refine(distinctServices),
    ),
  }),
);

const chatServiceReaderSchema = lazySchema(() =>
  chatServiceSchema.strip().extend({
    waiting: chatServiceWaitingSchema.strip().nullable(),
    // A name this app cannot read costs only itself.
    everything: z.array(z.string().catch("")),
  }),
);
/**
 * Strips additive fields, and leaves out a service this app cannot read: its
 * row draws from the channel list.
 */
export const chatServicesResponseReaderSchema = lazySchema(() =>
  z.object({
    bots: z.array(
      botOfTaskSchema
        .strip()
        .extend({
          failed: failedServicesReader(CONNECTOR_PROVIDER_IDS),
          services: z.array(z.unknown()).transform((services) =>
            services.flatMap((service) => {
              const parsed = chatServiceReaderSchema.safeParse(service);
              return parsed.success ? [parsed.data] : [];
            }),
          ),
        })
        .refine(distinctServices),
    ),
  }),
);
export type ChatServicesOfBot = z.infer<
  typeof chatServicesResponseReaderSchema
>["bots"][number];

/** One bot's services, or none when the answer does not name it. */
export function chatServicesOf(
  bots: readonly ChatServicesOfBot[],
  bot: ConnectorBotKey,
): readonly ChatService[] {
  return chatServicesEntryOf(bots, bot)?.services ?? [];
}

export function chatServicesEntryOf(
  bots: readonly ChatServicesOfBot[],
  bot: ConnectorBotKey,
): ChatServicesOfBot | undefined {
  return bots.find(
    (entry) =>
      entry.botOwnerKey === bot.botOwnerKey &&
      entry.botChatId === bot.botChatId,
  );
}

const waitingBotSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: connectorProviderIdSchema,
    title: z.string().min(1).max(1_000),
    for: waitingFor,
    /** Whether the person may end its wait. */
    canEdit: z.boolean(),
  }),
);
export type WaitingBot = z.infer<typeof waitingBotSchema>;
const waitingBotReaderSchema = lazySchema(() =>
  waitingBotSchema.strip().extend({ for: waitingFor.catch("bot") }),
);

/**
 * The same route with `environmentId` alone: every bot of the environment that
 * waits for a service's admins and that the person may see, for the service's
 * row in Settings. One that was turned down no longer waits.
 */
export const waitingBotsResponseSchema = lazySchema(() =>
  z.strictObject({ bots: z.array(waitingBotSchema) }),
);

/**
 * Strips additive fields, and leaves out a bot this app cannot read. One that
 * waits for something this app does not know stays, as waiting for itself: it
 * is still named, and ending the workspace's wait does not touch it.
 */
export const waitingBotsResponseReaderSchema = lazySchema(() =>
  z.object({
    bots: z.array(z.unknown()).transform((bots) =>
      bots.flatMap((bot) => {
        const parsed = waitingBotReaderSchema.safeParse(bot);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
  }),
);

/**
 * `PUT` on the same route: the row's own buttons that no other route has.
 *
 * - `turned_down`: "It was turned down" on a row that waits for admins.
 * - `permissions`: "Allow new permissions", "Request new permissions". The
 *   answer's `openUrl` is the service's page for the person who pressed, or
 *   null when the server asked by itself.
 * - `dismiss`: ✕ on any row that is remembered without an install: the bot was
 *   removed in the service, the request was turned down or still waits for the
 *   workspace's admins, or the install covers a whole organisation.
 */
export const chatServiceWriteSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: connectorProviderIdSchema,
    action: z.enum(["turned_down", "permissions", "dismiss"]),
  }),
);
export type ChatServiceWrite = z.infer<typeof chatServiceWriteSchema>;

/** The service as it is after the press. */
export const chatServiceAnswerSchema = lazySchema(() =>
  z.strictObject({
    service: chatServiceSchema,
    openUrl: httpsUrl.nullable(),
  }),
);
export const chatServiceAnswerReaderSchema = lazySchema(() =>
  z.object({
    service: chatServiceReaderSchema,
    openUrl: httpsUrl.nullable(),
  }),
);
export type ChatServiceAnswer = z.infer<typeof chatServiceAnswerReaderSchema>;
