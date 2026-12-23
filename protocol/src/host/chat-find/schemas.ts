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

/**
 * The kinds of text a chat's messages hold. Each says what a text IS in the
 * record, never where a client shows it: which kinds a view draws is the
 * client's to know, and the host is only asked to look in them. So a client
 * and a host of different versions cannot disagree about a view.
 *
 * - `person`: what a person wrote in the chat.
 * - `reply`: what the chat's agent sent the person.
 * - `question`: what was asked of the person, and what they answered.
 * - `approval`: what the person was asked to allow.
 * - `notice`: errors and notices.
 * - `prose`: the agent's own running text.
 * - `work`: its command lines, tool summaries, plans and todos.
 * - `agent`: messages from other agents.
 * - `reasoning`, `subagent`, `tool-output`: its thinking, what its subagents
 *   did, and what its tools answered.
 */
export const CHAT_FIND_KINDS = [
  "person",
  "reply",
  "question",
  "approval",
  "notice",
  "prose",
  "work",
  "agent",
  "reasoning",
  "subagent",
  "tool-output",
] as const;
export type ChatFindKind = (typeof CHAT_FIND_KINDS)[number];

/**
 * The kinds a `1.0` host looks in, which it does not say. Of `question` it
 * looks in an interview but not in a question card, so it is left out.
 */
export const CHAT_FIND_KINDS_V10: readonly ChatFindKind[] = [
  "person",
  "reply",
  "approval",
  "notice",
  "prose",
  "work",
  "agent",
];

/** Open strings, so either side can name a kind the other has not heard of. */
const kindsSchema = lazySchema(() => z.array(z.string().max(64)).max(64));

/** Opaque; pass back the `nextCursor` of the previous page, `null` to start. */
const cursorSchema = lazySchema(() => z.string().max(64).nullable());

export const chatFindRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    /** The literal text, surrounding spaces included. */
    query: z.string().min(1).max(CHAT_FIND_MAX_QUERY_CHARS),
    matchCase: z.boolean(),
    cursor: cursorSchema,
    limit: z.number().int().min(1).max(CHAT_FIND_MAX_PAGE_SIZE),
  }),
);

export const chatFindRequestSchema = lazySchema(() =>
  chatFindRequestSchemaV10.extend({
    /** Where to look. The host passes over a kind it does not search. */
    kinds: kindsSchema,
  }),
);
export type ChatFindRequest = z.infer<typeof chatFindRequestSchema>;

export const chatFindHitSchema = lazySchema(() =>
  z.object({ messageId: z.string(), createdAt: z.number() }),
);
export type ChatFindHit = z.infer<typeof chatFindHitSchema>;

export const chatFindResponseSchemaV10 = lazySchema(() =>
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

export const chatFindResponseSchema = lazySchema(() =>
  chatFindResponseSchemaV10.extend({
    /**
     * The asked-for kinds this host looked in. A client that asked for more
     * says so, rather than letting a missed match read as no match.
     */
    searchedKinds: kindsSchema,
  }),
);
export type ChatFindResponse = z.infer<typeof chatFindResponseSchema>;
