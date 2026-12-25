import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { webhookStampSchema } from "@traycer/protocol/environment/connector-webhooks";
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { triggerProposalStampSchema } from "@traycer/protocol/persistence/epic/connector-proposal";

const proposalAnswer = lazySchema(() =>
  z.object({
    kind: z.literal("proposal"),
    proposal: triggerProposalStampSchema,
  }),
);

const errorAnswer = lazySchema(() =>
  z.object({
    kind: z.literal("error"),
    code: z.enum(["not-allowed", "not-proposal", "session-unavailable"]),
  }),
);

/** A dismissal identifies a host-stamped proposal by its block. */
export const chatTriggerProposalRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    blockId: z.string().min(1),
    action: z.literal("dismiss"),
  }),
);

export const chatTriggerProposalResponseSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [proposalAnswer, errorAnswer]),
);

export const chatTriggerProposalV10 = defineRpcContract({
  method: "chat.triggerProposal",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatTriggerProposalRequestSchemaV10,
  responseSchema: chatTriggerProposalResponseSchemaV10,
});

/**
 * `allowed` tells the computer that the webhook on this block was added or
 * resumed, so that it settles the card it left in the chat.
 */
export const chatTriggerProposalRequestSchema = lazySchema(() =>
  chatTriggerProposalRequestSchemaV10.extend({
    action: z.enum(["dismiss", "allowed"]),
  }),
);
export type ChatTriggerProposalRequest = z.infer<
  typeof chatTriggerProposalRequestSchema
>;

export const chatTriggerProposalResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    proposalAnswer,
    z.object({ kind: z.literal("webhook"), webhook: webhookStampSchema }),
    errorAnswer,
  ]),
);
export type ChatTriggerProposalResponse = z.infer<
  typeof chatTriggerProposalResponseSchema
>;

export const chatTriggerProposalV11 = defineRpcContract({
  method: "chat.triggerProposal",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: chatTriggerProposalRequestSchema,
  responseSchema: chatTriggerProposalResponseSchema,
});

export const chatTriggerProposalUpgradeV10ToV11 = defineUpgradePath<
  typeof chatTriggerProposalV10,
  typeof chatTriggerProposalV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * A 1.0 app draws no webhook card, so a press on such a block is a press on
 * something it does not know as a proposal.
 */
export function projectChatTriggerProposalResponseToV10(
  response: ChatTriggerProposalResponse,
): z.infer<typeof chatTriggerProposalResponseSchemaV10> {
  return response.kind === "webhook"
    ? { kind: "error", code: "not-proposal" }
    : response;
}
