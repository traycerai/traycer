import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The bot id shape that stored payloads and the profile-move bot owner still
 * carry, and the kind a host states for a task's chat. Every schema is a
 * `lazySchema` thunk (the lazy-import gate).
 */

/**
 * `bot_` + a 26-character Crockford ULID, the one shape the cloud mints
 * (`mintBotId`). Exact rather than "1-36 characters" so a host never carries a
 * client-supplied string that is not a bot id into a cloud call or a log line.
 * The first character is `[0-7]`: a ULID's 48-bit timestamp leaves the top
 * bits of its first base32 digit zero. Mirrored by the server's `isBotIdShape`.
 */
export const botIdSchema = lazySchema(() =>
  z.string().regex(/^bot_[0-7][0-9A-HJKMNP-TV-Z]{25}$/),
);

/**
 * What a chat of a task is, as the host that owns it states it. It starts as
 * below, and a person can change it later (`epic.changeChatRole`):
 *
 * - `bot`: a person's chat (a person's copy of another chat and a chat on an
 *   artifact included), or one an agent of another task started.
 * - `agent`: a child an agent of the same task started.
 * - `thread`: a thread of a bot; `threadOf` names which.
 *
 * Absent means the chat's own host has not stated it yet.
 */
export const chatKindSchema = lazySchema(() =>
  z.enum(["bot", "agent", "thread"]),
);
export type ChatKind = z.infer<typeof chatKindSchema>;

/**
 * Every committed-kind chat's durable history fact, recorded by its own host:
 *
 * - `new`: a chat created fresh, or an empty fork or clone: it never folds.
 *   Pre-T6 persisted `{ version: 1, state: "never" }` entries decode to `new`.
 * - `unfolded`: a converted or imported chat, or a nonempty fork of an unfolded
 *   source (or of a folded source cut before the fold), with nothing sent by a
 *   person since; the whole conversation is the old one.
 * - `folded`: the person's first new message was accepted on an unfolded bot.
 *   `messageId` names its row, and `at` is the host's row clock at that accept:
 *   every row created before it belongs to the old conversation, a turn still
 *   running then included. While no row named `messageId` exists (still queued,
 *   or rewound away), `at` alone is the cut.
 * - `unavailable`: the host inspected local and restored records once and found
 *   no durable evidence to distinguish a fresh create from a converted chat
 *   (`reason: "no-evidence"`). Persisted and published once so reopening never
 *   retries backfill.
 *
 * It returns to `unfolded` only when the folding message is withdrawn before it
 * ran. The host stores the same value, so `version` moves with any change of
 * meaning; a value a reader cannot parse reads as absent.
 */
const settledChatHistorySchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({ version: z.literal(1), state: z.literal("new") }),
    z.object({ version: z.literal(1), state: z.literal("unfolded") }),
    z.object({
      version: z.literal(1),
      state: z.literal("folded"),
      messageId: z.string().min(1),
      at: z.number().int().nonnegative(),
    }),
    z.object({
      version: z.literal(1),
      state: z.literal("unavailable"),
      reason: z.literal("no-evidence"),
    }),
  ]),
);

/**
 * The settled fact as a chat's list row and cloud summary state it. The cloud
 * keeps a copy of this shape (`chatOldHistorySchema` in `@traycerai/common`):
 * the two must match. Two optional keys say where the chat stood before its
 * place in the task first changed:
 *
 * - `parentBefore`: the id of the chat it stood under, or `null` when it stood
 *   under nobody. Absent when its place never changed or nobody recorded it,
 *   which a reader takes as today's place, never as `null`. The id can name a
 *   chat the reader may not see and has no row for.
 * - `madeNew`: the chat was `new` when its place first changed, whatever
 *   `state` says since. Only ever stated beside `parentBefore`.
 */
const domainChatOldHistorySchema = lazySchema(() => {
  const placeBefore = {
    parentBefore: z.string().nullable().optional(),
    madeNew: z.literal(true).optional(),
  };
  const [fresh, unfolded, folded, unavailable] =
    settledChatHistorySchema.options;
  return z.discriminatedUnion("state", [
    fresh.extend(placeBefore),
    unfolded.extend(placeBefore),
    folded.extend(placeBefore),
    unavailable,
  ]);
});

const persistedChatOldHistorySchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    ...domainChatOldHistorySchema.options,
    z.object({ version: z.literal(1), state: z.literal("never") }),
  ]),
);

function decodeChatOldHistory(
  persisted: z.infer<typeof persistedChatOldHistorySchema>,
): z.infer<typeof domainChatOldHistorySchema> {
  return persisted.state === "never" ? { version: 1, state: "new" } : persisted;
}

function encodeChatOldHistory(
  domain: z.infer<typeof domainChatOldHistorySchema>,
): z.infer<typeof domainChatOldHistorySchema> {
  return domain;
}

export const chatOldHistorySchema = lazySchema(() =>
  z.codec(persistedChatOldHistorySchema, domainChatOldHistorySchema, {
    decode: decodeChatOldHistory,
    encode: encodeChatOldHistory,
  }),
);
export type ChatOldHistory = z.infer<typeof chatOldHistorySchema>;

/**
 * A chat's live history fact on `chat.subscribe@1.64`: the durable settled arms
 * of {@link chatOldHistorySchema}, without where the chat stood before, plus
 * `pending` while backfill has not yet produced a durable verdict (including
 * after a transient restore or store read failure). `pending` is never
 * persisted.
 */
export const chatHistoryFactSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    ...settledChatHistorySchema.options,
    z.object({ version: z.literal(1), state: z.literal("pending") }),
  ]),
);
export type ChatHistoryFact = z.infer<typeof chatHistoryFactSchema>;

/**
 * Revisioned live history fact on `chat.subscribe@1.64` snapshots and
 * `chatHistoryChanged` frames. `revision` is monotonic per authority instance
 * so a subscriber can ignore an older frame within the same connection epoch.
 */
export const chatRevisionedHistoryFactSchema = lazySchema(() =>
  z.object({
    value: chatHistoryFactSchema,
    revision: z.number().int().nonnegative(),
  }),
);
export type ChatRevisionedHistoryFact = z.infer<
  typeof chatRevisionedHistoryFactSchema
>;
