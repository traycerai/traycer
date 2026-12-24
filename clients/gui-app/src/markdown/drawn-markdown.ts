import { createLexSession } from "@tailmark/core";
import { remarkDisableIndentedCode } from "@tailmark/react";
import type { Element, Root } from "hast";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import {
  AGENT_REFERENCE_REHYPE_PLUGINS,
  PRODUCT_REHYPE_PLUGINS,
} from "./plugins/product-rehype-plugins";
import { TRAYCER_AGENT_TAG } from "./plugins/const";
import { extractTextContent } from "./plugins/hast-utils";
import { extendAssistantImageSanitizeSchema } from "./plugins/rehype-sanitize-schema";
import { isUuidReferenceCandidate } from "./plugins/rehype-traycer-agent-references";

/**
 * A reply's Markdown parsed as `AgentReferenceMarkdown` draws it, for readers
 * of a reply that may have no DOM to read: the transcript mounts only the rows
 * on screen.
 *
 * It follows the render step by step so the two agree: Tailmark lexes the
 * Markdown into top-level blocks and parses each on its own (remark with GFM
 * and indented code disabled, rehype-raw, the product plugins and the
 * agent-reference ones, then the assistant sanitize schema).
 */

// `StreamingMarkdown`'s per-block parse as `TraycerMarkdown` configures it.
const BLOCK_PROCESSOR = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkDisableIndentedCode)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(PRODUCT_REHYPE_PLUGINS)
  .use(AGENT_REFERENCE_REHYPE_PLUGINS)
  .use(rehypeSanitize, extendAssistantImageSanitizeSchema(defaultSchema))
  .freeze();

/**
 * The source of each top-level block. Each is drawn as its own document: a
 * reference definition in one block does not resolve a link in another.
 */
export function drawnMarkdownBlocks(markdown: string): ReadonlyArray<string> {
  return createLexSession()
    .update(markdown)
    .blocks.map((block) => block.raw);
}

/** One of {@link drawnMarkdownBlocks} as the tree its elements are drawn from. */
export function drawnMarkdownTree(block: string): Root {
  return BLOCK_PROCESSOR.runSync(BLOCK_PROCESSOR.parse(block));
}

export type AgentReferenceDisplay = "text" | "code";

/** The label a reference chip shows, or `null` when drawn as written. */
export type AgentLabelResolver = (
  referenceId: string,
  display: AgentReferenceDisplay,
) => string | null;

/** What the chips in a reply say, for a reader that has no chip to read. */
export interface ReferenceChipLabels {
  /** An id's chip (`AgentReferenceChip`). */
  readonly ofReference: AgentLabelResolver;
  /**
   * A `<traycer-chat>` tag's chip (`TraycerChatReference`), `null` while no
   * title is known for the chat and the chip shows the text inside the tag.
   */
  readonly ofChat: (taskId: string, chatId: string) => string | null;
}

/**
 * The id `element` is drawn as a chip for, in prose or in inline code, as
 * `AgentReferenceMarkdown` draws one; `null` for any other element.
 */
export function agentReferenceOf(element: Element): {
  readonly referenceId: string;
  readonly display: AgentReferenceDisplay;
} | null {
  const { properties, tagName } = element;
  if (tagName === TRAYCER_AGENT_TAG) {
    const id = properties["data-agent-id"];
    if (typeof id !== "string") return null;
    return {
      referenceId: id,
      display: properties["data-display"] === "code" ? "code" : "text",
    };
  }
  if (tagName !== "code" || properties.className !== undefined) return null;
  const text = extractTextContent(element.children).trim();
  return isUuidReferenceCandidate(text)
    ? { referenceId: text, display: "code" }
    : null;
}
