import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** The longest description a bot may have, in characters. */
export const CHAT_DESCRIPTION_MAX_LENGTH = 500;

/**
 * What a bot is for, in plain text: one short field beside its name and
 * mascot. It is the bot's, and its threads share it. The host stores it
 * trimmed, so a stored description is never empty or blank at either end.
 */
export const chatDescriptionSchema = lazySchema(() =>
  z.string().min(1).max(CHAT_DESCRIPTION_MAX_LENGTH),
);
export type ChatDescription = z.infer<typeof chatDescriptionSchema>;

/**
 * `epic.setChatDescription@1.0`: replaces one bot's description; `null`
 * clears it. The host trims the text and stores a blank one as `null`.
 * Owner only: a chat the caller does not own answers `updated: false`, the
 * same answer as a chat this host does not hold.
 */
export const setChatDescriptionRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    description: chatDescriptionSchema.nullable(),
  }),
);
export type SetChatDescriptionRequest = z.infer<
  typeof setChatDescriptionRequestSchema
>;

export const setChatDescriptionResponseSchema = lazySchema(() =>
  z.object({ updated: z.boolean() }),
);
export type SetChatDescriptionResponse = z.infer<
  typeof setChatDescriptionResponseSchema
>;
