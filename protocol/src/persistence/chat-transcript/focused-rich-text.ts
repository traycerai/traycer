import { MENTION_DECODED_ONLY_ATTRIBUTE_NAMES } from "@traycer/protocol/common/composer-mention-attrs";
import {
  FILE_ATTACHMENT_ATTRIBUTE_NAMES,
  IMAGE_ATTACHMENT_ATTRIBUTE_NAMES,
  imageAttachmentHasPayload,
  MENTION_ATTRIBUTE_NAMES,
  SLASH_COMMAND_ATTRIBUTE_NAMES,
  SOURCED_QUOTE_ATTRIBUTE_NAMES,
} from "@traycer/protocol/common/composer-node-attributes";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  COURIER_REPLY_TO_ATTR,
  quotedMessageOf,
} from "@traycer/protocol/host/courier/reply-quote-target";

/**
 * # A person's document, as the focused view sends it
 *
 * What a person wrote is theirs to read, copy, edit, quote, find and send
 * again, and the focused view must do each exactly as the Detailed view
 * does. So the copy keeps the document as written (every node and mark kind,
 * every text, every child, in order), so the renderer, the clipboard, Find
 * and the prompt box each read it as they read the original. What it does
 * not keep are attributes no reader takes: a node or a mark keeps only the
 * attributes its kind is read by, and a kind none reads keeps none.
 *
 * - A chip (mention, slash command, image, file) and a sourced quote keep the
 *   attributes the prompt box's node defines (`composer-node-attributes.ts`):
 *   what a paste, an edit or a send of the message carries, and what a
 *   selection copies through the chip's clipboard twin. A mention also keeps
 *   what its chip is drawn from beyond those. Only scalar values: the twin
 *   writes nothing else, and the readers read nothing else.
 * - An ordered list keeps its start and numbering type, a code block its
 *   language, a link its destination.
 * - The reply address a reply quote carries is kept where the quote strip
 *   reads it, on the document's leading blockquote.
 * - A reaction keeps what it marks only when the whole document is one
 *   (`personReactionOfContent`); otherwise its node is drawn, and kept, as
 *   its text.
 * - An attachment group, hidden inline, keeps only the images the gallery
 *   above the bubble draws, found through it in order; a stored image is
 *   kept by its hash alone, as the gallery draws it.
 */
export function richTextCopy(document: JsonContent): JsonContent {
  const context: CopyContext = {
    reaction: personReactionOfContent(document) !== null,
  };
  return nodeCopy(document, context, "root");
}

interface CopyContext {
  /** Whether the whole document is one reaction. */
  readonly reaction: boolean;
}

/**
 * Where a node sits: the document root (drawn as its children, whatever its
 * kind), the root's first child (where a reply quote leads), or elsewhere.
 */
type Position = "root" | "leading" | null;

function nodeCopy(
  node: JsonContent,
  context: CopyContext,
  position: Position,
): JsonContent {
  const attrs = attrsCopy(node, context, position);
  const marks = node.marks?.map(markCopy);
  const content =
    node.type === "attachmentGroup"
      ? galleryImages(node.content ?? []).map(imageCopy)
      : node.content?.map((child, index) =>
          nodeCopy(
            child,
            context,
            position === "root" && index === 0 ? "leading" : null,
          ),
        );
  return {
    ...(node.type === undefined ? {} : { type: node.type }),
    ...(attrs === null ? {} : { attrs }),
    ...(content === undefined ? {} : { content }),
    ...(marks === undefined ? {} : { marks }),
    ...(node.text === undefined ? {} : { text: node.text }),
  };
}

/** A node's attributes by its kind, or `null` for none. */
function attrsCopy(
  node: JsonContent,
  context: CopyContext,
  position: Position,
): Record<string, unknown> | null {
  const attrs = node.attrs;
  if (attrs === undefined || position === "root") return null;
  switch (node.type) {
    case "mention":
      return scalarAttrs(attrs, MENTION_NAMES);
    case "slashCommand":
      return scalarAttrs(attrs, SLASH_COMMAND_ATTRIBUTE_NAMES);
    case "imageAttachment":
      return imageAttrs(attrs);
    case "fileAttachment":
      return scalarAttrs(attrs, FILE_NAMES);
    case "sourcedQuote":
      return scalarAttrs(attrs, SOURCED_QUOTE_ATTRIBUTE_NAMES);
    case "orderedList":
      return scalarAttrs(attrs, ["start", "type"]);
    case "codeBlock":
      return scalarAttrs(attrs, ["language"]);
    case "blockquote": {
      const quoted =
        position === "leading"
          ? quotedMessageOf(attrs[COURIER_REPLY_TO_ATTR])
          : null;
      return quoted === null ? null : { [COURIER_REPLY_TO_ATTR]: quoted };
    }
    case "personReaction":
      return context.reaction
        ? scalarOrNullAttrs(attrs, ["onMessageId", "onBlockId", "emoji"])
        : null;
    default:
      return null;
  }
}

const MENTION_NAMES = [
  ...MENTION_ATTRIBUTE_NAMES,
  ...MENTION_DECODED_ONLY_ATTRIBUTE_NAMES,
];

/**
 * A file chip's wire attributes. Not its upload state, which a sent message
 * never carries: the prompt box refuses to send a file still uploading.
 */
const FILE_NAMES = [
  ...FILE_ATTACHMENT_ATTRIBUTE_NAMES.filter((name) => name !== "uploadState"),
  "size",
];

type JsonMark = NonNullable<JsonContent["marks"]>[number];

/** A mark by its kind; a link with its destination, the one attribute read. */
function markCopy(mark: JsonMark): JsonMark {
  if (mark.type !== "link") return { type: mark.type };
  const href = mark.attrs?.["href"];
  return typeof href === "string"
    ? { type: "link", attrs: { href } }
    : { type: "link" };
}

/** An image's attributes; a stored one's by its hash, without inline bytes. */
function imageAttrs(
  attrs: Record<string, unknown>,
): Record<string, unknown> | null {
  const copy = scalarAttrs(attrs, IMAGE_ATTACHMENT_ATTRIBUTE_NAMES);
  if (copy === null) return null;
  const hash = copy["hash"];
  if (typeof hash !== "string" || hash === "") return copy;
  const { b64content: _bytes, ...byHash } = copy;
  return byHash;
}

function imageCopy(image: JsonContent): JsonContent {
  const attrs = image.attrs === undefined ? null : imageAttrs(image.attrs);
  return {
    type: "imageAttachment",
    ...(attrs === null ? {} : { attrs }),
  };
}

/**
 * The images the gallery draws of an attachment group's content: every image
 * node in it, however deep, that carries a hash or bytes, in order.
 */
function galleryImages(nodes: readonly JsonContent[]): JsonContent[] {
  return nodes.flatMap((node) =>
    node.type === "imageAttachment"
      ? imageAttachmentHasPayload(node.attrs)
        ? [node]
        : []
      : galleryImages(node.content ?? []),
  );
}

/** The named attributes that hold a string, a number or a boolean. */
function scalarAttrs(
  attrs: Record<string, unknown>,
  names: readonly string[],
): Record<string, unknown> | null {
  const copy: Record<string, unknown> = {};
  for (const name of names) {
    const value = attrs[name];
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      copy[name] = value;
    }
  }
  return Object.keys(copy).length === 0 ? null : copy;
}

/** As {@link scalarAttrs}, keeping a `null` too: a reaction's clear is one. */
function scalarOrNullAttrs(
  attrs: Record<string, unknown>,
  names: readonly string[],
): Record<string, unknown> | null {
  const copy = scalarAttrs(attrs, names) ?? {};
  for (const name of names) {
    if (attrs[name] === null) copy[name] = null;
  }
  return Object.keys(copy).length === 0 ? null : copy;
}
