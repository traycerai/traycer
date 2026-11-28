import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** The most memory text one chat holds, in UTF-8 bytes. */
export const CHAT_MEMORY_MAX_BYTES = 16 * 1024;

/**
 * A chat's memory text: free text its owner keeps beside the chat. Bounded in
 * UTF-8 bytes rather than characters, so the cap is what the stores hold.
 */
export const chatMemoryTextSchema = lazySchema(() =>
  z
    .string()
    .refine(
      (text) => new TextEncoder().encode(text).length <= CHAT_MEMORY_MAX_BYTES,
      { message: `memory is over ${String(CHAT_MEMORY_MAX_BYTES)} bytes` },
    ),
);

/**
 * `epic.getChatMemory@1.0`: one chat's memory text. Owner only: a chat the
 * caller does not own, a chat this host does not hold and a chat with no
 * memory all answer `memory: null`, so the reply says nothing about chats
 * outside the caller's own.
 */
export const getChatMemoryRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
  }),
);
export type GetChatMemoryRequest = z.infer<typeof getChatMemoryRequestSchema>;

export const getChatMemoryResponseSchema = lazySchema(() =>
  z.object({ memory: chatMemoryTextSchema.nullable() }),
);
export type GetChatMemoryResponse = z.infer<typeof getChatMemoryResponseSchema>;

/**
 * `epic.setChatMemory@1.0`: replaces one chat's memory text; `null` clears
 * it. Owner only: a chat the caller does not own answers `updated: false`,
 * the same answer as a chat this host does not hold.
 */
export const setChatMemoryRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    memory: chatMemoryTextSchema.nullable(),
  }),
);
export type SetChatMemoryRequest = z.infer<typeof setChatMemoryRequestSchema>;

export const setChatMemoryResponseSchema = lazySchema(() =>
  z.object({ updated: z.boolean() }),
);
export type SetChatMemoryResponse = z.infer<typeof setChatMemoryResponseSchema>;
