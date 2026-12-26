import type { JsonContent } from "@traycer/protocol/common/registry";

/**
 * Whether the person entered anything: text or a line break, whitespace
 * included, or any atom. An unsent draft keeps exactly this, which is more
 * than contentIsSubmittable lets be sent.
 */
export function contentHasInput(content: JsonContent): boolean {
  const blocks = content.content ?? [];
  if (blocks.length === 0) return false;
  if (blocks.length > 1) return true;
  const [only] = blocks;
  return only.type !== "paragraph" || (only.content ?? []).length > 0;
}

/**
 * Appends `blocks` to a doc's top-level content, dropping a single existing
 * trailing empty paragraph first so repeat quotes don't accumulate blank gaps
 * between them.
 */
export function appendBlocks(
  doc: JsonContent,
  blocks: ReadonlyArray<JsonContent>,
): JsonContent {
  const existing = doc.content ?? [];
  return {
    ...doc,
    content: [...withoutTrailingEmptyParagraph(existing), ...blocks],
  };
}

function withoutTrailingEmptyParagraph(
  blocks: ReadonlyArray<JsonContent>,
): JsonContent[] {
  if (blocks.length === 0) return [...blocks];
  const last = blocks[blocks.length - 1];
  if (!isEmptyParagraph(last)) return [...blocks];
  return blocks.slice(0, -1);
}

function isEmptyParagraph(node: JsonContent): boolean {
  return node.type === "paragraph" && (node.content ?? []).length === 0;
}
