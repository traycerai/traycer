import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  chatKindSchema,
  chatLastReplyAtSchema,
} from "@traycer/protocol/host/epic/chat-records";
import { cloudChatSummarySchema } from "@traycer/protocol/host/epic/cloud-chat";

/**
 * The first `epic.listCloudChats` minor whose rows state what each chat is:
 * `chatKind` and, for a thread, `threadOf`.
 *
 * 1.3 is unreleased: no release tag speaks it. If `main` reaches its own 1.3
 * first, this line is renumbered above main's at the merge, and this
 * threshold moves with it. Once a released host speaks 1.3, a new field needs
 * a new minor, a strip below it and a `COMPATIBILITY.md` entry.
 */
export const LIST_CLOUD_CHATS_KIND_MINOR = 3;

/**
 * The `@1.3` row: the `@1.1` row plus what the chat's owning host stated it
 * is, as the cloud row stores it.
 *
 * - `chatKind`: written once by the owning host. Absent when that host never
 *   stated it (an older Traycer, a chat not sorted yet) and from a server
 *   that stores no kinds. A reader never guesses one from the row's position.
 * - `threadOf`: the chat id of the bot, under the same owner, this chat is a
 *   thread of. Absent on every chat that is not a thread.
 *
 * Below 1.3 the host sends neither key.
 */
export const cloudChatSummaryV13Schema = lazySchema(() =>
  cloudChatSummarySchema.extend({
    threadOf: z.string().min(1).optional(),
    chatKind: chatKindSchema.optional(),
  }),
);
export type CloudChatSummaryV13 = z.infer<typeof cloudChatSummaryV13Schema>;

export const listCloudChatsResponseV13Schema = lazySchema(() =>
  z.object({
    chats: z.array(cloudChatSummaryV13Schema),
  }),
);
export type ListCloudChatsResponseV13 = z.infer<
  typeof listCloudChatsResponseV13Schema
>;

/**
 * The first `epic.listCloudChats` minor whose thread rows can state
 * `anchorRemovedAt`.
 */
export const LIST_CLOUD_CHATS_ANCHOR_REMOVED_MINOR = 4;

/**
 * The `@1.4` row: the `@1.3` row plus, on a thread, `anchorRemovedAt`: when
 * its starting message was confirmed removed from its bot's chat by an edit
 * or a delete, as the cloud row stores it. The host's clock when it first
 * knew, never shown and never an order. Absent on every other row, on a
 * thread whose removal is not confirmed, and from a server that stores none.
 *
 * Below 1.4 the host sends no key.
 */
export const cloudChatSummaryV14Schema = lazySchema(() =>
  cloudChatSummaryV13Schema.extend({
    anchorRemovedAt: z.number().int().nonnegative().optional(),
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

/** The first `epic.listCloudChats` minor whose rows can state `lastReplyAt`. */
export const LIST_CLOUD_CHATS_LAST_REPLY_MINOR = 5;

/**
 * The `@1.5` row: the `@1.4` row plus `lastReplyAt`
 * ({@link chatLastReplyAtSchema}), as the cloud row stores it. Absent from a
 * server that stores none and on a row whose host never stated it.
 *
 * Below 1.5 the host sends no key.
 */
export const cloudChatSummaryV15Schema = lazySchema(() =>
  cloudChatSummaryV14Schema.extend({
    lastReplyAt: chatLastReplyAtSchema.optional(),
  }),
);
export type CloudChatSummaryV15 = z.infer<typeof cloudChatSummaryV15Schema>;

export const listCloudChatsResponseV15Schema = lazySchema(() =>
  z.object({
    chats: z.array(cloudChatSummaryV15Schema),
  }),
);
export type ListCloudChatsResponseV15 = z.infer<
  typeof listCloudChatsResponseV15Schema
>;
