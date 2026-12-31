import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Local publication health for one epic.
 *
 * This is deliberately a host-only read. The host compares its durable chat
 * store with the publication receipt it already owns and the client renders
 * that answer on the same machine. Nothing is reported to the cloud and an
 * older host degrades by omitting the indicator entirely.
 */
export const chatBackupStatusRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
  }),
);
export type ChatBackupStatusRequest = z.infer<
  typeof chatBackupStatusRequestSchema
>;

export const chatBackupHaltCauseSchema = lazySchema(() =>
  z.enum([
    "conflict",
    "quarantined",
    "repair-pending",
    "forked-lineage",
    "too-large",
    "escalation",
    "plan-ineligible",
  ]),
);
export type ChatBackupHaltCause = z.infer<typeof chatBackupHaltCauseSchema>;

export const chatBackupPublicationStatusSchema = lazySchema(() =>
  z.enum(["current", "behind", "unknown"]),
);
export type ChatBackupPublicationStatus = z.infer<
  typeof chatBackupPublicationStatusSchema
>;

export const chatBackupStatusRowSchema = lazySchema(() =>
  z.object({
    chatId: z.string().min(1),
    /** Null only for a halted chat whose local projection cannot be read. */
    durableSeq: z.number().int().nonnegative().nullable(),
    /** Null when this host has no acknowledged publication witness. */
    publishedSeq: z.number().int().nonnegative().nullable(),
    /** Unknown means the local-only evidence cannot prove current or behind. */
    status: chatBackupPublicationStatusSchema,
    halted: z
      .object({
        cause: chatBackupHaltCauseSchema,
        since: z.number().int().nonnegative(),
      })
      .nullable(),
    /** Timestamp from the existing durable publication receipt. */
    lastPublishedAt: z.number().int().nonnegative().nullable(),
  }),
);
export type ChatBackupStatusRow = z.infer<typeof chatBackupStatusRowSchema>;

export const chatBackupStatusResponseSchema = lazySchema(() =>
  z.object({
    chats: z.array(chatBackupStatusRowSchema),
  }),
);
export type ChatBackupStatusResponse = z.infer<
  typeof chatBackupStatusResponseSchema
>;

/**
 * The `@1.1` row. `updatedAt` is the time, epoch ms, of the newest write to the
 * chat on this host, as the chat's own row states it. A publication does not
 * move it. With it a caller can tell a chat that was just written, whose backup
 * is on its way, from one left behind, also where it holds no row of the chat.
 *
 * Absent when the host cannot read that row, and from every `@1.0` host. A
 * caller then judges by the row it holds.
 */
export const chatBackupStatusRowV11Schema = lazySchema(() =>
  chatBackupStatusRowSchema.extend({
    updatedAt: z.number().int().nonnegative().optional(),
  }),
);
export type ChatBackupStatusRowV11 = z.infer<
  typeof chatBackupStatusRowV11Schema
>;

/**
 * The `@1.1` answer names only the chats that are `behind` or halted, also
 * where a `@1.0` host gave it. One with no row is `current` or `unknown`. A
 * `@1.0` caller is answered every chat.
 */
export const chatBackupStatusResponseV11Schema = lazySchema(() =>
  z.object({
    chats: z.array(chatBackupStatusRowV11Schema),
  }),
);
export type ChatBackupStatusResponseV11 = z.infer<
  typeof chatBackupStatusResponseV11Schema
>;
