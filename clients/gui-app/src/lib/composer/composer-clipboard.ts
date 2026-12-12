import type { Slice } from "@tiptap/pm/model";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { collectImageAtoms } from "@/lib/composer/image-atoms";
import {
  buildImageAttachmentDisplayLabels,
  fallbackImageAttachmentDisplayLabel,
  type ImageAttachmentDisplayLabel,
} from "@/lib/composer/image-attachment-labels";
import {
  mentionPlainTextFromAttrs,
  numberValue,
  quotePrefixLines,
  slashCommandLabelFromAttrs,
  slashCommandPlainTextFromAttrs,
  stringValue,
} from "@/lib/composer/tiptap-json-content";
import { appLogger } from "@/lib/logger";
import {
  isJsonContent,
  isRecord,
  sliceToDocJson,
} from "@/lib/editor/prosemirror-json";

const CLIPBOARD_SCHEMA = "traycer.composer-content";
const CLIPBOARD_VERSION = 1;
const COMPOSER_CONTENT_HTML_ATTR = "data-traycer-composer-content";

const COMPOSER_CLIPBOARD_MIME = "application/x-traycer-composer+json";
const WEB_COMPOSER_CLIPBOARD_MIME = `web ${COMPOSER_CLIPBOARD_MIME}`;

interface ComposerClipboardCopyArgs {
  readonly content: JsonContent;
  readonly plainText: string;
}

export interface ComposerClipboardCopyResult {
  /**
   * True when the structured (rich HTML) payload reached the clipboard; false
   * when the write degraded to plain text only. Plain text names an image but
   * cannot carry it, so on a `false` result any images in `content` were
   * dropped — the caller surfaces that instead of reporting a clean copy.
   */
  readonly richContentWritten: boolean;
}

interface ComposerClipboardPayload {
  readonly schema: typeof CLIPBOARD_SCHEMA;
  readonly version: typeof CLIPBOARD_VERSION;
  readonly content: JsonContent;
}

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

/** The label each image chip shows, by image id. */
type ImageAttachmentLabels = ReadonlyMap<string, ImageAttachmentDisplayLabel>;

export async function copyComposerContentToClipboard(
  args: ComposerClipboardCopyArgs,
): Promise<ComposerClipboardCopyResult> {
  const html = buildComposerClipboardHtml(args.content, args.plainText);
  const clipboard = navigator.clipboard;
  if (
    typeof ClipboardItem !== "undefined" &&
    typeof clipboard.write === "function"
  ) {
    try {
      await clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([args.plainText], { type: "text/plain" }),
        }),
      ]);
      return { richContentWritten: true };
    } catch (error) {
      appLogger.warn("[composer-clipboard] rich clipboard write failed", {
        error: error instanceof Error ? error.name : typeof error,
      });
      await clipboard.writeText(args.plainText);
      return { richContentWritten: false };
    }
  }
  await clipboard.writeText(args.plainText);
  return { richContentWritten: false };
}

/**
 * The clipboard text of a whole document, its images numbered across it as
 * their chips show them.
 */
export function composerClipboardPlainText(content: JsonContent): string {
  return clipboardPlainText(
    content,
    buildImageAttachmentDisplayLabels(collectImageAtoms(content)),
  );
}

function clipboardPlainText(
  content: JsonContent,
  imageLabels: ImageAttachmentLabels,
): string {
  return normalizeClipboardText(
    composerClipboardPlainTextFromNode(content, {
      listDepth: 0,
      slashText: slashCommandPlainTextFromAttrs,
      attachmentText: (node) => attachmentClipboardText(node, imageLabels),
    }),
  );
}

/**
 * The same projection as {@link composerClipboardPlainText}, but rendering each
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

/**
 * `clipboardTextSerializer` for the chat composer editor. ProseMirror's default
 * serializer emits node `textContent` joined by blank lines, which drops list
 * markers and double-spaces every block. Routing the copied slice through the
 * composer's structured plain-text serializer instead keeps `-` / `1.` markers,
 * mentions, and slash commands intact on Cmd+C / Cmd+X.
 */
export function composerClipboardTextSerializer(
  slice: Slice,
  documentImageLabels: ImageAttachmentLabels,
): string {
  const doc = sliceToDocJson(slice);
  if (doc === null) return "";
  return clipboardPlainText(doc, documentImageLabels);
}

export function buildComposerClipboardHtml(
  content: JsonContent,
  plainText: string,
): string {
  const payload = serializeComposerClipboardPayload(content);
  return [
    `<div ${COMPOSER_CONTENT_HTML_ATTR}="${escapeHtmlAttr(payload)}" style="display:none"></div>`,
    `<div>${plainTextToHtml(plainText)}</div>`,
  ].join("");
}

export function readComposerContentFromClipboardData(
  clipboardData: DataTransfer,
): JsonContent | null {
  const customPayload = getClipboardData(
    clipboardData,
    COMPOSER_CLIPBOARD_MIME,
  );
  const customContent = parseComposerClipboardPayload(customPayload);
  if (customContent !== null) return customContent;

  const webCustomPayload = getClipboardData(
    clipboardData,
    WEB_COMPOSER_CLIPBOARD_MIME,
  );
  const webCustomContent = parseComposerClipboardPayload(webCustomPayload);
  if (webCustomContent !== null) return webCustomContent;

  const html = getClipboardData(clipboardData, "text/html");
  if (html.length === 0) return null;
  return parseComposerClipboardHtml(html);
}

function parseComposerClipboardPayload(value: string): JsonContent | null {
  if (value.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isRecord(parsed)) return null;
    if (parsed.schema !== CLIPBOARD_SCHEMA) return null;
    if (parsed.version !== CLIPBOARD_VERSION) return null;
    const content = parsed.content;
    return isJsonContent(content, 0) ? content : null;
  } catch {
    return null;
  }
}

function serializeComposerClipboardPayload(content: JsonContent): string {
  const payload: ComposerClipboardPayload = {
    schema: CLIPBOARD_SCHEMA,
    version: CLIPBOARD_VERSION,
    content: clipboardCompatibleContent(content),
  };
  return JSON.stringify(payload);
}

function unavailableAttachmentFileName(node: JsonContent): string {
  const name = (stringValue(node.attrs?.fileName) ?? "").trim();
  return name.length > 0 ? name : "File";
}

function clipboardCompatibleContent(node: JsonContent): JsonContent {
  if (node.type === "externalUnavailableAttachment") {
    return { type: "text", text: unavailableAttachmentFileName(node) };
  }
  if (node.content === undefined) return node;
  return {
    ...node,
    content: clipboardCompatibleChildren(node.content),
  };
}

/**
 * A space at an attachment boundary when an unavailable file is on either
 * side, so a paste does not glue `report.pdf`, a held `kept.pdf`, and
 * `notes.txt` into one word. Two ordinary attachments get no extra space.
 */
function clipboardCompatibleChildren(
  nodes: ReadonlyArray<JsonContent>,
): JsonContent[] {
  const content: JsonContent[] = [];
  let previous: JsonContent | null = null;
  for (const child of nodes) {
    if (unavailableAttachmentBoundarySeparator(previous, child) === " ") {
      content.push({ type: "text", text: " " });
    }
    content.push(clipboardCompatibleContent(child));
    previous = child;
  }
  return content;
}

export function parseComposerClipboardHtml(html: string): JsonContent | null {
  if (typeof DOMParser === "undefined") return null;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const holder = parsed.body.querySelector(`[${COMPOSER_CONTENT_HTML_ATTR}]`);
  const payload = holder?.getAttribute(COMPOSER_CONTENT_HTML_ATTR) ?? "";
  return parseComposerClipboardPayload(payload);
}

function getClipboardData(clipboardData: DataTransfer, type: string): string {
  try {
    return clipboardData.getData(type);
  } catch (error) {
    appLogger.warn("[composer-clipboard] clipboard data read failed", {
      type,
      error: error instanceof Error ? error.name : typeof error,
    });
    return "";
  }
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

function attachmentClipboardText(
  node: JsonContent,
  imageLabels: ImageAttachmentLabels,
): string {
  if (node.type === "fileAttachment") {
    return stringValue(node.attrs?.fileName) ?? "";
  }
  const id = stringValue(node.attrs?.id) ?? "";
  const label =
    imageLabels.get(id) ??
    fallbackImageAttachmentDisplayLabel({
      id,
      fileName: stringValue(node.attrs?.fileName) ?? "Image",
    });
  return label.inlineLabel;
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

function plainTextToHtml(text: string): string {
  return text
    .split("\n")
    .map((line) => escapeHtmlText(line))
    .join("<br>");
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
