import { artifactKindFromMentionContextType } from "@traycer/protocol/common/composer-mention-attrs";
import { imageAttachmentHasPayload } from "@traycer/protocol/common/image-attachment-payload";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  COURIER_REPLY_TO_ATTR,
  leadingReplyQuote,
  type CourierQuotedMessage,
} from "@traycer/protocol/host/courier/reply-quote";

/**
 * # A person's document, as the focused view sends it
 *
 * A strict allowlist. For each node kind the bubble can hold, the copy keeps
 * exactly what the app's readers take of it: the renderer, Copy and a
 * selection's chip twins, Find, Reply-quote, and a paste or an edit sent
 * again (the editor, then the prompt serializer). Everything else is dropped:
 * an attribute, a mark, a text or a child not listed for its kind, and a kind
 * not listed at all, which keeps only its visible text.
 *
 * | Kind | Kept |
 * | --- | --- |
 * | root | its kind (`doc`, or none); block children |
 * | paragraph | inline children |
 * | text, or a node with no kind | its text; bold, italic, strike, underline and code marks; a link mark's `href` |
 * | hardBreak | nothing |
 * | bulletList, listItem | block children |
 * | orderedList | `start`; block children |
 * | codeBlock | `language`; each child's text, as plain text |
 * | blockquote | block children; on the reply quote a message leads with, its `courierReplyTo` |
 * | sourcedQuote | `sourceType`, `sourceId`, `sourceEpicId`; block children |
 * | attachmentGroup | the images the gallery draws: one held directly stays direct, one held deeper stays one level down, in a paragraph |
 * | imageAttachment | `id`, `fileName`, `mimeType`, `size`, `byHashEligible`, `hash`; `b64content` only without a hash |
 * | fileAttachment | `id`, `hash`, `fileName`, `mediaType`, `size` |
 * | mention | `contextType` and the attributes its context is read by (`MENTION_ATTRIBUTES`); one of a context no reader knows keeps nothing |
 * | slashCommand | `commandName`, `name`, `id` (its name), `trigger`, `kind` (a skill) |
 * | personReaction | when the whole message is one reaction: `onMessageId`, `onBlockId`, `emoji` and its text; otherwise as an unknown kind |
 * | any other kind | its visible text: a paragraph of it among blocks, a text among inline nodes; nothing when it has none |
 */
export function richTextCopy(document: JsonContent): JsonContent {
  const context: CopyContext = {
    reaction: personReactionOfContent(document) !== null,
    replyTo: leadingReplyQuote(document)?.quoted ?? null,
  };
  return {
    ...(document.type === undefined ? {} : { type: "doc" }),
    ...(document.content === undefined
      ? {}
      : {
          content: document.content.flatMap((node, index) =>
            nodeCopy(node, context, "block", index === 0),
          ),
        }),
  };
}

interface CopyContext {
  /** Whether the whole message is one reaction. */
  readonly reaction: boolean;
  /** The message the reply quote the message leads with answers, if any. */
  readonly replyTo: CourierQuotedMessage | null;
}

type Place = "block" | "inline";

function nodeCopy(
  node: JsonContent,
  context: CopyContext,
  place: Place,
  leading: boolean,
): JsonContent[] {
  const attrs = node.attrs ?? {};
  switch (node.type) {
    case undefined:
    case "text":
      return [textCopy(node)];
    case "hardBreak":
      return [{ type: "hardBreak" }];
    case "paragraph":
      return [container("paragraph", node, context, "inline")];
    case "bulletList":
    case "listItem":
      return [container(node.type, node, context, "block")];
    case "orderedList":
      return [
        withAttrs(
          container("orderedList", node, context, "block"),
          pick(attrs, ["start"], isNumber),
        ),
      ];
    case "codeBlock":
      return [
        withAttrs(
          { type: "codeBlock", content: plainTexts(node) },
          pick(attrs, ["language"], isString),
        ),
      ];
    case "blockquote":
      return [
        withAttrs(
          container("blockquote", node, context, "block"),
          leading && context.replyTo !== null
            ? { [COURIER_REPLY_TO_ATTR]: context.replyTo }
            : {},
        ),
      ];
    case "sourcedQuote":
      return [
        withAttrs(
          container("sourcedQuote", node, context, "block"),
          pick(attrs, ["sourceType", "sourceId", "sourceEpicId"], isString),
        ),
      ];
    case "attachmentGroup":
      return [{ type: "attachmentGroup", content: groupImages(node) }];
    case "imageAttachment":
      return [imageCopy(node)];
    case "fileAttachment":
      return [
        withAttrs(
          { type: "fileAttachment" },
          {
            ...pick(attrs, ["id", "hash", "fileName", "mediaType"], isString),
            ...pick(attrs, ["size"], isNumber),
          },
        ),
      ];
    case "mention":
      return [withAttrs({ type: "mention" }, mentionAttrs(attrs))];
    case "slashCommand":
      return [
        withAttrs(
          { type: "slashCommand" },
          pick(
            attrs,
            ["commandName", "name", "id", "trigger", "kind"],
            isString,
          ),
        ),
      ];
    case "personReaction":
      return context.reaction
        ? [
            withAttrs(
              { type: "personReaction", content: plainTexts(node) },
              pick(
                attrs,
                ["onMessageId", "onBlockId", "emoji"],
                isStringOrNull,
              ),
            ),
          ]
        : visibleText(node, place);
    default:
      return visibleText(node, place);
  }
}

/** A node of `type` holding only its copied children. */
function container(
  type: string,
  node: JsonContent,
  context: CopyContext,
  place: Place,
): JsonContent {
  return {
    type,
    ...(node.content === undefined
      ? {}
      : {
          content: node.content.flatMap((child) =>
            nodeCopy(child, context, place, false),
          ),
        }),
  };
}

/** Each child's text, as an unmarked text. */
function plainTexts(node: JsonContent): JsonContent[] {
  return (node.content ?? []).flatMap((child) =>
    typeof child.text === "string" ? [{ type: "text", text: child.text }] : [],
  );
}

function withAttrs(
  node: JsonContent,
  attrs: Record<string, unknown>,
): JsonContent {
  return Object.keys(attrs).length === 0 ? node : { ...node, attrs };
}

/** Marks the renderer applies by kind alone. */
const PLAIN_MARKS: ReadonlySet<string> = new Set([
  "bold",
  "italic",
  "strike",
  "underline",
  "code",
]);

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
  return {
    ...(node.type === undefined ? {} : { type: "text" }),
    ...(typeof node.text === "string" ? { text: node.text } : {}),
    ...(marks.length === 0 ? {} : { marks }),
  };
}

/**
 * A kind the copy does not keep, as its visible text: the text of the text
 * nodes in it, in order; a paragraph of it among blocks, a text among inline
 * nodes; nothing when it has none.
 */
function visibleText(node: JsonContent, place: Place): JsonContent[] {
  const text = textOf(node);
  if (text === "") return [];
  const run: JsonContent = { type: "text", text };
  return place === "block" ? [{ type: "paragraph", content: [run] }] : [run];
}

function textOf(node: JsonContent): string {
  if (node.type === undefined || node.type === "text") return node.text ?? "";
  return (node.content ?? []).map(textOf).join("");
}

const IMAGE_ATTRIBUTES = [
  "id",
  "fileName",
  "mimeType",
  "hash",
  "b64content",
  "size",
  "byHashEligible",
];

/** An image; one stored by its hash keeps no inline bytes. */
function imageCopy(node: JsonContent): JsonContent {
  const { b64content, ...rest } = pick(
    node.attrs ?? {},
    IMAGE_ATTRIBUTES,
    isScalar,
  );
  const hash = rest["hash"];
  const stored = typeof hash === "string" && hash !== "";
  return withAttrs(
    { type: "imageAttachment" },
    stored || b64content === undefined ? rest : { ...rest, b64content },
  );
}

/**
 * An attachment group's images that the gallery draws (a hash or bytes): one
 * the group holds directly stays a direct child, which a paste or an edit
 * lifts into the message; one held deeper stays one level down, in a
 * paragraph, which neither lifts.
 */
function groupImages(group: JsonContent): JsonContent[] {
  return (group.content ?? []).flatMap((child) => {
    if (child.type === "imageAttachment") {
      return imageAttachmentHasPayload(child.attrs) ? [imageCopy(child)] : [];
    }
    const nested = nestedImages(child.content ?? []);
    return nested.length === 0 ? [] : [{ type: "paragraph", content: nested }];
  });
}

function nestedImages(nodes: readonly JsonContent[]): JsonContent[] {
  return nodes.flatMap((node) => {
    if (node.type !== "imageAttachment") {
      return nestedImages(node.content ?? []);
    }
    return imageAttachmentHasPayload(node.attrs) ? [imageCopy(node)] : [];
  });
}

const GITHUB_MENTION_ATTRIBUTES = [
  "organizationLogin",
  "repositoryName",
  "issueNumber",
  "githubHost",
  "url",
  "path",
  "label",
  "description",
];

/**
 * The attributes each mention context is read by: its chip (label, tooltip,
 * icon, live tab), its clipboard text (`@path`), and the prompt serializer
 * (its reference and id).
 */
const MENTION_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  file: ["id", "path", "relPath", "absolutePath"],
  folder: ["id", "path", "relPath", "absolutePath"],
  worktree: ["id", "worktreePath", "path", "label", "description"],
  git: [
    "id",
    "path",
    "gitType",
    "branchName",
    "commitHash",
    "label",
    "description",
  ],
  host: ["id", "hostId", "label", "description"],
  "browser-tab": ["id", "tabId", "sessionId", "label", "url"],
  github_pull_request: GITHUB_MENTION_ATTRIBUTES,
  github_issue: GITHUB_MENTION_ATTRIBUTES,
  epic: ["id", "epicId", "path", "relPath", "label", "description"],
  chat: ["id", "epicId", "chatId", "path", "label", "description"],
  "terminal-agent": [
    "id",
    "epicId",
    "terminalAgentId",
    "path",
    "label",
    "description",
  ],
  terminal: ["id", "epicId", "terminalId", "path", "label", "description"],
  bot: ["epicId", "botId", "botTrunkChatId", "path", "label", "description"],
};

/** An artifact mention's, whatever the artifact's kind. */
const ARTIFACT_MENTION_ATTRIBUTES = [
  "id",
  "epicId",
  "artifactId",
  "artifactType",
  "relPath",
  "path",
  "label",
  "description",
];

function mentionAttrs(attrs: Record<string, unknown>): Record<string, unknown> {
  const contextType = attrs["contextType"];
  if (typeof contextType !== "string") return {};
  const names = Object.hasOwn(MENTION_ATTRIBUTES, contextType)
    ? MENTION_ATTRIBUTES[contextType]
    : artifactKindFromMentionContextType(contextType) === null
      ? undefined
      : ARTIFACT_MENTION_ATTRIBUTES;
  if (names === undefined) return {};
  return { contextType, ...pick(attrs, names, isScalar) };
}

function pick(
  attrs: Record<string, unknown>,
  names: readonly string[],
  accepts: (value: unknown) => boolean,
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const name of names) {
    const value = attrs[name];
    if (accepts(value)) kept[name] = value;
  }
  return kept;
}

function isString(value: unknown): boolean {
  return typeof value === "string";
}

function isNumber(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringOrNull(value: unknown): boolean {
  return value === null || typeof value === "string";
}

/** A value a chip attribute holds: a string, a number or a boolean. */
function isScalar(value: unknown): boolean {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}
