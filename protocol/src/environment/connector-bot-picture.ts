import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * A bot's picture on traycer-server: `POST /api/connector-avatars/pending`
 * uploads it against the settings version the person's action read, and
 * `GET`/`PUT /api/connector-bindings/picture` read and name it in the bot's
 * settings. The picture shares the settings row's `updatedAt` with the
 * audience. Server serializers are strict; readers project the known fields
 * of an answer that may gain more.
 */

/** The largest picture the server takes, in decoded bytes. */
export const CONNECTOR_BOT_PICTURE_MAX_BYTES = 262_144;

const identifier = lazySchema(() => z.string().min(1).max(255));
const version = lazySchema(() =>
  z.string().datetime({ offset: true }).nullable(),
);
const pictureId = lazySchema(() => z.string().min(1).max(255));

/**
 * What a picture was drawn from, as the client names it: opaque to the
 * server, which stores it with the picture as received and returns it.
 * Unpadded base64url.
 */
export const connectorBotPictureSourceSchema = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
);

export const connectorBotPictureQuerySchema = lazySchema(() =>
  z.strictObject({
    taskId: identifier,
    botOwnerKey: identifier,
    botChatId: identifier,
  }),
);

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const PADDED_BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Whether `text` is canonical standard base64 (padded, with the unused bits
 * of its last group zero) of at most `maxBytes` bytes. Every byte string
 * has exactly one such encoding.
 */
function isCanonicalBase64Within(text: string, maxBytes: number): boolean {
  if (!PADDED_BASE64.test(text)) return false;
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  if ((text.length / 4) * 3 - padding > maxBytes) return false;
  if (padding === 0) return true;
  const last = BASE64_ALPHABET.indexOf(text.charAt(text.length - padding - 1));
  return (last & (padding === 2 ? 0b1111 : 0b11)) === 0;
}

/**
 * A PNG for the bot, in canonical standard base64 of at most
 * {@link CONNECTOR_BOT_PICTURE_MAX_BYTES} bytes, staged against the settings
 * version the action read; the server binds exactly that version.
 */
export const connectorBotPictureUploadSchema = lazySchema(() =>
  connectorBotPictureQuerySchema.extend({
    pngBase64: z
      .string()
      .max(Math.ceil(CONNECTOR_BOT_PICTURE_MAX_BYTES / 3) * 4)
      .refine((text) =>
        isCanonicalBase64Within(text, CONNECTOR_BOT_PICTURE_MAX_BYTES),
      ),
    expectedUpdatedAt: version,
    source: connectorBotPictureSourceSchema,
  }),
);
export type ConnectorBotPictureUpload = z.infer<
  typeof connectorBotPictureUploadSchema
>;

export const connectorBotPicturePendingSchema = lazySchema(() =>
  z.strictObject({
    pictureId,
    expectedUpdatedAt: version,
  }),
);
export const connectorBotPicturePendingReaderSchema = lazySchema(() =>
  z.object({
    pictureId,
    expectedUpdatedAt: version,
  }),
);
export type ConnectorBotPicturePending = z.infer<
  typeof connectorBotPicturePendingSchema
>;

/** Names a staged picture in the bot's settings, or clears it with null. */
export const connectorBotPictureWriteSchema = lazySchema(() =>
  connectorBotPictureQuerySchema.extend({
    pictureId: pictureId.nullable(),
    expectedUpdatedAt: version,
  }),
);
export type ConnectorBotPictureWrite = z.infer<
  typeof connectorBotPictureWriteSchema
>;

const pictureFields = {
  pictureId: lazySchema(() => pictureId.nullable()),
  pictureUrl: lazySchema(() => z.string().min(1).max(2048).nullable()),
  /** Null with no picture, or for a picture stored without one. */
  source: lazySchema(() => connectorBotPictureSourceSchema.nullable()),
  /** Null while the bot has no settings yet. */
  updatedAt: version,
};
export const connectorBotPictureResponseSchema = lazySchema(() =>
  z.strictObject(pictureFields),
);
export const connectorBotPictureResponseReaderSchema = lazySchema(() =>
  z.object(pictureFields),
);
export type ConnectorBotPictureResponse = z.infer<
  typeof connectorBotPictureResponseSchema
>;
