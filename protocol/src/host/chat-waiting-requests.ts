import { z } from "zod";
import {
  defineDowngradePath,
  defineRpcContract,
  defineUpgradePath,
} from "../framework/index";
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

const waitingRequestActionSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("answer"),
        values: z.record(z.string(), chatRequestFieldValueSchema),
      })
      .strict(),
    z.object({ kind: z.literal("skip") }).strict(),
    z.object({ kind: z.literal("deny"), note: z.string().nullable() }).strict(),
    z.object({ kind: z.literal("allow") }).strict(),
  ]),
);
export const waitingRequestActionSchema = lazySchema(() => {
  const [answer, skip, deny, allow] = waitingRequestActionSchemaV10.options;
  return z.discriminatedUnion("kind", [
    answer,
    skip,
    deny,
    allow.extend({ scope: permissionRequestAllowScopeSchema.optional() }),
  ]);
});
export type WaitingRequestAction = z.infer<typeof waitingRequestActionSchema>;

const chatSettleWaitingRequestInputSchemaV10 = lazySchema(() =>
  z
    .object({
      epicId: idSchema,
      chatId: idSchema,
      requestId: idSchema,
      requestKey: z.string().min(1).max(256),
      action: waitingRequestActionSchemaV10,
    })
    .strict(),
);
const chatSettleWaitingRequestInputSchema = lazySchema(() =>
  chatSettleWaitingRequestInputSchemaV10.extend({
    action: waitingRequestActionSchema,
    /** Set by the assistant's host after the person confirms this card. */
    confirmedFingerprint: relayedApprovalFingerprintSchema.optional(),
  }),
);
export type ChatSettleWaitingRequestInput = z.infer<
  typeof chatSettleWaitingRequestInputSchema
>;

const chatSettleWaitingRequestResultSchemaV10 = lazySchema(() =>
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
      ]),
    }),
    z.object({
      kind: z.literal("invalid-values"),
      fieldId: z.string().nullable(),
      message: z.string(),
    }),
  ]),
);
const chatSettleWaitingRequestResultSchema = lazySchema(() => {
  const [settled, alreadySettled, moved, notFound, notAllowed, invalidValues] =
    chatSettleWaitingRequestResultSchemaV10.options;
  return z.discriminatedUnion("kind", [
    settled,
    alreadySettled,
    moved,
    notFound,
    notAllowed.extend({
      reason: z.enum([
        ...notAllowed.shape.reason.options,
        "allow-on-screen",
        "approval-changed",
      ]),
    }),
    invalidValues,
  ]);
});
export type ChatSettleWaitingRequestResult = z.infer<
  typeof chatSettleWaitingRequestResultSchema
>;

export const chatSettleWaitingRequestV10 = defineRpcContract({
  method: "chat.settleWaitingRequest",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatSettleWaitingRequestInputSchemaV10,
  responseSchema: chatSettleWaitingRequestResultSchemaV10,
});

export const chatSettleWaitingRequestV20 = defineRpcContract({
  method: "chat.settleWaitingRequest",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: chatSettleWaitingRequestInputSchema,
  responseSchema: chatSettleWaitingRequestResultSchema,
});

export const chatSettleWaitingRequestUpgradeV10ToV20 = defineUpgradePath<
  typeof chatSettleWaitingRequestV10,
  typeof chatSettleWaitingRequestV20
>({
  from: chatSettleWaitingRequestV10.schemaVersion,
  to: chatSettleWaitingRequestV20.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const chatSettleWaitingRequestDowngradeV20ToV10 = defineDowngradePath<
  typeof chatSettleWaitingRequestV20,
  typeof chatSettleWaitingRequestV10
>({
  from: chatSettleWaitingRequestV20.schemaVersion,
  to: chatSettleWaitingRequestV10.schemaVersion,
  downgradeRequest: ({ action, confirmedFingerprint, ...address }) => {
    if (
      confirmedFingerprint !== undefined ||
      (action.kind === "allow" && action.scope !== undefined)
    )
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message: "This computer cannot receive a relayed confirmation.",
        },
      };
    return {
      ok: true,
      value: {
        ...address,
        action: action.kind === "allow" ? { kind: "allow" } : action,
      },
    };
  },
  downgradeResponse: (response) => ({
    ok: true,
    value: chatSettleWaitingRequestResultSchemaV10.parse(
      response.kind === "not-allowed" &&
        (response.reason === "allow-on-screen" ||
          response.reason === "approval-changed")
        ? { ...response, reason: "allow-requires-confirmation" }
        : response,
    ),
  }),
});
