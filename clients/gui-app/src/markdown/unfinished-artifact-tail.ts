import { createLexSession } from "@tailmark/core";
import { remarkDisableIndentedCode } from "@tailmark/react";
import type { Element } from "hast";
import { createContext } from "react";
import rehypeRaw from "rehype-raw";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { TRAYCER_ARTIFACT_PATH_TAG } from "./plugins/const";
import { extractTextContent } from "./plugins/hast-utils";
import {
  rehypeTraycerArtifactReferences,
  type TrailingArtifactPathKind,
} from "./plugins/rehype-traycer-artifact-references";

/**
 * Identifies the open trailing artifact reference of the final streaming block
 * (`"<kind>:<blockSignature>"`), or `null` when the body is not streaming or
 * the final block's trailing artifact reference is already terminated.
 *
 * Decided structurally through Tailmark's lexer and the real markdown/rehype
 * pipeline rather than raw-text token matching, so compact GFM table cells,
 * unclosed single or multi-backtick code spans, escaped punctuation, HTML
 * entities, and literal filename `~` all agree with the rendered HAST tree.
 * Kept `null` on all other frames so settled blocks bail via `Object.is`.
 */
export const UnfinishedArtifactTailContext = createContext<string | null>(null);

const TAIL_BLOCK_PROCESSOR = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkDisableIndentedCode)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeTraycerArtifactReferences)
  .freeze();

type TrailingReferenceSnapshot = {
  readonly blockId: number;
  readonly kind: TrailingArtifactPathKind;
  readonly blockSignature: string;
  readonly path: string;
  readonly written: string;
};

export function matchesUnfinishedArtifactTail(
  unfinishedTail: string | null,
  kind: TrailingArtifactPathKind,
  blockSignature: string,
): boolean {
  if (unfinishedTail === null) return false;
  const separator = unfinishedTail.indexOf(":");
  if (separator < 0) return false;
  return unfinishedTail.slice(separator + 1) === `${kind}:${blockSignature}`;
}

export function unfinishedArtifactTailOf(
  markdown: string,
  isStreaming: boolean,
): string | null {
  if (!isStreaming || markdown.length === 0) return null;
  if (!tailAfterLastBlankLine(markdown).includes("artifacts")) return null;

  const current = parseUnstableFinalBlockReference(markdown, true);
  if (current === null) return null;

  // An artifact path at the deepest last leaf of the final unstable block is
  // still unfinished iff appending one ordinary filename character extends that
  // same trailing reference rather than landing outside or after it.
  const probed = parseUnstableFinalBlockReference(`${markdown}a`, false);
  if (
    probed === null ||
    probed.kind !== current.kind ||
    (probed.written === current.written && probed.path === current.path)
  ) {
    return null;
  }
  return `${current.blockId}:${current.kind}:${current.blockSignature}`;
}

function tailAfterLastBlankLine(markdown: string): string {
  let start = 0;
  for (const match of markdown.matchAll(/\r?\n[\t ]*\r?\n/gu)) {
    start = match.index + match[0].length;
  }
  return markdown.slice(start);
}

function parseUnstableFinalBlockReference(
  markdown: string,
  requireUnstable: boolean,
): TrailingReferenceSnapshot | null {
  const lexed = createLexSession().update(markdown);
  const lastBlock = lexed.blocks.at(-1);
  if (lastBlock === undefined) return null;
  if (requireUnstable && lastBlock.id < lexed.stableCount) return null;
  if (!lastBlock.raw.includes("artifacts")) return null;
  const tree = TAIL_BLOCK_PROCESSOR.runSync(
    TAIL_BLOCK_PROCESSOR.parse(lastBlock.raw),
  );
  let found: TrailingReferenceSnapshot | null = null;
  visit(tree, "element", (node: Element) => {
    if (node.tagName !== TRAYCER_ARTIFACT_PATH_TAG) return;
    const kind = node.properties["data-trailing-path"];
    const blockSignature = node.properties["data-trailing-block"];
    const path = node.properties["data-artifact-path"];
    if (
      (kind === "bare" || kind === "code") &&
      typeof blockSignature === "string" &&
      typeof path === "string"
    ) {
      found = {
        blockId: lastBlock.id,
        kind,
        blockSignature,
        path,
        written: extractTextContent(node.children),
      };
    }
  });
  return found;
}
