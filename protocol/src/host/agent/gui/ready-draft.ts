import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/foundation";

/**
 * A Start-page draft being written: the task and chat ids it reserved, the
 * run settings and folders its Send would create with. The host keeps one
 * agent runtime ready for it while the stream is open.
 */
export const chatReadyDraftSubscribeOpenRequestSchema = lazySchema(() =>
  z.strictObject({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    settings: chatRunSettingsSchema,
    workspacePaths: z.array(z.string().min(1)),
  }),
);
export type ChatReadyDraftSubscribeOpenRequest = z.infer<
  typeof chatReadyDraftSubscribeOpenRequestSchema
>;

export const chatReadyDraftSubscribeServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("state"),
    hasBinaryPayload: z.literal(false),
    state: z.enum(["starting", "ready", "refused"]),
    reason: z.string().nullable(),
  }),
);
export type ChatReadyDraftSubscribeServerFrame = z.infer<
  typeof chatReadyDraftSubscribeServerFrameSchema
>;

export const chatReadyDraftSubscribeV10 = defineStreamRpcContract({
  method: "chat.readyDraft.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: chatReadyDraftSubscribeOpenRequestSchema,
  serverFrameSchema: chatReadyDraftSubscribeServerFrameSchema,
  clientFrameSchema: lazySchema(() => z.never()),
});
