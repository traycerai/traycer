import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";
import { archivedChatIdentitySchema } from "./archived-chat-pages";

export const CHAT_DELETE_PREVIEW_LIMIT = 100;
const idSchema = lazySchema(() => z.string().min(1).max(256));
const countSchema = lazySchema(() => z.number().int().nonnegative());
const chatIdsSchema = lazySchema(() =>
  z
    .array(idSchema)
    .max(CHAT_DELETE_PREVIEW_LIMIT)
    .refine((ids) => new Set(ids).size === ids.length, "Name each chat once."),
);

export const chatDeletePreviewRequestSchema = lazySchema(() =>
  z.strictObject({
    epicId: idSchema,
    root: archivedChatIdentitySchema,
    scope: z.enum(["root", "branch"]),
    knownChatIds: chatIdsSchema.optional(),
  }),
);
export type ChatDeletePreviewRequest = z.infer<
  typeof chatDeletePreviewRequestSchema
>;

const blockerSchema = lazySchema(() =>
  z.union([
    z.strictObject({
      reason: z.enum(["working", "nested-bot", "unknown-thread-bot"]),
      chat: archivedChatIdentitySchema.optional(),
      title: z.string().optional(),
    }),
    z.strictObject({ reason: z.enum(["wrong-owner", "writer-refused"]) }),
  ]),
);
export type ChatDeletePreviewBlocker = z.infer<typeof blockerSchema>;

export const chatDeletePreviewResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("preview"),
      threads: countSchema,
      workers: countSchema,
      total: countSchema,
      blocker: blockerSchema.nullable(),
      memberHostIds: z
        .array(
          z.strictObject({
            hostId: idSchema,
            hasDescendantWorker: z.boolean(),
          }),
        )
        .max(CHAT_DELETE_PREVIEW_LIMIT)
        .refine(
          (hosts) =>
            new Set(hosts.map(({ hostId }) => hostId)).size === hosts.length,
        ),
      matchedChatIds: chatIdsSchema,
      directChildren: countSchema,
      soleDescendantTitle: z.string().nullable(),
    }),
    z.strictObject({ kind: z.literal("incomplete") }),
    z.strictObject({ kind: z.literal("unavailable") }),
  ]),
);
export type ChatDeletePreviewResponse = z.infer<
  typeof chatDeletePreviewResponseSchema
>;

/** The addressed computer previews the writer's current scope without a write. */
export const epicPreviewChatDeleteV10 = defineRpcContract({
  method: "epic.previewChatDelete",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: chatDeletePreviewRequestSchema,
  responseSchema: chatDeletePreviewResponseSchema,
});
