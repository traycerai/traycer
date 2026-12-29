import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";
import { externalMessagePlaceSchema } from "@traycer/protocol/persistence/epic/outside-conversation";
import { chatKindSchema } from "@traycer/protocol/host/bot/schemas";

/**
 * Host <-> client wire shapes for `chat.search`: full-text search over the
 * chats whose transcripts live on this host.
 *
 * ## Two sections, and why the split is structural
 *
 * `chatMatches` holds chats whose TITLE matches; `messageMatches` holds chats
 * whose message text matches. The client draws the divider between them from
 * the structure rather than inferring it. A request that asks for both lists
 * gets each chat in one: a title match carries `messageMatchCount` instead of
 * being repeated below. A request for the messages alone (`1.2`) gets every
 * chat whose text matches, whatever its title.
 *
 * ## Owner rows only
 *
 * Every result is a chat the requester owns. A host whose index holds no chat
 * for the requester answers the same empty page whether it holds nobody's
 * chats or only someone else's.
 *
 * ## Expanding a chat is a second request
 *
 * A message match carries its best row. The rows of one chat are fetched with
 * `scope: { kind: "chat" }`, which answers no title section and a single
 * message group whose `messages` pages by `messageCursor`. In the other scopes
 * `messages` is empty and `messageCursor` pages groups.
 *
 * Offsets are UTF-16 code-unit ranges into the string they accompany, the
 * indexing a renderer's `String.prototype.slice` uses.
 */

/** The tiers `chat.search@1.0` names. FROZEN: 1.0 is released. */
export const chatSearchTierSchemaV10 = lazySchema(() =>
  z.enum(["user", "assistant", "notice", "card"]),
);

/**
 * The kind of text a message document holds; each is a separate document.
 * `reply` (`1.1`) is what a bot or a thread sent the person: the full text of
 * each of its messages to them that was delivered, as the person reads it.
 */
export const chatSearchTierSchema = lazySchema(() =>
  z.enum(["user", "assistant", "notice", "card", "reply"]),
);
export type ChatSearchTier = z.infer<typeof chatSearchTierSchema>;

export const chatSearchScopeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("current-task"), epicId: z.string().min(1) }),
    z.object({ kind: z.literal("all-accessible-tasks") }),
    /** One chat's message rows: the expansion of a message or title match. */
    z.object({
      kind: z.literal("chat"),
      epicId: z.string().min(1),
      chatId: z.string().min(1),
    }),
  ]),
);
export type ChatSearchScope = z.infer<typeof chatSearchScopeSchema>;

/**
 * Whose words a body match may land on. `human` selects what people wrote,
 * also from a connected service. `event` (1.5) selects the events a service
 * reported; a host before 1.5 returns them under `human`. `assistant` selects
 * the chat's own replies. `person` (1.1) selects every user document and the
 * `reply` documents delivered to the person. Title matches are unaffected.
 */
export const chatSearchRoleFilterSchema = lazySchema(() =>
  z.enum(["any", "human", "assistant", "person", "event"]),
);

/** The role filters `chat.search@1.1` to `1.4` name. */
export const chatSearchRoleFilterSchemaV14 = lazySchema(() =>
  z.enum(["any", "human", "assistant", "person"]),
);

/** The role filters `chat.search@1.0` names. FROZEN: 1.0 is released. */
export const chatSearchRoleFilterSchemaV10 = lazySchema(() =>
  z.enum(["any", "human", "assistant"]),
);
export type ChatSearchRoleFilter = z.infer<typeof chatSearchRoleFilterSchema>;

/**
 * `ranked` matches words (the last one as a prefix) and orders by relevance
 * and recency. `substring` matches the literal query anywhere in the text and
 * orders by recency.
 *
 * `substring` scans text rather than an index, so it is served only for the
 * `current-task` and `chat` scopes. With `all-accessible-tasks` the host
 * answers `E_INVALID_ARGUMENT` - the scan over every task's text exceeds the
 * host's event-loop stall budget.
 */
export const chatSearchModeSchema = lazySchema(() =>
  z.enum(["ranked", "substring"]),
);
export type ChatSearchMode = z.infer<typeof chatSearchModeSchema>;

/** Epoch-ms bounds, inclusive; `null` leaves that side open. */
export const chatSearchDateRangeSchema = lazySchema(() =>
  z
    .object({
      from: z.number().int().nullable(),
      to: z.number().int().nullable(),
    })
    .refine(
      (range) =>
        range.from === null || range.to === null || range.from <= range.to,
      { message: "a date range starts at or before it ends" },
    ),
);
export type ChatSearchDateRange = z.infer<typeof chatSearchDateRangeSchema>;

export const CHAT_SEARCH_MAX_QUERY_CHARS = 512;
export const CHAT_SEARCH_MAX_PAGE_SIZE = 100;

const pageSizeSchema = lazySchema(() =>
  z.number().int().min(1).max(CHAT_SEARCH_MAX_PAGE_SIZE),
);
/** Opaque; pass back the `nextCursor` of the previous page, `null` to start. */
const cursorSchema = lazySchema(() => z.string().max(64).nullable());

export const chatSearchRequestSchema = lazySchema(() =>
  z.object({
    query: z.string().max(CHAT_SEARCH_MAX_QUERY_CHARS),
    scope: chatSearchScopeSchema,
    /**
     * Tiers to search. `null` is the default corpus (`user`, `assistant`,
     * `notice`); `card` and `reply` text are searched only when named.
     */
    tiers: z.array(chatSearchTierSchema).min(1).nullable(),
    roleFilter: chatSearchRoleFilterSchema,
    /** Messages by `createdAt`; title matches by the chat's `updatedAt`. */
    dateRange: chatSearchDateRangeSchema.nullable(),
    /** A harness id; `null` searches chats of every harness. */
    harness: z.string().min(1).nullable(),
    mode: chatSearchModeSchema,
    chatCursor: cursorSchema,
    /** `null` (`1.2`) leaves the list out: it comes back empty, no cursor. */
    chatLimit: pageSizeSchema.nullable(),
    /**
     * A page goes on as the first one began: it leaves out the chats whose
     * title matches exactly when the first page did.
     */
    messageCursor: cursorSchema,
    /** `null` (`1.2`) as above; title matches are still counted. */
    messageLimit: pageSizeSchema.nullable(),
  }),
);
export type ChatSearchRequest = z.infer<typeof chatSearchRequestSchema>;

export const chatSearchRangeSchema = lazySchema(() =>
  z
    .object({
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    })
    .refine((range) => range.end >= range.start, {
      message: "a highlight range ends at or after it starts",
    }),
);
export type ChatSearchRange = z.infer<typeof chatSearchRangeSchema>;

export const chatSearchSnippetSchema = lazySchema(() =>
  z.object({
    text: z.string(),
    highlights: z.array(chatSearchRangeSchema),
  }),
);
export type ChatSearchSnippet = z.infer<typeof chatSearchSnippetSchema>;

/** Deleted chats are never results. */
export const chatSearchLifecycleStateSchema = lazySchema(() =>
  z.enum(["active", "archived"]),
);

/**
 * What a match's chat is, for a client that has not opened its task (`1.3`):
 * its kind, and the bot it belongs to - itself for a bot, the bot a thread is
 * of. `bot` is null when the host does not hold that bot for the same owner.
 */
export const chatSearchChatMarkSchema = lazySchema(() =>
  z.object({
    chatKind: chatKindSchema,
    bot: z
      .object({
        chatId: z.string(),
        title: z.string(),
        /** Null for the mascot drawn from its chat id. */
        appearance: chatAppearanceSchema.nullable(),
      })
      .nullable(),
  }),
);
export type ChatSearchChatMark = z.infer<typeof chatSearchChatMarkSchema>;

/** The chat a group belongs to; `(epicId, ownerUserId, chatId)` is its key. */
const chatSearchChatFields = {
  epicId: lazySchema(() => z.string()),
  ownerUserId: lazySchema(() => z.string()),
  chatId: lazySchema(() => z.string()),
  title: lazySchema(() => z.string()),
  lifecycleState: chatSearchLifecycleStateSchema,
  updatedAt: lazySchema(() => z.number()),
  /** Null for a chat whose kind was never stated, or that is not marked yet. */
  mark: lazySchema(() => chatSearchChatMarkSchema.nullable()),
};

const chatSearchMessageHitSchemaV13 = lazySchema(() =>
  z.object({
    messageId: z.string(),
    tier: chatSearchTierSchema,
    createdAt: z.number(),
    /** A `user` document sent by another agent. */
    interAgent: z.boolean(),
    /** The document was cut at the index's size cap; later text is unsearched. */
    truncated: z.boolean(),
    snippet: chatSearchSnippetSchema,
  }),
);
/** Only the visible attribution. No vendor account, delivery, or place IDs. */
export const chatSearchWriterSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("self") }),
    z.object({ kind: z.literal("agent"), title: z.string().nullable() }),
    z.object({
      kind: z.literal("external"),
      provider: z.string(),
      displayName: z.string().nullable(),
      place: externalMessagePlaceSchema
        .pick({
          kind: true,
          name: true,
          threadKey: true,
          threadReference: true,
          threadTitle: true,
          thread: true,
        })
        .optional(),
    }),
  ]),
);
export type ChatSearchWriter = z.infer<typeof chatSearchWriterSchema>;

export const chatSearchMessageHitSchema = lazySchema(() =>
  chatSearchMessageHitSchemaV13.extend({
    /** Absent on older hosts and where the writer is unknown. */
    writer: chatSearchWriterSchema.optional(),
  }),
);
export type ChatSearchMessageHit = z.infer<typeof chatSearchMessageHitSchema>;

export const chatSearchChatMatchSchema = lazySchema(() =>
  z.object({
    ...chatSearchChatFields,
    titleHighlights: z.array(chatSearchRangeSchema),
    /** Message documents in this chat that also match. */
    messageMatchCount: z.number().int().nonnegative(),
  }),
);
export type ChatSearchChatMatch = z.infer<typeof chatSearchChatMatchSchema>;

const chatSearchMessageMatchSchemaV13 = lazySchema(() =>
  z.object({
    ...chatSearchChatFields,
    /** At least one: `best` is one of them. */
    matchCount: z.number().int().positive(),
    best: chatSearchMessageHitSchemaV13,
    /** A page of this chat's matching rows under `scope: chat`; else empty. */
    messages: z.array(chatSearchMessageHitSchemaV13),
  }),
);
export const chatSearchMessageMatchSchema = lazySchema(() =>
  chatSearchMessageMatchSchemaV13.extend({
    best: chatSearchMessageHitSchema,
    messages: z.array(chatSearchMessageHitSchema),
  }),
);
export type ChatSearchMessageMatch = z.infer<
  typeof chatSearchMessageMatchSchema
>;

export const chatSearchResponseSchemaV13 = lazySchema(() =>
  z.object({
    chatMatches: z.array(chatSearchChatMatchSchema),
    /** Bounded like the request cursors: a page's cursor is the next request's. */
    chatNextCursor: cursorSchema,
    messageMatches: z.array(chatSearchMessageMatchSchemaV13),
    messageNextCursor: cursorSchema,
    /**
     * `partial` while the host's index has not yet caught up with every chat,
     * so a missing result may still appear.
     */
    indexState: z.enum(["complete", "partial"]),
  }),
);
export const chatSearchResponseSchema = lazySchema(() =>
  chatSearchResponseSchemaV13.extend({
    messageMatches: z.array(chatSearchMessageMatchSchema),
  }),
);
export type ChatSearchResponse = z.infer<typeof chatSearchResponseSchema>;

/**
 * The answer up to `chat.search@1.2`, whose matches do not say what kind of
 * chat they are in.
 */
export const chatSearchResponseSchemaV12 = lazySchema(() =>
  chatSearchResponseSchemaV13.extend({
    chatMatches: z.array(chatSearchChatMatchSchema.omit({ mark: true })),
    messageMatches: z.array(
      chatSearchMessageMatchSchemaV13.omit({ mark: true }),
    ),
  }),
);

/** `chat.search@1.2` to `1.4`: a request cannot ask for events alone. */
export const chatSearchRequestSchemaV14 = lazySchema(() =>
  chatSearchRequestSchema.extend({
    roleFilter: chatSearchRoleFilterSchemaV14,
  }),
);

/** `chat.search@1.1`: every request asks for both lists. */
export const chatSearchRequestSchemaV11 = lazySchema(() =>
  chatSearchRequestSchemaV14.extend({
    chatLimit: pageSizeSchema,
    messageLimit: pageSizeSchema,
  }),
);

/**
 * `chat.search@1.0`: the request and the answer with the tiers and role
 * filters 1.0 names, before `reply` and `person`. A 1.0 request cannot name
 * `reply`, and the default corpus does not hold it, so a host never has a
 * `reply` hit to send a 1.0 caller.
 */
export const chatSearchRequestSchemaV10 = lazySchema(() =>
  chatSearchRequestSchemaV11.extend({
    tiers: z.array(chatSearchTierSchemaV10).min(1).nullable(),
    roleFilter: chatSearchRoleFilterSchemaV10,
  }),
);

const chatSearchMessageHitSchemaV10 = lazySchema(() =>
  chatSearchMessageHitSchemaV13.extend({ tier: chatSearchTierSchemaV10 }),
);

export const chatSearchResponseSchemaV10 = lazySchema(() =>
  chatSearchResponseSchemaV12.extend({
    messageMatches: z.array(
      chatSearchMessageMatchSchemaV13.omit({ mark: true }).extend({
        best: chatSearchMessageHitSchemaV10,
        messages: z.array(chatSearchMessageHitSchemaV10),
      }),
    ),
  }),
);
