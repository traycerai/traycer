import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  listeningLevelSchema,
  outsidePlaceSchema,
  outsidePostCountSchema,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import { connectorBotKeySchema } from "./connector-bot-settings";
import { connectorProviderIdSchema } from "./connector-bindings";

/**
 * What a bot hears in one chat service, for "Listening in <service>":
 * `GET` and `PUT /api/connector-bindings/places`. A server without the route
 * answers 404: the row offers no such panel.
 */

const identifier = lazySchema(() => z.string().min(1).max(255));
const label = lazySchema(() => z.string().min(1).max(512));
const placeName = lazySchema(() => z.string().max(512));
const cursor = lazySchema(() => z.string().min(1).max(2_048));

export const connectorPlacesQuerySchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: connectorProviderIdSchema,
    /**
     * `set`: only the places somebody set or asked for, in one page. `all`:
     * every place the bot is in and every thread it follows.
     */
    view: z.enum(["set", "all"]),
    /**
     * Discord, where a bot can be in several servers: only this one's. A server
     * that lists no Discord servers refuses it.
     */
    installKey: z.string().min(1).max(255).optional(),
    cursor: cursor.optional(),
  }),
);
export type ConnectorPlacesQuery = z.infer<typeof connectorPlacesQuerySchema>;

/** Off belongs to service settings. Stored conversations use listeningLevelSchema. */
export const placeLevelSchema = lazySchema(() =>
  z.enum([...listeningLevelSchema.options, "off"]),
);
export type PlaceLevel = z.infer<typeof placeLevelSchema>;

/** One bot across all of its connections to a service. */
const pauseSchema = lazySchema(() =>
  z.strictObject({
    at: z.string().datetime({ offset: true }),
    byName: z.string().nullable(),
  }),
);
const pauseReaderSchema = lazySchema(() => pauseSchema.strip().nullable());

/** PUT /api/connector-bindings/places/pause */
export const connectorPlacesPauseWriteSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: connectorProviderIdSchema,
    paused: z.boolean(),
  }),
);
export type ConnectorPlacesPauseWrite = z.infer<
  typeof connectorPlacesPauseWriteSchema
>;

export const connectorPlacesPauseAnswerSchema = lazySchema(() =>
  z.strictObject({ paused: pauseSchema.nullable() }),
);
export const connectorPlacesPauseAnswerReaderSchema = lazySchema(() =>
  z.object({ paused: pauseReaderSchema }),
);
export type ConnectorPlacesPauseAnswer = z.infer<
  typeof connectorPlacesPauseAnswerReaderSchema
>;

/**
 * One place, or one thread of it. `place` and `thread` name it in a write;
 * `name` is what the row shows: "#eng", or a thread's first message. Empty when
 * the service gave none.
 */
export const connectorPlaceRowSchema = lazySchema(() =>
  z.strictObject({
    place: identifier,
    thread: identifier.nullable(),
    name: placeName,
    kind: outsidePlaceSchema.shape.kind,
    /**
     * What the service lists the place under, as a Teams channel's team. `name`
     * is then the place's own name alone. Missing or null: under nothing.
     */
    group: placeName.nullable().optional(),
    /** A thread's own place, as shown. Null on a place. */
    inPlace: placeName.nullable(),
    level: placeLevelSchema,
    /** The worker or thread that hears it. Null: the bot. */
    receiverChatId: identifier.nullable(),
    /** What it brought the bot in the last 24 hours, where it hears everything. */
    posts: outsidePostCountSchema.nullable(),
    /**
     * Who set the level: a person in Traycer ("Set by"), or one who asked for
     * it in the service ("Asked by"). Null: nobody did.
     */
    setBy: z
      .strictObject({
        how: z.enum(["set", "asked"]),
        name: label,
        /** The reader is who set it. */
        you: z.boolean().optional(),
      })
      .nullable(),
    /** The version a write names. Null while nothing is stored for it. */
    updatedAt: z.string().datetime({ offset: true }).nullable(),
  }),
);
export type ConnectorPlaceLevelRow = z.infer<typeof connectorPlaceRowSchema>;

const levels = lazySchema(() => z.array(placeLevelSchema).min(1).max(4));

/**
 * Places are in the first page only; threads follow by page, newest first.
 * `counts` are of everything the bot is in, whatever the view shows. `levels`
 * are the choices the service has for a place and for a thread.
 */
export const connectorPlacesResponseSchema = lazySchema(() =>
  z.strictObject({
    places: z.array(connectorPlaceRowSchema).max(1_000),
    threads: z.array(connectorPlaceRowSchema).max(1_000),
    counts: z.strictObject({
      places: z.number().int().nonnegative(),
      threads: z.number().int().nonnegative(),
    }),
    levels: z.strictObject({ place: levels, thread: levels }),
    /** Absent on servers without pause. Null when the bot is listening. */
    paused: pauseSchema.nullable().optional(),
    /** False when the asking person's writes are refused. Absent when not. */
    canEdit: z.boolean().optional(),
    nextCursor: cursor.nullable(),
  }),
);

const rowReaderSchema = lazySchema(() =>
  connectorPlaceRowSchema.strip().extend({
    // A reader without an Off control skips an Off row and its choice.
    level: listeningLevelSchema,
    setBy: z
      .object({
        how: z.enum(["set", "asked"]),
        name: label,
        you: z.boolean().optional(),
      })
      .nullable()
      .catch(null),
  }),
);
export type ConnectorPlaceRow = z.infer<typeof rowReaderSchema>;

// A level or a kind of place this app does not know costs its own row only.
const rowsReader = lazySchema(() =>
  z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const parsed = rowReaderSchema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    }),
  ),
);
const levelsReader = lazySchema(() =>
  z.array(z.unknown()).transform((choices) =>
    choices.flatMap((choice) => {
      const parsed = listeningLevelSchema.safeParse(choice);
      return parsed.success ? [parsed.data] : [];
    }),
  ),
);
export const connectorPlacesResponseReaderSchema = lazySchema(() =>
  z.object({
    places: rowsReader,
    threads: rowsReader,
    counts: z.object({
      places: z.number().int().nonnegative(),
      threads: z.number().int().nonnegative(),
    }),
    levels: z.object({ place: levelsReader, thread: levelsReader }),
    paused: pauseReaderSchema.optional().catch(undefined),
    canEdit: z.boolean().optional(),
    nextCursor: cursor.nullable(),
  }),
);
export type ConnectorPlacesResponse = z.infer<
  typeof connectorPlacesResponseReaderSchema
>;

/**
 * A person sets a level. `updatedAt` is the row's, so a change somebody else
 * made in between is answered 409 with `CONNECTOR_BOT_SETTINGS_STALE`.
 */
export const connectorPlaceLevelWriteSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: connectorProviderIdSchema,
    place: identifier,
    thread: identifier.nullable(),
    level: placeLevelSchema,
    updatedAt: z.string().datetime({ offset: true }).nullable(),
  }),
);
export type ConnectorPlaceLevelWrite = z.infer<
  typeof connectorPlaceLevelWriteSchema
>;

/** Writes from an app that knows only the listening levels. */
export const connectorPlaceWriteSchema = lazySchema(() =>
  connectorPlaceLevelWriteSchema.extend({ level: listeningLevelSchema }),
);
export type ConnectorPlaceWrite = z.infer<typeof connectorPlaceWriteSchema>;

export const connectorPlaceAnswerSchema = lazySchema(() =>
  z.strictObject({ place: connectorPlaceRowSchema }),
);
export const connectorPlaceAnswerReaderSchema = lazySchema(() =>
  z.object({ place: rowReaderSchema }),
);

/** 409 when the level cannot be set: `message` is the sentence the person reads. */
export const CONNECTOR_PLACE_REFUSED = "CONNECTOR_PLACE_REFUSED";
export const connectorPlaceRefusalBodySchema = lazySchema(() =>
  z.object({
    code: z.literal(CONNECTOR_PLACE_REFUSED),
    message: z.string().min(1).max(300),
  }),
);
