import {
  html,
  Parser,
  Tokenizer,
  type Token,
  type TreeAdapter,
  type TreeAdapterTypeMap,
} from "parse5";
import { asciiLower, isHtmlSpace, readAttributes } from "./parse";
import type {
  HtmlAttribute,
  HtmlCommentNode,
  HtmlElement,
  HtmlSourceDocument,
  HtmlTextNode,
  SourceRange,
} from "./types";

type Location = Token.ElementLocation;

// A text past one of these is not read at all. Each is far above real pages.
const MAX_ELEMENTS = 100_000;
/** Chromium doesn't nest a page deeper either. */
const MAX_OPEN_ELEMENTS = 512;
const MAX_ATTRIBUTES_OF_A_TAG = 256;

/** Ends the parser's reading. It never leaves this file. */
class TreeTooLarge extends Error {}

// HTML tree construction can synthesize these without an authored start tag.
// Other source-less elements must be tied to a formatting origin before edits.
const IMPLIED_TAGS = new Set([
  "html",
  "head",
  "body",
  "p",
  "br",
  "colgroup",
  "tbody",
  "tr",
]);
const VOID_TAGS = new Set([
  "area",
  "base",
  "basefont",
  "bgsound",
  "br",
  "col",
  "embed",
  "frame",
  "hr",
  "img",
  "input",
  "keygen",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const RAW_TAGS = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
]);
/** Only these can be reconstructed from an earlier start tag. */
const FORMATTING_TAGS = new Set([
  "a",
  "b",
  "big",
  "code",
  "em",
  "font",
  "i",
  "nobr",
  "s",
  "small",
  "strike",
  "strong",
  "tt",
  "u",
]);

/** What all elements of one tag have in common, stored once per tree. */
interface TagFacts {
  source: TreeSource;
  /** The parser's spelling, for example foreignObject. */
  parsedName: string;
  tagName: string;
  namespaceURI: html.NS;
  isVoid: boolean;
  isRawText: boolean;
  isFormatting: boolean;
}

/** One text and the attribute whose value every element keeps. */
interface TreeSource {
  text: string;
  /** Length of a BOM, which the parser never sees. */
  offset: number;
  keptAttribute: string;
}

const NO_CHILDREN: SourceChild[] = [];

class ParentNode {
  owner: ParentNode | null = null;
  childNodes: SourceChild[] = NO_CHILDREN;

  append(node: SourceChild): void {
    node.owner = this;
    // Most elements have one child. An array literal stays that small.
    if (this.childNodes.length === 0) this.childNodes = [node];
    else this.childNodes.push(node);
  }
}

class TemplateContent extends ParentNode {
  template: SourceElement | null = null;
}

function parentElement(owner: ParentNode | null): HtmlElement | null {
  if (owner instanceof TemplateContent) return owner.template;
  return owner instanceof SourceElement ? owner : null;
}

/**
 * An element is only its offsets. Ranges and attributes are read from the
 * source on demand, so a large board doesn't need them all in memory.
 */
class SourceElement extends ParentNode implements HtmlElement {
  isUniqueSource = false;
  start = -1;
  startEnd = -1;
  endStart = -1;
  endEnd = -1;
  /** The parser's list, kept only while the parser can still ask for it. */
  parsedAttributes: Token.Attribute[] | null;
  /** The first element made from the same start tag, for a formatting tag. */
  origin: SourceElement = this;

  constructor(
    readonly tag: TagFacts,
    attributes: Token.Attribute[],
    public keptValue: string | null,
  ) {
    super();
    this.parsedAttributes = attributes;
  }

  get kind(): "element" {
    return "element";
  }

  get parent(): HtmlElement | null {
    return parentElement(this.owner);
  }

  get tagName(): string {
    return this.tag.tagName;
  }

  get namespaceURI(): string {
    return this.tag.namespaceURI;
  }

  get isVoid(): boolean {
    return this.tag.isVoid;
  }

  get isRawText(): boolean {
    return this.tag.isRawText;
  }

  get effectiveTid(): string | null {
    return this.keptValue;
  }

  get children(): SourceChild[] {
    return this.childNodes;
  }

  get startTag(): SourceRange | null {
    return this.start < 0 ? null : { start: this.start, end: this.startEnd };
  }

  get endTag(): SourceRange | null {
    return this.endStart < 0
      ? null
      : { start: this.endStart, end: this.endEnd };
  }

  get tagNameRange(): SourceRange | null {
    if (this.start < 0) return null;
    const { text } = this.tag.source;
    let end = this.start + 1;
    while (
      end < this.startEnd &&
      !isHtmlSpace(text.charAt(end)) &&
      !"/>".includes(text.charAt(end))
    )
      end++;
    return { start: this.start + 1, end };
  }

  get attrs(): HtmlAttribute[] {
    const name = this.tagNameRange;
    return name === null
      ? []
      : readAttributes(this.tag.source.text, name.end, this.startEnd);
  }

  /** The parser's list again, for a formatting tag that is already closed. */
  attributesForParser(): Token.Attribute[] {
    if (this.parsedAttributes !== null) return this.parsedAttributes;
    const list = new Map<string, Token.Attribute>();
    for (const attr of this.origin.attrs) {
      const name = attr.name.replaceAll("\0", "\ufffd");
      if (!list.has(name)) list.set(name, { name, value: attr.value });
    }
    return [...list.values()];
  }
}

/** A template's children are in its content. */
class TemplateElement extends SourceElement {
  content: ParentNode = this;

  override get children(): SourceChild[] {
    return this.content.childNodes;
  }
}

class SourceText implements HtmlTextNode {
  owner: ParentNode | null = null;
  start = -1;
  end = -1;
  /** The text, only when it differs from the source at this range. */
  private decoded: string | null = null;

  constructor(private readonly source: TreeSource) {}

  get kind(): "text" {
    return "text";
  }

  get parent(): HtmlElement | null {
    return parentElement(this.owner);
  }

  get value(): string {
    return this.decoded ?? this.source.text.slice(this.start, this.end);
  }

  get range(): SourceRange {
    return { start: this.start, end: this.end };
  }

  place(start: number): void {
    this.start = start;
    this.end = start;
  }

  extend(added: string, end: number): void {
    if (this.decoded !== null) this.decoded += added;
    else if (
      end - this.end !== added.length ||
      !this.source.text.startsWith(added, this.end)
    )
      this.decoded = this.value + added;
    this.end = end;
  }
}

class SourceComment implements HtmlCommentNode {
  owner: ParentNode | null = null;
  start = -1;
  end = -1;

  get kind(): "comment" {
    return "comment";
  }

  get parent(): HtmlElement | null {
    return parentElement(this.owner);
  }

  get range(): SourceRange {
    return { start: this.start, end: this.end };
  }
}

type SourceChild = SourceElement | SourceText | SourceComment;

type SourceTreeTypes = TreeAdapterTypeMap<
  ParentNode | SourceChild,
  ParentNode,
  SourceChild,
  ParentNode,
  ParentNode,
  SourceElement,
  SourceComment,
  SourceText,
  TemplateElement,
  never
>;

/** The parser asks only whether a node has a place, and whether it is closed. */
const PLACED: Location = {
  startLine: 0,
  startCol: 0,
  startOffset: 0,
  endLine: 0,
  endCol: 0,
  endOffset: 0,
};
const CLOSED: Location = { ...PLACED, endTag: PLACED };

function qualifiedName(attr: Token.Attribute): string {
  return asciiLower(attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name);
}

/** Builds the compact tree while parse5 reads the text. */
class SourceTreeAdapter implements TreeAdapter<SourceTreeTypes> {
  private readonly tags = new Map<html.NS, Map<string, TagFacts>>();
  /** Lives only as long as the parser holds the start tag. */
  private readonly origins = new WeakMap<Token.Attribute[], SourceElement>();
  private mode = html.DOCUMENT_MODE.NO_QUIRKS;
  /** Text the parser just inserted, before it says where that text ends. */
  private inserted = "";
  private elementCount = 0;
  private openCount = 0;

  constructor(private readonly source: TreeSource) {}

  createDocument(): ParentNode {
    return new ParentNode();
  }

  /** The parser makes a fragment only for a template. */
  createDocumentFragment(): ParentNode {
    return new TemplateContent();
  }

  createElement(
    name: string,
    namespaceURI: html.NS,
    attributes: Token.Attribute[],
  ): SourceElement {
    if (++this.elementCount > MAX_ELEMENTS) throw new TreeTooLarge();
    const tag = this.tagFacts(name, namespaceURI);
    const kept = this.keptValue(attributes);
    const element =
      name === "template" && namespaceURI === html.NS.HTML
        ? new TemplateElement(tag, attributes, kept)
        : new SourceElement(tag, attributes, kept);
    // parse5 8 reuses the start tag's attribute list when it reconstructs a
    // formatting element. Such a copy may have no location at all; this
    // identity connects it back to the authored start tag.
    if (tag.isFormatting) {
      const origin = this.origins.get(attributes);
      if (origin) element.origin = origin;
      else this.origins.set(attributes, element);
    }
    return element;
  }

  private tagFacts(parsedName: string, namespaceURI: html.NS): TagFacts {
    let names = this.tags.get(namespaceURI);
    if (!names) {
      names = new Map();
      this.tags.set(namespaceURI, names);
    }
    let tag = names.get(parsedName);
    if (!tag) {
      const tagName = asciiLower(parsedName);
      const isHtml = namespaceURI === html.NS.HTML;
      tag = {
        source: this.source,
        parsedName,
        tagName,
        namespaceURI,
        isVoid: isHtml && VOID_TAGS.has(tagName),
        isRawText:
          RAW_TAGS.has(tagName) &&
          (isHtml || tagName === "script" || tagName === "style"),
        isFormatting: isHtml && FORMATTING_TAGS.has(tagName),
      };
      names.set(parsedName, tag);
    }
    return tag;
  }

  private keptValue(attributes: Token.Attribute[]): string | null {
    for (const attr of attributes) {
      if (qualifiedName(attr) !== this.source.keptAttribute) continue;
      flatten(attr.value);
      return attr.value;
    }
    return null;
  }

  createCommentNode(): SourceComment {
    return new SourceComment();
  }

  createTextNode(value: string): SourceText {
    this.inserted = value;
    return new SourceText(this.source);
  }

  appendChild(parent: ParentNode, node: SourceChild): void {
    parent.append(node);
  }

  insertBefore(
    parent: ParentNode,
    node: SourceChild,
    reference: SourceChild,
  ): void {
    // What the parser refers to here and below is at or near the end.
    parent.childNodes.splice(parent.childNodes.lastIndexOf(reference), 0, node);
    node.owner = parent;
  }

  insertText(parent: ParentNode, text: string): void {
    const last = parent.childNodes.at(-1);
    if (last?.kind === "text") this.inserted = text;
    else parent.append(this.createTextNode(text));
  }

  insertTextBefore(
    parent: ParentNode,
    text: string,
    reference: SourceChild,
  ): void {
    const previous =
      parent.childNodes[parent.childNodes.lastIndexOf(reference) - 1];
    if (previous?.kind === "text") this.inserted = text;
    else this.insertBefore(parent, this.createTextNode(text), reference);
  }

  detachNode(node: SourceChild): void {
    if (!node.owner) return;
    const siblings = node.owner.childNodes;
    siblings.splice(siblings.lastIndexOf(node), 1);
    node.owner = null;
  }

  adoptAttributes(
    recipient: SourceElement,
    attributes: Token.Attribute[],
  ): void {
    recipient.keptValue ??= this.keptValue(attributes);
  }

  setTemplateContent(template: TemplateElement, content: ParentNode): void {
    template.content = content;
    if (content instanceof TemplateContent) content.template = template;
  }

  getTemplateContent(template: TemplateElement): ParentNode {
    return template.content;
  }

  setNodeSourceCodeLocation(
    node: ParentNode | SourceChild,
    location: Location | null,
  ): void {
    if (location === null) return;
    const { offset } = this.source;
    if (node instanceof SourceElement) {
      node.start = location.startOffset + offset;
      node.startEnd = location.endOffset + offset;
    } else if (node instanceof SourceText) {
      node.place(location.startOffset + offset);
      node.extend(this.inserted, location.endOffset + offset);
    } else if (node instanceof SourceComment) {
      node.start = location.startOffset + offset;
      node.end = location.endOffset + offset;
    }
  }

  updateNodeSourceCodeLocation(
    node: ParentNode | SourceChild,
    location: Partial<Location>,
  ): void {
    const { offset } = this.source;
    if (node instanceof SourceElement) {
      if (!location.endTag) return;
      node.endStart = location.endTag.startOffset + offset;
      node.endEnd = location.endTag.endOffset + offset;
    } else if (node instanceof SourceText && location.endOffset !== undefined)
      node.extend(this.inserted, location.endOffset + offset);
  }

  getNodeSourceCodeLocation(node: ParentNode | SourceChild): Location | null {
    if (node instanceof SourceText || node instanceof SourceElement) {
      if (node.start < 0) return null;
      return node.kind === "element" && node.endStart >= 0 ? CLOSED : PLACED;
    }
    return null;
  }

  onItemPush(): void {
    if (++this.openCount > MAX_OPEN_ELEMENTS) throw new TreeTooLarge();
  }

  onItemPop(element: SourceElement): void {
    this.openCount--;
    element.parsedAttributes = null;
    // A list that grew has room for 17 or more. A copy has room for its items.
    if (element.childNodes.length > 1)
      element.childNodes = element.childNodes.slice();
  }

  getAttrList(element: SourceElement): Token.Attribute[] {
    return element.attributesForParser();
  }

  getChildNodes(parent: ParentNode): SourceChild[] {
    return parent.childNodes;
  }

  getFirstChild(parent: ParentNode): SourceChild | null {
    return parent.childNodes[0] ?? null;
  }

  getParentNode(node: ParentNode | SourceChild): ParentNode | null {
    return node.owner;
  }

  getTagName(element: SourceElement): string {
    return element.tag.parsedName;
  }

  getNamespaceURI(element: SourceElement): html.NS {
    return element.tag.namespaceURI;
  }

  getDocumentMode(): html.DOCUMENT_MODE {
    return this.mode;
  }

  setDocumentMode(_document: ParentNode, mode: html.DOCUMENT_MODE): void {
    this.mode = mode;
  }

  /** Doctypes stay in the source; the tree has no node for one. */
  setDocumentType(): void {}

  isDocumentTypeNode(_node: ParentNode | SourceChild): _node is never {
    return false;
  }

  isElementNode(node: ParentNode | SourceChild): node is SourceElement {
    return node instanceof SourceElement;
  }

  isTextNode(node: ParentNode | SourceChild): node is SourceText {
    return node instanceof SourceText;
  }

  isCommentNode(node: ParentNode | SourceChild): node is SourceComment {
    return node instanceof SourceComment;
  }

  getTextNodeContent(node: SourceText): string {
    return node.value;
  }

  // The parser never asks for these; only a serializer would.
  getCommentNodeContent(): string {
    return "";
  }

  getDocumentTypeNodeName(): string {
    return "";
  }

  getDocumentTypeNodePublicId(): string {
    return "";
  }

  getDocumentTypeNodeSystemId(): string {
    return "";
  }
}

/**
 * parse5 builds every value one character at a time. Until something reads such
 * a string, V8 keeps about 32 bytes for each of its characters.
 */
function flatten(value: string): void {
  value.charCodeAt(0);
}

const PIECE_LENGTH = 1 << 20;

/** Reads a text in pieces, so one long inline image stays small in memory. */
class PieceTokenizer extends Tokenizer {
  read(text: string): void {
    // Cut only inside an unbroken run, as in base64. No character reference,
    // line break, surrogate pair or keyword can be split there.
    const run = /[A-Za-z0-9+/%]{64}/g;
    let start = 0;
    while (text.length - start > PIECE_LENGTH) {
      run.lastIndex = start + PIECE_LENGTH;
      if (!run.test(text)) break;
      this.write(text.slice(start, run.lastIndex), false);
      flatten(this.currentAttr.value);
      if (this.currentToken && "data" in this.currentToken)
        flatten(this.currentToken.data);
      if (this.currentCharacterToken) flatten(this.currentCharacterToken.chars);
      start = run.lastIndex;
    }
    this.write(text.slice(start), true);
  }

  /** The parser compares each new name with all names before it. */
  protected override _leaveAttrName(): void {
    super._leaveAttrName();
    const token = this.currentToken;
    if (
      token &&
      "attrs" in token &&
      token.attrs.length > MAX_ATTRIBUTES_OF_A_TAG
    )
      throw new TreeTooLarge();
  }
}

/** Null for a tree that is too large. */
function parseSourceTree(
  text: string,
  keptAttribute: string,
): SourceChild[] | null {
  // A UTF-8 document decoder consumes its BOM before HTML tokenization. parse5
  // accepts strings, so consume it ourselves and translate every range back.
  const offset = text.startsWith("\ufeff") ? 1 : 0;
  const parser = new Parser<SourceTreeTypes>({
    sourceCodeLocationInfo: true,
    treeAdapter: new SourceTreeAdapter({ text, offset, keptAttribute }),
  });
  const tokenizer = new PieceTokenizer(parser.options, parser);
  parser.tokenizer = tokenizer;
  try {
    tokenizer.read(text.slice(offset));
  } catch (error) {
    if (error instanceof TreeTooLarge) return null;
    throw error;
  }
  return parser.document.childNodes;
}

export interface HtmlReading {
  document: { children: SourceChild[]; elements: SourceElement[] };
  /** Authored origins of reconstructed elements without a start range. */
  cloneOrigins: Map<HtmlElement, number>;
  hasUnresolvedOrigins: boolean;
  /** Whether the text was not read, because its tree is too large. */
  tooLarge: boolean;
}

/** Parse the browser's tree without serializing or normalizing the source. */
export function parseHtmlSource(text: string): HtmlSourceDocument {
  return readHtml(text, "data-tid").document;
}

/** `keptAttribute` is the one whose browser-effective value each element has. */
export function readHtml(text: string, keptAttribute: string): HtmlReading {
  const children = parseSourceTree(text, keptAttribute);
  if (children === null)
    return {
      document: { children: [], elements: [] },
      cloneOrigins: new Map(),
      hasUnresolvedOrigins: true,
      tooLarge: true,
    };
  const elements: SourceElement[] = [];
  const pending = [children];
  while (pending.length) {
    const nodes = pending.pop();
    if (!nodes) break;
    for (const node of nodes) {
      if (node.kind !== "element") continue;
      elements.push(node);
      pending.push(node.children);
    }
  }
  elements.sort(
    (a, b) =>
      (a.start < 0 ? Infinity : a.start) - (b.start < 0 ? Infinity : b.start) ||
      0,
  );

  // The elements of a start tag that made more than one, or only copies.
  const copies = new Map<SourceElement, { count: number; placed: boolean }>();
  for (const element of elements)
    if (element.origin !== element)
      copies.set(element.origin, { count: 0, placed: false });
  for (const element of elements) {
    const same = copies.get(element.origin);
    if (!same) continue;
    same.count++;
    same.placed ||= element.start >= 0;
  }
  const cloneOrigins = new Map<HtmlElement, number>();
  let hasUnresolvedOrigins = false;
  for (const [index, element] of elements.entries()) {
    element.isUniqueSource =
      element.start >= 0 &&
      element.start !== elements[index - 1]?.start &&
      element.start !== elements[index + 1]?.start &&
      (copies.get(element.origin)?.count ?? 1) === 1;
    if (element.start >= 0) continue;
    if (copies.get(element.origin)?.placed) {
      cloneOrigins.set(element, element.origin.start);
    } else if (
      element.namespaceURI !== html.NS.HTML ||
      !IMPLIED_TAGS.has(element.tagName)
    ) {
      // A missing authored origin is not interchangeable with an implied
      // structural element. Refuse mutations rather than losing it in the
      // source-multiset comparison.
      hasUnresolvedOrigins = true;
    }
  }
  return {
    document: { children, elements },
    cloneOrigins,
    hasUnresolvedOrigins,
    tooLarge: false,
  };
}
