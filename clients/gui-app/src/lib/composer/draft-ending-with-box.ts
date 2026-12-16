import type { JsonContent } from "@traycer/protocol/common/registry";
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
function editorNodeSize(node: JsonContent): number {
  if (node.type === "text") return (node.text ?? "").length;
  if (node.type !== undefined && INLINE_LEAF_TYPES.has(node.type)) return 1;
  return (node.content ?? []).reduce(
    (size, child) => size + editorNodeSize(child),
    2,
  );
}

/**
 * The chat's draft once a Send has put a box's text below what it already
 * held, with the box's selection where the person left it in that text; or
 * null when the draft does not end with exactly what the box shows. With
 * nothing above the box's text, that is the box's own document.
 */
export function draftEndingWithBox(
  draft: JsonContent,
  box: JsonContent,
  selection: DraftSelection | null,
): {
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
} | null {
  const drafted = draft.content ?? [];
  const shown = box.content ?? [];
  const above = drafted.length - shown.length;
  if (above < 0 || !jsonValuesEqual(drafted.slice(above), shown)) return null;
  if (above === 0) return { content: box, selection };
  const shift = drafted
    .slice(0, above)
    .reduce((size, block) => size + editorNodeSize(block), 0);
  return {
    content: draft,
    selection:
      selection === null
        ? null
        : { from: selection.from + shift, to: selection.to + shift },
  };
}
