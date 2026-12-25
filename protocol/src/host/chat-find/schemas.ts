import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Host <-> client wire shapes for `chat.find`: which messages of one open chat
 * contain a text, read from the chat's own records rather than an index.
 *
 * A hit names a message whose text holds the query as `findTextMatches`
 * matches it. It is a candidate for a reader of the transcript, which does not
 * draw every text a message holds.
 */

export const CHAT_FIND_MAX_QUERY_CHARS = 512;
export const CHAT_FIND_MAX_PAGE_SIZE = 100;
export const CHAT_FIND_MAX_IDS = 20;

/** Opaque; pass back the `nextCursor` of the previous page, `null` to start. */
const cursorSchema = lazySchema(() => z.string().max(64).nullable());

/**
 * Which of a chat's text to match.
 *
 * - `transcript`: everything find reads, for a reader of the full transcript.
 * - `conversation`: what a bot conversation draws as text: what people wrote,
 *   what the agent sent the person, and notices.
 */
export const chatFindCorpusSchema = lazySchema(() =>
  z.enum(["transcript", "conversation"]),
);
export type ChatFindCorpus = z.infer<typeof chatFindCorpusSchema>;

export const chatFindRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    /** The literal text, surrounding spaces included. */
    query: z.string().min(1).max(CHAT_FIND_MAX_QUERY_CHARS),
    matchCase: z.boolean(),
    corpus: chatFindCorpusSchema,
    /**
     * A message whose record holds one of these is a hit too: where a view
     * draws a chat's name the record has its id, and only the client can tell
     * which ids the query names.
     */
    ids: z.array(z.string().min(1).max(128)).max(CHAT_FIND_MAX_IDS).optional(),
    cursor: cursorSchema,
    limit: z.number().int().min(1).max(CHAT_FIND_MAX_PAGE_SIZE),
  }),
);
export type ChatFindRequest = z.infer<typeof chatFindRequestSchema>;

/** `chat.find@1.0`: always the whole transcript. */
export const chatFindRequestSchemaV10 = lazySchema(() =>
  chatFindRequestSchemaV11.omit({ corpus: true }),
);

/** `chat.find@1.1`: by the query alone. */
export const chatFindRequestSchemaV11 = lazySchema(() =>
  chatFindRequestSchema.omit({ ids: true }),
);

export const chatFindHitSchema = lazySchema(() =>
  z.object({ messageId: z.string(), createdAt: z.number() }),
);
export type ChatFindHit = z.infer<typeof chatFindHitSchema>;

export const chatFindResponseSchema = lazySchema(() =>
  z.object({
    /** Newest first. */
    hits: z.array(chatFindHitSchema),
    /**
     * Where the find goes on; `null` once it has read the whole chat. A page
     * short of `limit`, even an empty one, can have a cursor: the host answers
     * what it has found when its time for one request runs out.
     */
    nextCursor: cursorSchema,
  }),
);
export type ChatFindResponse = z.infer<typeof chatFindResponseSchema>;
