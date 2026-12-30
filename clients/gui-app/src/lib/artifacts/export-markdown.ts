import type { JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import type { Node } from "@tiptap/pm/model";
import { prosemirrorToYDoc } from "@tiptap/y-tiptap";
import { jsonContentToArtifactMarkdown } from "@traycer/protocol/common/json-content-serializer";
import { hasRawReferenceOrLineSeparator } from "@traycer/protocol/common/mark-edges";
import type * as Y from "yjs";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import { createIsolatedMarked } from "@/lib/markdown/isolated-marked";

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

const renderer = new FileRenderer({
  extensions: bundle.extensions,
  marked: createIsolatedMarked(),
});
const { schema, markdownManager: base } = bundle;

function withinBudget(doc: JSONContent, original: string): boolean {
  return (
    (doc.content?.length ?? 0) <= maxBlocks && original.length <= fileLimit
  );
}

function choose(doc: JSONContent, original: string) {
  const blocks = doc.content ?? [];
  if (!blocks.length || !withinBudget(doc, original)) return null;
  const before = schema.nodeFromJSON(base.parse(original));
  if (before.childCount !== blocks.length) return null;
  const expected = [];
  try {
    for (const [i, block] of blocks.entries()) {
      const stored = schema.nodeFromJSON(block);
      const prior = before.child(i);
      if (prior.eq(stored) || !selfContained(block)) {
        expected.push(prior);
        continue;
      }
      if (base.renderNodeToMarkdown(block, doc, i).length > blockLimit)
        return null;
      const page = jsonContentToArtifactMarkdown(
        { type: "doc", content: [block] },
        { platform: "POSIX", mentionFormat: "llm" },
      );
      if (page.length > blockLimit) return null;
      renderer.replacements.set(i, page);
      expected.push(stored);
    }
    if (!renderer.replacements.size) return null;
    const markdown = renderer.serialize(doc);
    if (markdown.length > fileLimit || markdown === original) return null;
    return verifyFile(markdown, expected);
  } finally {
    renderer.replacements.clear();
  }
}

// Lists and quotes that work on their own can merge across a blank line.
function verifyFile(markdown: string, expected: Node[]) {
  const read = schema.nodeFromJSON(base.parse(markdown));
  if (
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

export function serializeArtifactMarkdown(fragment: Y.XmlFragment): string {
  const doc = bundle.snapshot(fragment);
  return verifiedMarkdown(doc, base.serialize(doc));
}

// Keep local checks out of the read deadline. Only strings travel from
// a completed read to the archive, never a room or a live editor document.
export function prepareMarkdown(doc: JSONContent) {
  const markdown = base.serialize(doc);
  if (!withinBudget(doc, markdown) || !doc.content?.some(selfContained))
    return { markdown };
  return { markdown, markdownInput: JSON.stringify(doc) };
}

export function verifiedMarkdown(doc: JSONContent, original: string): string {
  try {
    const selected = choose(doc, original);
    if (!selected) return original;
    // The same bytes produce the same stored snapshot, so one replay suffices.
    const baseline = base.serialize(selected.snapshot);
    const replay = choose(selected.snapshot, baseline)?.markdown ?? baseline;
    return replay === selected.markdown ? replay : original;
  } catch {
    // A parse or schema failure must never prevent the original download.
    return original;
  }
}

// Ready bodies can all arrive in one task. Give the browser a turn between
// documents without keeping their leases open across the yield.
export function yieldBetweenExports(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
