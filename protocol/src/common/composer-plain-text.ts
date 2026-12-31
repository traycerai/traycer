import type { JsonContent } from "./registry";
import {
  mentionAttachmentFromAttrs,
  stringValue,
} from "./composer-mention-attrs";

/**
 * The plain-text projection of composer content - what a document READS as once
 * its atoms are spelled out: `@mentions` as their resolved paths, `/commands`
 * as their canonical names, quotes prefixed the way markdown quotes them, and
 * image or file attachments as nothing at all. An unavailable external file
 * is the filename the chip shows. A space separates projected attachment
 * names when an unavailable file is on either side of that boundary, including
 * when a held file between two missing files contributes nothing itself.
 * Ordinary attachments, with no unavailable file beside them, still contribute
 * nothing and gain no separator.
 *
 * Host transcript previews, sent text, draft labels and the minimap share
 * this plain-text projection. Agent markdown uses `jsonContentToMarkdown`
 * for validation markers and `@agent:` references.
 */

export function extractPlainTextFromComposerJSONContent(
  content: JsonContent,
): string {
  return extractPlainTextFromComposerNodes(content.content ?? []);
}

/**
 * The same projection over a bare node LIST rather than a document.
 *
 * Exported for the composer's leading-token scan, which asks whether the
 * projected text of following siblings terminates a command token. Sharing
 * the projection avoids duplicating each node's rules.
 */
export function extractPlainTextFromComposerNodes(
  content: ReadonlyArray<JsonContent>,
): string {
  return content
    .flatMap((node) => {
      const text = plainTextFromNode(node);
      return text.length > 0 ? [text] : [];
    })
    .join("\n");
}

function plainTextFromNode(node: JsonContent): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return mentionPlainTextFromAttrs(node.attrs);
  if (node.type === "slashCommand") {
    return slashCommandPlainTextFromAttrs(node.attrs);
  }
  if (node.type === "externalUnavailableAttachment") {
    return unavailableAttachmentFileName(node);
  }
  if (node.type === "imageAttachment") return "";
  if (node.type === "attachmentGroup") return "";
  // A sourced quote projects to text exactly like a blockquote - the source it
  // remembers travels in its attrs, not in the prose.
  if (node.type === "blockquote" || node.type === "sourcedQuote") {
    return blockquotePlainText(node);
  }
  return joinComposerPlainText(node.content ?? []);
}

/** The name an unavailable external file contributes. A blank name is "File", matching the chip. */
function unavailableAttachmentFileName(node: JsonContent): string {
  const name = (stringValue(node.attrs?.fileName) ?? "").trim();
  return name.length > 0 ? name : "File";
}

/**
 * Inline children. A held file emits nothing, but it is still an attachment
 * boundary: `report.pdf`, a held `kept.pdf`, and `notes.txt` read as
 * `report.pdf notes.txt`, not `report.pdfnotes.txt`.
 */
function joinComposerPlainText(nodes: ReadonlyArray<JsonContent>): string {
  let text = "";
  let previous: JsonContent | null = null;
  for (const node of nodes) {
    const part = plainTextFromNode(node);
    if (part.length > 0) {
      text += composerPlainTextSeparator(previous, node, text);
      text += part;
    }
    previous = node;
  }
  return text;
}

function composerPlainTextSeparator(
  previous: JsonContent | null,
  node: JsonContent,
  textSoFar: string,
): string {
  if (textSoFar.length === 0) return "";
  return unavailableAttachmentBoundarySeparator(previous, node);
}

function isProjectedAttachment(node: JsonContent): boolean {
  return (
    node.type === "externalUnavailableAttachment" ||
    node.type === "fileAttachment" ||
    node.type === "imageAttachment"
  );
}

/**
 * A space at an attachment boundary when either side is an unavailable file.
 * Two ordinary attachments do not get one: they still project to nothing.
 */
function unavailableAttachmentBoundarySeparator(
  previous: JsonContent | null,
  node: JsonContent,
): string {
  if (previous === null) return "";
  if (!isProjectedAttachment(previous) || !isProjectedAttachment(node)) {
    return "";
  }
  if (
    previous.type !== "externalUnavailableAttachment" &&
    node.type !== "externalUnavailableAttachment"
  ) {
    return "";
  }
  return " ";
}

function blockquotePlainText(node: JsonContent): string {
  const text = (node.content ?? [])
    .map((child) => plainTextFromNode(child))
    .join("\n");
  return quotePrefixLines(text);
}

/**
 * The single markdown-quote prefix rule for every plain-text projection of a
 * blockquote (submit `contentText` here, composer copy in the GUI's
 * `composer-clipboard.ts`). Blank lines become a bare `>` so the quote stays
 * one contiguous block. Child serialization legitimately differs per caller;
 * only this prefixing rule is shared.
 */
export function quotePrefixLines(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.length === 0 ? ">" : `> ${line}`))
    .join("\n");
}

/**
 * A user mention reads as @name. Other mentions read as @ plus the resolved path.
 *
 * Goes through the full attribute decode rather than reading `attrs.path`,
 * because the two are not the same string - see `composer-mention-attrs.ts`.
 * A node whose attributes cannot be decoded into a reference at all projects to
 * nothing, so a broken chip contributes no text instead of a broken one.
 */
export function mentionPlainTextFromAttrs(
  attrs: Record<string, unknown> | undefined,
): string {
  if (attrs === undefined) return "";

  if (attrs.contextType === "user") {
    const name = stringValue(attrs.label) ?? stringValue(attrs.id);
    return name === null ? "" : `@${name}`;
  }
  const mention = mentionAttachmentFromAttrs(attrs);
  if (mention === null) return "";
  return `@${mention.path}`;
}

export function slashCommandPlainTextFromAttrs(
  attrs: Record<string, unknown> | undefined,
): string {
  const name = slashCommandNameFromAttrs(attrs);
  if (name === null) return "";
  return `/${name}`;
}

/**
 * What the chip reads on screen, which is not always what it serializes to.
 *
 * A chip written with `$` - picked from the popover, pasted, or spliced out of a
 * next-step prompt - keeps that character in its label so both the live composer
 * and the sent message show back what was written, while
 * {@link slashCommandPlainTextFromAttrs} still emits the canonical `/name` the
 * provider and the round-trip parser expect. Skills reach the host through
 * `skillInvocations`, keyed off the node's `kind` rather than this text, so the
 * trigger stays a purely local affordance.
 *
 * Labels and plain text share the commandName, name and id fallback order.
 */
export function slashCommandLabelFromAttrs(
  attrs: Record<string, unknown> | undefined,
): string {
  const name = slashCommandNameFromAttrs(attrs);
  if (name === null) return "";
  return `${stringValue(attrs?.trigger) === "$" ? "$" : "/"}${name}`;
}

function slashCommandNameFromAttrs(
  attrs: Record<string, unknown> | undefined,
): string | null {
  const name =
    stringValue(attrs?.commandName) ??
    stringValue(attrs?.name) ??
    stringValue(attrs?.id);
  if (name === null) return null;
  return name.replace(/^[/$]+/, "");
}
