import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  COURIER_REPLY_TO_ATTR,
  leadingReplyQuote,
  type CourierQuotedMessage,
} from "@traycer/protocol/host/courier/reply-quote";
import {
  mentionAttachmentFromAttrs,
  mentionPlainTextFromAttrs,
  slashCommandPlainTextFromAttrs,
} from "@/lib/composer/tiptap-json-content";
import { mentionChipLabel } from "@/lib/composer/mentions/attachments";
import { normalizeComposerContent } from "@/lib/composer/composer-content-normalizer";

/** An atom of the draft (a mention, a command) drawn inside the text. */
export interface DraftToken {
  readonly start: number;
  readonly end: number;
  readonly node: JsonContent;
}

/** The message being answered. It is sent as the quote the message leads with. */
export interface DraftReply {
  readonly author: string;
  readonly text: string;
  readonly quoted: CourierQuotedMessage;
}

/**
 * What the native text field edits. `tokens` are ranges of `text`, sorted and
 * apart from each other; attachments are drawn above the field.
 */
export interface DraftDocument {
  readonly text: string;
  readonly tokens: readonly DraftToken[];
  readonly attachments: readonly JsonContent[];
  readonly reply: DraftReply | null;
}

export const EMPTY_DOCUMENT: DraftDocument = {
  text: "",
  tokens: [],
  attachments: [],
  reply: null,
};

const ATTACHMENT_TYPES: ReadonlySet<string> = new Set([
  "imageAttachment",
  "fileAttachment",
]);

export function isAttachmentNode(node: JsonContent): boolean {
  return node.type !== undefined && ATTACHMENT_TYPES.has(node.type);
}

export function documentIsEmpty(doc: DraftDocument): boolean {
  return doc.text === "" && !doc.attachments.length && doc.reply === null;
}

/** Whether there is a message to send: words, a picture or a file. */
export function documentIsSubmittable(doc: DraftDocument): boolean {
  return doc.text.trim() !== "" || doc.attachments.length > 0;
}

/** The words an atom shows inside the field. */
export function tokenLabel(node: JsonContent): string {
  if (node.type === "mention") {
    const mention = mentionAttachmentFromAttrs(node.attrs);
    return mention === null
      ? mentionPlainTextFromAttrs(node.attrs)
      : "@" + mentionChipLabel(mention).replace(/^@/, "");
  }
  if (node.type === "slashCommand") {
    const text = slashCommandPlainTextFromAttrs(node.attrs);
    return node.attrs?.trigger === "$" ? "$" + text.replace(/^\//, "") : text;
  }
  const quoted = plainText(node).replace(/\s+/g, " ").trim();
  return "“" + quoted.slice(0, 60) + (quoted.length > 60 ? "…”" : "”");
}

function plainText(node: JsonContent): string {
  if (node.type === "text") return node.text ?? "";
  return (node.content ?? []).map(plainText).join(" ");
}

function shift(token: DraftToken, by: number): DraftToken {
  return { ...token, start: token.start + by, end: token.end + by };
}

/** Puts `text` in place of `[start, end)`. A token the range touches is lost. */
export function replaceRange(
  doc: DraftDocument,
  start: number,
  end: number,
  text: string,
  node: JsonContent | null,
): DraftDocument {
  const by = text.length - (end - start);
  const tokens = doc.tokens.flatMap((token) => {
    if (token.end <= start) return [token];
    if (token.start >= end) return [shift(token, by)];
    return [];
  });
  if (node !== null) tokens.push({ start, end: start + text.length, node });
  return {
    ...doc,
    text: doc.text.slice(0, start) + text + doc.text.slice(end),
    tokens: tokens.sort((a, b) => a.start - b.start),
  };
}

/**
 * The range of `doc` that `next` replaced. Repeated characters can make several
 * ranges give the same text: the one that keeps the most tokens whole wins,
 * then the one at the caret.
 */
function changedRange(
  doc: DraftDocument,
  next: string,
  caret: number,
): { readonly start: number; readonly end: number } {
  const previous = doc.text;
  const limit = Math.min(previous.length, next.length);
  let head = 0;
  while (head < limit && previous[head] === next[head]) head++;
  let tail = 0;
  while (
    tail < limit &&
    previous[previous.length - 1 - tail] === next[next.length - 1 - tail]
  )
    tail++;
  if (head + tail < limit) return { start: head, end: previous.length - tail };
  const removed = previous.length - limit;
  const cuts = (start: number) =>
    doc.tokens.filter(
      (token) =>
        token.start < start + removed &&
        token.end > start &&
        (token.start < start || token.end > start + removed),
    ).length;
  const start = [
    caret - removed,
    head,
    ...doc.tokens.flatMap((token) => [
      token.start,
      token.end,
      token.start - removed,
      token.end - removed,
    ]),
  ]
    .filter((at) => at >= limit - tail && at <= head)
    .reduce((best, at) => (cuts(at) < cuts(best) ? at : best));
  return { start, end: start + removed };
}

/**
 * The document after the field reported `next`, with the caret at `caret`
 * before the change. A token is one character to the person: a deletion that
 * reaches into it takes all of it, and typing inside it leaves plain text.
 */
export function editText(
  doc: DraftDocument,
  next: string,
  caret: number,
): DraftDocument {
  if (doc.text === next) return doc;
  const { start, end } = changedRange(doc, next, caret);
  const inserted = next.slice(start, next.length - (doc.text.length - end));
  if (inserted !== "") return replaceRange(doc, start, end, inserted, null);
  let from = start;
  let to = end;
  for (const token of doc.tokens) {
    if (token.start < end && token.end > start) {
      from = Math.min(from, token.start);
      to = Math.max(to, token.end);
    }
  }
  return replaceRange(doc, from, to, "", null);
}

/** Puts an atom in place of `[start, end)`, with a space after it. */
export function insertToken(
  doc: DraftDocument,
  start: number,
  end: number,
  node: JsonContent,
): { readonly doc: DraftDocument; readonly caret: number } {
  const label = tokenLabel(node);
  const withToken = replaceRange(doc, start, end, label, node);
  const after = start + label.length;
  if (withToken.text[after] === " ")
    return { doc: withToken, caret: after + 1 };
  return {
    doc: replaceRange(withToken, after, after, " ", null),
    caret: after + 1,
  };
}

// The composer's own marks, by the text that writes them.
const MARKS = [
  { type: "code", open: "`" },
  { type: "bold", open: "**" },
  { type: "strike", open: "~~" },
  { type: "italic", open: "*" },
] as const;
const INLINE_MARK =
  /(`)([^`\n]+)`|(?<=^|\s)(\*\*|~~|\*)(?!\s)([^*~\n]*[^*~\s])\3(?=$|[\s.,;:!?)])/g;

function inlineText(text: string): JsonContent[] {
  const nodes: JsonContent[] = [];
  let cursor = 0;
  for (const match of text.matchAll(INLINE_MARK)) {
    const open = match[1] ?? match[3];
    const mark = MARKS.find((item) => item.open === open);
    if (mark === undefined) continue;
    if (match.index > cursor)
      nodes.push({ type: "text", text: text.slice(cursor, match.index) });
    nodes.push({
      type: "text",
      text: match[2] ?? match[4],
      marks: [{ type: mark.type }],
    });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length)
    nodes.push({ type: "text", text: text.slice(cursor) });
  return nodes;
}

const INLINE_ATOMS: ReadonlySet<string> = new Set(["mention", "slashCommand"]);

function isBlockToken(token: DraftToken): boolean {
  return token.node.type === undefined || !INLINE_ATOMS.has(token.node.type);
}

function inlineNodes(
  doc: DraftDocument,
  start: number,
  end: number,
): JsonContent[] {
  const nodes: JsonContent[] = [];
  let cursor = start;
  for (const token of doc.tokens) {
    if (token.end <= start || token.start >= end) continue;
    nodes.push(...inlineText(doc.text.slice(cursor, token.start)));
    nodes.push(token.node);
    cursor = token.end;
  }
  nodes.push(...inlineText(doc.text.slice(cursor, end)));
  return nodes;
}

function paragraph(content: JsonContent[]): JsonContent {
  return content.length
    ? { type: "paragraph", content }
    : { type: "paragraph" };
}

interface Line {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function linesOf(text: string): Line[] {
  let start = 0;
  return text.split("\n").map((line) => {
    const entry = { start, end: start + line.length, text: line };
    start = entry.end + 1;
    return entry;
  });
}

interface ListLine {
  readonly indent: number;
  readonly ordered: number | null;
  readonly start: number;
  readonly end: number;
}

const LIST_ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(?=\S)/;

function listLine(line: Line): ListLine | null {
  const match = LIST_ITEM.exec(line.text);
  if (match === null) return null;
  return {
    indent: match[1].length,
    ordered: match[3] === undefined ? null : Number(match[3]),
    start: line.start + match[0].length,
    end: line.end,
  };
}

/** The lists that `items` spell, an item indented further being its child. */
function lists(doc: DraftDocument, items: readonly ListLine[]): JsonContent[] {
  const blocks: JsonContent[] = [];
  let index = 0;
  while (index < items.length) {
    const first = items[index];
    const ordered = first.ordered !== null;
    const content: JsonContent[] = [];
    while (index < items.length) {
      const item = items[index];
      if ((item.ordered !== null) !== ordered) break;
      let next = index + 1;
      while (next < items.length && items[next].indent > first.indent) next++;
      content.push({
        type: "listItem",
        content: [
          paragraph(inlineNodes(doc, item.start, item.end)),
          ...lists(doc, items.slice(index + 1, next)),
        ],
      });
      index = next;
    }
    blocks.push(
      ordered
        ? { type: "orderedList", attrs: { start: first.ordered }, content }
        : { type: "bulletList", content },
    );
  }
  return blocks;
}

const FENCE = /^```([\w+#.-]*)\s*$/;

function blocksOf(doc: DraftDocument): JsonContent[] {
  const lines = linesOf(doc.text);
  const blocks: JsonContent[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const block = doc.tokens.find(
      (token) =>
        isBlockToken(token) &&
        token.start >= line.start &&
        token.end <= line.end,
    );
    if (block !== undefined) {
      const before = inlineNodes(doc, line.start, block.start);
      const after = doc.text.slice(block.end, line.end).trim()
        ? inlineNodes(doc, block.end, line.end)
        : [];
      if (before.length) blocks.push(paragraph(before));
      blocks.push(block.node);
      if (after.length) blocks.push(paragraph(after));
      index++;
      continue;
    }
    const fence = FENCE.exec(line.text);
    const close =
      fence === null
        ? -1
        : lines.findIndex((other, at) => at > index && other.text === "```");
    if (fence !== null && close > index) {
      const code = lines
        .slice(index + 1, close)
        .map((entry) => entry.text)
        .join("\n");
      blocks.push({
        type: "codeBlock",
        attrs: { language: fence[1] || null },
        content: code ? [{ type: "text", text: code }] : [],
      });
      index = close + 1;
      continue;
    }
    if (line.text.startsWith("> ")) {
      const content: JsonContent[] = [];
      while (index < lines.length && lines[index].text.startsWith(">")) {
        const quoted = lines[index++];
        const skip = quoted.text.startsWith("> ") ? 2 : 1;
        content.push(
          paragraph(inlineNodes(doc, quoted.start + skip, quoted.end)),
        );
      }
      blocks.push({ type: "blockquote", content });
      continue;
    }
    if (listLine(line) !== null) {
      const items: ListLine[] = [];
      while (index < lines.length) {
        const item = listLine(lines[index]);
        if (item === null) break;
        items.push(item);
        index++;
      }
      blocks.push(...lists(doc, items));
      continue;
    }
    blocks.push(paragraph(inlineNodes(doc, line.start, line.end)));
    index++;
  }
  return blocks;
}

function replyNode(reply: DraftReply): JsonContent {
  const lines = reply.text
    .split(/\r\n?|\n/)
    .map((line) => line.replace(/\s+$/, ""));
  while (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return {
    type: "blockquote",
    attrs: { [COURIER_REPLY_TO_ATTR]: reply.quoted },
    content: [
      paragraph([
        { type: "text", text: reply.author, marks: [{ type: "bold" }] },
      ]),
      ...lines.map((line) =>
        paragraph(line ? [{ type: "text", text: line }] : []),
      ),
    ],
  };
}

/**
 * The composer document the wire and the host's drafts carry. Attachments
 * close it: a leading one other than a picture would hide a leading command.
 */
export function toContent(doc: DraftDocument): JsonContent {
  const blocks = blocksOf(doc);
  if (doc.attachments.length) {
    const last = blocks.at(-1);
    if (last?.type === "paragraph")
      blocks[blocks.length - 1] = {
        ...last,
        content: [...(last.content ?? []), ...doc.attachments],
      };
    else blocks.push(paragraph([...doc.attachments]));
  }
  return {
    type: "doc",
    content: doc.reply === null ? blocks : [replyNode(doc.reply), ...blocks],
  };
}

interface Builder {
  text: string;
  tokens: DraftToken[];
  attachments: JsonContent[];
}

function writeToken(out: Builder, node: JsonContent) {
  const start = out.text.length;
  out.text += tokenLabel(node);
  out.tokens.push({ start, end: out.text.length, node });
}

function writeInline(out: Builder, node: JsonContent) {
  if (isAttachmentNode(node)) out.attachments.push(node);
  else if (node.type === "text") {
    const marks = MARKS.filter((mark) =>
      node.marks?.some((item) => item.type === mark.type),
    ).map((mark) => mark.open);
    out.text +=
      marks.join("") + (node.text ?? "") + marks.slice().reverse().join("");
  } else if (node.type === "hardBreak") out.text += "\n";
  else if (node.type !== undefined && INLINE_ATOMS.has(node.type))
    writeToken(out, node);
  else for (const child of node.content ?? []) writeInline(out, child);
}

function writeList(out: Builder, node: JsonContent, indent: number) {
  const start = Number(node.attrs?.start ?? 1);
  (node.content ?? []).forEach((item, index) => {
    if (index > 0) out.text += "\n";
    out.text +=
      " ".repeat(indent) +
      (node.type === "orderedList" ? String(start + index) + ". " : "- ");
    (item.content ?? []).forEach((child, at) => {
      if (at > 0) out.text += "\n";
      if (child.type === "bulletList" || child.type === "orderedList")
        writeList(out, child, indent + 3);
      else writeInline(out, child);
    });
  });
}

function writeBlock(out: Builder, node: JsonContent) {
  if (node.type === "bulletList" || node.type === "orderedList")
    writeList(out, node, 0);
  else if (node.type === "codeBlock") {
    const language = node.attrs?.language;
    out.text +=
      "```" +
      (typeof language === "string" ? language : "") +
      "\n" +
      plainText(node) +
      "\n```";
  } else if (node.type === "blockquote") {
    (node.content ?? []).forEach((child, index) => {
      out.text += index > 0 ? "\n> " : "> ";
      writeInline(out, child);
    });
  } else if (node.type === "sourcedQuote") writeToken(out, node);
  else writeInline(out, node);
}

/** The document the field edits, from a stored draft or a queued message. */
export function fromContent(content: JsonContent): DraftDocument {
  const normalized = normalizeComposerContent(content);
  const quote = leadingReplyQuote(normalized);
  const reply =
    quote === null || quote.quoted === null
      ? null
      : {
          author: quote.author,
          text: quote.lines.join("\n"),
          quoted: quote.quoted,
        };
  const blocks =
    (reply === null ? normalized : quote?.rest)?.content?.slice() ?? [];
  const out: Builder = { text: "", tokens: [], attachments: [] };
  let written = false;
  for (const block of blocks) {
    // An annotation's crop is stored beside the paragraphs, not inside one, and
    // attachments under a list or code have a paragraph with no words.
    const attached = isAttachmentNode(block) ? [block] : (block.content ?? []);
    if (attached.length > 0 && attached.every(isAttachmentNode)) {
      out.attachments.push(...attached);
      continue;
    }
    if (written) out.text += "\n";
    written = true;
    writeBlock(out, block);
  }
  return { ...out, reply };
}
