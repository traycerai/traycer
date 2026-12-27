import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { connectorProposalStampSchema } from "@traycer/protocol/persistence/epic/connector-proposal";

/** A dismissal identifies a host-stamped proposal by its block. */
const chatConnectorProposalRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    blockId: z.string().min(1),
    action: z.literal("dismiss"),
  }),
);

/** `added`: GitHub reports the repository the proposal asks for. */
const chatConnectorProposalRequestSchemaV11 = lazySchema(() =>
  chatConnectorProposalRequestSchemaV10.extend({
    action: z.enum(["dismiss", "added"]),
  }),
);

/** Reopen the same dismissed block without adding a card or a chat turn. */
export const chatConnectorProposalRequestSchema = lazySchema(() =>
  chatConnectorProposalRequestSchemaV11.extend({
    action: z.enum(["dismiss", "added", "reopen"]),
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
  requestSchema: chatConnectorProposalRequestSchemaV10,
  responseSchema: chatConnectorProposalResponseSchema,
});

export const chatConnectorProposalV11 = defineRpcContract({
  method: "chat.connectorProposal",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: chatConnectorProposalRequestSchemaV11,
  responseSchema: chatConnectorProposalResponseSchema,
});

export const chatConnectorProposalUpgradeV10ToV11 = defineUpgradePath<
  typeof chatConnectorProposalV10,
  typeof chatConnectorProposalV11
>({
  from: chatConnectorProposalV10.schemaVersion,
  to: chatConnectorProposalV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const chatConnectorProposalV12 = defineRpcContract({
  method: "chat.connectorProposal",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: chatConnectorProposalRequestSchema,
  responseSchema: chatConnectorProposalResponseSchema,
});

export const chatConnectorProposalUpgradeV11ToV12 = defineUpgradePath<
  typeof chatConnectorProposalV11,
  typeof chatConnectorProposalV12
>({
  from: chatConnectorProposalV11.schemaVersion,
  to: chatConnectorProposalV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
