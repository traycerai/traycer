import { z } from "zod";

import { assetMediaTypeSchema } from "@traycer/protocol/host/asset-stream-schemas";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Host <-> client wire shape for reading ONE chat image attachment's bytes.
 *
 * ## Why this exists at all
 *
 * Replicating images in the epic Y.Doc would expose private chat data to
 * all epic participants. Store images with their chat on the owning host
 * and publish them as image-attachment blobs. The tab host can serve
 * local bytes or request a cloud copy with the viewer's bearer.
 *
 * ## `chatId` is REQUIRED, and it is the whole privacy argument
 *
 * A hash identifies content but grants no access. Use the chat id from
 * the message. Only the personal chat owner can read local bytes without
 * a cloud check. The server checks chat visibility for cloud reads. For
 * unpublished team images, also verify the local chat references the hash.
 *
 * ## Optional capability
 *
 * Registered `degrade: { kind: "unsupported" }` and NOT on the released floor -
 * a new method NAME is handshake-fatal against a released peer. A host that
 * predates this surface answers `E_HOST_UNSUPPORTED`, and the client's contract
 * is to fall back to the epic doc-replica read it used before this method
 * existed, which is exactly that host's own behavior today. There is no
 * user-visible degradation to render, so nothing renders one.
 *
 * ## Transport: unary base64, not the asset stream
 *
 * The 5 MiB paste limit and mux chunking allow a unary read between cache
 * and doc replica lookups. Base64 preserves bytes across JS strings, as in
 * epic.readCloudChatPayload.
 */

/** Lowercase hex sha256 - the only form a content address is written in. */
const sha256HexSchema = lazySchema(() => z.string().regex(/^[0-9a-f]{64}$/));

// `epic.readChatAttachment@1.0` request - FROZEN. Its own literal object, and
// the schema the released contract points at; the live request below extends
// it, so a `@1.0` peer's parse strips the selector.
export const readChatAttachmentRequestSchemaPre11 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    /**
     * Authorize the referencing chat even on a local hit. Anyone who knows
     * the hash could otherwise read private images.
     */
    chatId: z.string().min(1),
    /** Content address of the image bytes. */
    hash: sha256HexSchema,
  }),
);
export type ReadChatAttachmentRequestPre11 = z.infer<
  typeof readChatAttachmentRequestSchemaPre11
>;

/**
 * `@1.1`: serve this read from the host's own disk store and STOP there.
 *
 * A session without a cloud verdict can request local-only reads.
 * Keep the chatId gate and skip the cloud fallback. A disk miss returns
 * missing so the client can show the originating-device marker.
 */
export const readChatAttachmentRequestSchema = lazySchema(() =>
  readChatAttachmentRequestSchemaPre11.extend({
    plane: z.literal("local-only").optional(),
  }),
);
export type ReadChatAttachmentRequest = z.infer<
  typeof readChatAttachmentRequestSchema
>;

export const readChatAttachmentFoundSchema = lazySchema(() =>
  z.object({
    ok: z.literal(true),
    /** Base64 of the RAW image bytes - what `hash` is over. */
    bytesBase64: z.string(),
    /**
     * HOST-AUTHORITATIVE, derived from the delivered bytes' magic bytes - never
     * echoed from a client-declared media type and never inferred from a file
     * extension. Same rule as the asset-stream header, and deliberately the
     * IMAGE-ONLY enum (`assetMediaTypeSchema`, the frozen 1.0 set): chat
     * attachments are an image channel, and this response shipped at 1.0, so
     * the asset stream's 1.1 PDF growth must not widen it.
     */
    mediaType: assetMediaTypeSchema,
  }),
);
export type ReadChatAttachmentFound = z.infer<
  typeof readChatAttachmentFoundSchema
>;

/**
 * The bytes are not obtainable, and this is DATA rather than a throw.
 *
 * One reason arm, deliberately. "Not on this host's disk", "never published",
 * "published but this viewer may not read that chat" and "this chat does not
 * exist" all collapse to missing. As in requireReadableChat, distinguishing
 * denial from absence would reveal private chats to anyone guessing the
 * chat id and hash.
 *
 * TRANSIENT failures are NOT this. A dropped socket, a cloud 5xx, an unreadable
 * disk - those ride the RPC error channel and throw, so the client's blob cache
 * retries them instead of caching a permanent "unavailable" for bytes that are
 * one good request away. `missing` is the answer a client should render the
 * "stored on the originating device" marker for.
 */
export const readChatAttachmentMissingSchema = lazySchema(() =>
  z.object({
    ok: z.literal(false),
    reason: z.literal("missing"),
  }),
);
export type ReadChatAttachmentMissing = z.infer<
  typeof readChatAttachmentMissingSchema
>;

export const readChatAttachmentResponseSchema = lazySchema(() =>
  z.discriminatedUnion("ok", [
    readChatAttachmentFoundSchema,
    readChatAttachmentMissingSchema,
  ]),
);
export type ReadChatAttachmentResponse = z.infer<
  typeof readChatAttachmentResponseSchema
>;
