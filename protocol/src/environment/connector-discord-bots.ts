import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";
import { connectorBotKeySchema } from "./connector-bot-settings";
import { connectorActionInstallSchema } from "./connector-installs";

/**
 * Traycer's bots in Discord servers. Traycer is one Discord app, installed once
 * per server; each bot in it is a role people mention. An environment may be in
 * several servers, which the channels list has no room for, so these are served
 * beside it. A server without them answers 404: Discord reads as unavailable.
 */

/** The app calls traycer-server here. */
export const DISCORD_BOTS_PATH = "/api/connector-bindings/channels/discord";
/** The website calls authn here, which passes each call on with the same body. */
export const DISCORD_BOTS_USER_PATH = "/api/user/discord";

const identifier = lazySchema(() => z.string().min(1).max(255));
/** A bot's row for one server. Opaque: it names neither the bot nor the server. */
export const discordBotIdSchema = lazySchema(() => z.uuid());
export const discordServerIdSchema = lazySchema(() =>
  z.string().regex(/^[1-9]\d{0,19}$/),
);
const serverName = lazySchema(() => z.string().min(1).max(100));
/** The name of a role, which is what people type after the @. */
export const discordBotNameSchema = lazySchema(() =>
  z.string().trim().min(1).max(100),
);
const discordUrl = lazySchema(() =>
  z.url({ protocol: /^https$/, hostname: /^discord\.com$/ }).max(2_048),
);
const time = lazySchema(() => z.string().datetime({ offset: true }));

/** Why a bot isn't in a server although it was added. */
const nameTakenSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("name_taken"),
    /** Another bot or a role of the server's own has it. */
    name: discordBotNameSchema,
    /** A free name to offer in its place. Null when none was found. */
    suggestion: discordBotNameSchema.nullable(),
    serverName,
  }),
);
const noRoomSchema = lazySchema(() =>
  z.strictObject({ kind: z.literal("no_room"), serverName }),
);
/**
 * Traycer may not manage roles there. Discord's install page gives the
 * permission back: start it with `install`, then add the bot again.
 */
const needsPermissionSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("needs_permission"),
    serverName,
    install: connectorActionInstallSchema,
  }),
);
export const discordBotRefusalSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    nameTakenSchema,
    noRoomSchema,
    needsPermissionSchema,
  ]),
);
export type DiscordBotRefusal = z.infer<typeof discordBotRefusalSchema>;

/**
 * The word in a bot's name for which Discord refuses it as a sender, or null.
 * Traycer then posts for the bot, with its name on the first line.
 */
export function discordRefusedSenderWord(
  name: string,
): "Discord" | "Clyde" | null {
  const lower = name.toLowerCase();
  if (lower.includes("discord")) return "Discord";
  return lower.includes("clyde") ? "Clyde" : null;
}

/** A bot in one server. */
export const discordBotSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    id: discordBotIdSchema,
    title: z.string().min(1).max(1_000),
    appearance: chatAppearanceSchema.optional().catch(undefined),
    /** Whether the reader may add, rename and remove it. */
    canEdit: z.boolean(),
    /**
     * `adding`: Discord has not answered yet, or refused (`refusal`).
     * `lost`: someone deleted its role, or removed Traycer from the server.
     */
    state: z.enum(["adding", "live", "removing", "lost"]),
    /** Its name in this server, which can differ from the one in Traycer. */
    name: discordBotNameSchema,
    refusal: discordBotRefusalSchema.nullable(),
  }),
);
export type DiscordBot = z.infer<typeof discordBotSchema>;

export const discordServerSchema = lazySchema(() =>
  z.strictObject({
    serverId: discordServerIdSchema,
    name: serverName,
    /** `removed`: someone removed Traycer from the server in Discord. */
    state: z.enum(["connected", "removed"]),
    /** What a new pass of Discord's install page for this server is started with. */
    install: connectorActionInstallSchema,
    /** Opens the server in Discord. */
    openUrl: discordUrl,
    /** Traycer has had no connection to Discord since then. */
    reconnectingSince: time.nullable(),
    /** Its bots post as Traycer: an admin took the permission for webhooks away. */
    answersAsTraycer: z.boolean(),
    /** Those this reader may see. */
    bots: z.array(discordBotSchema).max(1_000),
    /** All the environment's bots here, for "2 bots". */
    botCount: z.number().int().nonnegative(),
  }),
);
export type DiscordServer = z.infer<typeof discordServerSchema>;

/** A bot that was added before Traycer is in its server. */
export const discordWaitingBotSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    id: discordBotIdSchema,
    title: z.string().min(1).max(1_000),
    canEdit: z.boolean(),
    /** Whom it waits for: the person at Discord's install page, or a server admin. */
    for: z.enum(["person", "admin"]),
  }),
);
export type DiscordWaitingBot = z.infer<typeof discordWaitingBotSchema>;

/**
 * `GET servers`: every server of an environment, or every server of the
 * environment a bot is in, where `bots` and `waiting` then hold that bot only.
 */
export const discordServersQuerySchema = lazySchema(() =>
  z.union([
    z.strictObject({ environmentId: identifier }),
    connectorBotKeySchema,
  ]),
);
export type DiscordServersQuery = z.infer<typeof discordServersQuerySchema>;

export const discordServersResponseSchema = lazySchema(() =>
  z.strictObject({
    environmentId: identifier,
    servers: z.array(discordServerSchema).max(1_000),
    waiting: z.array(discordWaitingBotSchema).max(1_000),
    /**
     * Discord lets Traycer read messages that mention no bot. Without it a
     * place can only be set to mentions.
     */
    readsAllMessages: z.boolean(),
  }),
);
export type DiscordServersResponse = z.infer<
  typeof discordServersResponseSchema
>;

/**
 * `GET bots`: the bots a person may choose from when they start at a server
 * rather than at a bot. Without `environmentId`, those of every environment.
 */
export const discordPickableBotsQuerySchema = lazySchema(() =>
  z.strictObject({ environmentId: identifier.optional() }),
);
export type DiscordPickableBotsQuery = z.infer<
  typeof discordPickableBotsQuerySchema
>;
export const discordPickableBotSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    title: z.string().min(1).max(1_000),
    appearance: chatAppearanceSchema.optional().catch(undefined),
    canEdit: z.boolean(),
    environmentId: identifier,
    /** Null: the person's own environment. */
    environmentName: z.string().min(1).max(512).nullable(),
  }),
);
export type DiscordPickableBot = z.infer<typeof discordPickableBotSchema>;
export const discordPickableBotsResponseSchema = lazySchema(() =>
  z.strictObject({ bots: z.array(discordPickableBotSchema).max(10_000) }),
);
export type DiscordPickableBotsResponse = z.infer<
  typeof discordPickableBotsResponseSchema
>;

/**
 * `POST add`. `serverId` names a server from the list, for a bot that was lost
 * there too. `waitingId` names the row a finished install was started for. With
 * neither, the bot waits for a server that is not connected yet.
 */
export const discordBotAddSchema = lazySchema(() =>
  connectorBotKeySchema
    .extend({
      serverId: discordServerIdSchema.nullable(),
      waitingId: discordBotIdSchema.nullable(),
      /**
       * Another name for this server. Null: the bot's name in Traycer, which
       * the server cuts to what a role's name may hold.
       */
      name: discordBotNameSchema.nullable(),
    })
    .refine(
      ({ serverId, waitingId }) => serverId === null || waitingId === null,
      "Name a server or a waiting bot, not both",
    ),
);
export type DiscordBotAdd = z.infer<typeof discordBotAddSchema>;

const installNeededSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("install_needed"),
    /** Goes with the install that completes it. */
    waitingId: discordBotIdSchema,
    /** The server to install in again. Null: the person picks one on Discord's page. */
    install: connectorActionInstallSchema.nullable(),
  }),
);
export const discordBotAddResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("added"),
      serverId: discordServerIdSchema,
      serverName,
      /** `adding` when Discord has not answered in time. The list follows it. */
      bot: discordBotSchema,
    }),
    installNeededSchema,
    nameTakenSchema,
    noRoomSchema,
    needsPermissionSchema,
  ]),
);
export type DiscordBotAddResponse = z.infer<typeof discordBotAddResponseSchema>;

/** `POST remove`: takes a bot out of one server, or ends its wait. */
export const discordBotRemoveSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ id: discordBotIdSchema }),
);
export type DiscordBotRemove = z.infer<typeof discordBotRemoveSchema>;

/** `ending`: Discord has not answered yet, and Traycer keeps trying. */
const ended = lazySchema(() => z.enum(["ended", "ending"]));
export const discordBotRemoveResponseSchema = lazySchema(() =>
  z.strictObject({ state: ended }),
);
export type DiscordBotRemoveResponse = z.infer<
  typeof discordBotRemoveResponseSchema
>;

/**
 * `POST disconnect`: ends the servers the person was shown. One connected since
 * then stays, and one that was connected again answers 409.
 */
export const discordDisconnectSchema = lazySchema(() =>
  z.strictObject({
    environmentId: identifier,
    installs: z.array(connectorActionInstallSchema).min(1).max(1_000),
  }),
);
export type DiscordDisconnect = z.infer<typeof discordDisconnectSchema>;
export const discordDisconnectResponseSchema = discordBotRemoveResponseSchema;
export type DiscordDisconnectResponse = DiscordBotRemoveResponse;

/** Strip additive fields when reading the unversioned session responses. */
const refusalReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    nameTakenSchema.strip(),
    noRoomSchema.strip(),
    needsPermissionSchema.strip().extend({
      install: connectorActionInstallSchema.strip(),
    }),
  ]),
);
const discordBotReaderSchema = lazySchema(() =>
  discordBotSchema.strip().extend({
    // A reason this app doesn't know leaves the row reading as being added.
    refusal: refusalReaderSchema.nullable().catch(null),
  }),
);
export const discordServersResponseReaderSchema = lazySchema(() =>
  discordServersResponseSchema.strip().extend({
    servers: z.array(
      discordServerSchema.strip().extend({
        install: connectorActionInstallSchema.strip(),
        bots: z.array(discordBotReaderSchema),
      }),
    ),
    waiting: z.array(discordWaitingBotSchema.strip()),
  }),
);
export const discordPickableBotsResponseReaderSchema = lazySchema(() =>
  discordPickableBotsResponseSchema.strip().extend({
    bots: z.array(discordPickableBotSchema.strip()),
  }),
);
export const discordBotAddResponseReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("added"),
      serverId: discordServerIdSchema,
      serverName,
      bot: discordBotReaderSchema,
    }),
    installNeededSchema.strip().extend({
      install: connectorActionInstallSchema.strip().nullable(),
    }),
    nameTakenSchema.strip(),
    noRoomSchema.strip(),
    needsPermissionSchema.strip().extend({
      install: connectorActionInstallSchema.strip(),
    }),
  ]),
);
export const discordBotRemoveResponseReaderSchema = lazySchema(() =>
  discordBotRemoveResponseSchema.strip(),
);
