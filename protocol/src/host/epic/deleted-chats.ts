import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/index";

export const readDeletedChatsRequestSchema = lazySchema(() =>
  z.object({ epicId: z.string().min(1) }),
);
export type ReadDeletedChatsRequest = z.infer<
  typeof readDeletedChatsRequestSchema
>;

/**
 * The deleted chats of a task that the cloud names for the viewer: their own,
 * and those of a team environment they belong to. The cloud names a bounded
 * number of recent ones, so a chat that is not in the answer is not known to be
 * deleted; it is never a statement that the chat exists.
 *
 * `chatId` is the id the cloud holds the chat under (`cloudChatIdOf`). An id
 * that a live chat of the task also holds is left out: a chat that moved to
 * another owner keeps its id.
 */
export const readDeletedChatsResponseSchema = lazySchema(() =>
  z.object({
    deletedChats: z.array(
      z.object({
        chatId: z.string().min(1),
        ownerUserId: z.string().min(1),
      }),
    ),
  }),
);
export type ReadDeletedChatsResponse = z.infer<
  typeof readDeletedChatsResponseSchema
>;

// Its own optional method: a client of a peer without it keeps showing a chat
// until the chat's own computer answers for it.
export const epicReadDeletedChatsV10 = defineRpcContract({
  method: "epic.readDeletedChats",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: readDeletedChatsRequestSchema,
  responseSchema: readDeletedChatsResponseSchema,
});
