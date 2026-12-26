import type { Element, Root, Text } from "hast";
import type { Transformer } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { artifactEpicIdFromLinkPath } from "../links/artifact-link-path";
import { classifyHref } from "../links/classify-href";
import { extractTextContent } from "./hast-utils";
import { TRAYCER_ARTIFACT_PATH_TAG } from "./const";

export type TrailingArtifactPathKind = "bare" | "code";

/**
 * Relationship between the raw streaming Markdown tail and the final block's
 * `remend`-repaired source (`block.raw`). `null` means the final block is
 * already terminated at the source tail (for example by trailing whitespace,
 * an open fenced code block, or stripped trailing characters).
 */
export interface StreamingTailCarry {
  /** Whether `rawMarkdown` ends with real whitespace (` `, `\t`, `\r`, `\n`). */
  readonly hasTrailingWhitespace: boolean;
  /** Synthetic closing delimiter characters appended by `remend` at `block.raw` end. */
  readonly syntheticCount: number;
  /** Full width of the unclosed delimiter run at `block.raw` end when `syntheticCount > 0`. */
  readonly closingRun: number;
}

const VOID_VISIBLE_TAGS: ReadonlySet<string> = new Set([
  "br",
  "hr",
  "img",
  "input",
]);

type TrailingLeafScan =
  | {
      readonly kind: "artifact";
      readonly element: Element;
      readonly pathKind: TrailingArtifactPathKind;
    }
  | { readonly kind: "other" }
  | { readonly kind: "empty" };

type TrailingPositionBookkeeping = {
  readonly hasUnclosedMultiBacktick: boolean;
  readonly origins: WeakMap<Element, TrailingArtifactPathKind>;
  readonly startOffsets: WeakMap<Element, number>;
  readonly endOffsets: WeakMap<Element, number>;
};

// `rehype-raw` (`parse5`) emits partial `{ start, end: undefined }` positions
// on text preceding nested lists even though `@types/unist` types `end` as
// required; widen locally so runtime `end?.offset` is safely guarded.
function startOffsetOf(node: Element | Text): number | undefined {
  const position:
    | { readonly start?: { readonly offset?: number } }
    | undefined = node.position;
  return position?.start?.offset;
}

function endOffsetOf(node: Element | Text): number | undefined {
  const position: { readonly end?: { readonly offset?: number } } | undefined =
    node.position;
  return position?.end?.offset;
}

export function computeStreamingTailCarry(
  rawMarkdown: string,
  blockRaw: string,
): StreamingTailCarry | null {
  if (rawMarkdown.length === 0 || blockRaw.length === 0) return null;
  const hasTrailingWhitespace = /[\t\r\n ]$/u.test(rawMarkdown);
  const trimmedRaw =
    rawMarkdown.endsWith(" ") && !rawMarkdown.endsWith("  ")
      ? rawMarkdown.slice(0, -1)
      : rawMarkdown;
  const rawLine = trimmedRaw.slice(trimmedRaw.lastIndexOf("\n") + 1);
  const blockLine = blockRaw.slice(blockRaw.lastIndexOf("\n") + 1);
  const { rawIndex, blockIndex } = alignRemendTailLine(rawLine, blockLine);

  // `remend` stripped trailing unclosed markup (such as `<div` or `</code`)
  // that already followed the final token in `rawMarkdown`, terminating it.
  if (rawIndex < rawLine.length) {
    if (blockIndex === blockLine.length) return null;
    return { hasTrailingWhitespace, syntheticCount: 0, closingRun: 0 };
  }

  const syntheticCount = blockLine.length - blockIndex;
  if (syntheticCount === 0) {
    // When `rawMarkdown` ends with whitespace and the block has no unclosed
    // multi-backtick run or raw HTML `<code` tag, no tail reference is open.
    if (
      hasTrailingWhitespace &&
      !hasUnclosedMultiBacktickRun(blockRaw) &&
      !/<code\b/iu.test(blockRaw)
    ) {
      return null;
    }
    return { hasTrailingWhitespace, syntheticCount: 0, closingRun: 0 };
  }
  return {
    hasTrailingWhitespace,
    syntheticCount,
    closingRun: closingDelimiterRunWidth(blockLine, blockIndex),
  };
}

function alignRemendTailLine(
  rawLine: string,
  blockLine: string,
): { readonly rawIndex: number; readonly blockIndex: number } {
  let rawIndex = 0;
  let blockIndex = 0;
  while (rawIndex < rawLine.length && blockIndex < blockLine.length) {
    if (rawLine[rawIndex] === blockLine[blockIndex]) {
      rawIndex += 1;
      blockIndex += 1;
    } else if (
      blockLine[blockIndex] === "\\" &&
      blockLine[blockIndex + 1] === rawLine[rawIndex]
    ) {
      blockIndex += 2;
      rawIndex += 1;
    } else {
      break;
    }
  }
  return { rawIndex, blockIndex };
}

function closingDelimiterRunWidth(
  blockLine: string,
  syntheticStart: number,
): number {
  const firstSynthetic = blockLine[syntheticStart];
  let runStart = syntheticStart;
  while (
    runStart > 0 &&
    blockLine[runStart - 1] === firstSynthetic &&
    !isEscapedAt(blockLine, runStart - 1)
  ) {
    runStart -= 1;
  }
  return blockLine.length - runStart;
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (
    let cursor = index - 1;
    cursor >= 0 && text[cursor] === "\\";
    cursor -= 1
  ) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function backtickRunLengthAt(text: string, start: number): number {
  let end = start;
  while (end < text.length && text[end] === "`") end += 1;
  return end - start;
}

function findMatchingBacktickClose(
  text: string,
  from: number,
  runLen: number,
): number {
  let scan = from;
  while (scan < text.length) {
    if (text[scan] === "\\") {
      scan += 2;
      continue;
    }
    if (text[scan] !== "`") {
      scan += 1;
      continue;
    }
    const candidateLen = backtickRunLengthAt(text, scan);
    if (candidateLen === runLen) return scan + candidateLen;
    scan += candidateLen;
  }
  return -1;
}

function hasUnclosedMultiBacktickRun(blockSource: string): boolean {
  if (!blockSource.includes("``")) return false;
  let index = 0;
  while (index < blockSource.length) {
    if (blockSource[index] === "\\") {
      index += 2;
      continue;
    }
    if (blockSource[index] !== "`") {
      index += 1;
      continue;
    }
    const runLen = backtickRunLengthAt(blockSource, index);
    const nextIndex = findMatchingBacktickClose(
      blockSource,
      index + runLen,
      runLen,
    );
    if (nextIndex === -1) {
      if (runLen >= 2) return true;
      index += runLen;
    } else {
      index = nextIndex;
    }
  }
  return false;
}

/** Claim whole artifact paths before the UUID pass can chip their task id. */
export function rehypeTraycerArtifactReferences() {
  return (tree: Root) => {
    transformArtifactReferences(tree, null, undefined);
  };
}

/**
 * Final-block streaming variant of {@link rehypeTraycerArtifactReferences}:
 * marks an unfinished trailing bare or inline-code artifact path with
 * `data-open-tail` from its source offset in `file`.
 */
export function rehypeStreamingTailTraycerArtifactReferences(options: {
  readonly tailCarry: StreamingTailCarry;
}): Transformer<Root, Root> {
  const { tailCarry } = options;
  return (tree, file) => {
    const blockSource = typeof file.value === "string" ? file.value : "";
    transformArtifactReferences(tree, blockSource, tailCarry);
  };
}

function transformArtifactReferences(
  tree: Root,
  blockSource: string | null,
  tailCarry: StreamingTailCarry | undefined,
): void {
  const bookkeeping: TrailingPositionBookkeeping | null =
    tailCarry === undefined || blockSource === null
      ? null
      : {
          hasUnclosedMultiBacktick: hasUnclosedMultiBacktickRun(blockSource),
          origins: new WeakMap<Element, TrailingArtifactPathKind>(),
          startOffsets: new WeakMap<Element, number>(),
          endOffsets: new WeakMap<Element, number>(),
        };

  visit(tree, (node, index, parent) => {
    if (node.type === "element") {
      if (node.tagName === "pre" || node.tagName.startsWith("traycer-")) {
        return SKIP;
      }
      if (node.tagName === "a" || node.tagName === "code") {
        claimElementArtifactReference(node, bookkeeping);
        return SKIP;
      }
    }
    if (node.type !== "text" || parent === undefined || index === undefined)
      return;
    const parts = splitArtifactPaths(
      node.value,
      endOffsetOf(node),
      bookkeeping,
    );
    if (parts === null) return;
    parent.children.splice(index, 1, ...parts);
    return index + parts.length;
  });

  if (tailCarry === undefined || bookkeeping === null || blockSource === null) {
    return;
  }
  const trailing = scanTrailingArtifactLeaf(tree, bookkeeping.origins);
  if (trailing.kind !== "artifact") return;
  const startOffset = bookkeeping.startOffsets.get(trailing.element);
  const endOffset = bookkeeping.endOffsets.get(trailing.element);
  if (
    endOffset !== undefined &&
    isOpenAtBlockTail(
      trailing.pathKind,
      { startOffset, endOffset },
      blockSource,
      tailCarry,
    )
  ) {
    trailing.element.properties["data-open-tail"] = trailing.pathKind;
  }
}

function isOpenAtBlockTail(
  kind: TrailingArtifactPathKind,
  span: {
    readonly startOffset: number | undefined;
    readonly endOffset: number;
  },
  blockSource: string,
  tailCarry: StreamingTailCarry,
): boolean {
  const { startOffset, endOffset } = span;
  const blockLength = blockSource.length;
  if (kind === "code") {
    if (startOffset !== undefined && blockSource[startOffset] === "<") {
      return (
        endOffset >= blockLength - tailCarry.closingRun &&
        !/<\s*\/\s*code\s*>$/iu.test(blockSource.slice(startOffset, endOffset))
      );
    }
    return (
      tailCarry.syntheticCount > 0 &&
      endOffset > blockLength - tailCarry.syntheticCount
    );
  }
  if (tailCarry.syntheticCount === 0 && tailCarry.hasTrailingWhitespace) {
    return false;
  }
  return endOffset >= blockLength - tailCarry.closingRun;
}

function claimElementArtifactReference(
  node: Element,
  bookkeeping: TrailingPositionBookkeeping | null,
): void {
  const originTag = node.tagName;
  const startOffset = startOffsetOf(node);
  const endOffset = endOffsetOf(node);
  const raw =
    originTag === "a"
      ? node.properties.href
      : extractTextContent(node.children);
  if (typeof raw !== "string") return;
  const reference = artifactReference(raw, extractTextContent(node.children));
  if (reference === null) return;
  node.tagName = reference.tagName;
  node.properties = reference.properties;
  node.children = reference.children;
  if (bookkeeping !== null && originTag === "code" && endOffset !== undefined) {
    bookkeeping.origins.set(node, "code");
    if (startOffset !== undefined) {
      bookkeeping.startOffsets.set(node, startOffset);
    }
    bookkeeping.endOffsets.set(node, endOffset);
  }
}

function artifactReference(raw: string, label: string): Element | null {
  if (!raw.includes("artifacts")) return null;
  const link = classifyHref(raw);
  if (link.kind !== "file" || artifactEpicIdFromLinkPath(link.path) === null)
    return null;
  return {
    type: "element",
    tagName: TRAYCER_ARTIFACT_PATH_TAG,
    properties: {
      "data-artifact-path": link.path,
      "data-line": link.line,
      "data-col": link.col,
    },
    children: [{ type: "text", value: label }],
  };
}

function splitArtifactPaths(
  value: string,
  nodeEndOffset: number | undefined,
  bookkeeping: TrailingPositionBookkeeping | null,
): Array<Text | Element> | null {
  const parts: Array<Text | Element> = [];
  let cursor = 0;
  let lastReference: Element | null = null;
  let inUnclosedMultiBacktickPath = false;
  // Bare prose paths cannot contain whitespace; links and inline code above
  // preserve spaces. Leave sentence punctuation outside the reference.
  for (const match of value.matchAll(/[^\s<>"'`]+/gu)) {
    const token = match[0];
    const raw = token.replace(/^[([{]+/u, "").replace(/[.,;!?)\]}]+$/u, "");
    const reference = artifactReference(raw, raw);
    if (reference === null) continue;
    lastReference = reference;
    const start = match.index + token.indexOf(raw);
    if (
      bookkeeping !== null &&
      bookkeeping.hasUnclosedMultiBacktick &&
      (inUnclosedMultiBacktickPath || /`{2,} ?$/u.test(value.slice(0, start)))
    ) {
      // `remend` leaves multi-backtick spans (``path… or ```path…) unclosed as
      // plain text until the matching closing run arrives; keep the partial
      // prefix plain even across spaces inside the still-open code span.
      inUnclosedMultiBacktickPath = true;
      reference.properties["data-open-tail"] = "bare";
    }
    if (start > cursor)
      parts.push({ type: "text", value: value.slice(cursor, start) });
    parts.push(reference);
    cursor = start + raw.length;
  }
  if (parts.length === 0) return null;
  const remainder = value.slice(cursor);
  if (remainder.length > 0) {
    parts.push({ type: "text", value: remainder });
  }
  if (
    bookkeeping !== null &&
    lastReference !== null &&
    nodeEndOffset !== undefined &&
    (remainder.length === 0 || remainder === ".")
  ) {
    bookkeeping.origins.set(lastReference, "bare");
    bookkeeping.endOffsets.set(lastReference, nodeEndOffset);
  }

  return parts;
}

/**
 * Walks backward from the end of the block, skipping every node or wrapper
 * that shows no visible text (empty GFM-padded table cells, empty list items
 * or blockquotes, inter-tag whitespace, empty spans), and checks whether the
 * last visible leaf is a bare or inline-code `<traycer-artifact-path>` (with
 * an optional single trailing `.` that may still grow into a file extension).
 */
function scanTrailingArtifactLeaf(
  parent: Root | Element,
  trailingOrigins: WeakMap<Element, TrailingArtifactPathKind>,
): TrailingLeafScan {
  for (let index = parent.children.length - 1; index >= 0; index -= 1) {
    const child = parent.children[index];
    if (child.type === "comment") continue;
    if (child.type === "text") {
      if (/^\s*$/u.test(child.value)) continue;
      if (child.value === "." && index > 0) {
        const previous = parent.children[index - 1];
        if (
          previous.type === "element" &&
          previous.tagName === TRAYCER_ARTIFACT_PATH_TAG &&
          trailingOrigins.get(previous) === "bare"
        ) {
          return { kind: "artifact", element: previous, pathKind: "bare" };
        }
      }
      return { kind: "other" };
    }
    if (child.type !== "element") continue;
    const elementResult = scanTrailingElement(child, trailingOrigins);
    if (elementResult.kind === "empty") continue;
    return elementResult;
  }
  return { kind: "empty" };
}

function scanTrailingElement(
  element: Element,
  trailingOrigins: WeakMap<Element, TrailingArtifactPathKind>,
): TrailingLeafScan {
  if (element.tagName === TRAYCER_ARTIFACT_PATH_TAG) {
    const pathKind = trailingOrigins.get(element);
    return pathKind === undefined
      ? { kind: "other" }
      : { kind: "artifact", element, pathKind };
  }
  if (VOID_VISIBLE_TAGS.has(element.tagName)) {
    return { kind: "other" };
  }
  return scanTrailingArtifactLeaf(element, trailingOrigins);
}
