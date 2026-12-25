import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** The most threads one `epic.readThreadStarts` request may ask about. */
export const THREAD_STARTS_READ_MAX_THREADS = 100;

/**
 * Whether the message a thread started from is still in its bot's chat, as
 * the host that owns that chat sees it:
 *
 * - `present`: the message is there: a person's message by its id, or a bot
 *   bubble by its block id. An id written again after a removal is there.
 * - `removed`: the host checked its own copy of the bot's chat, after any
 *   action in progress there settled, and the message is not in it.
 * - `unknown`: the host cannot tell: it does not hold the bot's chat, a
 *   write is still uncertain, or the read failed. Never a claim either way.
 */
export const threadStartSchema = lazySchema(() =>
  z.enum(["present", "removed", "unknown"]),
);
export type ThreadStart = z.infer<typeof threadStartSchema>;

/** The longest start message a reply carries; a longer one is cut. */
export const THREAD_START_MESSAGE_MAX_CHARS = 64_000;

/** The message a thread started from, as its bot's chat shows it. */
export const threadStartMessageSchema = lazySchema(() =>
  z.object({
    /** Whether the bot wrote it, in markdown, or a person, in plain text. */
    from: z.enum(["bot", "person"]),
    text: z.string().min(1).max(THREAD_START_MESSAGE_MAX_CHARS),
  }),
);
export type ThreadStartMessage = z.infer<typeof threadStartMessageSchema>;

/**
 * One thread a reader asks about. Chat ids are minted per owner, so the
 * owner the reader expects is part of the key; a thread the host holds under
 * another owner is answered `unknown`.
 */
export const threadStartsReadThreadSchema = lazySchema(() =>
  z.object({
    chatId: z.string().min(1),
    ownerUserId: z.string().min(1),
  }),
);
export type ThreadStartsReadThread = z.infer<
  typeof threadStartsReadThreadSchema
>;

/**
 * Refuses a list naming one `(ownerUserId, chatId)` pair twice. The same
 * chat id under two owners is two threads, and stays two entries.
 */
function refineDistinctThreads(
  threads: readonly { readonly chatId: string; readonly ownerUserId: string }[],
  context: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  threads.forEach((thread, index) => {
    // JSON, not a separator: either id may contain any character, so a joined
    // key could make two different pairs equal.
    const key = JSON.stringify([thread.ownerUserId, thread.chatId]);
    if (seen.has(key)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [index],
        message: "each owner and chat pair appears at most once",
      });
    }
    seen.add(key);
  });
}

/**
 * `epic.readThreadStarts@1.0`: asks the host that owns the threads' bots
 * whether each thread's starting message is still there. The host reads each
 * thread's bot and starting message from its own saved thread; the request
 * names no message. Each `(ownerUserId, chatId)` pair appears at most once:
 * a request naming one twice is refused, not merged.
 */
export const readThreadStartsRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    threads: z
      .array(threadStartsReadThreadSchema)
      .min(1)
      .max(THREAD_STARTS_READ_MAX_THREADS)
      .superRefine(refineDistinctThreads),
  }),
);
export type ReadThreadStartsRequest = z.infer<
  typeof readThreadStartsRequestSchema
>;

/**
 * One answer per thread asked about, under the pair the request named,
 * except a thread the caller may read that started fresh (from no message),
 * which is left out. A thread the host does not hold, or the caller may not
 * read, is answered `unknown`, the same as one it cannot check: the answer
 * carries nothing about a thread but its start.
 */
export const threadStartsReadResultSchemaV10 = lazySchema(() =>
  z.object({
    chatId: z.string().min(1),
    ownerUserId: z.string().min(1),
    start: threadStartSchema,
  }),
);
/**
 * `epic.readThreadStarts@1.1` adds `message`: the starting message itself, on
 * a `present` start only, to a caller who may also read the bot's chat.
 * Absent when it has no text of its own, or the host is older.
 */
export const threadStartsReadResultSchema = lazySchema(() =>
  threadStartsReadResultSchemaV10.extend({
    message: threadStartMessageSchema.optional(),
  }),
);
export type ThreadStartsReadResult = z.infer<
  typeof threadStartsReadResultSchema
>;

/**
 * At most one result per `(ownerUserId, chatId)` pair, and never more than a
 * request may ask about: a reply naming a pair twice is refused, so a caller
 * never meets two answers for one thread.
 */
export const readThreadStartsResponseSchemaV10 = lazySchema(() =>
  z.object({
    threads: z
      .array(threadStartsReadResultSchemaV10)
      .max(THREAD_STARTS_READ_MAX_THREADS)
      .superRefine(refineDistinctThreads),
  }),
);
export const readThreadStartsResponseSchema = lazySchema(() =>
  z.object({
    threads: z
      .array(threadStartsReadResultSchema)
      .max(THREAD_STARTS_READ_MAX_THREADS)
      .superRefine(refineDistinctThreads),
  }),
);
export type ReadThreadStartsResponse = z.infer<
  typeof readThreadStartsResponseSchema
>;
