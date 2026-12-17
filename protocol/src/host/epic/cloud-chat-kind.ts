import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatKindSchema } from "@traycer/protocol/host/epic/chat-records";
import { cloudChatSummarySchema } from "@traycer/protocol/host/epic/cloud-chat";

/**
 * The list row: the cloud chat summary plus what the chat's owning host
 * stated it is, as the cloud row stores it.
 *
 * - `chatKind`: written once by the owning host. Absent when that host never
 *   stated it (an older Traycer, a chat not sorted yet) and from a server
 *   that stores no kinds. A reader never guesses one from the row's position.
 * - `threadOf`: the chat id of the bot, under the same owner, this chat is a
 *   thread of. Absent on every chat that is not a thread.
 */
export const cloudChatSummaryV13Schema = lazySchema(() =>
  cloudChatSummarySchema.extend({
    threadOf: z.string().min(1).optional(),
    chatKind: chatKindSchema.optional(),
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
