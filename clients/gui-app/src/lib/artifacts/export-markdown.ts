import type { JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import type { Node } from "@tiptap/pm/model";
import { prosemirrorToYDoc } from "@tiptap/y-tiptap";
import { jsonContentToArtifactMarkdown } from "@traycer/protocol/common/json-content-serializer";
import { hasRawReferenceOrLineSeparator } from "@traycer/protocol/common/mark-edges";
import type * as Y from "yjs";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import { createIsolatedMarked } from "@/lib/markdown/isolated-marked";
import {
  serializeArtifactMarkdown,
  type ArtifactExportFormat,
} from "./artifact-export";

const fileLimit = 32768;
const blockLimit = 2048;
const maxBlocks = 256;
const textNodes = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
  "codeBlock",
  "hardBreak",
  "text",
]);

// The file importer resolves raw references and splits embedded lines even
// when the app parser leaves their text alone. Objects need their own renderer.
function selfContained(node: JSONContent): boolean {
  if (!node.type || !textNodes.has(node.type)) return false;
  if (
    node.text &&
    (node.text.includes("\n") || hasRawReferenceOrLineSeparator(node.text))
  )
    return false;
  return !node.content || node.content.every(selfContained);
}

// Let Tiptap render the document, including its separators and empty blocks.
// Only the completed spelling of a top-level child can be substituted.
class FileRenderer extends MarkdownManager {
  readFile(markdown: string): Node | null {
    return mayParse(markdown)
      ? schema.nodeFromJSON(this.parse(markdown))
      : null;
  }

  readonly replacements = new Map<number, string>();
  override renderNodeToMarkdown(
    ...args: Parameters<MarkdownManager["renderNodeToMarkdown"]>
  ): string {
    const [node, parent, index] = args;
    // The document is also its own parent on the initial call.
    if (parent?.type === "doc" && node !== parent && index !== undefined) {
      const replacement = this.replacements.get(index);
      if (replacement !== undefined) return replacement;
    }
    return super.renderNodeToMarkdown(...args);
  }
}

const { schema } = bundle;

// Tables pad short rows to the header width. Each nested list or quote
// can make the reader scan the remaining line again.
function mayParse(markdown: string): boolean {
  const lines = markdown.split(/\r\n|[\n\r\u0085\u2028\u2029]/);
  const marker = /[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$))/y;
  for (const line of lines) {
    if (lines.length * line.split("|").length > 8192) return false;
    marker.lastIndex = 0;
    let depth = 0;
    while (marker.test(line)) {
      if (++depth > 32) return false;
    }
  }
  return true;
}

function withinBudget(doc: JSONContent, original: string): boolean {
  return (
    (doc.content?.length ?? 0) <= maxBlocks && original.length <= fileLimit
  );
}

function pageSpelling(block: JSONContent): string {
  return jsonContentToArtifactMarkdown(
    { type: "doc", content: [block] },
    { platform: "POSIX", mentionFormat: "llm" },
  );
}

function choose(renderer: FileRenderer, doc: JSONContent, original: string) {
  const blocks = doc.content ?? [];
  if (!blocks.length) return null;
  // Only a block within the replacement limit can change the rendered file.
  const differs = blocks.some((block, i) => {
    if (!selfContained(block)) return false;
    const current = renderer.renderNodeToMarkdown(block, doc, i);
    return current.length <= blockLimit && pageSpelling(block) !== current;
  });
  if (!differs) return null;
  const before = renderer.readFile(original);
  if (!before || before.childCount !== blocks.length) return null;
  const expected = [];
  try {
    for (const [i, block] of blocks.entries()) {
      const stored = schema.nodeFromJSON(block);
      const prior = before.child(i);
      if (prior.eq(stored) || !selfContained(block)) {
        expected.push(prior);
        continue;
      }
      if (renderer.renderNodeToMarkdown(block, doc, i).length > blockLimit)
        return null;
      const page = pageSpelling(block);
      if (page.length > blockLimit) return null;
      renderer.replacements.set(i, page);
      expected.push(stored);
    }
    if (!renderer.replacements.size) return null;
    const markdown = renderer.serialize(doc);
    if (markdown.length > fileLimit || markdown === original) return null;
    // Blob.text() decodes UTF-8 and may discard a leading signature.
    const delivered = new TextDecoder().decode(
      new TextEncoder().encode(markdown),
    );
    if (delivered !== markdown) return null;
    return verifyFile(renderer, delivered, expected);
  } finally {
    renderer.replacements.clear();
  }
}

// Lists and quotes that work on their own can merge across a blank line.
function verifyFile(
  renderer: FileRenderer,
  markdown: string,
  expected: Node[],
) {
  const read = renderer.readFile(markdown);
  if (
    !read ||
    read.childCount !== expected.length ||
    !expected.every((block, i) => block.eq(read.child(i)))
  )
    return null;
  const attached = prosemirrorToYDoc(read, "body");
  try {
    const snapshot = bundle.snapshot(attached.getXmlFragment("body"));
    return read.eq(schema.nodeFromJSON(snapshot))
      ? { markdown, snapshot }
      : null;
  } finally {
    attached.destroy();
  }
}

// Decide from the plan before reading. A skipped body cannot turn an archive
// into a single download, and checks must never spend a shared read deadline.
export function markdownSerializerForExport(
  format: ArtifactExportFormat | undefined,
  archive: boolean,
  count: number,
) {
  return format !== "pdf" && Object.is(archive, false) && count === 1
    ? serializeSingleMarkdown
    : serializeArtifactMarkdown;
}

function serializeSingleMarkdown(fragment: Y.XmlFragment): string {
  const doc = bundle.snapshot(fragment);
  const original = bundle.markdownManager.serialize(doc);
  try {
    if (!withinBudget(doc, original)) return original;
    // The lexer retains its last token tree. Share neither that tree nor
    // replacement indices with the editor or another download.
    const renderer = new FileRenderer({
      extensions: bundle.extensions,
      marked: createIsolatedMarked(),
    });
    const selected = choose(renderer, doc, original);
    if (!selected) return original;
    // The same bytes produce the same stored snapshot, so one replay suffices.
    const baseline = renderer.serialize(selected.snapshot);
    if (!withinBudget(selected.snapshot, baseline)) return original;
    const replay =
      choose(renderer, selected.snapshot, baseline)?.markdown ?? baseline;
    return replay === selected.markdown ? replay : original;
  } catch {
    // A parse or schema failure must never prevent the original download.
    return original;
  }
}
