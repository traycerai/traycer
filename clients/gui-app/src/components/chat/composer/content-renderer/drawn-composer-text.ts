import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  mentionAttachmentFromAttrs,
  mentionPlainTextFromAttrs,
  slashCommandLabelFromAttrs,
} from "@/lib/composer/tiptap-json-content";
import { unavailableAttachmentFileName } from "@/lib/composer/composer-display-plain-text";
import { mentionChipLabel } from "@/lib/composer/mentions/attachments";
import { SearchableLines } from "@/lib/find-engine/searchable-text";

/**
 * The words a reader sees of a sent message, as the lines chat find counts
 * matches in (`searchable-text.ts`). It follows `RenderedComposerNode` node by
 * node, so it holds a chip's label and no list marker, quote mark or path.
 *
 * `quoteBlocksShown` is how many blocks of a quote the bubble draws.
 */
export function drawnComposerText(
  content: JsonContent,
  quoteBlocksShown: number,
): string {
  const lines = new SearchableLines();
  addNode(content, quoteBlocksShown, lines);
  return lines.text();
}

function addNode(
  node: JsonContent,
  quoteBlocksShown: number,
  lines: SearchableLines,
): void {
  const words = inlineText(node);
  if (words !== null) {
    lines.add(words);
    return;
  }
  const children = node.content ?? [];
  const addChildren = (shown: ReadonlyArray<JsonContent>): void => {
    for (const child of shown) addNode(child, quoteBlocksShown, lines);
  };
  switch (node.type) {
    case "codeBlock":
      lines.addLines(children.map((child) => child.text ?? "").join(""));
      return;
    case "paragraph":
    case "listItem":
      lines.endLine();
      addChildren(children);
      lines.endLine();
      return;
    case "blockquote":
    case "sourcedQuote":
      lines.endLine();
      addChildren(children.slice(0, quoteBlocksShown));
      lines.endLine();
      return;
    // Each chip's name is followed by something find leaves out: the file's
    // size, or that it is unavailable.
    case "fileAttachment":
    case "externalUnavailableAttachment":
      lines.add(unavailableAttachmentFileName(node));
      lines.endLine();
      return;
    case "imageAttachment":
    case "attachmentGroup":
      lines.endLine();
      return;
    default:
      addChildren(children);
  }
}

/** What a node adds to the line it stands in, `null` for one that is no word of it. */
function inlineText(node: JsonContent): string | null {
  switch (node.type) {
    case undefined:
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return " ";
    case "mention":
      return mentionText(node);
    case "slashCommand":
      return slashCommandLabelFromAttrs(node.attrs);
    default:
      return null;
  }
}

function mentionText(node: JsonContent): string {
  const mention = mentionAttachmentFromAttrs(node.attrs);
  return mention === null
    ? mentionPlainTextFromAttrs(node.attrs)
    : mentionChipLabel(mention);
}
