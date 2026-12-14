import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { connectorProposalStampSchema } from "@traycer/protocol/persistence/epic/connector-proposal";

/** A dismissal identifies a host-stamped proposal by its block. */
export const chatConnectorProposalRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    blockId: z.string().min(1),
    action: z.literal("dismiss"),
  }),
);
export type ChatConnectorProposalRequest = z.infer<
  typeof chatConnectorProposalRequestSchema
>;

export const chatConnectorProposalResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("proposal"),
      proposal: connectorProposalStampSchema,
    }),
    z.object({
      kind: z.literal("error"),
      code: z.enum(["not-allowed", "not-proposal", "session-unavailable"]),
    }),
  ]),
);
export type ChatConnectorProposalResponse = z.infer<
  typeof chatConnectorProposalResponseSchema
>;

export const chatConnectorProposalV10 = defineRpcContract({
  method: "chat.connectorProposal",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatConnectorProposalRequestSchema,
  responseSchema: chatConnectorProposalResponseSchema,
});
