import { Lexer, Tokenizer, type Links, type Token, type Tokens } from "marked";
import { rehypeTraycerArtifactReferences } from "@/markdown/plugins/rehype-traycer-artifact-references";
import { rehypeTraycerAgentReferences } from "@/markdown/plugins/rehype-traycer-agent-references";
import { rehypeBracketedHostLinks } from "@/markdown/plugins/rehype-bracketed-host-links";
import { decodeEntities } from "./entities";

export interface TextNode {
  type: "text";
  value: string;
}
export interface ElementNode {
  type: "element";
  tagName: string;
  properties: Record<string, string | number | boolean | undefined>;
  children: TreeNode[];
}
export type TreeNode = TextNode | ElementNode;

// The app never treats an indented line as code: agents indent prose.
class ProseTokenizer extends Tokenizer {
  override code(): undefined {
    return undefined;
  }
}
const tokenizer = new ProseTokenizer();

const VOID = new Set(["br", "hr", "img", "input", "wbr", "source", "col"]);
const HIDDEN = new Set(["script", "style", "title", "template", "head"]);
/** Opening one of these ends an open sibling, as in HTML. */
const SIBLINGS: Record<string, readonly string[]> = {
  li: ["li"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"],
  tr: ["tr", "td", "th"],
  td: ["td", "th"],
  th: ["td", "th"],
  tbody: ["thead", "tbody", "tr", "td", "th"],
  tfoot: ["thead", "tbody", "tr", "td", "th"],
  p: ["p"],
};
const CONTAINERS = new Set(["ul", "ol", "dl", "table", "details", "div"]);

const HTML =
  /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\/([a-z][a-z\d-]*)(?:\s[^>]*)?>|<([a-z][a-z\d-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?|\s*\/(?!>))*)\s*(\/?)>/gi;
const ATTRIBUTE =
  /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function attributes(source: string): ElementNode["properties"] {
  const properties: ElementNode["properties"] = {};
  for (const match of source.matchAll(ATTRIBUTE)) {
    const value = match[2] ?? match[3] ?? match[4];
    properties[match[1].toLowerCase()] =
      value === undefined ? true : decodeEntities(value);
  }
  return properties;
}

/**
 * Builds the tree the reference app's Markdown plugins read. Markdown elements
 * nest by themselves; raw HTML opens and closes elements around them, so an
 * open `<details>` takes in the Markdown that follows it.
 */
class Builder {
  readonly children: TreeNode[] = [];
  private readonly stack: ElementNode[] = [];
  /** HTML cannot close an element below this depth. */
  private floor = 0;
  private hidden: string | null = null;

  private add(node: TreeNode) {
    (this.stack.at(-1)?.children ?? this.children).push(node);
  }

  text(value: string) {
    if (!value || this.hidden) return;
    const last = (this.stack.at(-1)?.children ?? this.children).at(-1);
    if (last?.type === "text") last.value += value;
    else this.add({ type: "text", value });
  }

  element(
    tagName: string,
    properties: ElementNode["properties"],
    fill: (() => void) | null,
  ) {
    if (this.hidden) return;
    const node: ElementNode = {
      type: "element",
      tagName,
      properties,
      children: [],
    };
    this.add(node);
    if (!fill) return;
    const floor = this.floor;
    this.stack.push(node);
    this.floor = this.stack.length;
    fill();
    this.stack.length = this.floor - 1;
    this.floor = floor;
  }

  private open(tagName: string, source: string, closed: boolean) {
    const ended = SIBLINGS[tagName];
    if (ended) {
      for (let i = this.stack.length - 1; i >= this.floor; i--) {
        const tag = this.stack[i].tagName;
        if (ended.includes(tag)) this.stack.length = i;
        else if (CONTAINERS.has(tag)) break;
      }
    }
    if (HIDDEN.has(tagName)) {
      if (!closed) this.hidden = tagName;
      return;
    }
    const node: ElementNode = {
      type: "element",
      tagName,
      properties: attributes(source),
      children: [],
    };
    this.add(node);
    if (!closed && !VOID.has(tagName)) this.stack.push(node);
  }

  private close(tagName: string) {
    for (let i = this.stack.length - 1; i >= this.floor; i--)
      if (this.stack[i].tagName === tagName) {
        this.stack.length = i;
        return;
      }
  }

  html(source: string) {
    let at = 0;
    for (const match of source.matchAll(HTML)) {
      this.text(decodeEntities(source.slice(at, match.index)));
      at = match.index + match[0].length;
      const closing = match[1]?.toLowerCase();
      const opening = match[2]?.toLowerCase();
      if (this.hidden) {
        if (closing === this.hidden) this.hidden = null;
      } else if (closing) this.close(closing);
      else if (opening) this.open(opening, match[3], match[4] === "/");
    }
    this.text(decodeEntities(source.slice(at)));
  }
}

/** The destination as the reference parser writes it, percent-encoded. */
function destination(href: string): string {
  try {
    return encodeURI(decodeEntities(href)).replace(/%25/g, "%");
  } catch {
    return "";
  }
}

function inline(build: Builder, tokens: readonly Token[] | undefined) {
  for (const token of tokens ?? []) {
    const nested = "tokens" in token ? token.tokens : undefined;
    switch (token.type) {
      case "text":
        if (nested?.length) inline(build, nested);
        else build.text(decodeEntities(token.raw));
        break;
      case "escape":
        build.text(token.text);
        break;
      case "strong":
      case "em":
      case "del":
        build.element(token.type, {}, () => inline(build, nested));
        break;
      case "link":
        // `name@1.2.3` is a version of a package, not an address.
        if (
          token.href === "mailto:" + token.raw &&
          !/[a-z]$/i.test(token.raw)
        ) {
          build.text(token.raw);
          break;
        }
        build.element("a", { href: destination(token.href) }, () =>
          inline(build, nested),
        );
        break;
      case "image":
        build.element(
          "img",
          {
            src: destination(token.href),
            alt: decodeEntities(token.text),
          },
          null,
        );
        break;
      case "codespan":
        build.element("code", {}, () => build.text(token.text));
        break;
      case "br":
        build.element("br", {}, null);
        break;
      case "html":
        build.html(token.raw);
        break;
      case "checkbox":
        break;
      default:
        build.text(token.raw);
    }
  }
}

function list(build: Builder, token: Tokens.List) {
  build.element(
    token.ordered ? "ol" : "ul",
    { start: token.start || 1, loose: token.loose },
    () => {
      for (const item of token.items)
        build.element(
          "li",
          item.task ? { checked: item.checked === true } : {},
          () => blocks(build, item.tokens, token.loose),
        );
    },
  );
}

function table(build: Builder, token: Tokens.Table) {
  function row(cells: readonly Tokens.TableCell[], tagName: "th" | "td") {
    build.element("tr", {}, () => {
      for (const cell of cells)
        build.element(tagName, { align: cell.align ?? undefined }, () =>
          inline(build, cell.tokens),
        );
    });
  }
  build.element("table", {}, () => {
    build.element("thead", {}, () => row(token.header, "th"));
    build.element("tbody", {}, () => {
      for (const cells of token.rows) row(cells, "td");
    });
  });
}

function isList(token: Token): token is Tokens.List {
  return token.type === "list";
}
function isTable(token: Token): token is Tokens.Table {
  return token.type === "table";
}

function blocks(build: Builder, tokens: readonly Token[], loose: boolean) {
  for (const token of tokens) {
    if (isList(token)) list(build, token);
    else if (isTable(token)) table(build, token);
    else
      switch (token.type) {
        case "space":
        case "def":
        case "checkbox":
          break;
        case "text":
        case "paragraph":
          if (token.type === "text" && !loose) {
            build.text("\n");
            inline(build, "tokens" in token ? token.tokens : [token]);
          } else
            build.element("p", {}, () =>
              inline(build, "tokens" in token ? token.tokens : [token]),
            );
          break;
        case "heading":
          build.element("h" + token.depth, {}, () =>
            inline(build, "tokens" in token ? token.tokens : []),
          );
          break;
        case "blockquote":
          build.element("blockquote", {}, () =>
            blocks(build, "tokens" in token ? (token.tokens ?? []) : [], true),
          );
          break;
        case "code":
          build.element(
            "pre",
            {
              language: decodeEntities(
                /^\S*/.exec(token.lang ?? "")?.[0] ?? "",
              ),
            },
            () => build.text(token.text),
          );
          break;
        case "hr":
          build.element("hr", {}, null);
          break;
        case "html":
          build.html(token.raw);
          break;
        default:
          build.text(token.raw);
      }
  }
}

const artifactReferences = rehypeTraycerArtifactReferences();
const agentReferences = rehypeTraycerAgentReferences();
const bracketedHosts = rehypeBracketedHostLinks();

export function markdownTree(source: string, links: Links): TreeNode[] {
  const lexer = new Lexer({ gfm: true, tokenizer });
  Object.assign(lexer.tokens.links, links);
  const build = new Builder();
  blocks(build, lexer.lex(source), true);
  const root = { type: "root" as const, children: build.children };
  // The order matters: an artifact path holds ids the second pass would take.
  if (source.includes("://[") || /%5B/i.test(source)) bracketedHosts(root);
  if (source.includes("artifacts")) artifactReferences(root);
  if (/[\da-f]{8}/i.test(source)) agentReferences(root);
  return root.children;
}

/** The definitions `[label]: url` in one block, by label. */
export function linkDefinitions(source: string): Links | null {
  if (!/^ {0,3}\[[^\]^][^\]]*\]:/.test(source)) return null;
  const lexer = new Lexer({ gfm: true, tokenizer });
  const tokens = lexer.lex(source);
  return tokens.some((token) => token.type === "def")
    ? { ...tokens.links }
    : null;
}
