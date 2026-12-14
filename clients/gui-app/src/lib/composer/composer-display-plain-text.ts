import type { JsonContent } from "@traycer/protocol/common/registry";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import {
  numberValue,
  stringValue,
} from "@traycer/protocol/common/composer-mention-attrs";
import {
  mentionPlainTextFromAttrs,
  quotePrefixLines,
  slashCommandLabelFromAttrs,
  slashCommandPlainTextFromAttrs,
} from "@traycer/protocol/common/composer-plain-text";

interface ClipboardTextContext {
  readonly listDepth: number;
  /**
   * How a `slashCommand` chip serializes. Copy and provider text use the
   * canonical `/name`; the chat-find index uses the chip's on-screen label, so a
   * `$`-written skill is searchable by the text actually rendered. Getting this
   * wrong is invisible until you search: the index and the DOM disagree, so a
   * match is either unfindable or counted with no node to highlight.
   */
  readonly slashText: (attrs: Record<string, unknown> | undefined) => string;
  /**
   * How an image or file attachment serializes. The clipboard names it the way
   * its chip reads (`Image#2`, the file's name without its size); the chat-find
   * index leaves it out, since what it indexes is the text the message paints.
   */
  readonly attachmentText: (node: JsonContent) => string;
}

/** The main window parser accepts JSON only through this depth. */
function withinDesktopJsonDepth(value: unknown, depth: number): boolean {
  if (depth > 64) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value))
    return value.every((child) => withinDesktopJsonDepth(child, depth + 1));
  if (typeof value !== "object") return false;
  return Object.values(value).every((child) =>
    withinDesktopJsonDepth(child, depth + 1),
  );
}

/** The pending message and its projected body must say the same thing. */
export function pendingLandingDisplayMatches(
  body: unknown,
  text: string,
  marked: boolean,
): boolean {
  if (
    !withinDesktopJsonDepth(body, marked ? 1 : 0) ||
    !isJsonContent(body, 0) ||
    body.type !== "doc"
  )
    return false;
  return composerDisplayPlainText(body) === text;
}

export function composerClipboardProjection(
  content: JsonContent,
  attachmentText: (node: JsonContent) => string,
): string {
  return normalizeClipboardText(
    composerClipboardPlainTextFromNode(content, {
      listDepth: 0,
      slashText: slashCommandPlainTextFromAttrs,
      attachmentText,
    }),
  );
}

/**
 * The same projection as clipboard text, but rendering each
 * chip as it reads on screen rather than as it serializes. Chat find indexes
 * this so a `$`-written skill chip matches what the user sees; everything that
 * leaves the app (clipboard, provider prompt) keeps the canonical form.
 */
export function composerDisplayPlainText(content: JsonContent): string {
  return normalizeClipboardText(
    composerClipboardPlainTextFromNode(content, {
      listDepth: 0,
      slashText: slashCommandLabelFromAttrs,
      attachmentText: () => "",
    }),
  );
}

export function unavailableAttachmentFileName(node: JsonContent): string {
  const name = (stringValue(node.attrs?.fileName) ?? "").trim();
  return name.length > 0 ? name : "File";
}

function composerClipboardPlainTextFromNodes(
  nodes: ReadonlyArray<JsonContent>,
  ctx: ClipboardTextContext,
  separator: string,
): string {
  const parts: string[] = [];
  let previous: JsonContent | null = null;
  for (const node of nodes) {
    const text = composerClipboardPlainTextFromNode(node, ctx);
    if (text.length > 0) {
      if (parts.length > 0) {
        parts.push(clipboardInlineSeparator(previous, node, separator));
      }
      parts.push(text);
    }
    previous = node;
  }
  return parts.join("");
}

function clipboardInlineSeparator(
  previous: JsonContent | null,
  node: JsonContent,
  separator: string,
): string {
  if (separator.length === 0) {
    return unavailableAttachmentBoundarySeparator(previous, node);
  }
  return separator;
}

function isProjectedAttachment(node: JsonContent): boolean {
  return (
    node.type === "externalUnavailableAttachment" ||
    node.type === "fileAttachment" ||
    node.type === "imageAttachment"
  );
}

export function unavailableAttachmentBoundarySeparator(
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

function composerClipboardPlainTextFromNode(
  node: JsonContent,
  ctx: ClipboardTextContext,
): string {
  const inlineText = composerClipboardInlinePlainText(node, ctx);
  if (inlineText !== null) return inlineText;
  // A sourced quote copies out exactly like a blockquote - the source it
  // remembers travels in its attrs, not in the prose.
  if (node.type === "sourcedQuote") {
    return blockquotePlainText(node.content ?? [], ctx);
  }
  const blockText = composerClipboardBlockPlainText(node, ctx);
  if (blockText !== null) return blockText;
  return composerClipboardPlainTextFromNodes(node.content ?? [], ctx, "");
}

function composerClipboardInlinePlainText(
  node: JsonContent,
  ctx: ClipboardTextContext,
): string | null {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return mentionPlainTextFromAttrs(node.attrs);
  if (node.type === "slashCommand") return ctx.slashText(node.attrs);
  if (node.type === "externalUnavailableAttachment") {
    return unavailableAttachmentFileName(node);
  }
  if (node.type === "imageAttachment" || node.type === "fileAttachment") {
    return ctx.attachmentText(node);
  }
  if (node.type === "attachmentGroup") return "";
  return null;
}

function composerClipboardBlockPlainText(
  node: JsonContent,
  ctx: ClipboardTextContext,
): string | null {
  if (node.type === "doc") {
    return composerClipboardPlainTextFromNodes(node.content ?? [], ctx, "\n\n");
  }
  if (node.type === "paragraph") {
    return composerClipboardPlainTextFromNodes(node.content ?? [], ctx, "");
  }
  if (node.type === "bulletList") {
    return listPlainText(node.content ?? [], ctx, "bullet", null);
  }
  if (node.type === "orderedList") {
    return listPlainText(
      node.content ?? [],
      ctx,
      "ordered",
      numberValue(node.attrs?.start),
    );
  }
  if (node.type === "listItem") {
    return composerClipboardPlainTextFromNodes(node.content ?? [], ctx, "\n");
  }
  if (node.type === "codeBlock") {
    const code = composerClipboardPlainTextFromNodes(
      node.content ?? [],
      ctx,
      "",
    );
    return `\`\`\`\n${code}\n\`\`\``;
  }
  if (node.type === "blockquote") {
    return blockquotePlainText(node.content ?? [], ctx);
  }
  return null;
}

function blockquotePlainText(
  children: ReadonlyArray<JsonContent>,
  ctx: ClipboardTextContext,
): string {
  const text = children
    .map((child) => composerClipboardPlainTextFromNode(child, ctx))
    .join("\n");
  return quotePrefixLines(text);
}

function listPlainText(
  children: ReadonlyArray<JsonContent>,
  ctx: ClipboardTextContext,
  kind: "bullet" | "ordered",
  start: number | null,
): string {
  // Spread, not rebuild: the nested context has to keep carrying `slashText`,
  // or a chip inside a list would serialize differently from one outside it.
  const childCtx = { ...ctx, listDepth: ctx.listDepth + 1 };
  return children
    .flatMap((child, index) => {
      if (child.type !== "listItem") return [];
      const marker = kind === "bullet" ? "-" : `${(start ?? 1) + index}.`;
      return [listItemPlainText(child, childCtx, marker)];
    })
    .join("\n");
}

function listItemPlainText(
  node: JsonContent,
  ctx: ClipboardTextContext,
  marker: string,
): string {
  const indent = "  ".repeat(Math.max(0, ctx.listDepth - 1));
  const continuationIndent = " ".repeat(indent.length + marker.length + 1);
  const text = composerClipboardPlainTextFromNode(node, ctx);
  if (text.length === 0) return `${indent}${marker}`;
  const lines = text.split("\n");
  const first = lines[0];
  const rest = lines
    .slice(1)
    .map((line) => (line.length === 0 ? line : `${continuationIndent}${line}`));
  return [`${indent}${marker} ${first}`, ...rest].join("\n");
}

function normalizeClipboardText(text: string): string {
  return text
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
