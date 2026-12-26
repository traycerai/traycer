import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";

/**
 * `epic.openAssistant@1.0`: the signed-in person's assistant task and the bot
 * in it. The host creates both the first time and answers the same ids after
 * that, from any of the person's computers. A team computer refuses.
 */
export const openAssistantRequestSchema = lazySchema(() => z.object({}));
export type OpenAssistantRequest = z.infer<typeof openAssistantRequestSchema>;
export const openAssistantResponseSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    botChatId: z.string().min(1),
  }),
);
export type OpenAssistantResponse = z.infer<typeof openAssistantResponseSchema>;
export const epicOpenAssistantV10 = defineRpcContract({
  method: "epic.openAssistant",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: openAssistantRequestSchema,
  responseSchema: openAssistantResponseSchema,
});
