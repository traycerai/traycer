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

/** Every emoji a reaction may carry, as exact code points (❤️ is U+2764 U+FE0F). */
export const PERSON_REACTION_EMOJI = [
  "👍",
  "👀",
  "✅",
  "🎉",
  "❤️",
  "😄",
] as const;

export const personReactionEmojiSchema = lazySchema(() =>
  z.enum(PERSON_REACTION_EMOJI),
);
export type PersonReactionEmoji = z.infer<typeof personReactionEmojiSchema>;

/** The content node type a person's reaction is carried as. */
export const PERSON_REACTION_NODE_TYPE = "personReaction";

/**
 * The person's reaction to one of the bot's sends: the send is the tool block
 * `onBlockId` of the assistant row `onMessageId` in the same chat.
 */
export const personReactionSchema = lazySchema(() =>
  z.object({
    onMessageId: z.string().min(1).max(255),
    onBlockId: z.string().min(1).max(255),
    /** The reaction, or `null`: the person cleared their reaction on that send. */
    emoji: personReactionEmojiSchema.nullable(),
  }),
);
export type PersonReaction = z.infer<typeof personReactionSchema>;

/**
 * The content of a person send that carries `reaction`: a doc holding one
 * paragraph holding one `personReaction` node, whose text child is the emoji
 * (none for a clear), so a reader that does not know the node draws it.
 */
export function personReactionContent(reaction: PersonReaction): JsonContent {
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
 * is never mixed with words.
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
  return parsed.success ? parsed.data : null;
}
