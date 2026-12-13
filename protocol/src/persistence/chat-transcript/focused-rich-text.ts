import {
  drawnMentionFromAttrs,
  numberValue,
  stringValue,
  type MentionAttachment,
} from "@traycer/protocol/common/composer-mention-attrs";
import { slashCommandNameFromAttrs } from "@traycer/protocol/common/composer-plain-text";
import { fileAttachmentAttrsOf } from "@traycer/protocol/common/file-attachment";
import type { JsonContent } from "@traycer/protocol/common/registry";

/**
 * # A person's document, as the focused view draws it
 *
 * A person's message is a rich document (`JsonContent`) whose nodes and marks
 * carry open attribute maps. The focused view copies it node kind by node
 * kind, and of each kind only what the bubble's renderer reads
 * (`render-node.tsx` and `render-marks.tsx` in the app, with the chip each
 * draws, the gallery above the bubble and the reply quote strip), reading it
 * through the same decoders. Nothing of a node or a mark is copied by
 * default:
 *
 * - a kind the renderer draws only the children of (a heading, any kind it
 *   does not know) becomes a plain container of its copied children, drawn
 *   the same way, with nothing of the kind or its attributes;
 * - a mark the renderer ignores is dropped; a link keeps its destination;
 * - a mention keeps what its chip draws or looks up by its kind, and the
 *   path it copies to the clipboard as;
 * - an attachment group, hidden inline, keeps only its images, which the
 *   gallery draws.
 *
 * A chip's clipboard twin writes its node's attributes for a paste to read
 * back; a copied chip reads back as the same chip.
 */
export function richTextCopy(node: JsonContent): JsonContent {
  switch (node.type) {
    case undefined:
    case "text":
      return textCopy(node);
    case "paragraph":
    case "bulletList":
    case "listItem":
    case "sourcedQuote":
    case "doc":
      return { type: node.type, content: childrenCopy(node) };
    case "hardBreak":
      return { type: "hardBreak" };
    case "orderedList": {
      const start = numberValue(node.attrs?.["start"]);
      return {
        type: "orderedList",
        ...(start === null ? {} : { attrs: { start } }),
        content: childrenCopy(node),
      };
    }
    case "codeBlock": {
      const language = node.attrs?.["language"];
      return {
        type: "codeBlock",
        ...(typeof language === "string" ? { attrs: { language } } : {}),
        // The block draws each child's text, joined, unmarked.
        content: (node.content ?? []).flatMap((child) =>
          child.text === undefined ? [] : [{ type: "text", text: child.text }],
        ),
      };
    }
    case "blockquote": {
      const target = replyTargetOf(node.attrs?.["courierReplyTo"]);
      return {
        type: "blockquote",
        ...(target === null ? {} : { attrs: { courierReplyTo: target } }),
        content: childrenCopy(node),
      };
    }
    case "attachmentGroup":
      return {
        type: "attachmentGroup",
        content: (node.content ?? []).flatMap((child) =>
          child.type === "imageAttachment" ? [imageCopy(child)] : [],
        ),
      };
    case "imageAttachment":
      return imageCopy(node);
    case "fileAttachment":
      return fileCopy(node);
    case "mention":
      return { type: "mention", attrs: mentionAttrsCopy(node.attrs) };
    case "slashCommand":
      return { type: "slashCommand", attrs: slashCommandAttrsCopy(node.attrs) };
    case "personReaction":
      return {
        type: "personReaction",
        attrs: {
          onMessageId: stringValue(node.attrs?.["onMessageId"]),
          onBlockId: stringValue(node.attrs?.["onBlockId"]),
          emoji: stringValue(node.attrs?.["emoji"]),
        },
        content: childrenCopy(node),
      };
    default:
      return { type: "doc", content: childrenCopy(node) };
  }
}

function childrenCopy(node: JsonContent): JsonContent[] {
  return (node.content ?? []).map(richTextCopy);
}

/** Marks the renderer applies by kind alone. */
const PLAIN_MARKS = new Set(["bold", "italic", "strike", "underline", "code"]);

type JsonMark = NonNullable<JsonContent["marks"]>[number];

function textCopy(node: JsonContent): JsonContent {
  const marks = (node.marks ?? []).flatMap((mark): JsonMark[] => {
    if (PLAIN_MARKS.has(mark.type)) return [{ type: mark.type }];
    if (mark.type !== "link") return [];
    const href = mark.attrs?.["href"];
    return [
      typeof href === "string"
        ? { type: "link", attrs: { href } }
        : { type: "link" },
    ];
  });
  // A node with no kind is drawn as text too; it keeps having none.
  return {
    ...(node.type === undefined ? {} : { type: node.type }),
    ...(node.text === undefined ? {} : { text: node.text }),
    ...(marks.length === 0 ? {} : { marks }),
  };
}

/**
 * A reply quote's target, as the quote strip reads it: a block or a message
 * by id, or `null` for anything else.
 */
function replyTargetOf(value: unknown): Record<string, string> | null {
  if (typeof value !== "object" || value === null) return null;
  const kind = Reflect.get(value, "kind");
  if (kind === "block") {
    const blockId = stringValue(Reflect.get(value, "blockId"));
    return blockId === null ? null : { kind, blockId };
  }
  if (kind === "message") {
    const messageId = stringValue(Reflect.get(value, "messageId"));
    return messageId === null ? null : { kind, messageId };
  }
  return null;
}

/**
 * An image: its id and file name (its chip's label), and what the gallery
 * and the chip's clipboard twin fetch or draw it by.
 */
function imageCopy(node: JsonContent): JsonContent {
  const attrs = node.attrs;
  const byHashEligible = attrs?.["byHashEligible"];
  return {
    type: "imageAttachment",
    attrs: {
      id: stringValue(attrs?.["id"]),
      fileName: stringValue(attrs?.["fileName"]),
      mimeType: stringValue(attrs?.["mimeType"]),
      hash: stringValue(attrs?.["hash"]),
      b64content: stringValue(attrs?.["b64content"]),
      size: numberValue(attrs?.["size"]),
      ...(typeof byHashEligible === "boolean" ? { byHashEligible } : {}),
    },
  };
}

/**
 * A file: what its chip draws and downloads by, as the chip reads them
 * (`fileAttachmentAttrsOf`); a file they do not parse for keeps only the
 * name the chip then shows alone.
 */
function fileCopy(node: JsonContent): JsonContent {
  const file = fileAttachmentAttrsOf(node.attrs);
  if (file === null) {
    const fileName = stringValue(node.attrs?.["fileName"]);
    return {
      type: "fileAttachment",
      attrs: fileName === null ? {} : { fileName },
    };
  }
  return {
    type: "fileAttachment",
    attrs: {
      id: file.id,
      hash: file.hash,
      fileName: file.fileName,
      mediaType: file.mediaType,
      size: file.size,
    },
  };
}

/**
 * A mention's attributes, read as the chip reads them
 * (`drawnMentionFromAttrs`): what it draws (its label and tooltip, or its
 * path), what it draws its icon or live tab by, and the path it copies to the
 * clipboard as, by its kind. A mention the chip cannot read is drawn empty;
 * so is its copy.
 */
function mentionAttrsCopy(
  attrs: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const mention = drawnMentionFromAttrs(attrs);
  return mention === null ? {} : mentionFields(mention);
}

function mentionFields(mention: MentionAttachment): Record<string, unknown> {
  switch (mention.contextType) {
    case "file":
    case "folder":
      return {
        contextType: mention.contextType,
        path: mention.path,
        absolutePath: mention.absolutePath,
      };
    case "worktree":
      return {
        contextType: mention.contextType,
        worktreePath: mention.worktreePath,
        path: mention.path,
        label: mention.label,
        description: mention.description,
      };
    case "git":
      return {
        contextType: mention.contextType,
        path: mention.path,
        gitType: mention.gitType,
        label: mention.label,
        description: mention.description,
      };
    case "host":
      return {
        contextType: mention.contextType,
        hostId: mention.hostId,
        label: mention.label,
        description: mention.description,
      };
    case "browser-tab":
      return {
        contextType: mention.contextType,
        tabId: mention.tabId,
        sessionId: mention.sessionId,
        label: mention.label,
        url: mention.url,
      };
    case "github_pull_request":
    case "github_issue":
      return {
        contextType: mention.contextType,
        organizationLogin: mention.organizationLogin,
        repositoryName: mention.repositoryName,
        issueNumber: mention.issueNumber,
        path: mention.path,
        label: mention.label,
        description: mention.description,
      };
    default:
      return {
        contextType: mention.contextType,
        epicId: mention.epicId,
        path: mention.path,
        label: mention.label,
        description: mention.description,
        chatId: mention.chatId,
        artifactId: mention.artifactId,
        artifactType: mention.artifactType,
      };
  }
}

/**
 * A slash command's chip: its name, and a `$` it was typed with, which its
 * label shows (`slashCommandLabelFromAttrs`).
 */
function slashCommandAttrsCopy(
  attrs: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const commandName = slashCommandNameFromAttrs(attrs);
  return {
    ...(commandName === null ? {} : { commandName }),
    ...(stringValue(attrs?.["trigger"]) === "$" ? { trigger: "$" } : {}),
  };
}
