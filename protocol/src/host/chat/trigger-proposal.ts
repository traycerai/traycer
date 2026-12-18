import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { triggerProposalStampSchema } from "@traycer/protocol/persistence/epic/connector-proposal";

/** A dismissal identifies a host-stamped proposal by its block. */
export const chatTriggerProposalRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    blockId: z.string().min(1),
    action: z.literal("dismiss"),
  }),
);
export type ChatTriggerProposalRequest = z.infer<
  typeof chatTriggerProposalRequestSchema
>;

export const chatTriggerProposalResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("proposal"),
      proposal: triggerProposalStampSchema,
    }),
    z.object({
      kind: z.literal("error"),
      code: z.enum(["not-allowed", "not-proposal", "session-unavailable"]),
    }),
  ]),
);
export type ChatTriggerProposalResponse = z.infer<
  typeof chatTriggerProposalResponseSchema
>;

export const chatTriggerProposalV10 = defineRpcContract({
  method: "chat.triggerProposal",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatTriggerProposalRequestSchema,
  responseSchema: chatTriggerProposalResponseSchema,
});
