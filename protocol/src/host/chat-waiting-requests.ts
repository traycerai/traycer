import { z } from "zod";
import { defineRpcContract } from "../framework/index";
import { lazySchema } from "../framework/lazy-schema";
import {
  chatRequestFieldValueSchema,
  chatRequestInputSchema,
  chatRequestSettlementSchema,
} from "../persistence/epic/content-blocks";
import {
  chatRequestSchemaV154,
  permissionRequestAllowScopeSchema,
  relayedApprovalFingerprintSchema,
} from "./agent/gui/subscribe";

const idSchema = lazySchema(() => z.string().min(1));

export const chatListWaitingRequestsInputSchema = lazySchema(() =>
  z.object({ epicId: idSchema, chatId: idSchema }).strict(),
);
export type ChatListWaitingRequestsInput = z.infer<
  typeof chatListWaitingRequestsInputSchema
>;

const waitingRequestChatSchema = lazySchema(() =>
  z.object({
    epicId: idSchema,
    epicTitle: z.string().nullable(),
    chatId: idSchema,
    chatTitle: z.string().nullable(),
    botId: idSchema.nullable(),
    botName: z.string().nullable(),
  }),
);
export type WaitingRequestChat = z.infer<typeof waitingRequestChatSchema>;

const actionStateSchema = lazySchema(() =>
  z.union([
    z.object({ answerable: z.literal(true), reason: z.null() }),
    z.object({
      answerable: z.literal(false),
      reason: z.literal("on-screen-only"),
    }),
  ]),
);

const waitingChatRequestSchema = lazySchema(() =>
  z
    .object({
      requestId: idSchema,
      raisedAt: z.number(),
      agentId: idSchema,
      agentName: z.string().nullable(),
    })
    .and(
      z.union([
        z
          .object({
            kind: z.literal("input"),
            content: chatRequestInputSchema,
          })
          .and(actionStateSchema),
        z
          .object({
            kind: z.literal("permission"),
            content: chatRequestSchemaV154.options[1].shape.payload,
          })
          .and(actionStateSchema),
        z.object({
          kind: z.literal("secret"),
          content: chatRequestSchemaV154.options[2].shape.payload,
          answerable: z.literal(false),
          reason: z.literal("secret"),
        }),
      ]),
    ),
);
export type WaitingChatRequest = z.infer<typeof waitingChatRequestSchema>;

export const chatListWaitingRequestsResultSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("found"),
      chat: waitingRequestChatSchema,
      requests: z.array(waitingChatRequestSchema),
    }),
    z.object({ kind: z.literal("moved"), ownerHostId: idSchema.nullable() }),
    z.object({ kind: z.literal("access-unconfirmed") }),
    z.object({ kind: z.literal("gone") }),
  ]),
);
export type ChatListWaitingRequestsResult = z.infer<
  typeof chatListWaitingRequestsResultSchema
>;

export const chatListWaitingRequestsV10 = defineRpcContract({
  method: "chat.listWaitingRequests",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatListWaitingRequestsInputSchema,
  responseSchema: chatListWaitingRequestsResultSchema,
});

export const waitingRequestActionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("answer"),
        values: z.record(
          z.string(),
          z.union([chatRequestFieldValueSchema, z.string()]),
        ),
      })
      .strict(),
    z.object({ kind: z.literal("skip") }).strict(),
    z.object({ kind: z.literal("deny"), note: z.string().nullable() }).strict(),
    z
      .object({
        kind: z.literal("allow"),
        scope: permissionRequestAllowScopeSchema.optional(),
      })
      .strict(),
  ]),
);
export type WaitingRequestAction = z.infer<typeof waitingRequestActionSchema>;

const chatSettleWaitingRequestInputSchema = lazySchema(() =>
  z
    .object({
      epicId: idSchema,
      chatId: idSchema,
      requestId: idSchema,
      requestKey: z.string().min(1).max(256),
      action: waitingRequestActionSchema,
      /** Set by the assistant's host after the person confirms this card. */
      confirmedFingerprint: relayedApprovalFingerprintSchema.optional(),
    })
    .strict(),
);
export type ChatSettleWaitingRequestInput = z.infer<
  typeof chatSettleWaitingRequestInputSchema
>;

const chatSettleWaitingRequestResultSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("settled"),
      settlement: chatRequestSettlementSchema,
    }),
    z.object({
      kind: z.literal("already-settled"),
      settlement: chatRequestSettlementSchema,
    }),
    z.object({ kind: z.literal("moved"), ownerHostId: idSchema.nullable() }),
    z.object({ kind: z.literal("not-found") }),
    z.object({
      kind: z.literal("not-allowed"),
      reason: z.enum([
        "access-unconfirmed",
        "permission-denied",
        "secret",
        "on-screen-only",
        "wrong-kind",
        "allow-requires-confirmation",
        "allow-on-screen",
        "approval-changed",
      ]),
    }),
    z.object({
      kind: z.literal("invalid-values"),
      fieldId: z.string().nullable(),
      message: z.string(),
    }),
  ]),
);
export type ChatSettleWaitingRequestResult = z.infer<
  typeof chatSettleWaitingRequestResultSchema
>;

export const chatSettleWaitingRequestV10 = defineRpcContract({
  method: "chat.settleWaitingRequest",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatSettleWaitingRequestInputSchema,
  responseSchema: chatSettleWaitingRequestResultSchema,
});
