import type { Links } from "marked";
import {
  BOLD,
  CODE,
  ITALIC,
  LOWERED,
  RAISED,
  STRIKE,
  UNDERLINE,
  type Align,
  type Block,
  type Cell,
  type Inline,
  type ListItem,
  type Mention,
  type Picture,
} from "./types";
import { markdownTree, type ElementNode, type TreeNode } from "./tree";

const MARKS: Record<string, number> = {
  b: BOLD,
  strong: BOLD,
  i: ITALIC,
  em: ITALIC,
  var: ITALIC,
  cite: ITALIC,
  s: STRIKE,
  del: STRIKE,
  strike: STRIKE,
  ins: UNDERLINE,
  u: UNDERLINE,
  code: CODE,
  kbd: CODE,
  samp: CODE,
  tt: CODE,
  sup: RAISED,
  sub: LOWERED,
};

const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const STRONG =
  /[a-z\u00c0-\u024f\u0370-\u052f\u0590-\u08ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\ufb1d-\ufdff\ufe70-\ufefc]/i;

/** Text reads right to left when its first directional letter does. */
export function isRtl(inlines: readonly Inline[]): boolean {
  for (const part of inlines) {
    const letter = STRONG.exec(part.text);
    if (letter) return RTL.test(letter[0]);
  }
  return false;
}

function word(node: ElementNode, name: string): string {
  const value = node.properties[name];
  return typeof value === "string" ? value : "";
}
function count(node: ElementNode, name: string): number | null {
  const value = node.properties[name];
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;
  return Number.isFinite(number) ? number : null;
}
function alignment(node: ElementNode, inherited: Align): Align {
  const value = word(node, "align").toLowerCase();
  return value === "left" || value === "center" || value === "right"
    ? value
    : inherited;
}
export function textOf(nodes: readonly TreeNode[]): string {
  return nodes
    .map((node) => (node.type === "text" ? node.value : textOf(node.children)))
    .join("");
}

function mention(node: ElementNode): Mention | null {
  const taskId = word(node, "data-epic-id") || word(node, "epicid");
  const chatId = word(node, "chatid");
  const artifactId = word(node, "specid") || word(node, "ticketid");
  switch (node.tagName) {
    case "traycer-artifact-path": {
      return {
        kind: "artifact-path",
        path: word(node, "data-artifact-path"),
        line: count(node, "data-line"),
        column: count(node, "data-col"),
      };
    }
    case "traycer-agent":
      return {
        kind: "agent",
        id: word(node, "data-agent-id"),
        code: node.properties["data-display"] === "code",
      };
    case "traycer-chat":
      return taskId && chatId ? { kind: "chat", taskId, chatId } : null;
    case "traycer-spec":
    case "traycer-ticket":
      return taskId && artifactId
        ? { kind: "artifact", taskId, artifactId }
        : null;
    case "traycer-epic":
      return taskId ? { kind: "task", taskId } : null;
    default:
      return null;
  }
}

const AGENT_ID =
  /^[0-9a-f]{8}(?:-[0-9a-f]{0,4})?(?:-[0-9a-f]{0,4})?(?:-[0-9a-f]{0,4})?(?:-[0-9a-f]{0,12})?$/i;
const NOTE_REFERENCE = /\[\^(\d+)\]/g;

/** Collects one line of prose, folding white space the way HTML does. */
class Prose {
  inlines: Inline[] = [];
  private spaced = true;

  text(value: string, marks: number, href: string | null) {
    let text = value.replace(/[ \t\n\r\f]+/g, " ");
    if (this.spaced && text.startsWith(" ")) text = text.slice(1);
    if (!text) return;
    this.spaced = text.endsWith(" ");
    if (text.includes("[^") && !(marks & CODE)) {
      let at = 0;
      for (const match of text.matchAll(NOTE_REFERENCE)) {
        this.push(text.slice(at, match.index), marks, href);
        this.push(match[1], marks | RAISED, href);
        at = match.index + match[0].length;
      }
      this.push(text.slice(at), marks, href);
    } else this.push(text, marks, href);
  }

  private push(text: string, marks: number, href: string | null) {
    if (!text) return;
    const last = this.inlines.at(-1);
    if (last?.kind === "text" && last.marks === marks && last.href === href)
      this.inlines[this.inlines.length - 1] = {
        ...last,
        text: last.text + text,
      };
    else this.inlines.push({ kind: "text", text, marks, href });
  }

  line() {
    this.trim();
    if (this.inlines.length) this.push("\n", 0, null);
    this.spaced = true;
  }

  mention(value: Mention, text: string, marks: number) {
    this.inlines.push({ kind: "mention", mention: value, text, marks });
    this.spaced = false;
  }

  private trim() {
    const last = this.inlines.at(-1);
    if (last?.kind !== "text" || !last.text.endsWith(" ")) return;
    this.inlines.pop();
    if (last.text.length > 1)
      this.inlines.push({ ...last, text: last.text.slice(0, -1) });
  }

  take(): Inline[] {
    this.trim();
    const last = this.inlines.at(-1);
    if (last?.kind === "text" && last.text.endsWith("\n")) {
      this.inlines.pop();
      const text = last.text.trimEnd();
      if (text) this.inlines.push({ ...last, text });
    }
    const result = this.inlines;
    this.inlines = [];
    this.spaced = true;
    return result;
  }
}

const LONGEST = 4000;

/**
 * iOS draws a text as one picture, and one taller than the screen's graphics
 * memory allows stays blank. A wall of text is drawn as several paragraphs.
 */
export function portions(
  inlines: readonly Inline[],
): readonly (readonly Inline[])[] {
  const length = inlines.reduce((sum, part) => sum + part.text.length, 0);
  if (length <= LONGEST * 1.5) return inlines.length ? [inlines] : [];
  const result: Inline[][] = [[]];
  let room = LONGEST;
  for (const part of inlines) {
    let rest = part;
    while (rest.kind === "text" && rest.text.length > room) {
      const space = rest.text.lastIndexOf(" ", room);
      const at = space > 0 ? space + 1 : room;
      result[result.length - 1].push({ ...rest, text: rest.text.slice(0, at) });
      result.push([]);
      rest = { ...rest, text: rest.text.slice(at) };
      room = LONGEST;
    }
    if (!rest.text) continue;
    result[result.length - 1].push(rest);
    room = Math.max(1, room - rest.text.length);
  }
  return result.filter((portion) => portion.length > 0);
}

interface Style {
  readonly marks: number;
  readonly href: string | null;
  readonly align: Align;
}
const PLAIN: Style = { marks: 0, href: null, align: null };

/** Turns the tree into native blocks. Unknown elements show their content. */
class Flow {
  readonly blocks: Block[] = [];
  private readonly prose = new Prose();
  private pictures: Picture[] = [];
  private align: Align = null;

  constructor(private readonly open: boolean) {}

  private endText() {
    for (const inlines of portions(this.prose.take()))
      this.blocks.push({
        kind: "paragraph",
        inlines,
        align: this.align,
        rtl: isRtl(inlines),
      });
  }
  private endPictures() {
    if (this.pictures.length)
      this.blocks.push({ kind: "pictures", pictures: this.pictures });
    this.pictures = [];
  }
  finish(): Block[] {
    this.endText();
    this.endPictures();
    return this.blocks;
  }
  private block(block: Block) {
    this.finish();
    this.blocks.push(block);
  }

  add(nodes: readonly TreeNode[], style: Style) {
    for (const node of nodes) {
      if (node.type === "text") {
        if (this.pictures.length && node.value.trim()) this.endPictures();
        this.align = style.align;
        this.prose.text(node.value, style.marks, style.href);
      } else this.element(node, style);
    }
  }

  private inside(node: ElementNode, style: Style) {
    this.finish();
    this.add(node.children, { ...style, align: alignment(node, style.align) });
    this.finish();
  }

  private element(node: ElementNode, style: Style) {
    const named = mention(node);
    if (named) {
      this.endPictures();
      this.align = style.align;
      this.prose.mention(named, textOf(node.children).trim(), style.marks);
      return;
    }
    switch (node.tagName) {
      case "p":
      case "div":
      case "section":
      case "article":
      case "center":
      case "figure":
      case "figcaption":
      case "header":
      case "footer":
      case "main":
      case "address":
        this.inside(
          node,
          node.tagName === "center" ? { ...style, align: "center" } : style,
        );
        return;
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        this.finish();
        const inner = new Flow(this.open);
        const align = alignment(node, style.align);
        inner.add(node.children, { ...style, align });
        for (const block of inner.finish())
          this.blocks.push(
            block.kind === "paragraph"
              ? { ...block, kind: "heading", depth: Number(node.tagName[1]) }
              : block,
          );
        return;
      }
      case "ul":
      case "ol":
        this.block(this.list(node, style));
        return;
      case "li":
        this.block({
          kind: "list",
          start: null,
          loose: false,
          rtl: false,
          items: [this.item(node, style)],
        });
        return;
      case "blockquote":
        this.block({ kind: "quote", blocks: this.nested(node, style) });
        return;
      case "dd":
        this.block({ kind: "indent", blocks: this.nested(node, style) });
        return;
      case "dt":
        this.inside(node, { ...style, marks: style.marks | BOLD });
        return;
      case "pre":
        this.block(this.code(node));
        return;
      case "hr":
        this.block({ kind: "rule" });
        return;
      case "table":
        this.table(node, style);
        return;
      case "details":
        this.details(node, style);
        return;
      case "br":
        this.prose.line();
        return;
      case "img":
        this.endText();
        this.pictures.push({
          src: word(node, "src"),
          alt: word(node, "alt"),
          href: style.href,
          width: count(node, "width"),
          height: count(node, "height"),
        });
        return;
      case "input":
        if (word(node, "type").toLowerCase() === "checkbox")
          this.prose.text(
            node.properties.checked === undefined ? "☐ " : "☑ ",
            style.marks,
            null,
          );
        return;
      case "a":
        this.add(node.children, {
          ...style,
          href: word(node, "href") || style.href,
        });
        return;
      case "q":
        this.prose.text("“", style.marks, style.href);
        this.add(node.children, style);
        this.prose.text("”", style.marks, style.href);
        return;
      case "code": {
        const id = textOf(node.children).trim();
        if (AGENT_ID.test(id)) {
          this.endPictures();
          this.align = style.align;
          this.prose.mention(
            { kind: "agent", id, code: true },
            id,
            style.marks,
          );
          return;
        }
        this.add(node.children, { ...style, marks: style.marks | CODE });
        return;
      }
      default: {
        const mark = MARKS[node.tagName];
        this.add(
          node.children,
          mark ? { ...style, marks: style.marks | mark } : style,
        );
      }
    }
  }

  private nested(node: ElementNode, style: Style): Block[] {
    const inner = new Flow(this.open);
    inner.add(node.children, { ...style, align: alignment(node, style.align) });
    return inner.finish();
  }

  private item(node: ElementNode, style: Style): ListItem {
    const checked = node.properties.checked;
    return {
      checked: typeof checked === "boolean" ? checked : null,
      blocks: this.nested(node, style),
    };
  }

  private list(node: ElementNode, style: Style): Block {
    const items = node.children
      .filter((child) => child.type === "element" && child.tagName === "li")
      .map((child) => this.item(child as ElementNode, style));
    const first = items[0]?.blocks[0];
    return {
      kind: "list",
      start: node.tagName === "ol" ? (count(node, "start") ?? 1) : null,
      loose: node.properties.loose === true,
      rtl: first !== undefined && "rtl" in first && first.rtl,
      items,
    };
  }

  private code(node: ElementNode): Block {
    const child = node.children.find((item) => item.type === "element");
    const text = textOf(node.children).replace(/\n$/, "");
    const language =
      word(node, "language") ||
      (child?.type === "element"
        ? (/language-(\S+)/.exec(word(child, "class"))?.[1] ?? "")
        : "");
    return language === "mermaid" || language === "wireframe"
      ? {
          kind: language === "mermaid" ? "diagram" : "wireframe",
          source: text,
          open: this.open,
        }
      : { kind: "code", language, text, open: this.open };
  }

  private table(node: ElementNode, style: Style) {
    this.finish();
    const align: Align[] = [];
    const body: Cell[][] = [];
    let head: Cell[] = [];
    const visit = (nodes: readonly TreeNode[], header: boolean) => {
      for (const child of nodes) {
        if (child.type === "text") continue;
        if (child.tagName === "caption") this.inside(child, style);
        else if (child.tagName === "tr") {
          const cells = child.children.filter(
            (cell): cell is ElementNode =>
              cell.type === "element" &&
              (cell.tagName === "td" || cell.tagName === "th"),
          );
          const row = cells.map((cell, column) => {
            align[column] ??= alignment(cell, null);
            return {
              blocks: this.nested(cell, PLAIN),
              text: textOf(cell.children),
            };
          });
          const isHead =
            header ||
            (!head.length &&
              !body.length &&
              cells.length > 0 &&
              cells.every((cell) => cell.tagName === "th"));
          if (isHead && !head.length) head = row;
          else body.push(row);
        } else visit(child.children, child.tagName === "thead");
      }
    };
    visit(node.children, false);
    if (head.length || body.length)
      this.blocks.push({ kind: "table", table: { align, head, rows: body } });
  }

  private details(node: ElementNode, style: Style) {
    const summary = node.children.find(
      (child): child is ElementNode =>
        child.type === "element" && child.tagName === "summary",
    );
    const inner = new Flow(this.open);
    inner.add(
      node.children.filter((child) => child !== summary),
      style,
    );
    const title = new Flow(false);
    if (summary) title.add(summary.children, style);
    const inlines = title
      .finish()
      .flatMap((block) =>
        block.kind === "paragraph" || block.kind === "heading"
          ? block.inlines
          : [],
      );
    this.block({
      kind: "details",
      open: node.properties.open !== undefined,
      summary: inlines.length
        ? inlines
        : [{ kind: "text", text: "Details", marks: 0, href: null }],
      blocks: inner.finish(),
    });
  }
}

export function parseBlock(
  source: string,
  links: Links,
  open: boolean,
): readonly Block[] {
  const flow = new Flow(open);
  flow.add(markdownTree(source, links), PLAIN);
  return flow.finish();
}
