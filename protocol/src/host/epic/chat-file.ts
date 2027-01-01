import { z } from "zod";

import { FILE_ATTACHMENT_MAX_BASE64_LENGTH } from "@traycer/protocol/host/drafts/schemas";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Host <-> client wire shape for reading ONE chat file attachment's bytes: the
 * download behind a `fileAttachment` chip (`common/file-attachment.ts`).
 *
 * ## Why not `epic.readChatAttachment`
 *
 * The image method sniffs both disk and cloud bytes and returns a fixed
 * image type. Keep non-images separate so that guarantee holds; a new minor
 * would still be unsupported on older hosts.
 *
 * ## Bytes only
 *
 * The chip supplies fileName and mediaType. Cloud storage has just the raw
 * bytes keyed by digest.
 *
 * ## Same request, same gate, same single reason
 *
 * Require chatId and enforce the chat ACL on both legs. A digest grants
 * no access to private files. Local-only skips the cloud leg. Use missing
 * for both denial and absence to hide private chats. Transient failures
 * use the RPC error channel.
 *
 * ## Optional capability
 *
 * Keep this optional with unsupported degradation. Adding a method to the
 * released floor would break handshakes with hosts predating file storage.
 */

/** Lowercase hex sha256 - the only form a content address is written in. */
const sha256HexSchema = lazySchema(() => z.string().regex(/^[0-9a-f]{64}$/));

export const readChatFileRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    /** The chat that REFERENCES the file - the authorization subject. */
    chatId: z.string().min(1),
    /** Content address of the file bytes. */
    hash: sha256HexSchema,
    plane: z.literal("local-only").optional(),
  }),
);
export type ReadChatFileRequest = z.infer<typeof readChatFileRequestSchema>;

export const readChatFileResponseSchema = lazySchema(() =>
  z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      /** Base64 of the RAW file bytes - what `hash` is over. */
      bytesBase64: z.string().max(FILE_ATTACHMENT_MAX_BASE64_LENGTH),
    }),
    z.object({
      ok: z.literal(false),
      reason: z.literal("missing"),
    }),
  ]),
);
export type ReadChatFileResponse = z.infer<typeof readChatFileResponseSchema>;
