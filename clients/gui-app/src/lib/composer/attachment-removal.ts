import type { JsonContent } from "@traycer/protocol/common/registry";
import { collectImageAtoms } from "@/lib/composer/image-atoms";

/** What a message box held just before attachments were taken off it. */
export interface AttachmentRemoval {
  readonly content: JsonContent;
  readonly recordIds: ReadonlyArray<string>;
  readonly removedImageIds: ReadonlySet<string>;
  readonly removedRecordIds: ReadonlySet<string>;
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
    contentBesideImages(removal.content) === contentBesideImages(content)
  );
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
  if (node.type === "text") return node.text ?? "";
  const children = (node.content ?? []).map(contentBesideImages).join("");
  if (node.type === "attachmentGroup") return children;
  return `<${JSON.stringify([node.type, node.attrs ?? {}])}>${children}</>`;
}
