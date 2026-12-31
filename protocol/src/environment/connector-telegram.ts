import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorBotActivitySchema } from "@traycer/protocol/environment/connector-bindings";
import { connectorBotKeySchema } from "@traycer/protocol/environment/connector-bot-settings";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";

/**
 * A bot's own Telegram bot. Served beside the channels list, never inside it:
 * an app that does not know these routes keeps reading the list it knows,
 * where a bot is connected, on or off, or not connected. A server without them
 * answers 404. Server serializers are strict; readers project the known fields.
 */

const uuid = lazySchema(() => z.string().uuid());
/** Milliseconds since 1970, by the server's clock. */
const instant = lazySchema(() => z.number().int().nonnegative());
const telegramUrl = lazySchema(() =>
  z.url({ protocol: /^https$/, hostname: /^t\.me$/ }).max(2_048),
);
/** Without the `@`. */
const telegramUsername = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9_]{5,32}$/),
);
/** What Connect in Traycer's address ends with, handed out by the Telegram bot. */
export const telegramTicketSchema = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
);

const noneSchema = lazySchema(() =>
  z.strictObject({ kind: z.literal("none") }),
);
/** Someone pressed Telegram and nobody pressed Create there yet. */
const waitingSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("waiting"),
    setupId: uuid,
    endsAt: instant,
    startedByMe: z.boolean(),
    startedByName: z.string().min(1).max(256),
  }),
);
const ranOutSchema = lazySchema(() =>
  z.strictObject({ kind: z.literal("ran_out"), setupId: uuid }),
);
/** Telegram made the bot, and connecting it failed. */
const unfinishedSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("unfinished"),
    setupId: uuid,
    username: telegramUsername,
  }),
);
const connectedSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("connected"),
    installKey: uuid,
    /** This connection, for Remove. Connecting a bot again gives another. */
    connectionId: uuid,
    username: telegramUsername,
    enabled: z.boolean(),
    openLink: telegramUrl,
    /** The names of the groups the bot is in, as Telegram last gave them. */
    groups: z.array(z.string().min(1).max(256)),
  }),
);
/** Its owner deleted the bot in Telegram. */
const goneSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("gone"),
    installKey: uuid,
    username: telegramUsername,
  }),
);

export const telegramStateSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    noneSchema,
    waitingSchema,
    ranOutSchema,
    unfinishedSchema,
    connectedSchema,
    goneSchema,
  ]),
);
export type TelegramState = z.infer<typeof telegramStateSchema>;
const telegramStateReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    noneSchema.strip(),
    waitingSchema.strip(),
    ranOutSchema.strip(),
    unfinishedSchema.strip(),
    connectedSchema.strip(),
    goneSchema.strip(),
  ]),
);

/** Its privacy mode is on in Telegram; `groups/enable` turns it off. */
const cannotReadGroupsSchema = lazySchema(() =>
  z.strictObject({ kind: z.literal("cannot_read_groups") }),
);
/** The groups it joined before it could read them, which must add it again. */
const rejoinGroupsSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("rejoin_groups"),
    count: z.number().int().positive(),
  }),
);
const telegramNoticeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [cannotReadGroupsSchema, rejoinGroupsSchema]),
);
export type TelegramNotice = z.infer<typeof telegramNoticeSchema>;
const telegramNoticeReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    cannotReadGroupsSchema.strip(),
    rejoinGroupsSchema.strip(),
  ]),
);

/**
 * GET `channels/telegram`, which takes the bot's key. A person who can't edit
 * the bot reads only `none` or `connected`. Only `connected` has notices.
 */
export const telegramChannelResponseSchema = lazySchema(() =>
  z.strictObject({
    canEdit: z.boolean(),
    state: telegramStateSchema,
    notices: z.array(telegramNoticeSchema),
  }),
);
export const telegramChannelResponseReaderSchema = lazySchema(() =>
  z.object({
    canEdit: z.boolean(),
    state: telegramStateReaderSchema,
    notices: z.array(telegramNoticeReaderSchema),
  }),
);
export type TelegramChannelResponse = z.infer<
  typeof telegramChannelResponseSchema
>;

/** POST `cancel`, `finish`, `dismiss` and `remove`: the bot's state after it. */
export const telegramStateAnswerSchema = lazySchema(() =>
  z.strictObject({ state: telegramStateSchema }),
);
export const telegramStateAnswerReaderSchema = lazySchema(() =>
  z.object({ state: telegramStateReaderSchema }),
);
export type TelegramStateAnswer = z.infer<typeof telegramStateAnswerSchema>;

/** POST `groups/enable`. */
export const telegramGroupsAnswerSchema = lazySchema(() =>
  z.strictObject({
    state: telegramStateSchema,
    notices: z.array(telegramNoticeSchema),
  }),
);
export const telegramGroupsAnswerReaderSchema = lazySchema(() =>
  z.object({
    state: telegramStateReaderSchema,
    notices: z.array(telegramNoticeReaderSchema),
  }),
);
export type TelegramGroupsAnswer = z.infer<typeof telegramGroupsAnswerSchema>;

/**
 * POST `claim`. `person`, the default, is a code for whoever presses it in the
 * app and records them; `plain` is for Copy link and records nobody.
 * `overLimit` is Try anyway, past TELEGRAM_BOT_LIMIT.
 */
export const telegramClaimRequestSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    kind: z.enum(["person", "plain"]).optional(),
    overLimit: z.boolean().optional(),
  }),
);
export type TelegramClaimRequest = z.infer<typeof telegramClaimRequestSchema>;
export const telegramClaimAnswerSchema = lazySchema(() =>
  z.strictObject({
    url: telegramUrl,
    setupId: uuid,
    codeEndsAt: instant,
    setupEndsAt: instant,
  }),
);
export const telegramClaimAnswerReaderSchema = lazySchema(() =>
  telegramClaimAnswerSchema.strip(),
);
export type TelegramClaimAnswer = z.infer<typeof telegramClaimAnswerSchema>;

/** The 409 codes of a claim that made no code. */
export const TELEGRAM_BOT_LIMIT = "TELEGRAM_BOT_LIMIT";
export const TELEGRAM_ALREADY_CONNECTED = "ALREADY_CONNECTED";
/** The 409 body of TELEGRAM_BOT_LIMIT: how many the person has made. */
export const telegramBotLimitBodySchema = lazySchema(() =>
  z.object({
    code: z.literal(TELEGRAM_BOT_LIMIT),
    details: z.object({ count: z.number().int().positive() }),
  }),
);

/** POST `cancel` and `finish`. */
export const telegramSetupRequestSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ setupId: uuid }),
);
export type TelegramSetupRequest = z.infer<typeof telegramSetupRequestSchema>;

/** POST `remove`: the connection the person saw. A 409 means another is there
 * now. */
export const telegramRemoveRequestSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ connectionId: uuid }),
);
export type TelegramRemoveRequest = z.infer<typeof telegramRemoveRequestSchema>;

/** POST `groups/enable`. */
export const telegramInstallRequestSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ installKey: uuid }),
);
export type TelegramInstallRequest = z.infer<
  typeof telegramInstallRequestSchema
>;

/** POST `dismiss`: the setup that ended, or the bot that is gone. */
export const telegramDismissRequestSchema = lazySchema(() =>
  z.union([telegramSetupRequestSchema, telegramInstallRequestSchema]),
);
export type TelegramDismissRequest = z.infer<
  typeof telegramDismissRequestSchema
>;

/** POST `attach`: the bot a ticket's Telegram bot is for. */
export const telegramAttachRequestSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ ticket: telegramTicketSchema }),
);
export type TelegramAttachRequest = z.infer<typeof telegramAttachRequestSchema>;
/** The link to Start in Traycer's own Telegram bot, which finishes it. */
export const telegramAttachAnswerSchema = lazySchema(() =>
  z.strictObject({ url: telegramUrl }),
);
export const telegramAttachAnswerReaderSchema = lazySchema(() =>
  telegramAttachAnswerSchema.strip(),
);
export type TelegramAttachAnswer = z.infer<typeof telegramAttachAnswerSchema>;

/** authn's POST `/api/connector-installs/telegram/person-link/start`. */
export const telegramPersonLinkAnswerReaderSchema = lazySchema(() =>
  z.object({ url: telegramUrl }),
);

/** A bot the person can edit that has no Telegram bot. */
const telegramChoiceSchema = lazySchema(() =>
  z.strictObject({
    bot: connectorBotKeySchema,
    botName: z.string().min(1).max(500),
    taskName: z.string().max(500),
    /** The bot's mascot, left out when none was chosen. */
    appearance: chatAppearanceSchema.optional(),
  }),
);
export type TelegramChoice = z.infer<typeof telegramChoiceSchema>;
const telegramChoiceReaderSchema = lazySchema(() =>
  telegramChoiceSchema
    .extend({
      bot: connectorBotKeySchema.strip(),
      appearance: chatAppearanceSchema.optional().catch(undefined),
    })
    .strip(),
);
const telegramWaitingBotSchema = lazySchema(() =>
  z.strictObject({
    bot: connectorBotKeySchema,
    botName: z.string().min(1).max(500),
    setupId: uuid,
  }),
);

const telegramTakenBotSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    /** For a caller that asks for it. Absent if unknown. */
    activity: connectorBotActivitySchema.optional(),
  }),
);

/** GET `/api/connector-bindings/telegram/bots?environmentId=`. */
export const telegramBotsResponseSchema = lazySchema(() =>
  z.strictObject({
    /** How many bots of the environment have a Telegram bot. */
    connected: z.number().int().nonnegative(),
    waiting: z.array(telegramWaitingBotSchema),
    /** The bots this person may change that have one. Waiting ones aren't here. */
    taken: z.array(telegramTakenBotSchema),
  }),
);
export const telegramBotsResponseReaderSchema = lazySchema(() =>
  z.object({
    connected: z.number().int().nonnegative(),
    waiting: z.array(
      telegramWaitingBotSchema
        .extend({ bot: connectorBotKeySchema.strip() })
        .strip(),
    ),
    taken: z.array(
      telegramTakenBotSchema
        .extend({
          activity: connectorBotActivitySchema
            .strip()
            .optional()
            .catch(undefined),
        })
        .strip(),
    ),
  }),
);
export type TelegramBotsResponse = z.infer<typeof telegramBotsResponseSchema>;

/**
 * GET `/api/connector-bindings/telegram/ticket/:ticket`, for the claim page.
 * A ticket that ended answers 404. `chosen` is set when exactly one of the
 * person's setups is waiting.
 */
export const telegramTicketParamsSchema = lazySchema(() =>
  z.strictObject({ ticket: telegramTicketSchema }),
);
export const telegramTicketResponseSchema = lazySchema(() =>
  z.strictObject({
    username: telegramUsername,
    choices: z.array(telegramChoiceSchema),
    chosen: connectorBotKeySchema.nullable(),
  }),
);
export const telegramTicketResponseReaderSchema = lazySchema(() =>
  z.object({
    username: telegramUsername,
    choices: z.array(telegramChoiceReaderSchema),
    chosen: connectorBotKeySchema.strip().nullable(),
  }),
);
export type TelegramTicketResponse = z.infer<
  typeof telegramTicketResponseSchema
>;
