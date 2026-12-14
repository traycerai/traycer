import {
  epicArtifactKindSchema,
  type JsonContent,
} from "@traycer/protocol/common/registry";
import { artifactMentionContextType } from "@traycer/protocol/common/composer-mention-attrs";
import { imageAttachmentHasPayload } from "@traycer/protocol/common/image-attachment-payload";
import {
  personReactionOfContent,
  type PersonReaction,
} from "@traycer/protocol/host/courier/person-reaction";
import {
  COURIER_REPLY_TO_ATTR,
  leadingReplyQuote,
  type CourierQuotedMessage,
} from "@traycer/protocol/host/courier/reply-quote";

/**
 * # A person's document, as the focused view sends it
 *
 * A strict allowlist. For each node kind the bubble can hold, the copy keeps
 * exactly what the app's readers take of it (the renderer, Copy and the chip
 * twins, Find, Reply-quote, and a paste or an edit sent again) and only when
 * the value is one those readers accept. Everything else is dropped: an
 * attribute not listed for its kind or whose value fails its check, a mark,
 * a text or a child not listed for its kind.
 *
 * | Kind | Kept |
 * | --- | --- |
 * | root | its kind (`doc`, or none); its children |
 * | doc, within the root | children |
 * | paragraph, heading | inline children; a heading's `level` |
 * | text, or a node with no kind | its text; bold, italic, strike, underline and code marks; a link mark's `href` |
 * | hardBreak | nothing |
 * | bulletList, listItem | children |
 * | orderedList | `start`, `type`; children |
 * | codeBlock | `language`; each child's text, as plain text |
 * | blockquote | children; `courierReplyTo` on the reply quote a message leads with (`leadingReplyQuote`) |
 * | sourcedQuote | `sourceType`, `sourceId`, `sourceEpicId`; children |
 * | attachmentGroup | the images the gallery draws: a direct one stays direct, a nested one stays nested in a paragraph |
 * | imageAttachment | `id`, `fileName`, `mimeType`, `size`, `byHashEligible`, `hash`; `b64content` only without a hash |
 * | fileAttachment | `id`, `hash`, `fileName`, `mediaType`, `size` |
 * | mention | `contextType` and its context's attributes (`FOCUSED_MENTION_ATTRIBUTES`); an unknown context keeps nothing |
 * | slashCommand | its name, under the one spelling the readers take; `trigger`; `kind` |
 * | personReaction | when the whole message is one reaction: what it marks and its emoji text |
 * | any other kind | an `unknown` node of its copied children, which every reader draws, copies and finds as it did the original |
 *
 * The attribute checks are `FOCUSED_NODE_ATTRIBUTES` and
 * `FOCUSED_MENTION_ATTRIBUTES`.
 */
export function richTextCopy(document: JsonContent): JsonContent {
  const context: CopyContext = {
    reaction: personReactionOfContent(document),
    replyTo: leadingReplyQuote(document)?.quoted ?? null,
  };
  return {
    ...(document.type === undefined ? {} : { type: "doc" }),
    ...(document.content === undefined
      ? {}
      : {
          content: document.content.map((node, index) =>
            nodeCopy(node, context, index === 0),
          ),
        }),
  };
}

type Check = (value: unknown) => boolean;

/** One line of at most `max` characters. */
function line(max: number): Check {
  return (value) =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    !/[\n\r]/.test(value);
}

/** Text of at most `max` characters. */
function text(max: number): Check {
  return (value) => typeof value === "string" && value.length <= max;
}

function oneOf(values: readonly unknown[]): Check {
  return (value) => values.includes(value);
}

function integer(min: number, max: number): Check {
  return (value) =>
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max;
}

const isId = line(256);
const isPath = line(4096);
const isLabel = line(1024);
const isDescription = text(4096);
const isSha256: Check = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const isByteCount = integer(0, Number.MAX_SAFE_INTEGER);
const isUrl: Check = (value) =>
  isPath(value) && typeof value === "string" && /^https?:\/\//.test(value);

/**
 * The attributes each kept node kind is read by, each with the values its
 * readers accept. A mention's are by its context
 * (`FOCUSED_MENTION_ATTRIBUTES`).
 */
export const FOCUSED_NODE_ATTRIBUTES: Readonly<
  Record<string, Readonly<Record<string, Check>>>
> = {
  heading: { level: integer(1, 6) },
  orderedList: {
    start: integer(0, Number.MAX_SAFE_INTEGER),
    type: oneOf(["1", "a", "A", "i", "I"]),
  },
  codeBlock: { language: line(64) },
  sourcedQuote: { sourceType: line(64), sourceId: isId, sourceEpicId: isId },
  imageAttachment: {
    id: isId,
    fileName: isLabel,
    mimeType: (value) =>
      typeof value === "string" && /^image\/[\w.+-]{1,64}$/.test(value),
    hash: isSha256,
    b64content: (value) =>
      typeof value === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(value),
    size: isByteCount,
    byHashEligible: oneOf([true, "true"]),
  },
  fileAttachment: {
    id: isId,
    hash: isSha256,
    fileName: isLabel,
    mediaType: (value) =>
      typeof value === "string" &&
      /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(value),
    // A number; a digit string after an HTML clipboard round trip.
    size: (value) =>
      isByteCount(value) ||
      (typeof value === "string" && /^\d{1,15}$/.test(value)),
  },
  slashCommand: {
    commandName: line(256),
    name: line(256),
    id: line(256),
    trigger: oneOf(["/", "$"]),
    kind: oneOf(["slash-command", "skill"]),
  },
};

const GITHUB_MENTION: Readonly<Record<string, Check>> = {
  organizationLogin: line(128),
  repositoryName: line(128),
  issueNumber: (value) =>
    integer(1, Number.MAX_SAFE_INTEGER)(value) ||
    (typeof value === "string" && /^[1-9]\d{0,15}$/.test(value)),
  githubHost: (value) =>
    typeof value === "string" &&
    /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(value),
  url: isUrl,
  path: isPath,
  label: isLabel,
  description: isDescription,
};

const ENTITY_MENTION = {
  id: isId,
  epicId: isId,
  path: isPath,
  label: isLabel,
  description: isDescription,
};

/**
 * An artifact mention's, whatever the artifact's kind. Not its stored path:
 * a send resolves the artifact's path from its identity.
 */
const ARTIFACT_MENTION: Readonly<Record<string, Check>> = {
  ...ENTITY_MENTION,
  artifactId: isId,
  artifactType: oneOf(epicArtifactKindSchema.options),
};

/**
 * The attributes each mention context is read by (its chip, its clipboard
 * text and the prompt serializer), each with the values its readers accept;
 * every artifact context alike.
 */
export const FOCUSED_MENTION_ATTRIBUTES: Readonly<
  Record<string, Readonly<Record<string, Check>>>
> = {
  file: { id: isId, path: isPath, relPath: isPath, absolutePath: isPath },
  folder: { id: isId, path: isPath, relPath: isPath, absolutePath: isPath },
  worktree: {
    id: isId,
    worktreePath: isPath,
    path: isPath,
    label: isLabel,
    description: isDescription,
  },
  git: {
    id: isId,
    path: isPath,
    gitType: oneOf([
      "against_uncommitted_changes",
      "against_branch",
      "against_commit",
    ]),
    branchName: line(256),
    commitHash: (value) =>
      typeof value === "string" && /^[0-9a-f]{4,64}$/.test(value),
    label: isLabel,
    description: isDescription,
  },
  host: { id: isId, hostId: isId, label: isLabel, description: isDescription },
  "browser-tab": {
    id: isId,
    tabId: isId,
    sessionId: isId,
    label: isLabel,
    url: isPath,
  },
  github_pull_request: GITHUB_MENTION,
  github_issue: GITHUB_MENTION,
  epic: { ...ENTITY_MENTION, relPath: isPath },
  chat: { ...ENTITY_MENTION, chatId: isId },
  "terminal-agent": { ...ENTITY_MENTION, terminalAgentId: isId },
  terminal: { ...ENTITY_MENTION, terminalId: isId },
  bot: {
    epicId: isId,
    botId: isId,
    botTrunkChatId: isId,
    path: isPath,
    label: isLabel,
    description: isDescription,
  },
  ...Object.fromEntries(
    epicArtifactKindSchema.options.map((kind) => [
      artifactMentionContextType(kind),
      ARTIFACT_MENTION,
    ]),
  ),
};

interface CopyContext {
  /** The reaction the whole message is, if it is one. */
  readonly reaction: PersonReaction | null;
  /** The message the reply quote the message leads with answers, if any. */
  readonly replyTo: CourierQuotedMessage | null;
}

/** The kind a node takes that the copy does not keep: no reader knows it. */
const UNKNOWN_KIND = "unknown";

function nodeCopy(
  node: JsonContent,
  context: CopyContext,
  leading: boolean,
): JsonContent {
  switch (node.type) {
    case undefined:
    case "text":
      return textCopy(node);
    case "hardBreak":
      return { type: "hardBreak" };
    case "doc":
    case "paragraph":
    case "heading":
    case "bulletList":
    case "listItem":
    case "orderedList":
    case "sourcedQuote":
      return withAttrs(
        container(node.type, node, context),
        checked(node.attrs, FOCUSED_NODE_ATTRIBUTES[node.type]),
      );
    case "codeBlock":
      return withAttrs(
        { type: "codeBlock", content: plainTexts(node) },
        checked(node.attrs, FOCUSED_NODE_ATTRIBUTES["codeBlock"]),
      );
    case "blockquote":
      return withAttrs(
        container("blockquote", node, context),
        leading && context.replyTo !== null
          ? { [COURIER_REPLY_TO_ATTR]: context.replyTo }
          : {},
      );
    case "attachmentGroup":
      return { type: "attachmentGroup", content: groupImages(node) };
    case "imageAttachment":
      return imageCopy(node);
    case "fileAttachment":
      return withAttrs(
        { type: "fileAttachment" },
        checked(node.attrs, FOCUSED_NODE_ATTRIBUTES["fileAttachment"]),
      );
    case "mention":
      return withAttrs({ type: "mention" }, mentionAttrs(node.attrs));
    case "slashCommand":
      return withAttrs({ type: "slashCommand" }, slashAttrs(node.attrs));
    case "personReaction":
      if (context.reaction !== null) {
        const { onMessageId, onBlockId, emoji } = context.reaction;
        return {
          type: "personReaction",
          attrs: { onMessageId, onBlockId, emoji },
          content: plainTexts(node),
        };
      }
      return container(UNKNOWN_KIND, node, context);
    default:
      return container(UNKNOWN_KIND, node, context);
  }
}

/** A node of `type` holding only its copied children. */
function container(
  type: string,
  node: JsonContent,
  context: CopyContext,
): JsonContent {
  return {
    type,
    ...(node.content === undefined
      ? {}
      : {
          content: node.content.map((child) => nodeCopy(child, context, false)),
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

/** The named attributes whose values pass their checks. */
function checked(
  attrs: Record<string, unknown> | undefined,
  checks: Readonly<Record<string, Check>> | undefined,
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  if (attrs === undefined || checks === undefined) return kept;
  for (const [name, check] of Object.entries(checks)) {
    const value = attrs[name];
    if (check(value)) kept[name] = value;
  }
  return kept;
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
      isPath(href) ? { type: "link", attrs: { href } } : { type: "link" },
    ];
  });
  return {
    ...(node.type === undefined ? {} : { type: "text" }),
    ...(typeof node.text === "string" ? { text: node.text } : {}),
    ...(marks.length === 0 ? {} : { marks }),
  };
}

/** An image; one stored by its hash keeps no inline bytes. */
function imageCopy(node: JsonContent): JsonContent {
  const { b64content, ...rest } = checked(
    node.attrs,
    FOCUSED_NODE_ATTRIBUTES["imageAttachment"],
  );
  return withAttrs(
    { type: "imageAttachment" },
    "hash" in rest || b64content === undefined ? rest : { ...rest, b64content },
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

function mentionAttrs(
  attrs: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const contextType = attrs?.["contextType"];
  if (typeof contextType !== "string") return {};
  if (!Object.hasOwn(FOCUSED_MENTION_ATTRIBUTES, contextType)) return {};
  const checks = FOCUSED_MENTION_ATTRIBUTES[contextType];
  return { contextType, ...checked(attrs, checks) };
}

/** The spellings of a command's name, in the order its readers take them. */
const COMMAND_NAME_SPELLINGS = ["commandName", "name", "id"] as const;

/**
 * A slash command's name under the one spelling its readers take (the first
 * that is not empty), when that passes its check, and its trigger and kind.
 */
function slashAttrs(
  attrs: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const valid = checked(attrs, FOCUSED_NODE_ATTRIBUTES["slashCommand"]);
  const spelling = COMMAND_NAME_SPELLINGS.find((name) => {
    const value = attrs?.[name];
    return typeof value === "string" && value.length > 0;
  });
  const kept: Record<string, unknown> = {};
  if (spelling !== undefined && spelling in valid) {
    kept[spelling] = valid[spelling];
  }
  if ("trigger" in valid) kept["trigger"] = valid["trigger"];
  if ("kind" in valid) kept["kind"] = valid["kind"];
  return kept;
}
