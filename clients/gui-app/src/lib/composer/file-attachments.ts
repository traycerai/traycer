import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  fileAttachmentAttrsSchema,
  type FileAttachmentAttrs,
} from "@traycer/protocol/common/file-attachment";

import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import { numberValue, stringValue } from "./tiptap-json-content";

export const FILE_ATTACHMENT_NODE_TYPE = "fileAttachment";

/** What a picked file with no declared type is uploaded and stored as. */
export const FILE_ATTACHMENT_FALLBACK_MEDIA_TYPE = "application/octet-stream";

/**
 * The composer's own attr on a `fileAttachment` node: `"pending"` from the
 * moment the node is inserted until the host acknowledges the bytes, and
 * `null` once it has. Not part of the wire attrs (`FileAttachmentAttrs`); the
 * host's schema strips it, and a send never carries a pending node because the
 * composer refuses to send one.
 *
 * It lives IN the document rather than in a job counter so that a draft
 * persisted mid-upload (the app closed, the tab switched, another device
 * looking at the same draft) still says its bytes were never confirmed.
 *
 * Which host holds the bytes is not the client's to track: the host publishes
 * a stored draft file to the cloud, and the host a message is sent on pulls a
 * file it lacks by hash, as it does for images.
 */
export type FileAttachmentUploadState = "pending";

export interface ComposerFileAttachmentAttrs extends FileAttachmentAttrs {
  readonly uploadState: FileAttachmentUploadState | null;
}

/** A prompt as a composer document, with a file after it where there is one. */
export function promptWithFileContent(
  prompt: string,
  file: ComposerFileAttachmentAttrs | null,
): JsonContent {
  const text = plainTextPromptContent(prompt);
  if (file === null) return text;
  const node = { type: FILE_ATTACHMENT_NODE_TYPE, attrs: { ...file } };
  return {
    ...text,
    content: [...(text.content ?? []), { type: "paragraph", content: [node] }],
  };
}

/**
 * `size` as a number. A node that round-tripped through the HTML clipboard
 * carries it as a string, since every data attribute parses back through
 * `getAttribute`.
 */
export function fileAttachmentSizeValue(value: unknown): number | null {
  const direct = numberValue(value);
  if (direct !== null) return direct;
  const text = stringValue(value);
  if (text === null || !/^\d+$/.test(text)) return null;
  return Number.parseInt(text, 10);
}

/** A node's wire attrs, or `null` when they do not parse. */
export function fileAttachmentAttrsOf(
  attrs: Record<string, unknown> | undefined,
): FileAttachmentAttrs | null {
  if (attrs === undefined) return null;
  const parsed = fileAttachmentAttrsSchema.safeParse({
    id: attrs.id,
    hash: attrs.hash,
    fileName: attrs.fileName,
    mediaType: attrs.mediaType,
    size: fileAttachmentSizeValue(attrs.size),
  });
  return parsed.success ? parsed.data : null;
}

export function isPendingFileAttachmentAttrs(
  attrs: Record<string, unknown> | undefined,
): boolean {
  return stringValue(attrs?.uploadState) === "pending";
}

/** The identity the per-message cap counts: one per `(hash, fileName)`. */
export function fileAttachmentIdentity(attrs: {
  readonly hash: string;
  readonly fileName: string;
}): string {
  return `${attrs.hash}\u0000${attrs.fileName}`;
}

function someNode(
  node: JsonContent,
  predicate: (node: JsonContent) => boolean,
): boolean {
  if (predicate(node)) return true;
  return (node.content ?? []).some((child) => someNode(child, predicate));
}

/** The draft's file identities, by the host's count. */
export function fileAttachmentIdentities(
  content: JsonContent,
): ReadonlySet<string> {
  const keys = new Set<string>();
  const visit = (node: JsonContent): void => {
    if (node.type === FILE_ATTACHMENT_NODE_TYPE) {
      keys.add(
        fileAttachmentIdentity({
          hash: stringValue(node.attrs?.hash) ?? "",
          fileName: stringValue(node.attrs?.fileName) ?? "",
        }),
      );
      return;
    }
    node.content?.forEach(visit);
  };
  visit(content);
  return keys;
}

/** The digest of every file attached to `content`. */
export function fileHashesFromContent(
  content: JsonContent,
): ReadonlyArray<string> {
  const hashes: string[] = [];
  const visit = (node: JsonContent): void => {
    if (node.type === FILE_ATTACHMENT_NODE_TYPE) {
      const hash = stringValue(node.attrs?.hash);
      if (hash !== null) hashes.push(hash);
      return;
    }
    node.content?.forEach(visit);
  };
  visit(content);
  return hashes;
}

/** What an upload's outcome does to a file node: stored, or gone. */
export type FileNodeSettlement =
  | { readonly kind: "stored" }
  | { readonly kind: "remove" };

/**
 * `content` with the file node `id` settled, or `null` when no node has that
 * id. For a draft whose composer is not mounted: the upload finished while the
 * person was elsewhere, and the persisted draft has to say so before a restart
 * can lose the registry that knows it.
 */
export function settleFileNodeInContent(
  content: JsonContent,
  id: string,
  settlement: FileNodeSettlement,
): JsonContent | null {
  const match = { found: false };
  const visit = (node: JsonContent): JsonContent | null => {
    if (node.type === FILE_ATTACHMENT_NODE_TYPE && node.attrs?.id === id) {
      match.found = true;
      if (settlement.kind === "remove") return null;
      return { ...node, attrs: { ...node.attrs, uploadState: null } };
    }
    if (node.content === undefined) return node;
    return {
      ...node,
      content: node.content.flatMap((child) => {
        const next = visit(child);
        return next === null ? [] : [next];
      }),
    };
  };
  const next = visit(content);
  return match.found ? next : null;
}

export function containsFileAttachments(content: JsonContent): boolean {
  return someNode(content, (node) => node.type === FILE_ATTACHMENT_NODE_TYPE);
}

/**
 * Whether any file in the draft is not yet confirmed on the host. Send is
 * refused while this holds: a node whose bytes the host never stored would
 * reach the agent as an unavailable file.
 */
export function containsPendingFileAttachment(content: JsonContent): boolean {
  return someNode(content, isPendingFileNode);
}

function isPendingFileNode(node: JsonContent): boolean {
  return (
    node.type === FILE_ATTACHMENT_NODE_TYPE &&
    isPendingFileAttachmentAttrs(node.attrs)
  );
}

/** Upload and cancellation belong to a single draft. A clone can resume
 * the same bytes by hash, but must have its own pending file node. */
export function copyPendingFileUploads(content: JsonContent): JsonContent {
  if (!containsPendingFileAttachment(content)) return content;
  const copy = (node: JsonContent): JsonContent => {
    if (isPendingFileNode(node))
      return { ...node, attrs: { ...node.attrs, id: uuidv4() } };
    if (node.content === undefined) return node;
    return { ...node, content: node.content.map(copy) };
  };
  return copy(content);
}

/** The node ids of the draft's files that are not yet confirmed on the host. */
export function pendingFileAttachmentIds(content: JsonContent): string[] {
  if (isPendingFileNode(content)) return [stringValue(content.attrs?.id) ?? ""];
  return content.content?.flatMap(pendingFileAttachmentIds) ?? [];
}

export type FileAttachmentFamily =
  | "video"
  | "audio"
  | "pdf"
  | "archive"
  | "other";

const ARCHIVE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "application/zip",
  "application/x-zip-compressed",
  "application/gzip",
  "application/x-gzip",
  "application/x-tar",
  "application/x-7z-compressed",
  "application/x-rar-compressed",
  "application/vnd.rar",
  "application/x-bzip2",
  "application/x-xz",
  "application/zstd",
]);

const ARCHIVE_EXTENSIONS: ReadonlySet<string> = new Set([
  "zip",
  "gz",
  "tgz",
  "tar",
  "7z",
  "rar",
  "bz2",
  "xz",
  "zst",
]);

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase();
}

/**
 * Which icon a file chip shows. By the declared media type first; the
 * extension decides only for the families a browser commonly declares as
 * `application/octet-stream` or not at all (a PDF or an archive picked on a
 * phone).
 */
export function fileAttachmentFamily(
  mediaType: string,
  fileName: string,
): FileAttachmentFamily {
  const type = mediaType.toLowerCase();
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  if (type === "application/pdf") return "pdf";
  if (ARCHIVE_MEDIA_TYPES.has(type)) return "archive";
  const extension = extensionOf(fileName);
  if (extension === "pdf") return "pdf";
  if (ARCHIVE_EXTENSIONS.has(extension)) return "archive";
  return "other";
}
