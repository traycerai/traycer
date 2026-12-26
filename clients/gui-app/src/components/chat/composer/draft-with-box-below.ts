import type { JsonContent } from "@traycer/protocol/common/registry";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import { contentHasInput } from "@/lib/composer/composer-content";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";

/** The composer's inline nodes other than text, each one position wide. */
const INLINE_LEAF_TYPES: ReadonlySet<string> = new Set([
  "hardBreak",
  "mention",
  "slashCommand",
  "imageAttachment",
  "fileAttachment",
]);

/** How many editor positions `node` spans; an empty block spans two. */
export function editorNodeSize(node: JsonContent): number {
  if (node.type === "text") return (node.text ?? "").length;
  if (node.type !== undefined && INLINE_LEAF_TYPES.has(node.type)) return 1;
  return (node.content ?? []).reduce(
    (size, child) => size + editorNodeSize(child),
    2,
  );
}

/**
 * The chat's draft once a new task's box joins it at the create's answer:
 * what the draft held, then what was typed in the box below it, once, with
 * the box's selection where the person left it in that text. A draft that
 * already ends with the typed text (the Send puts it there) is kept as it
 * is. With nothing typed it is the draft, and the caret goes to its end.
 */
export function draftWithBoxBelow(
  draft: JsonContent,
  box: JsonContent,
  selection: DraftSelection | null,
): {
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
} {
  if (!contentHasInput(box)) return { content: draft, selection: null };
  const typed = box.content ?? [];
  const held = draft.content ?? [];
  const below = held.length - typed.length;
  const content =
    below >= 0 && jsonValuesEqual(held.slice(below), typed)
      ? draft
      : appendBlocks(draft, typed);
  const blocks = content.content ?? [];
  const shift = blocks
    .slice(0, blocks.length - typed.length)
    .reduce((size, block) => size + editorNodeSize(block), 0);
  return {
    content,
    selection:
      selection === null
        ? null
        : { from: selection.from + shift, to: selection.to + shift },
  };
}
