import type { Element, ElementContent, Root, RootContent } from "hast";
import { drawnMarkdownBlocks, drawnMarkdownTree } from "./drawn-markdown";
import { PARAGRAPH_TAGS } from "./paragraph-tags";
import {
  TRAYCER_AGENT_TAG,
  TRAYCER_MERMAID_TAG,
  TRAYCER_WIREFRAME_TAG,
} from "./plugins/const";
import { isUuidReferenceCandidate } from "./plugins/rehype-traycer-agent-references";
import { parseTraycerNextStepsMarkdown } from "./traycer-next-steps";

export type AgentReferenceDisplay = "text" | "code";

/** The label a reference chip shows, or `null` when drawn as written. */
export type AgentLabelResolver = (
  referenceId: string,
  display: AgentReferenceDisplay,
) => string | null;

/**
 * A reply's paragraphs, projected from its markdown for a row that does not
 * draw the reply itself - the stopped-boundary row, whose reply sits on
 * earlier rows of the turn that the virtualized transcript may not have
 * mounted. Every other row reads its own rendered DOM
 * (`spokenParagraphsFromRenderedReply`).
 *
 * It follows the render step by step so the two agree: `TextSegment` splits
 * next-step blocks out with `parseTraycerNextStepsMarkdown` and shows their
 * prose and option labels; each markdown part is parsed as it is drawn
 * (`drawn-markdown.ts`); an agent or role reference reads the chip's label, or
 * the id as written when it resolves to nothing. Code blocks, diagrams and
 * images are not read; raw HTML reads whatever the sanitized render keeps, and
 * a closed `<details>` only its summary.
 */
export function spokenParagraphsFromReplyMarkdown(
  markdowns: ReadonlyArray<string>,
  resolveAgentLabel: AgentLabelResolver,
): string[] {
  return markdowns.flatMap((markdown) =>
    parseTraycerNextStepsMarkdown(markdown, false).flatMap((part) =>
      part.kind === "markdown"
        ? spokenMarkdown(part.markdown, resolveAgentLabel)
        : [
            ...spokenMarkdown(part.prose, resolveAgentLabel),
            ...part.options.map((option) => option.prompt),
          ],
    ),
  );
}

const SKIPPED_ELEMENTS: ReadonlySet<string> = new Set([
  "img",
  "pre",
  TRAYCER_MERMAID_TAG,
  TRAYCER_WIREFRAME_TAG,
]);

const BLOCK_ELEMENTS: ReadonlySet<string> = new Set(PARAGRAPH_TAGS);

function spokenMarkdown(
  markdown: string,
  resolveAgentLabel: AgentLabelResolver,
): string[] {
  if (markdown.length === 0) return [];
  return drawnMarkdownBlocks(markdown).flatMap((block) =>
    spokenParagraphs(drawnMarkdownTree(block), resolveAgentLabel),
  );
}

function textOf(nodes: ReadonlyArray<RootContent | ElementContent>): string {
  return nodes
    .map((node) => {
      if (node.type === "text") return node.value;
      if (node.type === "element") return textOf(node.children);
      return "";
    })
    .join("");
}

function spokenParagraphs(
  tree: Root,
  resolveAgentLabel: AgentLabelResolver,
): string[] {
  const paragraphs: string[] = [];
  let current = "";
  const flush = (): void => {
    const paragraph = current.replace(/\s+/g, " ").trim();
    if (paragraph.length > 0) paragraphs.push(paragraph);
    current = "";
  };
  const walk = (nodes: ReadonlyArray<RootContent | ElementContent>): void => {
    for (const node of nodes) {
      if (node.type === "text") {
        current += node.value;
        continue;
      }
      if (node.type !== "element") continue;
      if (SKIPPED_ELEMENTS.has(node.tagName)) continue;
      if (node.tagName === "br") {
        current += " ";
        continue;
      }
      // The chip in place of an id-shaped token, as `AgentReferenceMarkdown`
      // draws it for a reference in prose and for one in inline code.
      const reference = agentReference(node.tagName, node.properties, node);
      if (reference !== null) {
        current +=
          resolveAgentLabel(reference.referenceId, reference.display) ??
          reference.referenceId;
        continue;
      }
      const block = BLOCK_ELEMENTS.has(node.tagName);
      if (block) flush();
      walk(shownChildren(node));
      if (block) flush();
    }
  };
  walk(tree.children);
  flush();
  return paragraphs;
}

/**
 * The children the render shows: a `<details>` written without `open` shows
 * only its summary. The rows this path stands in for may be unmounted, and a
 * toggle there does not survive it, so the written state is what they draw.
 * React decides `open` by truthiness, so a written value such as "false"
 * still opens it; absent or false keeps it closed.
 */
function shownChildren(node: Element): ReadonlyArray<ElementContent> {
  if (node.tagName !== "details" || Boolean(node.properties.open)) {
    return node.children;
  }
  const summary = node.children.find(
    (child) => child.type === "element" && child.tagName === "summary",
  );
  return summary === undefined ? [] : [summary];
}

function agentReference(
  tagName: string,
  properties: Readonly<Record<string, unknown>>,
  node: { readonly children: ReadonlyArray<ElementContent> },
): {
  readonly referenceId: string;
  readonly display: AgentReferenceDisplay;
} | null {
  if (tagName === TRAYCER_AGENT_TAG) {
    const id = properties["data-agent-id"];
    if (typeof id !== "string") return null;
    const display: AgentReferenceDisplay =
      properties["data-display"] === "code" ? "code" : "text";
    return { referenceId: id, display };
  }
  if (tagName !== "code" || properties.className !== undefined) return null;
  const text = textOf(node.children).trim();
  return isUuidReferenceCandidate(text)
    ? { referenceId: text, display: "code" }
    : null;
}
