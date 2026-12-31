import type { JsonContent } from "@traycer/protocol/common/registry";
import { withoutPrQuotes } from "@/lib/composer/attached-pr-quotes";
import { collectImageAtoms } from "@/lib/composer/image-atoms";

/** What a message box held just before attachments were taken off it. */
export interface AttachmentRemoval {
  readonly content: JsonContent;
  readonly recordIds: ReadonlyArray<string>;
  readonly removedImageIds: ReadonlySet<string>;
  readonly removedRecordIds: ReadonlySet<string>;
  /** The removed quotes, by their place among the attached ones. */
  readonly removedQuotes: ReadonlySet<number>;
}

/**
 * Whether the box holds what the removal left and nothing has changed since.
 * Undo puts the whole document back, so it would lose anything written later.
 */
export function attachmentRemovalStands(
  removal: AttachmentRemoval,
  content: JsonContent,
  recordIds: ReadonlyArray<string>,
): boolean {
  return (
    sameIds(
      imageIds(removal.content).filter(
        (id) => !removal.removedImageIds.has(id),
      ),
      imageIds(content),
    ) &&
    sameIds(
      removal.recordIds.filter((id) => !removal.removedRecordIds.has(id)),
      recordIds,
    ) &&
    contentBesideImages(
      withoutPrQuotes(removal.content, removal.removedQuotes),
    ) === contentBesideImages(content)
  );
}

/**
 * The document the removal started from. An image that stayed keeps what the
 * box holds of it now, as its bytes can be stored between removal and undo.
 */
export function contentBeforeRemoval(
  removal: AttachmentRemoval,
  content: JsonContent,
): JsonContent {
  const kept = new Map<unknown, JsonContent>();
  const collect = (node: JsonContent): void => {
    if (node.type === "imageAttachment") kept.set(node.attrs?.id, node);
    node.content?.forEach(collect);
  };
  collect(content);
  const restore = (node: JsonContent): JsonContent => {
    if (node.type === "imageAttachment") {
      return kept.get(node.attrs?.id) ?? node;
    }
    return node.content === undefined
      ? node
      : { ...node, content: node.content.map(restore) };
  };
  return restore(removal.content);
}

function imageIds(content: JsonContent): ReadonlyArray<string> {
  return collectImageAtoms(content).map((atom) => atom.id);
}

function sameIds(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** Text runs join where an image stood between them, so text is read run on. */
function contentBesideImages(node: JsonContent): string {
  if (node.type === "imageAttachment") return "";
  let marks = "[]";
  const children = (node.content ?? [])
    .map((child) => {
      if (child.type !== "text") return contentBesideImages(child);
      const before = marks;
      marks = JSON.stringify(child.marks ?? []);
      // JSON escapes a zero byte, so no text can read as marks or blocks.
      return `${marks === before ? "" : `\0${marks}\0`}${JSON.stringify(child.text ?? "").slice(1, -1)}`;
    })
    .join("");
  if (node.type === "attachmentGroup") return children;
  return `\0<${JSON.stringify([node.type, node.attrs ?? {}])}>${children}\0</>`;
}
