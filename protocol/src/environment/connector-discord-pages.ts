import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  connectorActionInstallSchema,
  connectorInstallCallbackResponseReaderSchema,
  connectorInstallCallbackTargetSchema,
} from "./connector-installs";
import { connectorReturnAttemptIdSchema } from "./connector-returns";

/**
 * Two ways into a Discord server that start outside a signed-in Traycer app: a
 * link a bot's editor sends to a server's admin, and "Add App" on Traycer's
 * profile in Discord. authn answers the website's pages for both. Tokens travel
 * in a body, never in an address that is logged.
 */

/** Signed in. Asking again for the same waiting bot answers the same link. */
export const DISCORD_ADMIN_LINK_USER_PATH = "/api/user/discord/admin-link";
/** Without a session: `read`, `start`, `return` and `for-return` below it. */
export const DISCORD_ADMIN_LINK_PATH = "/api/discord/admin-link";
/**
 * Without a session, in the browser that started: `start` and `return` below
 * it, and `GET` reads the open pick.
 */
export const DISCORD_ADD_APP_PATH = "/api/discord/add-app";
/** Signed in, in the browser that started: `claim` below it ends the pick. */
export const DISCORD_ADD_APP_USER_PATH = "/api/user/discord/add-app";

const name = lazySchema(() => z.string().min(1).max(256));
const botName = lazySchema(() => z.string().min(1).max(1_000));
const serverName = lazySchema(() => z.string().min(1).max(100));
const expiresAtMs = lazySchema(() => z.number().int().positive());
const discordUrl = lazySchema(() =>
  z.url({ protocol: /^https$/, hostname: /^discord\.com$/ }).max(8_192),
);
const linkToken = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9_.-]{32,1024}$/),
);
/** What Discord sent the browser back with. */
export const discordPageReturnSchema = lazySchema(() =>
  z.strictObject({
    code: z.string().min(1).max(512).nullable(),
    state: z.string().min(1).max(512),
    /** Discord's own word, such as `access_denied`. */
    error: z.string().min(1).max(128).nullable(),
  }),
);
export type DiscordPageReturn = z.infer<typeof discordPageReturnSchema>;

const refusedSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("refused"),
    code: z.enum([
      /** The link or the pick is over, or was used. */
      "expired",
      "cancelled",
      /** Whoever asked can no longer add bots there. */
      "no_access",
      /** Whoever approved may not add apps to that server. */
      "service_permission",
      "service_down",
    ]),
  }),
);
// A later reason reads as the one that asks for nothing but another try.
const refusedReaderSchema = lazySchema(() =>
  refusedSchema.strip().extend({
    code: refusedSchema.shape.code.catch("service_down"),
  }),
);

export const discordStartedSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("continue"), url: discordUrl }),
    refusedSchema,
  ]),
);
export const discordStartedReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("continue"), url: discordUrl }),
    refusedReaderSchema,
  ]),
);
export type DiscordStarted = z.infer<typeof discordStartedSchema>;

export const discordAdminLinkCreateSchema = lazySchema(() =>
  z.strictObject({
    environmentId: z.string().min(1).max(255),
    waitingId: z.uuid(),
    botName,
  }),
);
export type DiscordAdminLinkCreate = z.infer<
  typeof discordAdminLinkCreateSchema
>;
export const discordAdminLinkSchema = lazySchema(() =>
  z.strictObject({
    url: z.url({ protocol: /^https?$/ }).max(2_048),
    /** What Copy message copies, word for word. It has the link in it. */
    message: z.string().min(1).max(4_000),
    expiresAtMs,
  }),
);
export type DiscordAdminLink = z.infer<typeof discordAdminLinkSchema>;

/**
 * `POST for-return`, for an answer that has `adminMessage`. Only the browser
 * bound to the attempt may ask, and asking again answers the same link.
 */
export const discordAdminLinkForReturnBodySchema = lazySchema(() =>
  z.strictObject({ attemptId: connectorReturnAttemptIdSchema }),
);
export const discordAdminLinkForReturnSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    discordAdminLinkSchema.extend({ kind: z.literal("link") }),
    refusedSchema,
  ]),
);
export const discordAdminLinkForReturnReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    discordAdminLinkSchema.strip().extend({ kind: z.literal("link") }),
    refusedReaderSchema,
  ]),
);
export type DiscordAdminLinkForReturn = z.infer<
  typeof discordAdminLinkForReturnSchema
>;

export const discordAdminLinkTokenSchema = lazySchema(() =>
  z.strictObject({ token: linkToken }),
);
/**
 * `askedBy` is shown to someone with no Traycer account. Where an account's
 * name is its email address it is null, never the address.
 */
const asked = lazySchema(() =>
  z.strictObject({ botName, askedBy: name.nullable() }),
);
export const discordAdminLinkReadSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    asked.extend({ kind: z.literal("open") }),
    refusedSchema,
  ]),
);
export const discordAdminLinkReadReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    asked.strip().extend({ kind: z.literal("open") }),
    refusedReaderSchema,
  ]),
);
export type DiscordAdminLinkRead = z.infer<typeof discordAdminLinkReadSchema>;

export const discordAdminLinkReturnSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    asked.extend({ kind: z.literal("connected"), serverName }),
    refusedSchema,
  ]),
);
export const discordAdminLinkReturnReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    asked.strip().extend({ kind: z.literal("connected"), serverName }),
    refusedReaderSchema,
  ]),
);
export type DiscordAdminLinkReturn = z.infer<
  typeof discordAdminLinkReturnSchema
>;

/** The server a browser added Traycer to, waiting for its first bot. */
export const discordAddAppPickSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("pick"),
    /** Another tab can hold another server's: the claim names the one shown. */
    pickId: z.uuid(),
    serverName,
    expiresAtMs,
  }),
);
export const discordAddAppReturnSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [discordAddAppPickSchema, refusedSchema]),
);
export const discordAddAppReturnReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    discordAddAppPickSchema.strip(),
    refusedReaderSchema,
  ]),
);
export type DiscordAddAppReturn = z.infer<typeof discordAddAppReturnSchema>;

export const discordAddAppClaimSchema = lazySchema(() =>
  z.strictObject({
    pickId: z.uuid(),
    environmentId: z.string().min(1).max(255),
  }),
);
/** `add` with this server follows, for the bot the person picked. */
export const discordAddAppClaimResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("claimed"),
      serverId: z.string().regex(/^[1-9]\d{0,19}$/),
      serverName,
      install: connectorActionInstallSchema,
      /** Whose Connectors page the environment has. */
      target: connectorInstallCallbackTargetSchema,
    }),
    refusedSchema,
  ]),
);
export const discordAddAppClaimResponseReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("claimed"),
      serverId: z.string().regex(/^[1-9]\d{0,19}$/),
      serverName,
      install: connectorActionInstallSchema.strip(),
      target: connectorInstallCallbackResponseReaderSchema.shape.target,
    }),
    refusedReaderSchema,
  ]),
);
export type DiscordAddAppClaimResponse = z.infer<
  typeof discordAddAppClaimResponseSchema
>;

/**
 * authn, signed in: the person's own Discord account in one environment. `GET`
 * reads it and `DELETE` unlinks it, both with the environment in the query.
 */
export const DISCORD_ACCOUNT_USER_PATH = "/api/user/discord/account";
export const discordAccountQuerySchema = lazySchema(() =>
  z.strictObject({ environmentId: z.string().min(1).max(255) }),
);
/** `name`: the account's name in Discord. Null when Discord gave none, or none is linked. */
export const discordAccountSchema = lazySchema(() =>
  z.strictObject({ linked: z.boolean(), name: name.nullable() }),
);
export const discordAccountReaderSchema = lazySchema(() =>
  discordAccountSchema.strip(),
);
export type DiscordAccount = z.infer<typeof discordAccountSchema>;
