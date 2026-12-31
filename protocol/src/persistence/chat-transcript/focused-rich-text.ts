import type {
  EpicArtifactKind,
  JsonContent,
} from "@traycer/protocol/common/registry";
import {
  artifactMentionContextType,
  stringValue,
} from "@traycer/protocol/common/composer-mention-attrs";
import {
  DROPPED_PATH_ATTR,
  droppedPathSchema,
} from "@traycer/protocol/common/dropped-path";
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
import {
  COURIER_TRIED_EVENT_ATTR,
  triedEventOf,
} from "@traycer/protocol/host/courier/tried-event";
import type { TriedEvent } from "@traycer/protocol/persistence/epic/outside-conversation";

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
 * | paragraph, heading | inline children; a heading's `level`; `triedEvent` on the paragraph a message leads with (`triedEventOf`) |
 * | text, or a node with no kind | its text; bold, italic, strike, underline and code marks; a code mark's `droppedPath`; a link mark's `href` |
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
    tried: triedEventOf(document),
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

/** The kind of a document whose words the copy left out. */
const TEXT_LEFT_OUT_KIND = "textLeftOut";

/**
 * What a copy holds where another agent's words were: the focused view draws
 * none of them. Its kind sets it apart from a message with nothing in it
 * ({@link isTextLeftOut}); the words are in the row the Detailed view loads.
 */
export function textLeftOut(): JsonContent {
  return { type: TEXT_LEFT_OUT_KIND };
}

/** Whether a message's content is a copy's, its words left out ({@link textLeftOut}). */
export function isTextLeftOut(content: JsonContent): boolean {
  return content.type === TEXT_LEFT_OUT_KIND;
}

type Check = (value: unknown) => boolean;

/*
 * Each check accepts every value one of the field's readers takes, and
 * rejects only what none does. A string's cap exists only against abuse,
 * far above any path, name or reference a message carries.
 */
const MAX_STRING = 65_536;

/** A string a reader takes (`stringValue`, `readStringAttr`): not empty. */
const isString: Check = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_STRING;

/** A number a reader takes (`numberValue`, `readNumberAttr`): finite. */
const isFiniteNumber: Check = (value) =>
  typeof value === "number" && Number.isFinite(value);

function oneOf(values: readonly unknown[]): Check {
  return (value) => values.includes(value);
}

/** A file's hash, as the wire schema reads it (`fileAttachmentAttrsSchema`). */
const isFileHash: Check = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

/**
 * The attributes each kept node kind is read by, each with the values its
 * readers accept (the readers per attribute are listed in the tests and the
 * pull request). A mention's are by its context (`FOCUSED_MENTION_ATTRIBUTES`).
 */
export const FOCUSED_NODE_ATTRIBUTES: Readonly<
  Record<string, Readonly<Record<string, Check>>>
> = {
  heading: { level: isFiniteNumber },
  // `numberValue` (renderer, Copy); the editor keeps a signed start.
  orderedList: { start: isFiniteNumber, type: isString },
  codeBlock: { language: isString },
  sourcedQuote: {
    sourceType: isString,
    sourceId: isString,
    sourceEpicId: isString,
  },
  imageAttachment: {
    id: isString,
    fileName: isString,
    mimeType: isString,
    hash: isString,
    // Bytes are as large as the image: no cap.
    b64content: (value) => typeof value === "string" && value.length > 0,
    size: isFiniteNumber,
    // `imageAttachmentByHashEligible`: anything else reads as false.
    byHashEligible: oneOf([true, "true"]),
  },
  fileAttachment: {
    // `fileAttachmentAttrsOf`: the wire schema, its size through
    // `fileAttachmentSizeValue`; a name alone when they fail.
    id: isString,
    hash: isFileHash,
    fileName: isString,
    mediaType: isString,
    size: (value) =>
      isFiniteNumber(value) ||
      (typeof value === "string" && /^\d+$/.test(value)),
  },
  slashCommand: {
    commandName: isString,
    name: isString,
    id: isString,
    // Read as "$" or not (`slashCommandLabelFromAttrs`).
    trigger: oneOf(["/", "$"]),
    // Read as a skill or not (the send path; `content-recovery.ts`).
    kind: oneOf(["slash-command", "skill"]),
  },
};

const GITHUB_MENTION: Readonly<Record<string, Check>> = {
  organizationLogin: isString,
  repositoryName: isString,
  // `issueNumberValue`: a positive safe integer, or its digit string.
  issueNumber: (value) => {
    const number =
      typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    return (
      typeof number === "number" && Number.isSafeInteger(number) && number > 0
    );
  },
  githubHost: isString,
  url: isString,
  path: isString,
  label: isString,
  description: isString,
};

const ENTITY_MENTION = {
  id: isString,
  epicId: isString,
  path: isString,
  label: isString,
  description: isString,
};

/**
 * Every artifact kind, as a set the compiler holds to `EpicArtifactKind`.
 * Not read off its schema: importing this module builds no schema.
 */
const ARTIFACT_KINDS: Readonly<Record<EpicArtifactKind, true>> = {
  spec: true,
  ticket: true,
  story: true,
  review: true,
  html: true,
  canvas: true,
  file: true,
};

function isArtifactKind(value: unknown): value is EpicArtifactKind {
  return typeof value === "string" && Object.hasOwn(ARTIFACT_KINDS, value);
}

/**
 * An artifact mention's, whatever the artifact's kind. Not its stored path:
 * a send resolves the artifact's path from its identity.
 */
const ARTIFACT_MENTION: Readonly<Record<string, Check>> = {
  ...ENTITY_MENTION,
  artifactId: isString,
  // `artifactKindValue`.
  artifactType: isArtifactKind,
};

/**
 * The attributes each mention context is read by (its chip, its clipboard
 * text and the prompt serializer), each with the values its readers accept;
 * every artifact context alike.
 */
export const FOCUSED_MENTION_ATTRIBUTES: Readonly<
  Record<string, Readonly<Record<string, Check>>>
> = {
  file: {
    id: isString,
    path: isString,
    relPath: isString,
    absolutePath: isString,
    hostId: isString,
    hostName: isString,
  },
  folder: {
    id: isString,
    path: isString,
    relPath: isString,
    absolutePath: isString,
    hostId: isString,
    hostName: isString,
  },
  worktree: {
    id: isString,
    worktreePath: isString,
    path: isString,
    label: isString,
    description: isString,
  },
  git: {
    id: isString,
    path: isString,
    // `gitTypeValue`.
    gitType: oneOf([
      "against_uncommitted_changes",
      "against_branch",
      "against_commit",
    ]),
    branchName: isString,
    commitHash: isString,
    label: isString,
    description: isString,
  },
  host: {
    id: isString,
    hostId: isString,
    label: isString,
    description: isString,
  },
  "browser-tab": {
    id: isString,
    tabId: isString,
    sessionId: isString,
    label: isString,
    url: isString,
  },
  github_pull_request: GITHUB_MENTION,
  github_issue: GITHUB_MENTION,
  epic: { ...ENTITY_MENTION, relPath: isString },
  chat: { ...ENTITY_MENTION, chatId: isString },
  "terminal-agent": { ...ENTITY_MENTION, terminalAgentId: isString },
  terminal: { ...ENTITY_MENTION, terminalId: isString },
  bot: {
    epicId: isString,
    botId: isString,
    botTrunkChatId: isString,
    path: isString,
    label: isString,
    description: isString,
  },
  ...Object.fromEntries(
    Object.keys(ARTIFACT_KINDS)
      .filter(isArtifactKind)
      .map((kind) => [artifactMentionContextType(kind), ARTIFACT_MENTION]),
  ),
};

interface CopyContext {
  /** The reaction the whole message is, if it is one. */
  readonly reaction: PersonReaction | null;
  /** The message the reply quote the message leads with answers, if any. */
  readonly replyTo: CourierQuotedMessage | null;
  /** The past event the message has the bot try, if any. */
  readonly tried: TriedEvent | null;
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
    case "paragraph":
      return withAttrs(
        container("paragraph", node, context),
        leading && context.tried !== null
          ? { [COURIER_TRIED_EVENT_ATTR]: context.tried }
          : {},
      );
    case "doc":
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

/** The mark by its kind; a dropped path's code also keeps the file it names. */
function plainMarkCopy(mark: JsonMark): JsonMark {
  const value = mark.attrs?.[DROPPED_PATH_ATTR];
  if (mark.type !== "code" || value === undefined || value === null) {
    return { type: mark.type };
  }
  const dropped = droppedPathSchema.safeParse(value);
  return dropped.success
    ? { type: "code", attrs: { [DROPPED_PATH_ATTR]: dropped.data } }
    : { type: "code" };
}

function textCopy(node: JsonContent): JsonContent {
  const marks = (node.marks ?? []).flatMap((mark): JsonMark[] => {
    if (PLAIN_MARKS.has(mark.type)) return [plainMarkCopy(mark)];
    if (mark.type !== "link") return [];
    const href = mark.attrs?.["href"];
    return [
      isString(href) ? { type: "link", attrs: { href } } : { type: "link" },
    ];
  });
  return {
    ...(node.type === undefined ? {} : { type: "text" }),
    ...(typeof node.text === "string" ? { text: node.text } : {}),
    ...(marks.length === 0 ? {} : { marks }),
  };
}

/**
 * An image. One with a hash keeps no inline bytes, whatever its hash: the
 * gallery draws an image with a hash by it and never by its bytes.
 */
function imageCopy(node: JsonContent): JsonContent {
  const { b64content, ...rest } = checked(
    node.attrs,
    FOCUSED_NODE_ATTRIBUTES["imageAttachment"],
  );
  const hashed = stringValue(node.attrs?.["hash"]) !== null;
  return withAttrs(
    { type: "imageAttachment" },
    hashed || b64content === undefined ? rest : { ...rest, b64content },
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
