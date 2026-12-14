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
 * `epic.readThreadStarts@1.0`: asks the host that owns the threads' bots
 * whether each thread's starting message is still there. The host reads each
 * thread's bot and starting message from its own saved thread; the request
 * names no message.
 */
export const readThreadStartsRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    threads: z
      .array(threadStartsReadThreadSchema)
      .min(1)
      .max(THREAD_STARTS_READ_MAX_THREADS),
  }),
);
export type ReadThreadStartsRequest = z.infer<
  typeof readThreadStartsRequestSchema
>;

/**
 * One answer per thread asked about, except a thread the caller may read
 * that started fresh (from no message), which is left out. A thread the host
 * does not hold, or the caller may not read, is answered `unknown`, the same
 * as one it cannot check: the answer carries nothing about a thread but its
 * start.
 */
export const threadStartsReadResultSchema = lazySchema(() =>
  z.object({
    chatId: z.string().min(1),
    ownerUserId: z.string().min(1),
    start: threadStartSchema,
  }),
);
export type ThreadStartsReadResult = z.infer<
  typeof threadStartsReadResultSchema
>;

export const readThreadStartsResponseSchema = lazySchema(() =>
  z.object({
    threads: z.array(threadStartsReadResultSchema),
  }),
);
export type ReadThreadStartsResponse = z.infer<
  typeof readThreadStartsResponseSchema
>;
