import { createLexSession } from "@tailmark/core";
import { remarkDisableIndentedCode } from "@tailmark/react";
import type { Root } from "hast";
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
import { extendAssistantImageSanitizeSchema } from "./plugins/rehype-sanitize-schema";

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
