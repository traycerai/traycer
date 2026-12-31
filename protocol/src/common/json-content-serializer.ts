import {
  maxDelimiterCharacters,
  maxInlineUnits,
  MarkBudget,
  needsMarkCheck,
  protectMarkEdges,
} from "./mark-edges";
import type { JsonContent } from "./registry";
import { fileAttachmentAttrsSchema } from "./file-attachment";
import { isDefaultGithubMentionHost } from "./github-mention-host";
import {
  COURIER_REPLY_TO_ATTR,
  quotedMessageOf,
} from "../host/courier/reply-quote";

export enum ContextType {
  File = "file",
  Folder = "folder",
  Worktree = "worktree",
  GithubIssue = "github_issue",
  GithubPullRequest = "github_pull_request",
  Attachment = "attachment",
  Phase = "phase",
  ReviewComment = "review_comment",
  Git = "git",
  Epic = "epic",
  Spec = "spec",
  Ticket = "ticket",
  Story = "story",
  Review = "review",
  /**
   * An HTML artifact or a canvas. Both are folders on the host's disk, so the
   * agent form points at the folder rather than at a body file.
   */
  Html = "html",
  Canvas = "canvas",
  /**
   * A file artifact (an image, a PDF, any loose object under the task's
   * artifacts). Spelled apart from `File`, which is a workspace path: the two
   * resolve through different fields and the host converter dispatches on
   * this attribute.
   */
  FileArtifact = "file-artifact",
  WorkflowCommand = "workflow_command",
  Chat = "chat",
  /**
   * A referenceable Agent that uses the Terminal interface.
   *
   * Additive sibling of `Chat`, NOT a replacement: `Chat` is a released token
   * carried by persisted mentions and must keep its value. Agent is the durable
   * entity and Chat/Terminal are its interfaces, so both members serialize to
   * the same interface-agnostic `@agent:` reference form for the coding agent -
   * referring to an Agent means the same thing either way (Core Flows, Flow 3).
   */
  TerminalAgent = "terminal-agent",
  /**
   * A plain interactive terminal - a shell a person or an agent is working
   * in, not an Agent. Distinct from `TerminalAgent` for exactly that reason:
   * `TerminalAgent` names an Agent reached through the terminal interface and
   * projects as `@agent:`, while this names the terminal itself, which a
   * coding agent can only READ (`traycer_read_terminal` / `traycer terminal
   * output`) and never talk to.
   */
  Terminal = "terminal",
  /**
   * A browser tab the coding agent can read (title/URL/page contents) but not
   * drive - a reference by identity, not a control surface. Mirrors `Terminal`
   * exactly: display title plus the durable `tabId` the runtime resolves it
   * with, and no `TerminalAgent`-style interface duality since a browser tab
   * is never itself an Agent.
   */
  BrowserTab = "browser-tab",
  /**
   * A bot, mentioned from an agent chat. Not an Agent of the task, so it does
   * not share the `@agent:` projection: the chip names the bot and its trunk
   * agent, the two ids `traycer_send_message` needs, since an agent cannot
   * list bots.
   */
  Bot = "bot",
  /**
   * A person's request to change the task's dashboard. The LLM form carries
   * the request id, which the agent names when it answers with a preview or a
   * refusal, and what the request is about.
   */
  DashboardRequest = "dashboard-request",
  Host = "host",
  Execution = "execution",
  User = "user",
}

export interface SerializerOptions {
  mentionFormat: "user" | "llm";
  platform: "POSIX" | "WINDOWS";
  listIndent?: number;
  bulletMarker?: "-" | "*" | "+";
  validationResults?: Map<string, ValidationResult>;
}

export interface ValidationResult {
  exists: boolean;
  isDeleted?: boolean;
}

interface SerializerContext {
  options: SerializerOptions;
  listDepth: number;
  // The column the current list's item markers start at. A nested list starts
  // at its parent item's content column, which is past an ordered marker's
  // width (`1. ` is three columns), not at `listDepth * listIndent`.
  listColumn: number;
  orderedListIndex: number;
  inListItem: boolean;
  // True while rendering the content of a GFM table cell: inline text is
  // escaped per text node, mark-aware, so a literal `|` cannot split the cell
  // (see `escapeTableCellText` / `escapeTableCellCode`).
  inTableCell: boolean;
  inPromptQuote: boolean;
  // True for an artifact body (`jsonContentToArtifactMarkdown`): plain text
  // is escaped wherever the parser would otherwise read markup, so the
  // md -> doc -> md pass every agent write and every projection runs is a
  // fixed point. Prompts, comments and the composer keep the raw text
  // (`jsonContentToMarkdown`), because a model or a person reads those
  // directly and gains nothing from a backslash.
  escapeText: boolean;
  // Whether both artifact readers keep the block image a paragraph here reads
  // back as, so an unresolved image's fallback text may be written raw here
  // (`serializeParagraph`). False on a list item's marker line, in a task item
  // or a table cell, and under lists of mixed kinds - where the readers put
  // the image inside a paragraph and the schema drops it, or the readers
  // disagree. Pinned against both readers by the differential tests.
  imageKept: boolean;
  // The kind of the lists this rendering is inside, for `imageKept`.
  imageListKind: "bullet" | "ordered" | null;
  // True while rendering a heading's content, which is one line.
  inHeading: boolean;
  // The first rendering chooses a placeholder absent from the block. It
  // stands for an empty list marker's space or guards a quoted code line.
  keptMarkerSpace: string;
  // Shared so a nested list or code block can request the second pass.
  keptMarkerSpaceUses: { count: number };
  checks: MarkBudget | null;
}

function createContext(
  options: SerializerOptions,
  escapeText: boolean,
  keptMarkerSpace: string,
): SerializerContext {
  return {
    options: {
      listIndent: 2,
      bulletMarker: "-",
      ...options,
    },
    listDepth: 0,
    listColumn: 0,
    orderedListIndex: 0,
    inListItem: false,
    inTableCell: false,
    inPromptQuote: false,
    escapeText,
    imageKept: true,
    imageListKind: null,
    inHeading: false,
    keptMarkerSpace,
    keptMarkerSpaceUses: { count: 0 },
    checks: escapeText ? new MarkBudget() : null,
  };
}

function getIndent(ctx: SerializerContext): string {
  return " ".repeat(ctx.listDepth * (ctx.options.listIndent ?? 2));
}

export function escapeXmlAttr(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeXmlContent(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

interface RenderableMark {
  key: string;
  type: string;
  open: string;
  close: string;
  // A link's destination, so the run's escaping can write its `](href)`.
  href: string | null;
  title: string | null;
}

function markDelimiters(mark: {
  type: string;
  attrs?: Record<string, unknown>;
}): { open: string; close: string } | null {
  switch (mark.type) {
    case "bold":
      return { open: "**", close: "**" };
    case "italic":
      return { open: "*", close: "*" };
    case "code":
      return { open: "`", close: "`" };
    case "strike":
      return { open: "~~", close: "~~" };
    case "autolink": {
      const href = mark.attrs?.href;
      if (typeof href === "string" && href.length > 0) {
        return { open: "<", close: ">" };
      }
      return null;
    }
    case "link": {
      const href = mark.attrs?.href;
      const title = mark.attrs?.title;
      if (
        typeof href === "string" &&
        (href.length > 0 || (typeof title === "string" && title.length > 0))
      ) {
        return { open: "[", close: `](${href})` };
      }
      return null;
    }
    default:
      return null;
  }
}

// Maps a node's marks to the delimiters the serializer can render, keeping
// the stored order except `code`, which is forced innermost: markdown
// renders formatting delimiters inside inline code literally, so the
// backticks must hug the text.
function renderableMarks(
  marks: JsonContent["marks"] | undefined,
): RenderableMark[] {
  if (!marks || marks.length === 0) return [];
  const rendered = marks.flatMap((mark) => {
    const delimiters = markDelimiters(mark);
    if (!delimiters) return [];
    return [
      {
        key: `${mark.type}:${JSON.stringify(mark.attrs ?? {})}`,
        type: mark.type,
        ...delimiters,
        title:
          mark.type === "link" && typeof mark.attrs?.title === "string"
            ? mark.attrs.title
            : null,
        href:
          mark.type === "link" && typeof mark.attrs?.href === "string"
            ? mark.attrs.href
            : null,
      },
    ];
  });
  return [
    ...rendered.filter((mark) => mark.type !== "code"),
    ...rendered.filter((mark) => mark.type === "code"),
  ];
}

interface TextRunEscaping {
  text: (text: string, marks: RenderableMark[]) => string;
  // Applied to every mark delimiter. The only delimiter carrying variable
  // content is a link's `](href)`; the fixed ones (`**`, `` ` ``, `~~`, `[`)
  // contain nothing a cell escape touches, so this is a no-op for them.
  delimiter: (delimiter: string) => string;
  // A link's closing `](href)`, passed through `delimiter` by the caller.
  linkClose: (href: string, title: string | null) => string;
  // Whether a code span's backticks are sized to its text. A fixed single
  // backtick closes early on a backtick in the text, and CommonMark strips a
  // space from each end of a span that has one at both.
  sizeCodeSpans: boolean;
}

const plainLinkClose = (href: string): string => `](${href})`;

const noEscaping: TextRunEscaping = {
  text: (text) => text,
  delimiter: (delimiter) => delimiter,
  linkClose: plainLinkClose,
  sizeCodeSpans: false,
};

// GFM table cells escape a literal `|` as `\|`. The parser (marked's
// `splitCells`) decides whether a pipe is escaped by the PARITY of the
// backslashes in front of it, then strips exactly one backslash from each
// `\|`. Outside inline code that is the ordinary CommonMark escape: doubling
// every backslash keeps a literal `\` literal and guarantees the `\|` we add
// is read as escaped even after a trailing `\`.
function escapeTableCellText(text: string): string {
  // A typed `<br>` is escaped too: in a cell `<br>` is the serializer's own
  // line break (`tableCellLine`), so a literal one has to read back as text.
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/<(?=br\b)/gi, "\\<");
}

// Inside inline code CommonMark processes no escapes, so a doubled backslash
// comes back doubled and doubles AGAIN on the next md → doc → md pass. Every
// agent write to an artifact is such a pass; three regex backslashes in one
// table row grew to 3 × 2^21 characters in ~40 appends and blocked the host's
// event loop inside the markdown lexer for good. Code text therefore keeps
// its backslashes and escapes only the pipe. When the pipe follows an ODD run
// of backslashes one more is added so the parity still reads "escaped" and
// the cell cannot split: GFM has no encoding for a literal `\|` inside code,
// so that one case is lossy by design, but it converges after a single pass
// instead of growing (pinned by `json-content-serializer-tables.test.ts`).
function escapeTableCellCode(text: string): string {
  return text.replace(
    /\|/g,
    (_pipe: string, offset: number, source: string): string => {
      let run = 0;
      for (let i = offset - 1; i >= 0 && source[i] === "\\"; i--) run++;
      return run % 2 === 1 ? "\\\\|" : "\\|";
    },
  );
}

const tableCellEscaping: TextRunEscaping = {
  text: (text, marks) =>
    marks.some((mark) => mark.type === "code")
      ? escapeTableCellCode(text)
      : escapeTableCellText(text),
  // A link destination is parsed with CommonMark escapes (and marked strips
  // the `\|`), so the plain-text escape round-trips it exactly as the whole
  // cell used to.
  delimiter: escapeTableCellText,
  linkClose: plainLinkClose,
  sizeCodeSpans: false,
};

// ASCII punctuation: the characters a CommonMark backslash can escape.
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const HTML_OR_AUTOLINK_START = /[A-Za-z/!?]/;
// The schemes a GFM reader links without angle brackets, matched against the
// five characters before a `:`. Not only at a word start: marked ends a text
// token before `https://` wherever it stands.
const EXTENDED_AUTOLINK_SCHEME = /(?:https?|ftp)$/i;
// An email's local part as CommonMark's angle autolink allows it (a superset
// of the GFM bare form), and the first character of its domain.
const EMAIL_LOCAL_CHARACTER = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]/;
const EMAIL_DOMAIN_START = /[A-Za-z0-9_-]/;
const ENTITY_REFERENCE =
  /^&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]*);/;

/**
 * Escapes artifact text so the parser reads it back as the same text.
 *
 * The parser drops the backslash of every CommonMark escape, so a text node
 * can hold a literal `*`, `_`, `[`, `` ` ``, `~`, `<` or `&amp;` that came from
 * an escaped source. Written back raw it re-parses as emphasis, a link, code,
 * strikethrough, HTML or an entity: the content changes on the next pass.
 * Each character is escaped only where it can form markup:
 *
 * - `\` before ASCII punctuation or a newline, or last in its segment (where
 *   a mark delimiter or a line end follows it and it would escape that
 *   instead, or turn the line end into a hard break);
 * - `*`, `` ` `` and `~` always (emphasis, code, strikethrough);
 * - `_` unless it sits between two word characters, where it cannot open or
 *   close emphasis, so `foo_bar_baz` stays as written;
 * - `[` always, and `]` inside link text, where it would close the text;
 * - `(` directly after `]` inside link text, even in an incomplete destination;
 * - `<` only before what opens HTML or an autolink;
 * - the punctuation a GFM reader links bare text by, which plain text must
 *   not gain on the next read: the `:` of `http://`, `https://` or
 *   `ftp://`, the `.` of `www.`, and an `@` between what can be an email's
 *   local part and its domain (this also keeps `<123@example.com>` from
 *   reading as an email autolink);
 * - `&` only before a complete entity reference;
 * - `|` inside a table cell, where it would end the cell. The `\` rule above
 *   already doubles a backslash in front of it, so the parser's pipe-parity
 *   check reads the added `\|` as escaped.
 */
function escapeArtifactText(
  text: string,
  inLink: boolean,
  inTableCell: boolean,
): string {
  let out = "";
  let copied = 0;
  for (let i = 0; i < text.length; i++) {
    if (!escapesArtifactChar(text, i, inLink, inTableCell)) continue;
    out += text.slice(copied, i) + "\\";
    copied = i;
  }
  return out + text.slice(copied);
}

type ArtifactEscapeRule = (
  text: string,
  i: number,
  inLink: boolean,
  inTableCell: boolean,
) => boolean;

const always: ArtifactEscapeRule = () => true;

// When each character that can form markup is escaped. A table rather than a
// `switch`: the composer's recovery classification guard reads every
// `case "..."` label in this file as a node or mark kind.
const ARTIFACT_ESCAPES: ReadonlyMap<string, ArtifactEscapeRule> = new Map<
  string,
  ArtifactEscapeRule
>([
  ["*", always],
  ["`", always],
  ["~", always],
  ["[", always],
  [
    "\\",
    (text, i) => {
      const next = text[i + 1];
      // Before a newline a lone backslash is CommonMark's hard break.
      return (
        next === undefined || next === "\n" || ASCII_PUNCTUATION.test(next)
      );
    },
  ],
  ["]", (_text, _i, inLink) => inLink],
  // Marked strips bracket escapes before reading a label again. Equal
  // marks coalesce, and a changed mark puts a delimiter between segments.
  ["(", (text, i, inLink) => inLink && text[i - 1] === "]"],
  ["|", (_text, _i, _inLink, inTableCell) => inTableCell],
  [
    "_",
    (text, i) => {
      const previous = text[i - 1];
      const next = text[i + 1];
      return !(
        previous !== undefined &&
        next !== undefined &&
        WORD_CHARACTER.test(previous) &&
        WORD_CHARACTER.test(next)
      );
    },
  ],
  [
    "<",
    (text, i) => {
      const next = text[i + 1];
      return next !== undefined && HTML_OR_AUTOLINK_START.test(next);
    },
  ],
  [
    ":",
    (text, i) =>
      text.startsWith("//", i + 1) &&
      EXTENDED_AUTOLINK_SCHEME.test(text.slice(Math.max(0, i - 5), i)),
  ],
  [".", (text, i) => text.slice(i - 3, i).toLowerCase() === "www"],
  [
    "@",
    (text, i) => {
      const previous = text[i - 1];
      const next = text[i + 1];
      return (
        previous !== undefined &&
        next !== undefined &&
        EMAIL_LOCAL_CHARACTER.test(previous) &&
        EMAIL_DOMAIN_START.test(next)
      );
    },
  ],
  ["&", (text, i) => ENTITY_REFERENCE.test(text.slice(i))],
]);

// By character code, because every character of every text is looked up.
const ARTIFACT_ESCAPES_BY_CODE = Array.from({ length: 128 }, (_, code) =>
  ARTIFACT_ESCAPES.get(String.fromCharCode(code)),
);

function escapesArtifactChar(
  text: string,
  i: number,
  inLink: boolean,
  inTableCell: boolean,
): boolean {
  const code = text.charCodeAt(i);
  if (!(code < ARTIFACT_ESCAPES_BY_CODE.length)) return false;
  const rule = ARTIFACT_ESCAPES_BY_CODE[code];
  return rule !== undefined && rule(text, i, inLink, inTableCell);
}

// A reference title can span lines. Inline, the next line could start a
// block or end the table. Inside a link its label lexer runs before the image.
function withTitle(
  destination: string,
  title: unknown,
  position: "plain" | "table" | "linkedImage",
): string {
  if (typeof title !== "string" || !title) return destination;
  let escapes = position === "table" ? /[`"\\]/g : /["\\]/g;
  if (position === "linkedImage") escapes = /[\[\]`"\\]/g;
  return (
    (destination || "<>") +
    ' "' +
    title.replace(/\r\n?|\n/g, " ").replace(escapes, "\\$&") +
    '"'
  );
}

const artifactTextEscaping: TextRunEscaping = {
  text: (text, marks) =>
    marks.some((mark) => mark.type === "code" || mark.type === "autolink")
      ? text
      : escapeArtifactText(
          text,
          marks.some((mark) => mark.type === "link"),
          false,
        ),
  delimiter: (delimiter) => delimiter,
  // Written like an image's destination: a bare `](a)b)` or `](a b)` would
  // end the destination early or not be a link at all.
  linkClose: (href, title) =>
    `](${withTitle(markdownDestination(href, "plain", false) || "<>", title, "plain")})`,
  sizeCodeSpans: true,
};

// A table cell in artifact Markdown is parsed back like any other inline text,
// so it needs the artifact escapes too: a literal `*x*` written raw comes back
// italic. Composed with the cell's own pipe rule rather than layered on top -
// doubling every backslash, as `escapeTableCellText` does, would turn each
// artifact escape into a literal backslash. Code and autolink text process no
// escapes, so both keep `escapeTableCellCode`'s pipe-only rule.
const artifactTableCellEscaping: TextRunEscaping = {
  text: (text, marks) =>
    marks.some((mark) => mark.type === "code" || mark.type === "autolink")
      ? escapeTableCellCode(text)
      : escapeArtifactText(
          text,
          marks.some((mark) => mark.type === "link"),
          true,
        ),
  // Doubling every backslash, as the plain cell escape does, would undo the
  // destination's own escapes. The cell splitter only needs each `|` escaped:
  // every backslash run the destination writes before one is even, so one
  // more makes it odd, and the splitter takes exactly that one off again.
  delimiter: (delimiter) =>
    delimiter.startsWith("](") ? delimiter : escapeTableCellText(delimiter),
  linkClose: (href, title) => {
    const target = withTitle(
      markdownDestination(href, "plain", true) || "<>",
      title,
      "table",
    );
    return `](${target.replace(/\|/g, "\\|")})`;
  },
  sizeCodeSpans: true,
};

/**
 * Escapes what would open a block at the start of a paragraph line.
 *
 * Inline escaping already covers `*`, `` ` ``, `~`, `[`, `<` and `_`, so a
 * fence, an HTML block, a `*` bullet, a `***` or `___` break and a task
 * checkbox cannot open here. What is left is `#` (ATX heading), `-` and `+`
 * (bullet item, `---` break, setext underline), `>` (block quote), an
 * ordered marker and, on a line after the first, a `===` setext underline or
 * a GFM table delimiter row. The first line of a list item's paragraph sits
 * after the item marker, and `- # x` would read as a heading inside the item,
 * so the same rules apply there. A line start inside an inline code span is
 * left alone: code text is literal.
 */
function escapeParagraphLineStarts(
  rendered: string,
  inListItem: boolean,
): string {
  let out = "";
  let codeRun = 0;
  let insertAt = -1;
  for (let i = 0; i < rendered.length;) {
    if ((i === 0 || rendered[i - 1] === "\n") && codeRun === 0) {
      const firstLine = i === 0;
      // Up to three leading spaces read back as the line's own text, and the
      // marker behind them is escaped below. Four or more (or a tab):
      // - on a paragraph's first line would open an indented code block
      //   (CommonMark 4.4), and no escape or entity this parser reads can
      //   carry a leading space, so that whitespace is dropped, once;
      // - on a later line of a list item's paragraph, the item's parser
      //   takes four columns off a line indented four or more past its
      //   content column, so four more are written in front and the line
      //   reads back with exactly its own;
      // - on a later line of a top-level paragraph, read back as written.
      if (INDENTED_CODE_START.test(rendered.slice(i, i + 4))) {
        if (firstLine) {
          while (rendered[i] === " " || rendered[i] === "\t") i++;
          if (i >= rendered.length) break;
        } else if (inListItem) {
          out += LIST_CONTINUATION_DEDENT;
        }
      }
      const newline = rendered.indexOf("\n", i);
      const line = rendered.slice(
        i,
        newline === -1 ? rendered.length : newline,
      );
      const offset = lineStartEscapeOffset(line, firstLine);
      insertAt = offset === -1 ? -1 : i + offset;
    }
    if (i === insertAt) {
      out += "\\";
      insertAt = -1;
    }
    if (insertAt === -1) {
      LINE_BREAK_OR_CODE.lastIndex = i;
      const end = LINE_BREAK_OR_CODE.exec(rendered)?.index ?? rendered.length;
      if (end > i) {
        out += rendered.slice(i, end);
        i = end;
        continue;
      }
    }
    const char = rendered[i];
    if (char === "\\" && codeRun === 0) {
      out += rendered.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (char === "`") {
      let run = 0;
      while (rendered[i + run] === "`") run++;
      if (codeRun === 0) codeRun = run;
      else if (run === codeRun) codeRun = 0;
      out += rendered.slice(i, i + run);
      i += run;
      continue;
    }
    out += char;
    i++;
  }
  return out;
}

// What `escapeParagraphLineStarts` can't copy as it stands: a backslash takes
// the next character with it, so a "`" behind it opens no code.
const LINE_BREAK_OR_CODE = /[\n\\`]/g;
const INDENTED_CODE_START = /^(?: {4}| {0,3}\t)/;
const LIST_CONTINUATION_DEDENT = "    ";
const ATX_HEADING_START = /^#{1,6}(?=[ \t]|$)/;
const BULLET_START = /^[-+](?=[ \t]|$)/;
const DASH_BREAK_OR_UNDERLINE = /^-(?:[ \t]*-)*[ \t]*$/;
const EQUALS_UNDERLINE = /^=+[ \t]*$/;
const ORDERED_START = /^([0-9]{1,9})([.)])(?=[ \t]|$)/;

// A GFM delimiter row: `|? cell (| cell)* |?` and trailing spaces or tabs,
// each cell `:?-+:?` padded with spaces or tabs. A scan, because the regex
// form backtracks quadratically over a long run of spaces between a cell
// and a character that ends the match.
function isTableDelimiterRow(text: string): boolean {
  let i = text[0] === "|" ? 1 : 0;
  let cells = 0;
  for (;;) {
    let j = i;
    while (isSpaceOrTab(text[j])) j++;
    if (text[j] === ":") j++;
    const dashes = j;
    while (text[j] === "-") j++;
    if (j === dashes) break;
    if (text[j] === ":") j++;
    while (isSpaceOrTab(text[j])) j++;
    cells++;
    i = j;
    if (text[i] !== "|") break;
    i++;
  }
  while (isSpaceOrTab(text[i])) i++;
  return cells > 0 && i === text.length;
}

// Where a backslash goes so `line` cannot open a block, or -1. The line is
// the whole paragraph line; the inserted backslash always precedes any code
// span on it, because every rule reads only the line's opening characters.
function lineStartEscapeOffset(line: string, firstLine: boolean): number {
  // Block syntax may sit behind up to three spaces, so the escape goes in
  // front of the marker, not in front of the line.
  const indent = (/^ {0,3}/.exec(line)?.[0] ?? "").length;
  const rest = line.slice(indent);
  if (
    ATX_HEADING_START.test(rest) ||
    BULLET_START.test(rest) ||
    DASH_BREAK_OR_UNDERLINE.test(rest) ||
    rest.startsWith(">")
  ) {
    return indent;
  }
  const ordered = ORDERED_START.exec(rest);
  // Only a list starting at 1 can interrupt a paragraph, so a later line
  // needs the escape only for that one.
  if (ordered !== null && (firstLine || ordered[1] === "1")) {
    return indent + ordered[1].length;
  }
  if (!firstLine && EQUALS_UNDERLINE.test(rest)) return indent;
  // A delimiter row needs a pipe or a colon (`:-:` alone is one); a line of
  // only dashes is a setext underline, escaped above.
  if (
    !firstLine &&
    (rest.includes("|") || rest.includes(":")) &&
    isTableDelimiterRow(rest)
  ) {
    return indent + rest.indexOf("-");
  }
  return -1;
}

// Node types whose serializer renders its inline content through
// `serializeChildren` and therefore escapes it per text node while
// `inTableCell` is set. Images handle their own escaping in serializeImage.
const TABLE_CELL_CONTAINER_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "table",
]);

/**
 * Exported for the composer's recovery seam, which quotes a dead send's text
 * back to its author and is held to PARITY with this serializer: the marks a
 * resend would carry have to be the marks the recovery copy shows. It reuses
 * this rather than imitating it because the run discipline below is the
 * subtle part, and a second implementation would drift from it silently.
 *
 * Serializes a run of consecutive inline text nodes, emitting mark
 * delimiters only where the mark set changes between nodes. Wrapping each
 * node independently corrupts continuous marks that contain nested marks:
 * `**bold `code` bold**` splits into three text nodes and would serialize
 * as `**bold **` + `` **`code`** `` + `** bold**`, whose doubled `****`
 * runs re-parse as literal asterisks.
 *
 * A mark stays open across a boundary when it is still present in the next
 * node's mark set, regardless of its position there: ProseMirror stores
 * marks sorted by schema rank, so `[italic]` followed by `[bold, italic]`
 * is a continuous italic span gaining bold, not an italic/bold swap.
 *
 * Newly opened marks nest by continuation length - a mark that spans more
 * of the remaining run opens first (outermost). Without this, `_**b** i_`
 * would open bold outside italic (schema-rank order), and bold ending
 * after "b" would force italic closed and reopened, doubling delimiters.
 */
export function serializeTextRun(nodes: JsonContent[]): string {
  return serializeTextRunWith(nodes, noEscaping, null);
}

interface TextSegment {
  break?: boolean;
  text: string;
  marks: RenderableMark[];
}

function sameMarkKeys(a: RenderableMark[], b: RenderableMark[]): boolean {
  if (a.length !== b.length) return false;
  const keys = new Set(b.map((mark) => mark.key));
  return a.every((mark) => keys.has(mark.key));
}

// Adjacent text nodes carrying the same renderable marks are one continuous
// span in the output - nothing closes or opens between them under the
// boundary rules in `serializeTextRunWith` - so they are joined here and
// escaped as ONE string. For the plain-text cell escape that changes nothing
// (it is context-free per character), but the inline-code pipe escape reads
// the backslash PARITY in front of the pipe, and a mark that renders nothing
// (a thread anchor) can split one code span between a trailing `\` and a
// leading `|`. Escaped on its own the second node sees no backslash, emits
// `\|`, and the parser reads `a\\|b` as an even run and splits the cell.
function coalesceTextSegments(nodes: JsonContent[]): TextSegment[] {
  const segments: TextSegment[] = [];
  for (const node of nodes) {
    if (node.type === "hardBreak") {
      segments.push({ text: "\n", marks: [], break: true });
      continue;
    }
    if (!node.text) continue;
    const marks = renderableMarks(node.marks);
    const last = segments[segments.length - 1];
    if (last !== undefined && !last.break && sameMarkKeys(last.marks, marks)) {
      last.text += node.text;
    } else {
      segments.push({ text: node.text, marks });
    }
  }
  return segments;
}

// `escaping.text` sees each segment's text together with its renderable
// marks, so a table cell can escape plain text and code text differently
// (see `tableCellEscaping`); `escaping.delimiter` sees each mark delimiter.
function serializeTextRunWith(
  nodes: JsonContent[],
  escaping: TextRunEscaping,
  ctx: SerializerContext | null,
): string {
  const segments = coalesceTextSegments(nodes);
  const nodeMarks = segments.map((segment) => segment.marks);

  const continuation = (key: string, start: number): number => {
    let end = start;
    while (
      end < nodeMarks.length &&
      nodeMarks[end].some((mark) => mark.key === key)
    ) {
      end++;
    }
    return end - start;
  };

  const parts: string[] = [];
  const artifact =
    escaping === artifactTextEscaping || escaping === artifactTableCellEscaping;
  const checks = ctx?.checks;
  const risky =
    checks &&
    segments.length <= maxDelimiterCharacters + 1 &&
    needsMarkCheck(segments);
  const ends = risky ? new Map<number, number>() : null;
  const indices: number[] = [];
  let open: RenderableMark[] = [];

  const closeDownTo = (depth: number): void => {
    for (let i = open.length - 1; i >= depth; i--) {
      ends?.set(indices[i], parts.length);
      parts.push(escaping.delimiter(open[i].close));
    }
    open = open.slice(0, depth);
  };

  segments.forEach((segment, index) => {
    const marks = nodeMarks[index];
    const nextKeys = new Set(marks.map((mark) => mark.key));

    let keep = 0;
    while (keep < open.length && nextKeys.has(open[keep].key)) {
      keep++;
    }
    // Inline code renders nested delimiters literally, so nothing may open
    // inside a kept code mark - close it and reopen it innermost instead.
    // A kept code mark is always at the top of the stack (code sorts last).
    const keptKeys = new Set(open.slice(0, keep).map((mark) => mark.key));
    const hasNewMarks = marks.some((mark) => !keptKeys.has(mark.key));
    if (hasNewMarks && keep > 0 && open[keep - 1].type === "code") {
      keep--;
      keptKeys.delete(open[keep].key);
    }

    closeDownTo(keep);

    const toOpen = marks
      .filter((mark) => !keptKeys.has(mark.key))
      .sort((a, b) => continuation(b.key, index) - continuation(a.key, index));
    const ordered = [
      ...toOpen.filter((mark) => mark.type !== "code"),
      ...toOpen.filter((mark) => mark.type === "code"),
    ];
    for (const ordinary of ordered) {
      const mark = delimitedFor(ordinary, segment.text, escaping);
      // A literal bang immediately before an opening link would make an image.
      if (!ends && artifact && mark.type === "link") {
        const previous = parts.at(-1);
        if (previous?.endsWith("!"))
          parts[parts.length - 1] = previous.slice(0, -1) + "\\!";
      }
      if (ends) indices[open.length] = parts.length;
      parts.push(escaping.delimiter(mark.open));
      open.push(mark);
    }
    parts.push(segment.break ? "\\\n" : escaping.text(segment.text, marks));
  });

  closeDownTo(0);
  if (ends && ctx && checks)
    return protectMarkEdges(segments, parts, ends, checks, (md) => {
      if (ctx.inTableCell) return md.trim().replace(/\\\|/g, "|");
      return ctx.inHeading
        ? withoutClosingSequence(md)
        : escapeParagraphLineStarts(md, ctx.inListItem);
    });
  return parts.join("");
}

// A code span holds exactly one segment's text (see the kept-code rule
// above), so its backticks are sized here, when it opens: a run longer or
// shorter than every backtick run in the text, and a space inside each end
// when the text starts or ends with a backtick or has a space at both ends.
function delimitedFor(
  mark: RenderableMark,
  text: string,
  escaping: TextRunEscaping,
): RenderableMark {
  if (mark.type === "link" && mark.href !== null) {
    return { ...mark, close: escaping.linkClose(mark.href, mark.title) };
  }
  if (mark.type !== "code" || !escaping.sizeCodeSpans) return mark;
  const runs = new Set<number>();
  for (let i = 0; i < text.length;) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    const from = i++;
    while (text[i] === "`") i++;
    runs.add(i - from);
  }
  let length = 1;
  while (runs.has(length)) length++;
  const fence = "`".repeat(length);
  const padded =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.length > 1 &&
      text.startsWith(" ") &&
      text.endsWith(" ") &&
      text.trim() !== "");
  const pad = padded ? " " : "";
  return { ...mark, open: `${fence}${pad}`, close: `${pad}${fence}` };
}

function getValidationMarker(nodeId: string, ctx: SerializerContext): string {
  const validation = ctx.options.validationResults?.get(nodeId);
  if (!validation) return "";
  if (!validation.exists) return " [NOT FOUND]";
  if (validation.isDeleted) return " [DELETED]";
  return "";
}

export interface MentionAttrs {
  contextType: string;
  hostId?: string;
  id?: string;
  label?: string;
  relPath?: string;
  worktreePath?: string;
  epicId?: string;
  organizationLogin?: string;
  repositoryName?: string;
  issueNumber?: number;
  githubHost?: string;
  branchName?: string;
  commitHash?: string;
  gitType?: string;
  fileName?: string;
  phaseId?: string;
  reviewCommentId?: string;
  terminalId?: string;
  tabId?: string;
  widgetId?: string;
  copyOf?: string;
  botId?: string;
  botTrunkChatId?: string;
  commandName?: string;
  workflowId?: string;
  b64content?: string;
  url?: string;
}

export function formatMentionForDisplayQuery(attrs: MentionAttrs): string {
  if (!attrs) return "";

  switch (attrs.contextType) {
    case ContextType.Host:
      return `host:${attrs.label || attrs.hostId || attrs.id || ""}`;
    case ContextType.File:
    case ContextType.Folder:
      return attrs.relPath || attrs.id || "";
    case ContextType.Worktree:
      return attrs.worktreePath || attrs.label || attrs.id || "";
    case ContextType.Spec: {
      const title = attrs.label || attrs.id || "";
      return `spec:${title}`;
    }
    case ContextType.Ticket: {
      const title = attrs.label || attrs.id || "";
      return `ticket:${title}`;
    }
    case ContextType.Story: {
      const title = attrs.label || attrs.id || "";
      return `story:${title}`;
    }
    case ContextType.Review: {
      const title = attrs.label || attrs.id || "";
      return `review:${title}`;
    }
    case ContextType.Html: {
      const title = attrs.label || attrs.id || "";
      return `html:${title}`;
    }
    case ContextType.Canvas: {
      const title = attrs.label || attrs.id || "";
      return `canvas:${title}`;
    }
    case ContextType.FileArtifact: {
      const title = attrs.label || attrs.id || "";
      return `file:${title}`;
    }
    case ContextType.Epic: {
      const title = attrs.label || attrs.id || "";
      return `epic:${title}`;
    }
    case ContextType.GithubIssue:
    case ContextType.GithubPullRequest: {
      const org = attrs.organizationLogin || "";
      const repo = attrs.repositoryName || "";
      const issue = attrs.issueNumber || "";
      const reference = `${org}/${repo}#${issue}`;
      // Same default-host rule as the LLM form below: github.com is what an
      // unqualified reference already means, while an enterprise reference
      // with the same coordinates is a different thing and must not read
      // identically to the human this string is for.
      if (attrs.githubHost && !isDefaultGithubMentionHost(attrs.githubHost)) {
        return `${attrs.githubHost}/${reference}`;
      }
      return reference;
    }
    case ContextType.Git: {
      const { branchName, commitHash } = attrs;
      if (branchName) return `git:against_branch:${branchName}`;
      if (commitHash) return `git:against_commit:${commitHash}`;
      return "git:against_uncommitted_changes";
    }
    case ContextType.Attachment:
      return `attachment:${attrs.fileName || attrs.label || ""}`;
    case ContextType.Phase:
      return `phase:${attrs.phaseId || attrs.id || ""}`;
    case ContextType.ReviewComment:
      return `review:${attrs.reviewCommentId || attrs.id || ""}`;
    case ContextType.WorkflowCommand: {
      const name = attrs.commandName || attrs.label || "";
      return `workflow:${name}`;
    }
    // Agent is the durable entity a human reads here; Chat and Terminal are
    // only the interfaces used to reach one. Both arms therefore project as
    // `agent:` - prefixing by interface (`chat:` / `terminal-agent:`) would
    // render the two as sibling entity types, which is the model this replaces.
    // The enum values stay `chat` / `terminal-agent`; only the projection moved.
    case ContextType.Chat:
    case ContextType.TerminalAgent: {
      const title = attrs.label || attrs.id || "";
      return `agent:${title}`;
    }
    case ContextType.Terminal: {
      const title = attrs.label || attrs.terminalId || attrs.id || "";
      return `terminal:${title}`;
    }
    case ContextType.BrowserTab: {
      const title = attrs.label || attrs.tabId || attrs.id || "";
      return `browser-tab:${title}`;
    }
    case ContextType.Bot: {
      const title = attrs.label || attrs.botId || attrs.epicId || "";
      return `bot:${title}`;
    }
    case ContextType.DashboardRequest: {
      const title = attrs.label || attrs.id || "";
      return `dashboard-request:${title}`;
    }
    case ContextType.Execution: {
      const title = attrs.label || attrs.id || "";
      return `execution:${title}`;
    }
    case ContextType.User: {
      const name = attrs.label || attrs.id || "";
      return `@${name}`;
    }
    default:
      return attrs.label || attrs.id || "";
  }
}

// Narrow `Record<string, unknown>` mention attrs to the typed mention
// shape at the boundary. The TipTap document schema is open
// (`attrs: Record<string, unknown>`) but mention nodes always carry a
// `MentionAttrs`-shaped payload by upstream validation.
function asMentionAttrs(
  attrs: Record<string, unknown> | undefined,
): Partial<MentionAttrs> {
  return (attrs ?? {}) as Partial<MentionAttrs>;
}

// Reads a string-typed attribute from a JsonContent `attrs` bag. Returns
// the empty string when missing or non-string so atom serializers can omit
// malformed values without special-casing each call site.
function readStringAttr(
  attrs: Record<string, unknown> | undefined,
  key: string,
): string {
  const value = attrs?.[key];
  return typeof value === "string" ? value : "";
}

// Reads a numeric-typed attribute with a default fallback when the
// attribute is absent or not a finite number.
function readNumberAttr(
  attrs: Record<string, unknown> | undefined,
  key: string,
  fallback: number,
): number {
  const value = attrs?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function formatMentionForLLMQuery(
  node: JsonContent,
  ctx: SerializerContext,
): string {
  if (!node.attrs) return "";
  const attrs = asMentionAttrs(node.attrs);

  const marker = getValidationMarker(attrs.id || "", ctx);
  const atRef = (value: string): string =>
    value.length === 0 ? marker.trimStart() : `@${value}${marker}`;

  switch (attrs.contextType) {
    case ContextType.File:
    case ContextType.Folder: {
      return atRef(attrs.relPath || attrs.id || "");
    }
    case ContextType.Worktree: {
      // A worktree lives outside the workspace root, so its absolute
      // directory is the only path that resolves for the agent.
      return atRef(attrs.worktreePath || attrs.id || "");
    }
    case ContextType.Spec:
    case ContextType.Ticket:
    case ContextType.Story:
    case ContextType.Review:
    case ContextType.Html:
    case ContextType.Canvas:
    case ContextType.FileArtifact:
      return atRef(requiredArtifactRelPath(attrs));
    case ContextType.Epic:
      return atRef(attrs.relPath || `epic:${attrs.epicId || attrs.id || ""}`);
    case ContextType.GithubIssue:
    case ContextType.GithubPullRequest: {
      const org = attrs.organizationLogin || "";
      const repo = attrs.repositoryName || "";
      const issue = attrs.issueNumber || "";
      const prefix =
        attrs.contextType === ContextType.GithubPullRequest
          ? "github-pr"
          : "github-issue";
      const reference = `@${prefix}:${org}/${repo}#${issue}`;
      // `url` is still optional on the node, so the suffix is only appended
      // when there is one. Emitting `[url=]` for a node that predates the
      // attribute - or for any caller that omits it - turns a reference that
      // used to serialize cleanly into malformed metadata, and hands the agent
      // an empty fallback instead of no fallback.
      if (attrs.url) return `${reference} [url=${attrs.url}]`;
      // Without a URL, the host is the only thing that can disambiguate an
      // enterprise reference: `org/repo#123` on ghe.example.com is a different
      // artifact from the same coordinates on github.com, and the node keeps
      // `githubHost` even when no `url` was ever set. github.com stays bare -
      // it is the default every unqualified reference already means, and
      // qualifying it would churn every serialization that was fine.
      if (attrs.githubHost && !isDefaultGithubMentionHost(attrs.githubHost)) {
        return `${reference} [host=${attrs.githubHost}]`;
      }
      return reference;
    }
    case ContextType.Git: {
      if (attrs.branchName)
        return `@git-diff:branch:${attrs.branchName}...HEAD`;
      if (attrs.commitHash)
        return `@git-diff:commit:${attrs.commitHash}...HEAD`;
      return "@git-diff:working-tree";
    }
    case ContextType.Attachment:
      return `attachment:${attrs.fileName || attrs.label || attrs.id || ""}`;
    case ContextType.Phase:
      return `phase:${attrs.phaseId || attrs.id || ""}`;
    case ContextType.ReviewComment:
      return `review:${attrs.reviewCommentId || attrs.id || ""}`;
    case ContextType.WorkflowCommand: {
      // Support both lean attrs (id="wfId/cmdName") and rich attrs (workflowId+commandName)
      if (attrs.id) {
        return `workflow:${attrs.id}`;
      }
      const wfId = attrs.workflowId || "";
      const cmdName = attrs.commandName || "";
      return cmdName ? `workflow:${wfId}/${cmdName}` : `workflow:${wfId}`;
    }
    // Both Agent interfaces share this arm deliberately. "Refer to Agent B"
    // must mean the same thing to the coding agent whether B uses the Chat or
    // the Terminal interface, so both emit the interface-agnostic `@agent:`
    // marker plus the durable id the agent needs for `traycer_send_message` /
    // `traycer_get_transcript`. Falling through to `default:` dropped the id
    // entirely and handed the runtime a bare title.
    case ContextType.Chat:
    case ContextType.TerminalAgent: {
      const agentId = attrs.id || "";
      const title = attrs.label || "untitled";
      return agentId.length === 0
        ? `@agent:${title} [agentId is unavailable]`
        : `@agent:${title} [agentId=${agentId}]`;
    }
    // Mirrors the agent arm above: a human-readable title so the reference
    // reads as the user wrote it, plus the durable id the read tools address
    // (`traycer_read_terminal`, `traycer terminal output`). Without the id the
    // runtime is handed a bare title it cannot resolve.
    case ContextType.Terminal: {
      const terminalId = attrs.terminalId || attrs.id || "";
      const title = attrs.label || "untitled";
      return terminalId.length === 0
        ? `@terminal:${title} [terminalId is unavailable]`
        : `@terminal:${title} [terminalId=${terminalId}]`;
    }
    // Mirrors the terminal arm above exactly: a browser tab is readable but
    // not addressable as an Agent, so it gets the same title+id shape rather
    // than the `@agent:` projection.
    case ContextType.BrowserTab: {
      const tabId = attrs.tabId || attrs.id || "";
      const title = attrs.label || "untitled";
      return tabId.length === 0
        ? `@browser-tab:${title} [tabId is unavailable]`
        : `@browser-tab:${title} [tabId=${tabId}]`;
    }
    case ContextType.Host: {
      const hostId = attrs.hostId || attrs.id || "";
      const title = attrs.label || hostId;
      return hostId.length === 0
        ? `@host:${title} [hostId is unavailable]`
        : `@host:${title} [hostId=${hostId}]`;
    }
    // The ids travel in the text, as a GitHub mention carries its URL: an
    // agent cannot list bots, and messages one with the bot id as `taskId`
    // and the trunk agent id as `toAgentId`.
    case ContextType.Bot: {
      const botId = attrs.botId || attrs.epicId || "";
      const trunkChatId = attrs.botTrunkChatId || "";
      const title = attrs.label || "untitled";
      if (botId.length === 0) return `@bot:${title} (bot id is unavailable)`;
      return trunkChatId.length === 0
        ? `@bot:${title} (bot ${botId})`
        : `@bot:${title} (bot ${botId}, trunk agent ${trunkChatId})`;
    }
    case ContextType.DashboardRequest: {
      const title = attrs.label || "untitled";
      if (!attrs.id) {
        return `@dashboard-request:${title} [requestId is unavailable]`;
      }
      const about = [
        `requestId=${attrs.id}`,
        ...(attrs.tabId ? [`tabId=${attrs.tabId}`] : []),
        ...(attrs.widgetId ? [`widgetId=${attrs.widgetId}`] : []),
        ...(attrs.copyOf ? [`copyOf=${attrs.copyOf}`] : []),
      ];
      return `@dashboard-request:${title} [${about.join(" ")}]`;
    }
    case ContextType.Execution: {
      const epicPart = attrs.epicId ? `${attrs.epicId}/` : "";
      return `execution:${epicPart}${attrs.id}${marker}`;
    }
    case ContextType.User: {
      const name = attrs.label || attrs.id || "";
      return `@${name}`;
    }
    default:
      return attrs.label || attrs.id || "";
  }
}

/**
 * The text an artifact body's file holds for one mention: what
 * `jsonContentToArtifactMarkdown` writes for it (the `llm` form, with no
 * validation results). It throws where that rendering throws, on an artifact
 * mention with no resolved path.
 */
export function formatMentionForArtifactFile(
  attrs: Record<string, unknown>,
): string {
  return formatMentionForLLMQuery(
    { type: "mention", attrs },
    createContext({ mentionFormat: "llm", platform: "POSIX" }, true, ""),
  );
}

function requiredArtifactRelPath(attrs: Partial<MentionAttrs>): string {
  if (attrs.relPath && attrs.relPath.length > 0) return attrs.relPath;
  throw new Error(
    `Artifact mention is missing resolved path: contextType=${attrs.contextType ?? ""} id=${attrs.id ?? ""}`,
  );
}

function formatMentionForUser(
  node: JsonContent,
  ctx: SerializerContext,
): string {
  if (!node.attrs) return "";
  const attrs = asMentionAttrs(node.attrs);

  const marker = getValidationMarker(attrs.id || "", ctx);

  // For files/folders, prefer relPath over absolute path
  if (
    attrs.contextType === ContextType.File ||
    attrs.contextType === ContextType.Folder
  ) {
    const displayPath = attrs.relPath || attrs.id || "";
    return `\`${displayPath}\`${marker}`;
  }

  if (attrs.contextType === ContextType.Worktree) {
    const displayPath = attrs.worktreePath || attrs.label || attrs.id || "";
    return `\`${displayPath}\`${marker}`;
  }

  if (attrs.contextType === ContextType.User) {
    const name = attrs.label || attrs.id || "";
    return `@${name}`;
  }

  // GitHub references carry their durable URL in the LLM form and are never
  // materialized against this host. Unlike file/artifact references, a stale
  // validation result must not append `[NOT FOUND]` to either kind of chip.
  if (
    attrs.contextType === ContextType.GithubIssue ||
    attrs.contextType === ContextType.GithubPullRequest
  ) {
    const formatted = formatMentionForDisplayQuery({
      ...attrs,
      contextType: attrs.contextType,
    });
    return `\`${formatted}\``;
  }

  // Use shared formatting for all other types. `contextType` is
  // guaranteed by upstream validation; default to empty so the helper
  // falls through to its `default` branch on malformed inputs.
  const formatted = formatMentionForDisplayQuery({
    ...attrs,
    contextType: attrs.contextType ?? "",
  });
  return `\`${formatted}\`${marker}`;
}

function serializeMention(node: JsonContent, ctx: SerializerContext): string {
  if (ctx.options.mentionFormat === "llm") {
    return formatMentionForLLMQuery(node, ctx);
  }
  return formatMentionForUser(node, ctx);
}

function serializeSlashCommand(
  node: JsonContent,
  ctx: SerializerContext,
): string {
  if (ctx.options.mentionFormat === "llm") {
    return "";
  }
  const commandName = readStringAttr(node.attrs, "commandName");
  return `/${commandName}`;
}

// The file's name in place, in both mention formats. A node whose attrs are
// not a file attachment's renders as an unknown node would.
function serializeFileAttachment(node: JsonContent): string {
  const attrs = fileAttachmentAttrsSchema.safeParse(node.attrs);
  if (!attrs.success) return extractTextFromNode(node);
  return `[file: ${attrs.data.fileName}]`;
}

function serializeText(node: JsonContent): string {
  if (node.type !== "text" || !node.text) return "";
  return serializeTextRun([node]);
}

// A bare newline is a soft break to the parser: in artifact Markdown, which
// is parsed back, the hard break would come back as a newline inside the
// text. A backslash before the newline is CommonMark's hard break, and reads
// back as one. A table cell keeps the bare newline: it cannot hold a line
// break at all.
// A heading is one line, so on the artifact path its hard break is written
// as `<br>`, which the reader reads back as one (a typed `<br>` is escaped
// by the inline rules, so it reads back as text).
function serializeHardBreak(ctx: SerializerContext): string {
  if (ctx.escapeText && ctx.inHeading) return "<br>";
  return ctx.escapeText && !ctx.inTableCell ? "\\\n" : "\n";
}

// Size the fence without allocating all runs or joining adjacent text nodes.
// The second pass visits the same strings, even if a run straddles two nodes.
function fencedSource(node: JsonContent, ctx: SerializerContext) {
  const mermaid = node.type === "mermaidBlock";
  const plain = node.type === "codeBlock";
  const language = plain
    ? readStringAttr(node.attrs, "language")
    : mermaid
      ? "mermaid"
      : "wireframe";
  const length = plain ? (node.content?.length ?? 0) : 1;
  const part = (i: number) => {
    if (!plain)
      return readStringAttr(node.attrs, mermaid ? "code" : "htmlContent");
    const child = node.content?.[i];
    return child?.type === "text" ? (child.text ?? "") : "";
  };
  const sizeFence = ctx.escapeText || ctx.inPromptQuote;
  const char = sizeFence && language.includes("`") ? "~" : "`";
  let size = 3;
  let run = 0;
  let newline = false;
  for (let i = 0; i < length; i++) {
    const text = part(i);
    if (text) newline = text.endsWith("\n");
    if (sizeFence)
      for (let j = 0; j < text.length; j++) {
        run = text[j] === char ? run + 1 : 0;
        if (run >= size) size = run + 1;
      }
  }
  return { language, char, size, length, part, endsInBreak: plain && newline };
}

// Quoted code still passes through the block writer's prose cleanup. Use
// its collision-free marker before line breaks that would otherwise lose
// spaces or collapse into the preceding break. Cells encode breaks first.
function keepCodeLines(text: string, ctx: SerializerContext): string {
  if (ctx.inTableCell || !/[ \t\n][\r\n\u2028\u2029]/.test(text)) return text;
  ctx.keptMarkerSpaceUses.count++;
  return ctx.keptMarkerSpace
    ? text.replace(
        /([ \t\n])(?=[\r\n\u2028\u2029])/g,
        "$1" + ctx.keptMarkerSpace,
      )
    : text;
}

function serializeFencedBlock(node: JsonContent, ctx: SerializerContext) {
  const source = fencedSource(node, ctx);
  const fence = source.char.repeat(source.size);
  const indent = getIndent(ctx);
  let code = "";
  for (let i = 0; i < source.length; i++) code += source.part(i);
  if (source.endsInBreak) code = code.slice(0, -1);
  const block =
    indent +
    fence +
    source.language +
    "\n" +
    indent +
    code.replaceAll("\n", () => "\n" + indent) +
    "\n" +
    indent +
    fence;
  if (!ctx.inPromptQuote) return block;
  return ctx.inTableCell
    ? escapeTableCellCode(block)
    : keepCodeLines(block, ctx);
}

function serializeHeading(node: JsonContent, ctx: SerializerContext): string {
  const level = readNumberAttr(node.attrs, "level", 1);
  const prefix = "#".repeat(level);
  const content = serializeChildren(node.content, { ...ctx, inHeading: true });
  return `${prefix} ${ctx.escapeText ? withoutClosingSequence(content) : content}`;
}

// A run of `#` at the end of an ATX heading, after a space or tab or as its
// whole content, is the optional closing sequence (CommonMark 4.2), which the
// parser drops - so heading text `Title #` written as is reads back `Title`.
// Escaping the run's first `#` leaves no unescaped run behind a space.
function withoutClosingSequence(content: string): string {
  return content.replace(/(^|[ \t])(#+[ \t]*)$/, "$1\\$2");
}

/** An image's alt text and source, as an artifact reader reads it back. */
export interface ArtifactImage {
  readonly alt: string;
  readonly src: string;
}

/**
 * A destination as artifact Markdown writes it, for image nodes, fallback text
 * and link marks alike: bare when the source holds nothing a bare
 * destination cannot carry as written, else bracketed with `<`, `>` and `\`
 * escaped. Both artifact readers decode either back to the exact source
 * (pinned by the differential tests).
 */
function markdownDestination(
  value: string,
  position: "plain" | "linkedImage" | "imageLink",
  table: boolean,
): string {
  // A line break cannot survive in a table destination, so both readers get literal <br>.
  const src = table ? value.replace(/\r\n?|\n/g, "<br>") : value;
  let escapes = table ? /[<>`\\]/g : /[<>\\]/g;
  if (position !== "plain") {
    escapes =
      table || position === "linkedImage" ? /[<>\[\]`\\]/g : /[<>\[\]\\]/g;
  }
  const escaped = src.replace(escapes, "\\$&");
  return /[\s()<>\\\x00-\x1f\x7f]/.test(src) ? `<${escaped}>` : escaped;
}

/**
 * The paragraph text the host keeps in place of an artifact image it cannot
 * resolve yet (a missing file, a failed download): the image's own Markdown,
 * `![alt](dest)`, with the alt's brackets escaped and the destination as
 * `markdownDestination` writes it. The host builds its fallback with this, so
 * the serializer recognizes it by exact equality.
 */
export function unresolvedArtifactImageText(alt: string, src: string): string {
  return `![${alt.replace(/[[\]]/g, "\\$&")}](${markdownDestination(src, "plain", false)})`;
}

/**
 * The exact inverse of `unresolvedArtifactImageText`, in one linear pass: the
 * image whose fallback text `text` is, or `null` when it is not one, or is one
 * the artifact readers do not read back as exactly that image. It accepts only
 * the part of marked's image grammar the producer writes - escape pairs and
 * backtick code spans in the label, a bare or bracketed destination - and
 * rejects every shape the readers would read as something else: a backslash
 * that escapes the label's closing bracket, an unmatched backtick, an
 * unescaped bracket, a carriage return or NUL (the readers rewrite both), and
 * a label line a paragraph would not carry as written. The differential tests
 * pin "accepted means both readers read back exactly this image".
 */
export function decodeUnresolvedArtifactImageText(
  text: string,
): ArtifactImage | null {
  if (!text.startsWith("![") || /[\r\x00]/.test(text)) return null;
  const end = text.length;
  let i = 2;
  for (;;) {
    if (i >= end) return null;
    const char = text[i];
    if (char === "]") break;
    if (char === "[") return null;
    if (char === "\\") {
      i += 2;
      continue;
    }
    if (char === "`") {
      // A code span: this run, then everything up to the next run, which
      // closes it whatever its length; inside it a bracket closes nothing.
      let close = i;
      while (close < end && text[close] === "`") close++;
      while (close < end && text[close] !== "`") close++;
      if (close >= end) return null;
      while (close < end && text[close] === "`") close++;
      i = close;
      continue;
    }
    i++;
  }
  const label = text.slice(2, i);
  if (text[i + 1] !== "(" || !labelLinesStayInParagraph(label)) return null;
  i += 2;
  let src = "";
  if (text[i] === "<") {
    i++;
    for (;;) {
      if (i >= end) return null;
      const char = text[i];
      if (char === ">") break;
      if (char === "\n" || char === "<") return null;
      if (char === "\\") {
        const escaped = text[i + 1];
        if (escaped !== "<" && escaped !== ">" && escaped !== "\\") return null;
        src += escaped;
        i += 2;
        continue;
      }
      src += char;
      i++;
    }
    i++;
  } else {
    src = text.slice(i, end - 1);
    i = end - 1;
  }
  if (i !== end - 1 || text[i] !== ")") return null;
  const alt = label.replace(/\\([[\]])/g, "$1");
  return unresolvedArtifactImageText(alt, src) === text ? { alt, src } : null;
}

// What ends a paragraph, or turns it into something else, at the start of a
// continuation line: an ATX heading, a fence, a quote, a bullet or an ordered
// item (a list starting at any number: inside a list item the host's parser
// opens one there), an HTML block, and a line of only rule, setext or table
// delimiter characters (a thematic break, a setext underline, a GFM delimiter
// row that makes the line above a table header). The delimiter-only lines are
// matched by a scan: as a regex, two runs of those characters around a
// required one backtrack quadratically on a long near-match.
const PARAGRAPH_ENDING_START =
  /^(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|>|[*+-](?:[ \t]|$)|[0-9]{1,9}[.)](?:[ \t]|$)|<)/;

function endsParagraph(line: string): boolean {
  return PARAGRAPH_ENDING_START.test(line) || isDelimiterOnlyLine(line);
}

function isDelimiterOnlyLine(line: string): boolean {
  let sawDelimiter = false;
  for (const char of line) {
    if (char === "-" || char === "=" || char === "*" || char === "_") {
      sawDelimiter = true;
    } else if (char !== "|" && char !== ":" && !isSpaceOrTab(char)) {
      return false;
    }
  }
  return sawDelimiter;
}

function isSpaceOrTab(char: string | undefined): boolean {
  return char === " " || char === "\t";
}

// Every line of a label after its first is a paragraph continuation line, so
// it must not be blank, must not start with whitespace (the paragraph strips
// it) or with what ends the paragraph, and the line before it must not end in
// whitespace.
function labelLinesStayInParagraph(label: string): boolean {
  const lines = label.split("\n");
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index];
    if (
      line === "" ||
      /^\s/.test(line) ||
      endsParagraph(line) ||
      isSpaceOrTab(lines[index - 1].at(-1))
    ) {
      return false;
    }
  }
  return true;
}

// Written back raw, the host's fallback text for an unresolved image parses
// as that image again on the next read, which is how a later write retries
// it; escaped, it stays text for good. So a paragraph whose only content is
// one unmarked text node that decodes as a fallback is written raw - where
// `imageKept` says the ingest keeps the block image it reads back as. Any
// other paragraph, and a fallback anywhere else, is escaped like any other
// text and reads back as the same text.
function unresolvedImageSourceText(node: JsonContent): string | null {
  const only = node.content?.length === 1 ? node.content[0] : undefined;
  if (
    only?.type !== "text" ||
    typeof only.text !== "string" ||
    (only.marks?.length ?? 0) > 0
  ) {
    return null;
  }
  return decodeUnresolvedArtifactImageText(only.text) === null
    ? null
    : only.text;
}

// A hard break that ends a paragraph breaks no line, and CommonMark has no
// way to write one: `\` before the paragraph's end reads back as a literal
// backslash the person never typed. So the artifact form leaves it out, and
// the paragraph reads back without it. "Ends" counts what renders as nothing:
// unmarked text of only spaces and tabs is trimmed off the line anyway, so a
// hard break before it would end the paragraph's text all the same.
function withoutTrailingHardBreaks(
  content: JsonContent[] | undefined,
): JsonContent[] | undefined {
  if (content === undefined) return undefined;
  let end = content.length;
  while (end > 0 && rendersAsParagraphEnd(content[end - 1])) end--;
  return end === content.length ? content : content.slice(0, end);
}

function rendersAsParagraphEnd(node: JsonContent | undefined): boolean {
  return (
    node?.type === "hardBreak" ||
    (node?.type === "text" &&
      (node.marks?.length ?? 0) === 0 &&
      /^[ \t]*$/.test(node.text ?? ""))
  );
}

function serializeParagraph(node: JsonContent, ctx: SerializerContext): string {
  const indent = ctx.inListItem ? "" : getIndent(ctx);
  if (ctx.escapeText && ctx.imageKept && !ctx.inTableCell) {
    const fallback = unresolvedImageSourceText(node);
    if (fallback !== null) return `${indent}${fallback}`;
  }
  const runs =
    ctx.escapeText && !ctx.inTableCell
      ? withoutTrailingHardBreaks(node.content)
      : node.content;
  // An inline check cannot see trailing whitespace or breaks removed here.
  const children = serializeChildren(
    runs,
    runs === node.content ? ctx : { ...ctx, checks: null },
  );
  const content =
    ctx.escapeText && !ctx.inTableCell
      ? escapeParagraphLineStarts(children, ctx.inListItem)
      : children;
  return `${indent}${content}`;
}

// Courier writes the author in a dedicated paragraph on a targeted reply.
// Without a reply target even a whole bold paragraph can be the user's text.
function replyAuthorText(node: JsonContent): string | null {
  if (
    node.type !== "blockquote" ||
    quotedMessageOf(node.attrs?.[COURIER_REPLY_TO_ATTR]) === null
  )
    return null;
  const heading = node.content?.[0];
  if (heading?.type !== "paragraph" || heading.content?.length !== 1)
    return null;
  const [author] = heading.content;
  return author.type === "text" &&
    author.marks?.length === 1 &&
    author.marks[0].type === "bold"
    ? (author.text ?? null)
    : null;
}

// Prompt quotes wrap serialized children in XML so the model still sees
// mentions, list markers, hard breaks and nested quotes. The body is escaped
// as a whole because this form is prompt text, not a document the parser
// reads back. Flattening through `extractTextFromNode` dropped those nodes.
function serializePromptQuoteBody(
  node: JsonContent,
  ctx: SerializerContext,
): string {
  // The quote's XML wrapper starts its content afresh, so a list inside it
  // starts at column zero whatever list the quote itself sits in.
  const quoteCtx: SerializerContext = {
    ...ctx,
    listDepth: 0,
    listColumn: 0,
    inListItem: false,
    inPromptQuote: true,
  };
  const author = replyAuthorText(node);
  const quoted = (node.content ?? [])
    .map((child, index) => {
      if (index === 0 && author !== null)
        return ctx.inTableCell ? escapeTableCellText(author) : author;
      if (!ctx.inTableCell) return serializeNode(child, quoteCtx);
      return serializeChildren([child], quoteCtx);
    })
    .join("\n");
  // The closing tag protects the final space from line trimming. Earlier
  // markers still need their placeholder until the document is trimmed.
  const marker = ctx.keptMarkerSpace;
  const body =
    marker !== "" && quoted.endsWith(marker)
      ? quoted.slice(0, -marker.length) + " "
      : quoted;
  return escapeXmlContent(
    ctx.inTableCell ? body.replace(/\r\n?/g, "\n") : body,
  );
}

function serializeBlockquote(
  node: JsonContent,
  ctx: SerializerContext,
): string {
  return `<user_quoted_section>${serializePromptQuoteBody(node, ctx)}</user_quoted_section>`;
}

// An artifact's quote is written as a markdown block quote, its blocks and
// marks intact, because the artifact is parsed back into the same document.
// The `<user_quoted_section>` form above is a prompt format: re-parsed it is
// a paragraph of literal tag text, so the quote itself is gone after one pass.
function serializeArtifactBlockquote(
  node: JsonContent,
  ctx: SerializerContext,
): string {
  // The quote's own `> ` prefix starts its lines afresh, so a list inside it
  // starts at column zero whatever list the quote itself sits in, and its
  // content is not a task item's even when the quote is inside one.
  const quoteCtx: SerializerContext = {
    ...ctx,
    listDepth: 0,
    listColumn: 0,
    inListItem: false,
  };
  const blocks = (node.content ?? [])
    .map((child) => serializeNode(child, quoteCtx))
    .filter((block) => block.length > 0);
  return blocks
    .join("\n\n")
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
}

function serializeSourcedQuote(
  node: JsonContent,
  ctx: SerializerContext,
): string {
  const attribute = (name: string): string => {
    const value = escapeXmlAttr(readStringAttr(node.attrs, name));
    return ctx.inTableCell && !ctx.escapeText
      ? escapeTableCellText(value)
      : value;
  };
  const escapedArtifactType = attribute("sourceType");
  const escapedArtifactId = attribute("sourceId");
  const escapedEpicId = attribute("sourceEpicId");
  // Saved artifacts use the plain text of each source block.
  const escapedContent = ctx.escapeText
    ? escapeXmlContent((node.content ?? []).map(extractTextFromNode).join("\n"))
    : serializePromptQuoteBody(node, ctx);

  return `<quoted_artifact artifact_type="${escapedArtifactType}" artifact_id="${escapedArtifactId}" epic_id="${escapedEpicId}">${escapedContent}</quoted_artifact>`;
}

/**
 * A thematic break. Under a line of text it would be a setext heading
 * underline, so a list item writes a blank line before it; at the top level
 * blocks are already a blank line apart.
 */
const THEMATIC_BREAK = "---";

function extractTextFromNode(node: JsonContent): string {
  if (node.type === "horizontalRule") return THEMATIC_BREAK;
  let text = "";
  if (node.type === "text" && node.text) {
    text += node.text;
  } else if (node.content) {
    for (const child of node.content) {
      text += extractTextFromNode(child);
    }
  }
  return text;
}

function serializeBulletList(
  node: JsonContent,
  ctx: SerializerContext,
): string {
  const items: string[] = [];
  const childCtx: SerializerContext = {
    ...ctx,
    listDepth: ctx.listDepth + 1,
    imageKept: ctx.imageKept && ctx.imageListKind !== "ordered",
    imageListKind: "bullet",
  };

  if (node.content) {
    for (const child of node.content) {
      if (child.type === "listItem") {
        items.push(serializeListItem(child, childCtx, false, 0));
      }
    }
  }

  return items.join("\n");
}

function serializeOrderedList(
  node: JsonContent,
  ctx: SerializerContext,
): string {
  const items: string[] = [];
  const childCtx: SerializerContext = {
    ...ctx,
    listDepth: ctx.listDepth + 1,
    imageKept: ctx.imageKept && ctx.imageListKind !== "bullet",
    imageListKind: "ordered",
  };

  if (node.content) {
    let index = readNumberAttr(node.attrs, "start", 1);
    for (const child of node.content) {
      if (child.type === "listItem") {
        items.push(serializeListItem(child, childCtx, true, index));
        index++;
      }
    }
  }

  return items.join("\n");
}

function serializeTaskList(node: JsonContent, ctx: SerializerContext): string {
  const items: string[] = [];
  const childCtx: SerializerContext = {
    ...ctx,
    listDepth: ctx.listDepth + 1,
    imageKept: false,
  };

  if (node.content) {
    for (const child of node.content) {
      if (child.type === "taskItem") {
        items.push(serializeTaskItem(child, childCtx));
      }
    }
  }

  return items.join("\n");
}

// `- [ ] ` / `- [x] `, the GFM task list item the artifact parser reads back
// as `taskItem` with `checked`. Continuation lines indent to the bullet's
// content column, not past the checkbox: four more columns would re-parse
// them as an indented code block.
function serializeTaskItem(node: JsonContent, ctx: SerializerContext): string {
  const checked = node.attrs?.checked === true;
  return serializeListItemWithMarker(
    node,
    ctx,
    ctx.options.bulletMarker ?? "-",
    checked ? "[x] " : "[ ] ",
  );
}

function serializeListItem(
  node: JsonContent,
  ctx: SerializerContext,
  ordered: boolean,
  index: number,
): string {
  const marker = ordered ? `${index}.` : (ctx.options.bulletMarker ?? "-");
  return serializeListItemWithMarker(node, ctx, marker, "");
}

const LIST_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "bulletList",
  "orderedList",
  "taskList",
]);

const BARE_BULLET_LINE = /^[ \t]*[-*+][ \t]*$/;

/**
 * The space after an empty task or ordered item's marker, as the list
 * serializer writes it: `- [ ]` alone re-parses as a bullet item whose text is
 * `[ ]`, losing the checkbox, and `1.` alone is not an ordered item to the
 * artifact parser, which needs whitespace after the number. Trailing spaces are
 * trimmed from every line, so this one is written as a placeholder that
 * the block writer turns back into a space afterwards, on exactly the lines
 * the list serializer marked, never on text that merely looks like a marker.
 *
 * The placeholder is chosen against its block as rendered without it (see
 * `markdownSerializer`), so it occurs nowhere else in the output, including where
 * separate text nodes render side by side: the first noncharacter or
 * private-use code point that rendering does not contain, else the first pair
 * of them that never occurs side by side in it. A pair is always free: a string
 * holds fewer adjacent pairs than the 71,966 squared there are. The placeholder
 * sits after an ASCII marker or whitespace, before a line break or the
 * end of the block, so no occurrence can straddle it either.
 */
function keptMarkerSpaceFor(rendered: string): string {
  const present = new Set<number>();
  for (const char of rendered) present.add(char.codePointAt(0) ?? 0);
  for (const candidate of keptMarkerSpaceCandidates()) {
    if (!present.has(candidate)) return String.fromCodePoint(candidate);
  }
  const pairs = new Set<number>();
  let previous: number | undefined;
  for (const char of rendered) {
    const current = char.codePointAt(0) ?? 0;
    if (previous !== undefined) pairs.add(previous * CODE_POINT_SPAN + current);
    previous = current;
  }
  for (const first of keptMarkerSpaceCandidates()) {
    for (const second of keptMarkerSpaceCandidates()) {
      if (!pairs.has(first * CODE_POINT_SPAN + second)) {
        return String.fromCodePoint(first, second);
      }
    }
  }
  throw new Error("jsonContentToMarkdown: a free placeholder pair must exist");
}

const CODE_POINT_SPAN = 0x110000;

const KEPT_MARKER_SPACE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0xfdd0, 0xfdef],
  [0xe000, 0xf8ff],
  [0xf0000, 0xffffd],
];

function* keptMarkerSpaceCandidates(): Generator<number> {
  for (const [first, last] of KEPT_MARKER_SPACE_RANGES) {
    for (let codePoint = first; codePoint <= last; codePoint++) {
      yield codePoint;
    }
  }
}

// A prompt quote can put an opening tag (possibly escaped by an outer
// quote) before the first marker. Match only the marker at the line end:
// the placeholder was chosen to be absent from all user text.
function keptMarkerSpaceLine(keptMarkerSpace: string): RegExp {
  return new RegExp(
    `([-*+] \\[[ xX]\\]|\\d{1,9}[.)])${keptMarkerSpace}$`,
    "gmu",
  );
}

/** The number an ordered list item's line starts with, if it is one. */
const ORDERED_MARKER_LINE = /^[ \t]*(\d{1,9})[.)]/;

/**
 * Whether a nested list's first line, directly under a line of text, would
 * read back as that text: a bare `-` is a setext heading underline, and an
 * ordered marker other than 1 cannot interrupt a paragraph.
 */
function readsAsTextUnderText(firstLine: string): boolean {
  // Any bullet marker alone: `-` is also a setext underline, and an empty
  // item of any marker cannot interrupt a paragraph.
  if (BARE_BULLET_LINE.test(firstLine)) return true;
  const ordered = ORDERED_MARKER_LINE.exec(firstLine);
  return ordered !== null && Number(ordered[1]) !== 1;
}

const FENCED_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "codeBlock",
  "mermaidBlock",
  "uiPreviewBlock",
]);

function serializeListItemWithMarker(
  node: JsonContent,
  ctx: SerializerContext,
  marker: string,
  checkbox: string,
): string {
  const baseIndent = " ".repeat(ctx.listColumn);

  const lines: string[] = [];
  let firstLine = true;
  let markerOnly = false;

  const itemCtx: SerializerContext = {
    ...ctx,
    inListItem: true,
  };

  const continuationIndent = " ".repeat(baseIndent.length + marker.length + 1);
  // A nested list starts at this item's content column, never short of it:
  // under `1. ` a list at two columns is not inside the item, and a parser
  // that strips the content column from it moves it on every pass.
  const nestedListCtx: SerializerContext = {
    ...itemCtx,
    listColumn:
      baseIndent.length +
      Math.max(ctx.options.listIndent ?? 2, marker.length + 1),
  };

  const markerLine = `${baseIndent}${marker} ${checkbox}`;
  // An ordered or task marker line with nothing after it keeps its space
  // (see `keptMarkerSpaceFor`); a bare bullet marker needs none.
  const keepsMarkerSpace = checkbox !== "" || ORDERED_MARKER_LINE.test(marker);
  const emptyMarkerLine = (): string => {
    if (!keepsMarkerSpace) return markerLine.trimEnd();
    ctx.keptMarkerSpaceUses.count += 1;
    return `${markerLine.trimEnd()}${ctx.keptMarkerSpace}`;
  };

  if (node.content) {
    for (const [childIndex, child] of node.content.entries()) {
      // A fenced block indents itself by list depth; under an item it takes
      // the continuation indent below instead, or every round trip would
      // push it one level deeper.
      const fenced = FENCED_BLOCK_TYPES.has(child.type ?? "");
      const isList = LIST_BLOCK_TYPES.has(child.type ?? "");
      const rule = child.type === "horizontalRule";
      const childCtx = fenced
        ? { ...itemCtx, listDepth: 0 }
        : isList
          ? nestedListCtx
          : itemCtx;
      // The item's first block is read on its marker line, where the readers
      // put an image inside the paragraph (see `imageKept`).
      const serialized = serializeNode(
        child,
        childIndex === 0 ? { ...childCtx, imageKept: false } : childCtx,
      );
      const childLines = serialized.split("\n");

      if (firstLine) {
        if (fenced || isList || rule) {
          // A fence or a list as the item's FIRST child starts on the line
          // after an empty marker line: the ordered and task item parsers read
          // an item's first line as a paragraph, so a fence opened on the
          // marker line comes back as text, and a list there comes back as
          // text, a code block or a list split in two. The empty marker line
          // is also exactly what an item whose first paragraph is empty
          // writes, so both shapes read back the same. A nested list already
          // carries the content column. A rule behind the marker would read as
          // one rule (`- ---`), not an item holding one.
          lines.push(emptyMarkerLine());
          for (const line of childLines) {
            lines.push(isList ? line : `${continuationIndent}${line}`);
          }
        } else {
          // Every line after the marker line sits at the content column. A
          // hard break is a bare "\n", and the line after it at column zero
          // is not inside the item: the task item parser reads only the
          // marker line as the item's paragraph, so the rest of it leaves the
          // item.
          const [head, ...rest] = childLines;
          lines.push(head === "" ? emptyMarkerLine() : `${markerLine}${head}`);
          for (const line of rest) {
            lines.push(`${continuationIndent}${line}`);
          }
          markerOnly = serialized === "";
        }
        firstLine = false;
      } else {
        // A later paragraph is its own paragraph only behind a blank line:
        // directly under the line before, it reads back as that line's
        // continuation, and on the next pass falls out of the item. Behind
        // a marker line with nothing on it the blank line would end the item
        // instead (an item opens with at most one blank line), so there the
        // paragraph follows directly and reads back as the item's own. An
        // artifact image needs the blank line too: it cannot interrupt a
        // paragraph, so directly under a line of text, a quote or a nested
        // item it reads back inside that block's paragraph, where the schema
        // drops it and the list with it.
        const ownBlock =
          child.type === "paragraph" ||
          (ctx.escapeText && child.type === "image");
        if (ownBlock && !markerOnly) lines.push("");
        const underMarkerOnly = markerOnly;
        markerOnly = false;
        // A nested list that opens with an empty bullet item starts with a
        // bare `-` line, and directly under a line of text that reads as a
        // setext heading underline: the item's paragraph would come back as
        // a heading. One that starts at a number other than 1 reads as more
        // of that text, since only a 1 interrupts a paragraph. A blank line
        // before the list keeps it a list. Under a marker line with nothing on
        // it there is no text, and a blank line there would end the item.
        // A rule under a line of text would be that text's setext underline,
        // so it takes a blank line too.
        if (
          (rule || (isList && readsAsTextUnderText(childLines[0] ?? ""))) &&
          !underMarkerOnly &&
          lines.length > 0 &&
          lines[lines.length - 1] !== ""
        ) {
          lines.push("");
        }
        for (const line of childLines) {
          lines.push(isList ? line : `${continuationIndent}${line}`);
        }
      }
    }
  }

  // An item with no children still holds its place: the ordered item parser
  // gives `2. ` with nothing after it no paragraph, and dropping the line
  // would split the list around it.
  if (lines.length === 0) lines.push(emptyMarkerLine());

  return lines.join("\n");
}

/**
 * A rendered cell as one line of its row. A hard break, or a list's or a later
 * block's line break, would end the row there and spill the rest of the cell
 * below the table, so every line break is written `<br>`, GFM's line break in
 * a cell. A `<br>` the user typed is escaped as text (`escapeTableCellText`),
 * so it cannot read back as one. An empty item's kept marker space is a plain
 * space here.
 */
function tableCellLine(rendered: string, keptMarkerSpace: string): string {
  const spaced =
    keptMarkerSpace === ""
      ? rendered
      : rendered.split(keptMarkerSpace).join(" ");
  return spaced.replace(/\n/g, "<br>");
}

function closedCell(cell: string) {
  let fence = 0;
  for (let i = 0; i < cell.length;) {
    if (cell[i] === "\\" && !fence) {
      i += 2;
      continue;
    }
    if (cell[i] === "|") return false;
    if (cell[i] !== "`") {
      i++;
      continue;
    }
    const start = i++;
    while (cell[i] === "`") i++;
    if (!fence) fence = i - start;
    else if (i - start === fence) fence = 0;
  }
  return fence === 0;
}

// A later header renders first. Locate it by identity of its position
// before emitting any row. A replay never keeps the other rows in memory.
function* tableLines(node: JsonContent, ctx: SerializerContext) {
  const rows = node.content ?? [];
  const header = rows.findIndex(
    (row) =>
      row.type === "tableRow" &&
      row.content?.some((cell) => cell.type === "tableHeader"),
  );
  // Only the outer table owns the row separators. Inner cell content
  // already passed through the cell escaper, including its code spans.
  const pipe = ctx.inPromptQuote && ctx.inTableCell ? "\\|" : "|";
  const joinRow = (cells: string[]) =>
    `${pipe} ${cells.join(` ${pipe} `)} ${pipe}`;
  function line(row: JsonContent) {
    const source = row.content ?? [];
    const check =
      ctx.checks &&
      source.every(
        (cell) =>
          cell.content?.length === 1 && cell.content[0].type === "paragraph",
      )
        ? ctx.checks
        : null;
    function renderCell(cell: JsonContent, checks: MarkBudget | null) {
      const render = (context: SerializerContext) => {
        const cellCtx = { ...context, inTableCell: true, checks };
        const rendered = context.inPromptQuote
          ? (cell.content ?? [])
              .map((block) => serializeChildren([block], cellCtx))
              .join("\n")
              .replace(/\r\n?/g, "\n")
          : serializeChildren(cell.content, cellCtx);
        return tableCellLine(rendered, context.keptMarkerSpace);
      };
      const previous = ctx.keptMarkerSpaceUses.count;
      const raw = render(ctx);
      if (ctx.keptMarkerSpace || previous === ctx.keptMarkerSpaceUses.count)
        return raw;
      return render({ ...ctx, keptMarkerSpace: keptMarkerSpaceFor(raw) });
    }
    let cells = source.map((cell) => renderCell(cell, check));
    // Tiptap scans code spans across a row before splitting it. Only trust
    // cell-local validation if every span and escaped pipe stays in its cell.
    if (check && cells.some((cell) => !closedCell(cell)))
      cells = source.map((cell) => renderCell(cell, null));
    return joinRow(cells);
  }
  if (header >= 0) {
    yield line(rows[header]);
    yield joinRow((rows[header].content ?? []).map(() => "---"));
  }
  for (const [i, row] of rows.entries())
    if (i !== header && row.type === "tableRow") yield line(row);
}

function serializeChildren(
  content: JsonContent[] | undefined,
  ctx: SerializerContext,
): string {
  if (!content) return "";

  // Consecutive text nodes serialize as one run so mark delimiters land only
  // where the mark set actually changes; non-text inline nodes (mention,
  // hardBreak, …) end the run and close any open marks.
  const parts: string[] = [];
  let textRun: JsonContent[] = [];
  const base = ctx.inTableCell
    ? ctx.escapeText
      ? artifactTableCellEscaping
      : tableCellEscaping
    : ctx.escapeText
      ? artifactTextEscaping
      : noEscaping;
  const escaping: TextRunEscaping = ctx.inPromptQuote
    ? {
        ...base,
        sizeCodeSpans: true,
        text: (text, marks) => {
          const rendered = base.text(text, marks);
          return marks.some((mark) => mark.type === "code")
            ? keepCodeLines(rendered, ctx)
            : rendered;
        },
      }
    : base;
  const complete =
    ctx.checks &&
    content.every(
      (node) =>
        node.type === "text" ||
        (!ctx.inHeading && !ctx.inTableCell && node.type === "hardBreak"),
    );
  const flushTextRun = (): void => {
    if (textRun.length > 0) {
      parts.push(
        serializeTextRunWith(textRun, escaping, complete ? ctx : null),
      );
      textRun = [];
    }
  };

  for (const child of content) {
    if (child.type === "text" || (complete && child.type === "hardBreak")) {
      textRun.push(ctx.escapeText ? asAutolink(child, ctx.inTableCell) : child);
    } else {
      flushTextRun();
      const promptQuote =
        !ctx.escapeText &&
        (child.type === "blockquote" || child.type === "sourcedQuote");
      const rendered = serializeNode(child, ctx);
      const escapesItsOwnText =
        (child.type !== undefined &&
          TABLE_CELL_CONTAINER_TYPES.has(child.type)) ||
        (ctx.inPromptQuote && FENCED_BLOCK_TYPES.has(child.type ?? "")) ||
        child.type === "image";
      parts.push(
        ctx.inTableCell && !escapesItsOwnText && !promptQuote
          ? escapeTableCellText(rendered)
          : rendered,
      );
    }
  }
  flushTextRun();

  return parts.join("");
}

const AUTOLINK_URI = /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*$/;

// A link whose text is its own absolute URL (what an autolinked URL parses
// to) is written back as `<url>`. Autolink content takes no escapes, so the
// URL needs none - `https://x.dev/_a_` as link text would need `\_` to stay
// out of emphasis - and the parser returns the same link. Not when the URL
// holds an `&` or a `\`: the readers decode an entity in an autolink's text
// (`&amp;` reads back as `&`) and may drop a backslash, while the href keeps
// both, so that link is written as an ordinary one, whose text is escaped.
function asAutolink(node: JsonContent, inTableCell: boolean): JsonContent {
  if (node.text === undefined || node.marks === undefined) return node;
  const text = node.text;
  if (node.marks.some((mark) => mark.type === "code")) return node;
  if (text.includes("&") || text.includes("\\")) return node;
  // A raw tick can open a span across cells. An escape inside <url> would change the URL.
  if (inTableCell && text.includes("`")) return node;
  const link = node.marks.find(
    (mark) =>
      mark.type === "link" &&
      mark.attrs?.href === text &&
      !mark.attrs?.title &&
      AUTOLINK_URI.test(text),
  );
  if (link === undefined) return node;
  return {
    ...node,
    marks: node.marks.map((mark) =>
      mark === link ? { type: "autolink", attrs: link.attrs } : mark,
    ),
  };
}

function precedingSlashes(label: string, at: number): number {
  let from = at;
  while (from > 0 && label[from - 1] === "\\") from--;
  return at - from;
}

// Keep equal tick runs only when marked sees both delimiters together or neither after the outer link removes bracket escapes.
function tableSpanEnd(
  label: string,
  start: number,
  width: number,
  linked: boolean,
): number {
  const next = label.indexOf("`", start);
  if (next === -1) return -1;
  let end = next;
  while (label[end] === "`") end++;
  if (end - next !== width) return -1;
  if (!linked) return next;

  const between = label.slice(start, next);
  const first = between.search(/[\[\]]/);
  if (first === -1) return next;
  // Linked labels have only flat pairs. A delimiter inside one is literal,
  // as is an already escaped single closing tick outside the pair.
  const opensInside = between[first] === "]";
  const closesInside = between.lastIndexOf("[") > between.lastIndexOf("]");
  if (opensInside === closesInside) return next;
  return opensInside && width === 1 && precedingSlashes(label, next) % 2 === 1
    ? next
    : -1;
}

type LabelBracket = {
  part: number;
  odd: boolean;
  inside: boolean;
  open: boolean;
};

// An odd run needs a structural bracket to survive marked's unescape. A bare
// mate can complete the pair without adding a visible slash on either side.
function pairLabelBrackets(parts: string[], brackets: LabelBracket[]): void {
  // Track the most slashes saved by flat pairs so far, both with and
  // without an open bracket. A bare mate can be worse than a later odd one.
  const pairs = new Map<number, number>();
  let saved = 0;
  let withOpen = -1;
  let open = -1;
  for (const [i, bracket] of brackets.entries()) {
    const gain = Number(bracket.odd);
    if (bracket.inside) {
      // Inside a flat pair, marked sees brackets even inside tick spans.
      withOpen -= gain;
    } else if (bracket.open) {
      if (saved + gain > withOpen) {
        withOpen = saved + gain;
        open = i;
      }
    } else if (withOpen + gain > saved) {
      saved = withOpen + gain;
      pairs.set(i, open);
    }
  }
  // Walk the selected disjoint pairs backwards, visiting each bracket once.
  for (let i = brackets.length - 1; i >= 0; i--) {
    const left = pairs.get(i);
    if (left === undefined) continue;
    parts[brackets[left].part] = brackets[left].odd ? "\\" : "";
    parts[brackets[i].part] = brackets[i].odd ? "\\" : "";
    for (let j = left + 1; j < i; j++) {
      const inner = brackets[j];
      if (inner.inside && inner.odd) parts[inner.part] = "\\\\";
    }
    i = left;
  }
}

function tableImageLabel(alt: string, linked: boolean): string {
  const label = normalizeImageLabel(alt);
  const parts: string[] = [];
  const brackets: LabelBracket[] = [];
  let closeTick = -1;
  let start = 0;
  for (const match of label.matchAll(/`+|[\[\]]|$/g)) {
    const at = match.index;
    parts.push(label.slice(start, at));
    const run = match[0];
    start = at + run.length;
    const slashes = precedingSlashes(label, at);
    const odd = slashes % 2 === 1;
    if (!run) {
      if (odd) parts.push("\\");
    } else if (run[0] === "`") {
      const width = run.length - Number(odd);
      if (at !== closeTick)
        closeTick = tableSpanEnd(label, start, width, linked);
      if (closeTick !== -1) parts.push(run);
      else parts.push(odd ? "`" : "", "\\`".repeat(width));
    } else {
      const inside = at < closeTick;
      if (!linked && (odd || slashes === 0)) {
        brackets.push({ part: parts.length, odd, inside, open: run === "[" });
      }
      parts.push(odd && !inside ? "\\\\" : "\\", run);
    }
  }
  pairLabelBrackets(parts, brackets);
  return parts.join("");
}

function serializeImage(node: JsonContent, ctx: SerializerContext): string {
  const src = readStringAttr(node.attrs, "src");
  const alt = readStringAttr(node.attrs, "alt");
  const href = node.attrs?.href;
  const title = node.attrs?.title;
  const linked = typeof href === "string";
  const table = ctx.inTableCell && ctx.escapeText;
  if (!linked && typeof title !== "string") {
    if (src.length === 0) return "";
    if (!ctx.escapeText) {
      const destination = /[\s()<>]/.test(src)
        ? `<${src.replace(/[<>\\]/g, "\\$&")}>`
        : src;
      const image = `![${alt.replace(/[\\[\]]/g, "\\$&")}](${destination})`;
      return ctx.inTableCell ? escapeTableCellText(image) : image;
    }
    if (!table) return artifactImageMarkdown(alt, src);
  }

  const label = linked ? linkedImageLabel(alt) : alt;
  const titlePosition = table ? "table" : "plain";
  // The fallback uses a plain destination even when the final image sits in a link.
  const prefix = table
    ? "![" + tableImageLabel(label, linked) + "]("
    : artifactImageMarkdown(label, src).slice(
        0,
        -markdownDestination(src, "plain", false).length - 1,
      );
  const destination = markdownDestination(
    src,
    linked ? "linkedImage" : "plain",
    table,
  );
  const inner = withTitle(
    destination,
    title,
    linked ? "linkedImage" : titlePosition,
  );
  let image = prefix + inner + ")";
  if (linked) {
    const outer = markdownDestination(href, "imageLink", table);
    const target = withTitle(outer, node.attrs?.linkTitle, titlePosition);
    image = `[${image}](${target})`;
  }
  return ctx.inTableCell ? escapeTableCellCode(image) : image;
}

function linkedImageLabel(alt: string): string {
  // The outer link reader removes a layer of bracket escapes. Its image
  // reader accepts flat pairs but no unmatched or further nested brackets.
  let label = alt.replace(/\\+/g, (run, at: number) =>
    /[\[\]]/.test(alt.charAt(at + run.length)) ? "" : run,
  );
  if (!/^(?:[^\[\]]|\[[^\[\]]*\])*$/.test(label)) {
    label = label.replaceAll("[", "(").replaceAll("]", ")");
  }
  if (label.endsWith("\\")) label += " ";
  return label;
}

// Each line break with the spaces and tabs on either side of it becomes one
// space. A scan, not `/[ \t]*\n[ \t]*/g`, which retries a long space run from
// each of its positions when no line break follows it.
function joinLinesTrimmingSpaces(text: string): string {
  const lines = text.split("\n");
  const last = lines.length - 1;
  return lines
    .map((line, index) => {
      let start = 0;
      let end = line.length;
      if (index > 0) while (start < end && isSpaceOrTab(line[start])) start++;
      if (index < last)
        while (end > start && isSpaceOrTab(line[end - 1])) end--;
      return line.slice(start, end);
    })
    .join(" ");
}

function normalizeImageLabel(alt: string): string {
  let settled = alt.replace(/\r\n?/g, "\n").replace(/\x00/g, "");
  if (!labelLinesStayInParagraph(settled.replace(/[[\]]/g, "\\$&"))) {
    settled = joinLinesTrimmingSpaces(settled);
  }
  return settled;
}

/**
 * An image node on the artifact path, written exactly as its fallback text
 * (`unresolvedArtifactImageText`) wherever that reads back as the same image.
 * An alt the readers cannot keep - a carriage return (rewritten as a line
 * break), a label line a paragraph would not carry, a backslash before a
 * bracket or at the end, an unmatched backtick - is written once in a form
 * whose read-back image is written with the same bytes from then on: line
 * breaks normalized, unsafe label lines joined, then every backslash,
 * bracket and backtick escaped, which the readers keep as written apart from
 * the brackets.
 */
function artifactImageMarkdown(alt: string, src: string): string {
  const exact = unresolvedArtifactImageText(alt, src);
  if (decodeUnresolvedArtifactImageText(exact) !== null) return exact;
  const settled = normalizeImageLabel(alt);
  const plain = unresolvedArtifactImageText(settled, src);
  if (decodeUnresolvedArtifactImageText(plain) !== null) return plain;
  return `![${settled.replace(/[\\[\]`]/g, "\\$&")}](${markdownDestination(src, "plain", false)})`;
}

function serializeNode(node: JsonContent, ctx: SerializerContext): string {
  switch (node.type) {
    case "doc":
      return serializeDocument(node, ctx);
    case "paragraph":
      return serializeParagraph(node, ctx);
    case "text":
      return serializeText(node);
    case "hardBreak":
      return serializeHardBreak(ctx);
    case "image":
      return serializeImage(node, ctx);
    case "heading":
      return serializeHeading(node, ctx);
    case "bulletList":
      return serializeBulletList(node, ctx);
    case "orderedList":
      return serializeOrderedList(node, ctx);
    case "listItem":
      return serializeListItem(node, ctx, false, 0);
    case "taskList":
      return serializeTaskList(node, ctx);
    case "taskItem":
      return serializeTaskItem(node, ctx);
    case "codeBlock":
    case "mermaidBlock":
    case "uiPreviewBlock":
      return serializeFencedBlock(node, ctx);
    case "horizontalRule":
      return THEMATIC_BREAK;
    case "blockquote":
      return ctx.escapeText
        ? serializeArtifactBlockquote(node, ctx)
        : serializeBlockquote(node, ctx);
    case "sourcedQuote":
      return serializeSourcedQuote(node, ctx);
    case "table":
      return [...tableLines(node, ctx)].join("\n");
    case "mention":
      return serializeMention(node, ctx);
    case "slashCommand":
      return serializeSlashCommand(node, ctx);
    case "fileAttachment":
      return serializeFileAttachment(node);
    default:
      return extractTextFromNode(node);
  }
}

function serializeDocument(node: JsonContent, ctx: SerializerContext): string {
  if (!node.content) return "";

  const blocks: string[] = [];

  for (const child of node.content) {
    const serialized = serializeNode(child, ctx);
    if (serialized) {
      blocks.push(serialized);
    }
  }

  return blocks.join("\n\n");
}

// Only spaces, tabs and line breaks are trimmed: a no-break space or any other
// whitespace the user wrote at the start or end of the document is text. An
// artifact keeps the leading spaces too: the parser reads up to three of them
// back as the first paragraph's own text (more never reach here, see
// `escapeParagraphLineStarts`), and nothing else an artifact writes starts
// with a space.
// The trims below are scans: `/[ \t]+$/gm` and `/[ \t\n]+$/` retry a long
// whitespace run from each of its positions when it is not at a line end.

const SPACE_BEFORE_LINE_END = /[ \t](?:[\r\n\u2028\u2029]|$)/;

// Drops the spaces and tabs before every line terminator and at the end, as
// `/[ \t]+$/gm` did (its `$` also matches before `\r`, U+2028 and U+2029).
function trimLineEnds(md: string): string {
  if (!SPACE_BEFORE_LINE_END.test(md)) return md;
  return md
    .split(/(\r|\n|\u2028|\u2029)/)
    .map((part, index) => {
      if (index % 2 === 1) return part;
      let end = part.length;
      while (end > 0 && isSpaceOrTab(part[end - 1])) end--;
      return part.slice(0, end);
    })
    .join("");
}

// Truthy top-level blocks have two LFs between them. Leading and trailing
// LFs of a raw block therefore always collapse into that separator or
// disappear at a document edge. Space-only lines are different. They lose
// their spaces *after* newline collapse, and can leave more than two LFs.
function markdownSerializer(
  options: SerializerOptions,
  escapeText: boolean,
  write: (text: string) => void,
) {
  const draft = createContext(options, escapeText, "");
  let started = false;
  let pending = 0;
  let output = "";
  const flush = (final: boolean) => {
    if (!final && /[\ud800-\udbff]$/.test(output)) {
      write(output.slice(0, -1));
      output = output.slice(-1);
      return;
    }
    if (output) write(output);
    output = "";
  };
  function append(text: string) {
    if (!text) return;
    while (pending > 0) {
      const count = Math.min(16384, pending);
      output += "\n".repeat(count);
      pending -= count;
      if (output.length >= 16384) flush(false);
    }
    started = true;
    for (let i = 0; i < text.length;) {
      let end = Math.min(i + 16384, text.length);
      if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--;
      output += text.slice(i, end);
      if (output.length >= 16384) flush(false);
      i = end;
    }
  }

  // A paragraph may itself be the entire file. Scan the source text,
  // using the same escape decisions and mark delimiters as an inline run.
  function textParagraph(text: string, marks: RenderableMark[]) {
    if (!text) return;
    const delimiters = marks.map((mark) =>
      delimitedFor(mark, text, artifactTextEscaping),
    );
    const open = delimiters.map((mark) => mark.open).join("");
    const close = delimiters
      .reverse()
      .map((mark) => mark.close)
      .join("");
    if (marks.some((mark) => mark.type === "code")) {
      if (started) pending += 2;
      const parts = [open, text, close];
      literalParts(parts.length, (i) => parts[i]);
      return;
    }
    const link = marks.some((mark) => mark.type === "link");
    let at = 0;
    if (!open && INDENTED_CODE_START.test(text))
      while (isSpaceOrTab(text[at])) at++;
    const first = at;
    if (!open) while (text[at] === "\n") at++;
    let last = text.length;
    if (!close) while (last > at && text[last - 1] === "\n") last--;
    if (at >= last) return;
    if (started) pending += 2;
    append(open);
    while (at < last) {
      const newline = text.indexOf("\n", at);
      const end = newline < 0 ? last : Math.min(last, newline);
      // An opening mark disarms the first line. A closing delimiter
      // prevents a whole-line underline or delimiter on the last line.
      // Other opening rules read at most 3 spaces, 9 digits and punctuation.
      const line =
        end === last && close
          ? text.slice(at, Math.min(end, at + 16)) + close[0]
          : text.slice(at, end);
      const escape =
        at === first && open
          ? -1
          : at + lineStartEscapeOffset(line, at === first);
      let start = at;
      while (at < end) {
        if (isSpaceOrTab(text[at])) {
          const space = at;
          while (at < end && isSpaceOrTab(text[at])) at++;
          if (
            (at === end && (!close || end !== last)) ||
            /[\r\u2028\u2029]/.test(text[at])
          ) {
            append(text.slice(start, space));
            start = at;
          }
          continue;
        }
        if (at === escape || escapesArtifactChar(text, at, link, false)) {
          append(text.slice(start, at));
          append("\\");
          start = at;
        }
        at++;
      }
      append(text.slice(start, end));
      while (at < last && text[at] === "\n") at++;
      if (started) pending += Math.min(at - end, 2);
    }
    append(close);
  }

  // Keep only offsets for a pending span of whitespace. The next non-space
  // decides whether to emit it. Raw LF runs collapse before whitespace is
  // trimmed, exactly as they do in other blocks.
  function fenced(node: JsonContent) {
    const source = fencedSource(node, draft);
    if (started) pending += 2;
    const fence = () => {
      for (let left = source.size; left > 0; left -= 16384)
        append(source.char.repeat(Math.min(left, 16384)));
    };
    fence();
    const breaks = literalParts(source.length + 2, (i) =>
      i === 0 ? source.language : i === 1 ? "\n" : source.part(i - 2),
    );
    if (!source.endsInBreak && breaks < 2) pending++;
    fence();
  }

  function literalParts(length: number, part: (i: number) => string) {
    let breaks = 0;
    let from = 0;
    let offset = 0;
    for (let i = 0; i < length; i++) {
      const text = part(i);
      let at = 0;
      while (at < text.length) {
        const char = text[at];
        if (
          char === "\n" ||
          char === "\r" ||
          char === "\u2028" ||
          char === "\u2029"
        ) {
          if (char === "\n") {
            if (++breaks <= 2) pending++;
          } else {
            breaks = 0;
            append(char);
          }
          from = i;
          offset = ++at;
          continue;
        }
        breaks = 0;
        if (isSpaceOrTab(char)) {
          at++;
          continue;
        }
        for (; from < i; from++) {
          append(part(from).slice(offset));
          offset = 0;
        }
        while (at < text.length && !/[ \t\r\n\u2028\u2029]/.test(text[at]))
          at++;
        append(text.slice(offset, at));
        offset = at;
      }
    }
    return breaks;
  }

  function block(node: JsonContent) {
    if (draft.checks?.decisions.size) draft.checks.decisions.clear();
    if (node.type === "table") {
      let first = true;
      for (const line of tableLines(node, draft)) {
        if (started) pending += first ? 2 : 1;
        append(trimLineEnds(line));
        first = false;
      }
      return;
    }
    if (
      node.type === "codeBlock" ||
      node.type === "mermaidBlock" ||
      node.type === "uiPreviewBlock"
    )
      return fenced(node);
    const only =
      node.type === "paragraph" && node.content?.length === 1
        ? node.content[0]
        : undefined;
    if (
      escapeText &&
      only?.type === "text" &&
      typeof only.text === "string" &&
      unresolvedImageSourceText(node) === null
    ) {
      if (rendersAsParagraphEnd(only)) return;
      const marks = renderableMarks(asAutolink(only, false).marks);
      if (
        (only.text.length > maxInlineUnits ||
          !needsMarkCheck([{ text: only.text, marks }])) &&
        !marks.some(
          (mark) =>
            mark.type === "autolink" ||
            (mark.href && /[\r\n\u2028\u2029]/.test(mark.href)) ||
            (mark.title && /[\r\n\u2028\u2029]/.test(mark.title)),
        )
      ) {
        textParagraph(only.text, marks);
        return;
      }
    }
    draft.keptMarkerSpaceUses.count = 0;
    let raw = serializeNode(node, draft);
    if (!raw) return;
    let marker = "";
    if (draft.keptMarkerSpaceUses.count) {
      // A marker is consumed within its own line. It only needs to be
      // absent from this block, since no other block can share that line.
      marker = keptMarkerSpaceFor(raw);
      raw = serializeNode(node, { ...draft, keptMarkerSpace: marker });
    }
    let first = 0;
    let last = raw.length;
    while (first < last && raw[first] === "\n") first++;
    if (first === last) return;
    while (raw[last - 1] === "\n") last--;
    if (started) pending += 2;
    const lines = trimLineEnds(
      raw.slice(first, last).replace(/\n{3,}/g, "\n\n"),
    );
    let start = 0;
    let end = lines.length;
    while (
      start < end &&
      (lines[start] === "\n" ||
        (!started && !escapeText && isSpaceOrTab(lines[start])))
    )
      start++;
    if (started) pending += start;
    if (start === end) return;
    while (lines[end - 1] === "\n") end--;
    const body = lines.slice(start, end);
    // An empty item needs its marker space back. A quoted code line
    // already has its whitespace and only needs the guard removed.
    append(
      marker
        ? body
            .replace(keptMarkerSpaceLine(marker), "$1 ")
            .replaceAll(marker, "")
        : body,
    );
    pending = lines.length - end;
  }
  return { block, finish: () => flush(true) };
}

export function createArtifactMarkdownSerializer(
  options: SerializerOptions,
  write: (text: string) => void,
) {
  return markdownSerializer(options, true, write);
}

function renderMarkdown(
  content: JsonContent,
  options: SerializerOptions,
  escapeText: boolean,
) {
  const chunks: string[] = [];
  const write = (text: string) => chunks.push(text);
  const writer = escapeText
    ? createArtifactMarkdownSerializer(options, write)
    : markdownSerializer(options, false, write);
  if (content.type === "doc") {
    for (const child of content.content ?? []) writer.block(child);
  } else writer.block(content);
  writer.finish();
  return chunks.join("");
}

export function jsonContentToMarkdown(
  content: JsonContent,
  options: SerializerOptions,
): string {
  return renderMarkdown(content, options, false);
}

/**
 * The artifact-body serialization: `jsonContentToMarkdown` plus the text
 * escaping that makes md -> doc -> md a fixed point (see
 * `escapeArtifactText` and `escapeParagraphLineStarts`). Use it wherever the
 * markdown is parsed back into the same document - the disk mirror and its
 * ingest normalization. Prompts, comments and the composer stay on
 * `jsonContentToMarkdown`.
 */
export function jsonContentToArtifactMarkdown(
  content: JsonContent,
  options: SerializerOptions,
): string {
  return renderMarkdown(content, options, true);
}
