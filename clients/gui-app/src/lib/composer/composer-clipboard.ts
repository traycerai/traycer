import type { Slice } from "@tiptap/pm/model";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { collectImageAtoms } from "@/lib/composer/image-atoms";
import {
  buildImageAttachmentDisplayLabels,
  fallbackImageAttachmentDisplayLabel,
  type ImageAttachmentDisplayLabel,
} from "@/lib/composer/image-attachment-labels";
import { stringValue } from "@/lib/composer/tiptap-json-content";
import {
  composerClipboardProjection,
  unavailableAttachmentBoundarySeparator,
  unavailableAttachmentFileName,
} from "@/lib/composer/composer-display-plain-text";
import { appLogger } from "@/lib/logger";
import {
  isJsonContent,
  isRecord,
  sliceToDocJson,
} from "@/lib/editor/prosemirror-json";

export { composerDisplayPlainText } from "@/lib/composer/composer-display-plain-text";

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

/** The label each image chip shows, by image id. */
type ImageAttachmentLabels = ReadonlyMap<string, ImageAttachmentDisplayLabel>;

/**
 * Puts the structured content on the clipboard beside its plain text, or
 * rejects and leaves the clipboard as it was. For a write that must not trade
 * what is already there for plain text alone.
 */
export async function writeComposerContentToClipboard(
  args: ComposerClipboardCopyArgs,
): Promise<void> {
  const html = buildComposerClipboardHtml(args.content, args.plainText);
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([args.plainText], { type: "text/plain" }),
    }),
  ]);
}

export async function copyComposerContentToClipboard(
  args: ComposerClipboardCopyArgs,
): Promise<ComposerClipboardCopyResult> {
  const clipboard = navigator.clipboard;
  if (
    typeof ClipboardItem !== "undefined" &&
    typeof clipboard.write === "function"
  ) {
    try {
      await writeComposerContentToClipboard(args);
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
  return composerClipboardProjection(content, (node) =>
    attachmentClipboardText(node, imageLabels),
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
