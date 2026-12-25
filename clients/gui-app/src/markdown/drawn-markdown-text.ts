import type { Element, ElementContent, RootContent } from "hast";
import { SearchableLines } from "@/lib/find-engine/searchable-text";
import { drawnMarkdownBlocks, drawnMarkdownTree } from "./drawn-markdown";
import { PARAGRAPH_TAGS } from "./paragraph-tags";
import {
  TRAYCER_AGENT_TAG,
  TRAYCER_ARTIFACT_PATH_TAG,
  TRAYCER_CHAT_TAG,
  TRAYCER_EPIC_TAG,
  TRAYCER_MERMAID_TAG,
  TRAYCER_SPEC_TAG,
  TRAYCER_TICKET_TAG,
  TRAYCER_WIREFRAME_TAG,
} from "./plugins/const";
import { extractTextContent } from "./plugins/hast-utils";

/** Drawn on a line of their own: paragraphs, and the chips find does not light. */
const OWN_LINE_TAGS: ReadonlySet<string> = new Set([
  ...PARAGRAPH_TAGS,
  TRAYCER_AGENT_TAG,
  TRAYCER_ARTIFACT_PATH_TAG,
  TRAYCER_EPIC_TAG,
  TRAYCER_SPEC_TAG,
  TRAYCER_TICKET_TAG,
]);

/**
 * The words a reader sees of a reply's Markdown, as the lines chat find counts
 * matches in (`searchable-text.ts`).
 */
export function drawnMarkdownText(markdown: string): string {
  return joinLines(drawnMarkdownBlocks(markdown).map(drawnBlockText));
}

/**
 * {@link drawnMarkdownText} for the searches of one chat, over all the Markdown
 * it has loaded. Parsing that much at once would hold up the window, so a
 * block is parsed only when a search may match in it, and only once. What a
 * search no longer comes across is let go.
 */
export class DrawnMarkdownTexts {
  private readonly blocks = new KeptAnswers<ReadonlyArray<string>>();
  private readonly texts = new KeptAnswers<string>();

  /** The reader for one search; a block that cannot match `query` is left out. */
  forSearch(query: string): (markdown: string) => string {
    this.blocks.startSearch();
    this.texts.startSearch();
    const words = wordsOf(query);
    return (markdown) =>
      joinLines(
        this.blocks
          .get(markdown, () => drawnMarkdownBlocks(markdown))
          .map((block) =>
            mayHoldWords(block, words)
              ? this.texts.get(block, () => drawnBlockText(block))
              : (this.texts.held(block) ?? ""),
          ),
      );
  }
}

/** Answers kept from one search to the next, for as long as they are asked for. */
class KeptAnswers<Answer> {
  private earlier: ReadonlyMap<string, Answer> = new Map();
  private current = new Map<string, Answer>();

  startSearch(): void {
    this.earlier = this.current;
    this.current = new Map();
  }

  held(key: string): Answer | undefined {
    const answer = this.current.get(key) ?? this.earlier.get(key);
    if (answer !== undefined) this.current.set(key, answer);
    return answer;
  }

  get(key: string, read: () => Answer): Answer {
    const held = this.held(key);
    if (held !== undefined) return held;
    const answer = read();
    this.current.set(key, answer);
    return answer;
  }
}

function joinLines(texts: ReadonlyArray<string>): string {
  return texts.filter((text) => text.length > 0).join("\n");
}

/** Marks that can stand inside a word without being drawn: `part**ly** bold`. */
const MARKS = /[*_~`\\[\]]/g;

function wordsOf(text: string): ReadonlyArray<string> {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * HTML, a character reference, a footnote, or a link that ends inside a word
 * (`[plug-in](url)s`): drawn as something other than its source.
 */
const DRAWN_OTHERWISE = /[<&]|\[\^|[)\]][*_~`]*[\p{L}\p{N}]/u;

/**
 * Whether the drawn text of `block` can hold every one of `words`. A block
 * drawn otherwise than its source is always read.
 */
function mayHoldWords(block: string, words: ReadonlyArray<string>): boolean {
  if (DRAWN_OTHERWISE.test(block)) return true;
  const source = block.replace(MARKS, "").toLowerCase();
  return words.every((word) => source.includes(word));
}

function drawnBlockText(block: string): string {
  const lines = new SearchableLines();
  addNodes(drawnMarkdownTree(block).children, lines);
  return lines.text();
}

function addNodes(
  nodes: ReadonlyArray<RootContent | ElementContent>,
  lines: SearchableLines,
): void {
  for (const node of nodes) {
    if (node.type === "text") lines.add(node.value);
    if (node.type === "element") addElement(node, lines);
  }
}

function addElement(element: Element, lines: SearchableLines): void {
  switch (element.tagName) {
    case "br":
      lines.add(" ");
      return;
    case "pre":
      lines.addLines(extractTextContent(element.children));
      return;
    case TRAYCER_MERMAID_TAG:
    case TRAYCER_WIREFRAME_TAG:
      lines.addLines(fenceSource(element));
      return;
    // None draws its own words: a chat's chip shows the chat's title in place of
    // the text inside the tag, and a picture's description is not on screen.
    case TRAYCER_CHAT_TAG:
    case "img":
    case "input":
      lines.endLine();
      return;
  }
  if (isForScreenReadersOnly(element)) return;
  const ownLine = OWN_LINE_TAGS.has(element.tagName);
  if (ownLine) lines.endLine();
  addNodes(element.children, lines);
  if (ownLine) lines.endLine();
}

/** The source of a fence drawn as a block, as `rehypePromoteFence` carries it. */
function fenceSource(element: Element): string {
  const code = element.properties["data-code"];
  return typeof code === "string" ? decodeURIComponent(code) : "";
}

/** The "Footnotes" heading the parser adds. */
function isForScreenReadersOnly(element: Element): boolean {
  const { className } = element.properties;
  return Array.isArray(className) && className.includes("sr-only");
}
