import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { connectorPostStampSchema } from "@traycer/protocol/persistence/epic/outside-conversation";

/**
 * A person's press on the line under a failed post, which its tool call block
 * names. `retry` sends the same post again: under its own id after `no_answer`,
 * so the service never gets it twice, and under a new one after any other
 * refusal, which the old id would only repeat. `dismiss` closes the line.
 */
export const chatConnectorPostRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    blockId: z.string().min(1),
    action: z.enum(["retry", "dismiss"]),
  }),
);
export type ChatConnectorPostRequest = z.infer<
  typeof chatConnectorPostRequestSchema
>;

/**
 * The post as it is after the press. A press that no longer applies, because
 * the post went out or was dismissed meanwhile, answers with the post alone.
 */
export const chatConnectorPostResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("post"),
      post: connectorPostStampSchema,
    }),
    z.object({
      kind: z.literal("error"),
      code: z.enum(["not-allowed", "not-post", "session-unavailable"]),
    }),
  ]),
);
export type ChatConnectorPostResponse = z.infer<
  typeof chatConnectorPostResponseSchema
>;

export const chatConnectorPostV10 = defineRpcContract({
  method: "chat.connectorPost",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatConnectorPostRequestSchema,
  responseSchema: chatConnectorPostResponseSchema,
});
