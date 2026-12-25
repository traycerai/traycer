import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

const recordIdSchema = lazySchema(() => z.uuid().lowercase());

/** The chat of a task an "Open in Traycer" link names. */
export const chatLinkSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("chatLink"),
    epicId: recordIdSchema,
    botChatId: recordIdSchema,
    /** The bot's own chat id again when the link names the bot itself. */
    chatId: recordIdSchema,
  }),
);
export type ChatLink = z.infer<typeof chatLinkSchema>;

/** Reads `<scheme>://open/<taskId>/<botChatId>/<chatId>`, and nothing else. */
export function parseChatLink(url: string, scheme: string): ChatLink | null {
  // Compare the original text: URL parsing would normalize spellings no link
  // of ours has.
  const prefix = `${scheme}://open/`;
  if (!url.startsWith(prefix)) return null;
  const ids = url.slice(prefix.length).split("/");
  if (ids.length !== 3) return null;
  const [epicId, botChatId, chatId] = ids;
  const link = chatLinkSchema.safeParse({
    kind: "chatLink",
    epicId,
    botChatId,
    chatId,
  });
  return link.success ? link.data : null;
}
