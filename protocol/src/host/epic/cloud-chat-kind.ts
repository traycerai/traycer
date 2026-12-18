import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  chatKindSchema,
  chatOldHistorySchema,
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
