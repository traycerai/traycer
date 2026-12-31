import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  chatKindSchema,
  chatOldHistorySchema,
  chatRecordFirstMessageAtSchema,
  chatRecordFirstMessageWithoutTimeSchema,
  chatRecordPublicIdSchema,
  refineChatRecordFirstMessage,
} from "@traycer/protocol/host/epic/chat-records";
import {
  cloudChatSummarySchema,
  cloudChatVisibilitySchema,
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

/**
 * The `@1.6` cloud chat summary: the `@1.5` summary plus `ownVisibility`, the
 * chat's own sharing choice, apart from the privacy it takes from a private
 * bot or thread above it. `visibility` stays the effective value every
 * reader enforces.
 *
 * Present only from a server that keeps each chat's own choice, so its
 * presence on a row is the sign that the server cascades privacy from a bot
 * to its threads and workers. Absent is not a choice and is never read as one.
 */
export const cloudChatSummaryV16Schema = lazySchema(() =>
  cloudChatSummaryV15Schema.safeExtend({
    ownVisibility: cloudChatVisibilitySchema.optional(),
  }),
);
export type CloudChatSummaryV16 = z.infer<typeof cloudChatSummaryV16Schema>;

/**
 * `sharingDefault`: the viewer's own sharing preference for the task, the
 * visibility their new bots take. Present only from a server that cascades
 * privacy on this task, and on an empty list too; absent is not a
 * preference and is never read as one.
 */
export const listCloudChatsResponseV16Schema = lazySchema(() =>
  z.object({
    chats: z.array(cloudChatSummaryV16Schema),
    sharingDefault: cloudChatVisibilitySchema.optional(),
  }),
);
export type ListCloudChatsResponseV16 = z.infer<
  typeof listCloudChatsResponseV16Schema
>;

/**
 * The `@1.7` cloud chat summary: the `@1.6` summary plus `publicId`, the
 * chat's public id with the meaning it has on an `epic.listChatRecords` row:
 * never the storage id echoed back (compared with letter case folded), and
 * `null` when the row has no other id than its storage id, or none yet.
 *
 * Each cloud row states its own. A chat whose history split has two rows, and
 * the second one's id is not the first's: `epic.listChatPublicationTargets`
 * says which rows are one chat.
 *
 * Required at this minor. A peer before it sends no key, and the upgrade path
 * fills `null`.
 */
export const cloudChatSummaryV17Schema = lazySchema(() =>
  cloudChatSummaryV16Schema.safeExtend({
    publicId: chatRecordPublicIdSchema,
  }),
);
export type CloudChatSummaryV17 = z.infer<typeof cloudChatSummaryV17Schema>;

export const listCloudChatsResponseV17Schema = lazySchema(() =>
  listCloudChatsResponseV16Schema.extend({
    chats: z.array(cloudChatSummaryV17Schema),
  }),
);
export type ListCloudChatsResponseV17 = z.infer<
  typeof listCloudChatsResponseV17Schema
>;

/**
 * `epic.setCloudChatVisibility@1.2`: the flipped chat as a list row, plus
 * every chat whose effective visibility the flip changed.
 *
 * - `chat`: the target, in the `@1.6` list row's shape, so it can replace
 *   the cached list row whole.
 * - `changedChats`: the target when its effective visibility moved, and each
 *   thread and worker under it that moved with it. Absent when the server
 *   does not report them (it predates cascading privacy, or has it off); the
 *   flip then changed `chat` alone, if anything.
 */
export const setCloudChatVisibilityResponseV12Schema = lazySchema(() =>
  z.object({
    chat: cloudChatSummaryV16Schema,
    changedChats: z.array(cloudChatSummaryV16Schema).optional(),
  }),
);
export type SetCloudChatVisibilityResponseV12 = z.infer<
  typeof setCloudChatVisibilityResponseV12Schema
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
