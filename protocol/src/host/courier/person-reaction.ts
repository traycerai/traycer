import { z } from "zod";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * # Reactions between a person and a bot
 *
 * One emoji from a fixed set, either way:
 *
 * - The BOT reacts to one of the person's messages with `traycer_react`; the
 *   host stamps the accepted call's tool block with `personReaction`
 *   (`toolCallPersonReactionSchema`, `chat.subscribe@1.53`).
 * - The PERSON reacts to one of the bot's sends. The reaction travels as an
 *   ordinary person send whose content is exactly one `personReaction` node
 *   ({@link personReactionContent}): it is a user row like any other, so it
 *   is delivered, refused, queued, stored and synced as a typed message is,
 *   and a reader tells it apart by its content alone
 *   ({@link personReactionOfContent}). A reader that does not know the node
 *   reads its text child, the emoji.
 *
 * Either side's later reaction on the same message replaces its earlier one,
 * and `emoji: null` clears it.
 */

/**
 * Every emoji a reaction may be WRITTEN with, as exact code points (❤️ is
 * U+2764 U+FE0F). Enforced where a reaction is written - the host's tool
 * handler and send check, {@link personReactionContent} - and never by a
 * reader: the wire and storage take any short string
 * ({@link personReactionEmojiWireSchema}), so adding an emoji later needs no
 * reader floor. A reader that meets one outside this set keeps the row and
 * draws nothing for it.
 */
export const PERSON_REACTION_EMOJI = [
  "👍",
  "👀",
  "✅",
  "🎉",
  "❤️",
  "😄",
] as const;

/** The longest emoji string the wire and storage carry. */
export const PERSON_REACTION_EMOJI_MAX_LENGTH = 16;

/** The six a reaction is written with. */
export const personReactionEmojiSchema = lazySchema(() =>
  z.enum(PERSON_REACTION_EMOJI),
);
export type PersonReactionEmoji = z.infer<typeof personReactionEmojiSchema>;

/** Whether `value` is one of the emoji a reaction is written with. */
export function isPersonReactionEmoji(
  value: unknown,
): value is PersonReactionEmoji {
  return personReactionEmojiSchema.safeParse(value).success;
}

/** A reaction's emoji as the wire and storage carry it: any short string. */
export const personReactionEmojiWireSchema = lazySchema(() =>
  z.string().min(1).max(PERSON_REACTION_EMOJI_MAX_LENGTH),
);

/** The content node type a person's reaction is carried as. */
export const PERSON_REACTION_NODE_TYPE = "personReaction";

/**
 * The person's reaction to one of the bot's sends, as read: the send is the
 * tool block `onBlockId` of the assistant row `onMessageId` in the same chat.
 *
 * A reader cannot vouch for the address or the author. The app resolves
 * `onMessageId`/`onBlockId` against the transcript and drops a reaction whose
 * target is not a send to the person there, and takes a reaction only from a
 * row a person sent (a host below `chat.subscribe@1.53` stored such rows
 * without checking either).
 */
export const personReactionSchema = lazySchema(() =>
  z.object({
    onMessageId: z.string().min(1).max(255),
    onBlockId: z.string().min(1).max(255),
    /** The reaction, or `null`: the person cleared their reaction on that send. */
    emoji: personReactionEmojiWireSchema.nullable(),
  }),
);
export type PersonReaction = z.infer<typeof personReactionSchema>;

/** A reaction as it is written: its emoji one of {@link PERSON_REACTION_EMOJI}. */
export type PersonReactionWrite = {
  readonly onMessageId: string;
  readonly onBlockId: string;
  readonly emoji: PersonReactionEmoji | null;
};

/**
 * The content of a person send that carries `reaction`: a doc holding one
 * paragraph holding one `personReaction` node, whose text child is the emoji
 * (none for a clear), so a reader that does not know the node draws it.
 */
export function personReactionContent(
  reaction: PersonReactionWrite,
): JsonContent {
  const node: JsonContent = {
    type: PERSON_REACTION_NODE_TYPE,
    attrs: {
      onMessageId: reaction.onMessageId,
      onBlockId: reaction.onBlockId,
      emoji: reaction.emoji,
    },
    ...(reaction.emoji === null
      ? {}
      : { content: [{ type: "text", text: reaction.emoji }] }),
  };
  return { type: "doc", content: [{ type: "paragraph", content: [node] }] };
}

/**
 * The reaction `content` carries, or `null` when it is anything other than
 * exactly one well-formed `personReaction` node in one paragraph: a reaction
 * is never mixed with words. The node's own text must be exactly its emoji (no
 * marks), and absent or empty for a clear, so that a reader that does not know
 * the node, which draws that text, reads the same reaction.
 */
export function personReactionOfContent(
  content: JsonContent,
): PersonReaction | null {
  const paragraphs = content.type === "doc" ? (content.content ?? []) : [];
  if (paragraphs.length !== 1) return null;
  const [paragraph] = paragraphs;
  if (paragraph?.type !== "paragraph") return null;
  const nodes = paragraph.content ?? [];
  if (nodes.length !== 1) return null;
  const [node] = nodes;
  if (node?.type !== PERSON_REACTION_NODE_TYPE) return null;
  const parsed = personReactionSchema.safeParse(node.attrs);
  if (!parsed.success) return null;
  return nodeTextMatches(node, parsed.data.emoji) ? parsed.data : null;
}

/** Whether the node's own text is exactly `emoji` (or nothing, for a clear). */
function nodeTextMatches(node: JsonContent, emoji: string | null): boolean {
  const children = node.content ?? [];
  if (emoji === null) return children.length === 0;
  if (children.length !== 1) return false;
  const [text] = children;
  return (
    text?.type === "text" &&
    text.text === emoji &&
    (text.marks === undefined || text.marks.length === 0) &&
    text.content === undefined
  );
}
