import { z } from "zod";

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

const identifier = z.string().min(1).max(255);
const version = z.string().datetime({ offset: true }).nullable();
const pictureId = z.string().min(1).max(255);

export const connectorBotPictureQuerySchema = z.strictObject({
  taskId: identifier,
  botOwnerKey: identifier,
  botChatId: identifier,
});

/**
 * A PNG for the bot, in canonical standard base64, staged against the
 * settings version the action read; the server binds exactly that version.
 */
export const connectorBotPictureUploadSchema =
  connectorBotPictureQuerySchema.extend({
    pngBase64: z
      .base64()
      .max(Math.ceil(CONNECTOR_BOT_PICTURE_MAX_BYTES / 3) * 4),
    expectedUpdatedAt: version,
  });
export type ConnectorBotPictureUpload = z.infer<
  typeof connectorBotPictureUploadSchema
>;

export const connectorBotPicturePendingSchema = z.strictObject({
  pictureId,
  expectedUpdatedAt: version,
});
export const connectorBotPicturePendingReaderSchema = z.object({
  pictureId,
  expectedUpdatedAt: version,
});
export type ConnectorBotPicturePending = z.infer<
  typeof connectorBotPicturePendingSchema
>;

/** Names a staged picture in the bot's settings, or clears it with null. */
export const connectorBotPictureWriteSchema =
  connectorBotPictureQuerySchema.extend({
    pictureId: pictureId.nullable(),
    expectedUpdatedAt: version,
  });
export type ConnectorBotPictureWrite = z.infer<
  typeof connectorBotPictureWriteSchema
>;

const pictureFields = {
  pictureId: pictureId.nullable(),
  pictureUrl: z.string().min(1).max(2048).nullable(),
  /** Null while the bot has no settings yet. */
  updatedAt: version,
};
export const connectorBotPictureResponseSchema = z.strictObject(pictureFields);
export const connectorBotPictureResponseReaderSchema = z.object(pictureFields);
export type ConnectorBotPictureResponse = z.infer<
  typeof connectorBotPictureResponseSchema
>;
