import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  chatKindSchema,
  chatOldHistorySchema,
  chatRecordFirstMessageAtSchema,
  chatRecordFirstMessageWithoutTimeSchema,
  refineChatRecordFirstMessage,
} from "@traycer/protocol/host/epic/chat-records";
import {
  cloudChatSummarySchema,
  resolveCloudChatHeadOutcomeSchema,
} from "@traycer/protocol/host/epic/cloud-chat";

/**
 * The `@1.3` cloud chat summary: the base summary plus what the chat's owning
 * host stated it is and its durable history fact, as the cloud row stores them.
 *
 * - `chatKind`: written once by the owning host. Absent when that host never
 *   stated it (an older Traycer, a chat not sorted yet) and from a server
 *   that stores no kinds. A reader never guesses one from the row's position.
 * - `threadOf`: the chat id of the bot, under the same owner, this chat is a
 *   thread of. Absent on every chat that is not a thread.
 * - `oldHistory`: the chat's durable history fact. Absent when the owning host
 *   has not published one yet.
 */
export const cloudChatSummaryV13Schema = lazySchema(() =>
  cloudChatSummarySchema.extend({
    threadOf: z.string().min(1).optional(),
    chatKind: chatKindSchema.optional(),
    oldHistory: chatOldHistorySchema.optional(),
  }),
);
export type CloudChatSummaryV13 = z.infer<typeof cloudChatSummaryV13Schema>;

/**
 * Every `task`-visible chat in the task plus the viewer's OWN private rows.
 *
 * ACL-filtered per caller, so two viewers on one installation have different
 * correct answers and anything caching this must key on the viewer as well as
 * the task.
 */
export const listCloudChatsResponseV13Schema = lazySchema(() =>
  z.object({
    chats: z.array(cloudChatSummaryV13Schema),
  }),
);
export type ListCloudChatsResponseV13 = z.infer<
  typeof listCloudChatsResponseV13Schema
>;

/**
 * The `@1.4` cloud chat summary: the `@1.3` summary plus two facts the owning
 * host stated on the chat's record row. An absent key is a server or host
 * that does not say.
 *
 * - `firstMessageAt` (`chatRecordFirstMessageAtSchema`): `null` when nothing
 *   was ever sent in the chat. Absent reads as written.
 * - `anchorMessageId`: the message a thread was started from; `null` when the
 *   chat was not started from a message. Absent reads as not known, never as
 *   not anchored.
 */
export const cloudChatSummaryV14Schema = lazySchema(() =>
  cloudChatSummaryV13Schema.extend({
    firstMessageAt: chatRecordFirstMessageAtSchema,
    anchorMessageId: z.string().min(1).nullable().optional(),
  }),
);
export type CloudChatSummaryV14 = z.infer<typeof cloudChatSummaryV14Schema>;

export const listCloudChatsResponseV14Schema = lazySchema(() =>
  z.object({
    chats: z.array(cloudChatSummaryV14Schema),
  }),
);
export type ListCloudChatsResponseV14 = z.infer<
  typeof listCloudChatsResponseV14Schema
>;

/** The @1.4 cloud row plus positive evidence of writing without a known time. */
export const cloudChatSummaryV15Schema = lazySchema(() =>
  cloudChatSummaryV14Schema
    .extend({
      firstMessageWithoutTime: chatRecordFirstMessageWithoutTimeSchema,
    })
    .superRefine(refineChatRecordFirstMessage),
);
export type CloudChatSummaryV15 = z.infer<typeof cloudChatSummaryV15Schema>;

export const listCloudChatsResponseV15Schema = lazySchema(() =>
  z.object({ chats: z.array(cloudChatSummaryV15Schema) }),
);
export type ListCloudChatsResponseV15 = z.infer<
  typeof listCloudChatsResponseV15Schema
>;

export const resolveCloudChatHeadResponseV13Schema = lazySchema(() =>
  z
    .object({
      /** Null exactly when `outcome.status === "missing"` - no row, no summary. */
      chat: cloudChatSummaryV13Schema.nullable(),
      outcome: resolveCloudChatHeadOutcomeSchema,
    })
    .superRefine((response, ctx) => {
      const chatMustBeNull = response.outcome.status === "missing";
      if ((response.chat === null) !== chatMustBeNull) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["chat"],
          message: chatMustBeNull
            ? 'A "missing" outcome carries no summary - `chat` must be null.'
            : "A resolved outcome must carry its summary - `chat` must not be null.",
        });
      }
    }),
);
export type ResolveCloudChatHeadResponseV13 = z.infer<
  typeof resolveCloudChatHeadResponseV13Schema
>;
