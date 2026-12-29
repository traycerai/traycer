import { z } from "zod";
import { defineRpcContract } from "../framework/index";
import { lazySchema } from "../framework/lazy-schema";
import { chatRequestInputSchema } from "../persistence/epic/content-blocks";
import { chatRequestSchema } from "./agent/gui/subscribe";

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
    agentId: idSchema,
    agentName: z.string().nullable(),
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
  z.object({ requestId: idSchema, raisedAt: z.number() }).and(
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
          content: chatRequestSchema.options[1].shape.payload,
        })
        .and(actionStateSchema),
      z.object({
        kind: z.literal("secret"),
        content: chatRequestSchema.options[2].shape.payload,
        answerable: z.literal(false),
        reason: z.literal("secret"),
      }),
    ]),
  ),
);
export type WaitingChatRequest = z.infer<typeof waitingChatRequestSchema>;

export const chatListWaitingRequestsResultSchema = lazySchema(() =>
  z.object({
    chat: waitingRequestChatSchema.nullable(),
    requests: z.array(waitingChatRequestSchema),
  }),
);
export type ChatListWaitingRequestsResult = z.infer<
  typeof chatListWaitingRequestsResultSchema
>;

export const waitingRequestsToolResultSchema = lazySchema(() =>
  z.object({
    contentSource: z.literal("other-agents"),
    requests: z.array(
      z.union([
        waitingRequestChatSchema
          .extend({
            // UTF-8 JSON [hostId, epicId, chatId, requestId], in unpadded base64url.
            handle: z.string().regex(/^wr1\.[A-Za-z0-9_-]+$/),
          })
          .and(waitingChatRequestSchema),
        waitingRequestChatSchema.extend({
          agentId: idSchema.nullable(),
          requestId: z.null(),
          handle: z.null(),
          raisedAt: z.number(),
          kind: z.null(),
          content: z.null(),
          answerable: z.literal(false),
          reason: z.literal("computer-off"),
        }),
      ]),
    ),
  }),
);
export type WaitingRequestsToolResult = z.infer<
  typeof waitingRequestsToolResultSchema
>;

export const chatListWaitingRequestsV10 = defineRpcContract({
  method: "chat.listWaitingRequests",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatListWaitingRequestsInputSchema,
  responseSchema: chatListWaitingRequestsResultSchema,
});
