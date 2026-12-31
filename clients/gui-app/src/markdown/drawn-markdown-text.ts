import type { Element, ElementContent, Root, RootContent } from "hast";
import { SearchableLines } from "@/lib/find-engine/searchable-text";
import { UNNAMED_AGENT_LABEL } from "./components/agent-chip-label";
import { artifactReferenceLabel } from "./components/artifact-reference-label";
import {
  agentReferenceOf,
  drawnMarkdownBlocks,
  drawnMarkdownTree,
  type ReferenceChipLabels,
} from "./drawn-markdown";
import { PARAGRAPH_TAGS } from "./paragraph-tags";
import {
  TRAYCER_ARTIFACT_PATH_TAG,
  TRAYCER_CHAT_TAG,
  TRAYCER_MERMAID_TAG,
  TRAYCER_WIREFRAME_TAG,
} from "./plugins/const";
import { extractTextContent } from "./plugins/hast-utils";

const OWN_LINE_TAGS: ReadonlySet<string> = new Set(PARAGRAPH_TAGS);

/** A block's text, or its tree where a chip in it shows a title, which can change. */
type DrawnBlock = string | Root;

/**
 * The words a reader sees of the Markdown one chat has loaded, as the lines
 * chat find counts matches in (`searchable-text.ts`).
 *
 * Parsing that much at once would hold up the window, so a block is parsed only
 * when a search may match in it, and only once. What a search no longer comes
 * across is let go.
 */
export class DrawnMarkdownTexts {
  private readonly blocks = new KeptAnswers<ReadonlyArray<string>>();
  private readonly drawn = new KeptAnswers<DrawnBlock>();

  /** The reader for one search; a block that cannot match `query` is left out. */
  forSearch(
    query: string,
    labels: ReferenceChipLabels,
  ): (markdown: string) => string {
    this.blocks.startSearch();
    this.drawn.startSearch();
    const words = wordsOf(query);
    const textOf = (block: string): string => {
      const drawn = mayHoldWords(block, words)
        ? this.drawn.get(block, () => drawnBlock(block, labels))
        : (this.drawn.held(block) ?? "");
      return typeof drawn === "string" ? drawn : treeText(drawn, labels);
    };
    return (markdown) =>
      this.blocks
        .get(markdown, () => drawnMarkdownBlocks(markdown))
        .map(textOf)
        .filter((text) => text.length > 0)
        .join("\n");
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

/** Marks that can stand inside a word without being drawn: `part**ly** bold`. */
const MARKS = /[*_~`\\[\]]/g;

function wordsOf(text: string): ReadonlyArray<string> {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * HTML, a character reference, a footnote, the start of an id, or a link that
 * ends inside a word (`[plug-in](url)s`): drawn as something other than its
 * source.
 */
const DRAWN_OTHERWISE = /[<&]|\[\^|[0-9a-f]{8}|[)\]][*_~`]*[\p{L}\p{N}]/iu;

/**
 * Whether the drawn text of `block` can hold every one of `words`. A block
 * drawn otherwise than its source is always read.
 */
function mayHoldWords(block: string, words: ReadonlyArray<string>): boolean {
  if (DRAWN_OTHERWISE.test(block)) return true;
  const source = block.replace(MARKS, "").toLowerCase();
  return words.every((word) => source.includes(word));
}

function drawnBlock(block: string, labels: ReferenceChipLabels): DrawnBlock {
  const tree = drawnMarkdownTree(block);
  return showsTitle(tree.children) ? tree : treeText(tree, labels);
}

function showsTitle(
  nodes: ReadonlyArray<RootContent | ElementContent>,
): boolean {
  return nodes.some(
    (node) =>
      node.type === "element" &&
      (node.tagName === TRAYCER_CHAT_TAG ||
        agentReferenceOf(node) !== null ||
        showsTitle(node.children)),
  );
}

function treeText(tree: Root, labels: ReferenceChipLabels): string {
  const lines = new SearchableLines();
  addNodes(tree.children, labels, lines);
  return lines.text();
}

function addNodes(
  nodes: ReadonlyArray<RootContent | ElementContent>,
  labels: ReferenceChipLabels,
  lines: SearchableLines,
): void {
  for (const node of nodes) {
    if (node.type === "text") lines.add(node.value);
    if (node.type === "element") addElement(node, labels, lines);
  }
}

function addElement(
  element: Element,
  labels: ReferenceChipLabels,
  lines: SearchableLines,
): void {
  const reference = agentReferenceOf(element);
  if (reference !== null) {
    const { display, referenceId } = reference;
    lines.add(labels.ofReference(referenceId, display) ?? referenceId);
    return;
  }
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
    case TRAYCER_ARTIFACT_PATH_TAG:
      lines.add(
        artifactReferenceLabel(
          textProperty(element, "data-artifact-path") ?? "",
          extractTextContent(element.children),
        ),
      );
      return;
    case TRAYCER_CHAT_TAG:
      lines.add(chatChipText(element, labels));
      return;
    // A picture's description is not on screen.
    case "img":
    case "input":
      lines.endLine();
      return;
  }
  if (isForScreenReadersOnly(element)) return;
  const ownLine = OWN_LINE_TAGS.has(element.tagName);
  if (ownLine) lines.endLine();
  addNodes(element.children, labels, lines);
  if (ownLine) lines.endLine();
}

/** A chat's chip shows the chat's title in place of the text inside the tag. */
function chatChipText(element: Element, labels: ReferenceChipLabels): string {
  const taskId = textProperty(element, "data-epic-id");
  const chatId = textProperty(element, "data-chat-id");
  const title =
    taskId === null || chatId === null ? null : labels.ofChat(taskId, chatId);
  if (title !== null) return title;
  const written = extractTextContent(element.children);
  return written.trim().length === 0 ? UNNAMED_AGENT_LABEL : written;
}

function textProperty(element: Element, name: string): string | null {
  const value = element.properties[name];
  return typeof value === "string" ? value : null;
}

/** The source of a fence drawn as a block, as `rehypePromoteFence` carries it. */
function fenceSource(element: Element): string {
  return decodeURIComponent(textProperty(element, "data-code") ?? "");
}

/** The "Footnotes" heading the parser adds. */
function isForScreenReadersOnly(element: Element): boolean {
  const { className } = element.properties;
  return Array.isArray(className) && className.includes("sr-only");
}
