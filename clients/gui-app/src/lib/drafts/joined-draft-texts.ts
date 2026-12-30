import type { JsonContent } from "@traycer/protocol/common/registry";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { storedJsonEquals } from "@/lib/json-values-equal";

/**
 * One text for a draft that has two: the computer's `held`, and `mine`, which
 * was typed on top of an older one. A text that the other already has is not
 * added again. Otherwise `mine` goes after `held`, where the person sees both.
 */
export function joinedDraftTexts(
  held: JsonContent,
  mine: JsonContent,
): JsonContent {
  if (isEmptyLandingDraftContent(mine) || alreadyIn(held, mine)) return held;
  if (isEmptyLandingDraftContent(held) || alreadyIn(mine, held)) return mine;
  return {
    ...held,
    content: [...(held.content ?? []), ...(mine.content ?? [])],
  };
}

function alreadyIn(box: JsonContent, text: JsonContent): boolean {
  if (startsOrEndsWithBlocks(box, text)) return true;
  const lines = plainLines(text);
  return lines !== null && (plainLines(box) ?? "").startsWith(lines);
}

/** The words of a text that has nothing but words, and `null` for any other. */
function plainLines(text: JsonContent): string | null {
  const lines: string[] = [];
  for (const block of text.content ?? []) {
    if (block.type !== "paragraph") return null;
    let line = "";
    for (const node of block.content ?? []) {
      if (node.type !== "text" || (node.marks?.length ?? 0) > 0) return null;
      line += node.text ?? "";
    }
    lines.push(line);
  }
  return lines.join("\n");
}

/**
 * Whether an earlier try can have put all of `added` in `box`: at its start
 * when the box was empty, at its end when it was not. Part of a paragraph, or
 * one without its file, is not `added`.
 */
export function startsOrEndsWithBlocks(
  box: JsonContent,
  added: JsonContent,
): boolean {
  const blocks = box.content ?? [];
  const { length } = added.content ?? [];
  return [
    blocks.slice(0, length),
    blocks.slice(Math.max(0, blocks.length - length)),
  ].some((found) =>
    storedJsonEquals(JSON.stringify(found), added.content ?? []),
  );
}
