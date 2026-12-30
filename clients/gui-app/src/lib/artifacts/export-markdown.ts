import type * as Y from "yjs";
import type { Token, Tokens } from "marked";
import type { JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import {
  artifactTableCellEscaping,
  MarkBudget,
  serializeImage,
  serializeTextRunWith,
  type TextRunEscaping,
} from "@traycer/protocol/common/json-content-serializer";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import { createIsolatedMarked } from "@/lib/markdown/isolated-marked";

const base = bundle.markdownManager;
const pictureLexer = createIsolatedMarked();

// Keep the exporter's text encoding, explicit links and inline code spelling.
// Only the page writer knows how to order, pair and repair the delimiters.
function exportPolicy(parent: JSONContent): TextRunEscaping {
  return {
    purpose: "export",
    text: (text, marks) =>
      base.renderNodeToMarkdown({ type: "text", text, marks }, parent),
    delimiter: (delimiter) => delimiter,
    linkClose: (href, title) =>
      "](" +
      href +
      (title ? ' "' + title.replace(/["\\]/g, "\\$&") + '"' : "") +
      ")",
    sizeCodeSpans: false,
  };
}

function cellText(raw: string) {
  return raw
    .replace(/[ \t]*\r?\n[ \t]*/g, "<br>")
    .replaceAll("\u001f", " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\\.|\|/g, (value) => (value === "|" ? "\\|" : value));
}

// Tiptap folds whitespace before measuring a column. Apply that step to
// ordinary cell text only, so spaces in destinations and titles survive.
function cellFields(cell: JSONContent, table: JSONContent, checks: MarkBudget) {
  const blocks = cell.content ?? [];
  const original = blocks.map((block) =>
    blocks.length > 1
      ? base.renderNodes(block.content ?? block, table)
      : base.renderNodes([block], table),
  );
  const before = cellText(original.join("\n"));
  if (original.some((value) => value.includes("\t")))
    return { before, after: before };
  const after = blocks
    .map((block, i) => {
      const prior = cellText(original[i]);
      if (block.type === "image")
        return serializeImage(block, { inTableCell: true, escapeText: true });
      const nodes = block.content;
      if (
        block.type !== "paragraph" ||
        !nodes?.length ||
        nodes.some((node) => node.type !== "text")
      )
        return prior;
      const link = nodes.some((node) =>
        node.marks?.some((mark) => mark.type === "link"),
      );
      const run = serializeTextRunWith(
        nodes,
        link ? artifactTableCellEscaping : exportPolicy(block),
        {
          inTableCell: true,
          inHeading: false,
          inListItem: false,
          checks,
        },
      );
      if (link) return run.markdown;
      return run.repaired ? cellText(run.markdown) : prior;
    })
    .join("<br>");
  return { before, after };
}

function rowLine(fields: string[]) {
  return "| " + fields.join(" | ") + " |";
}

function sameCell(
  cell: JSONContent,
  parsed: JSONContent,
  pictures: JSONContent[],
) {
  const children: JSONContent[] = [];
  for (const block of cell.content ?? []) {
    if (children.length) children.push({ type: "hardBreak" });
    if (block.type === "image") {
      children.push(block);
      pictures.push(block);
    } else if (block.type === "paragraph")
      children.push(...(block.content ?? []));
    else return false;
  }
  const blocks = parsed.content;
  if (blocks?.length !== 1 || blocks[0].type !== "paragraph") return false;
  const nodes = blocks[0].content ?? [];
  return (
    nodes.length === children.length &&
    nodes.every((node, j) => {
      const expected = children[j];
      if (node.type !== expected.type) return false;
      if (node.type === "image")
        return ["src", "alt", "title"].every(
          (key) => (node.attrs?.[key] ?? "") === (expected.attrs?.[key] ?? ""),
        );
      return bundle.schema
        .nodeFromJSON(node)
        .eq(bundle.schema.nodeFromJSON(expected));
    })
  );
}

// The Markdown parser keeps the picture but drops its enclosing link.
// Check the link on each picture, including unlinked ones, in document order.
function samePictureLinks(md: string, pictures: JSONContent[]) {
  const parents = new Map<Token, Tokens.Link>();
  const seen: Token[] = [];
  void pictureLexer.walkTokens(pictureLexer.lexer(md), (token) => {
    if (
      token.type === "link" &&
      token.tokens?.length === 1 &&
      token.tokens[0].type === "image"
    )
      parents.set(token.tokens[0], token as Tokens.Link);
    if (token.type === "image") seen.push(token);
  });
  return (
    seen.length === pictures.length &&
    pictures.every(({ attrs }, i) => {
      const link = parents.get(seen[i]);
      return (
        (attrs?.href ?? null) === (link?.href ?? null) &&
        (attrs?.linkTitle ?? null) === (link?.title ?? null)
      );
    })
  );
}

// A tick can hide the next cell separator. Keep the row in its original
// position: a header with the wrong cell count falls back to another tokenizer.
function sameRow(cells: JSONContent[], fields: string[]) {
  const header = cells.some((cell) => cell.type === "tableHeader");
  const divider = rowLine(fields.map(() => "---"));
  const md = header
    ? rowLine(fields) + "\n" + divider
    : rowLine(fields.map(() => "")) + "\n" + divider + "\n" + rowLine(fields);
  const doc = base.parse(md);
  const rows = doc.content?.[0]?.content;
  const read = rows?.at(-1)?.content;
  if (
    doc.content?.length !== 1 ||
    doc.content[0].type !== "table" ||
    rows?.length !== (header ? 1 : 2) ||
    read?.length !== cells.length
  )
    return false;
  const pictures: JSONContent[] = [];
  return (
    cells.every((cell, i) => sameCell(cell, read[i], pictures)) &&
    (!pictures.length || samePictureLinks(md, pictures))
  );
}

function repairedTable(table: JSONContent, checks: MarkBudget): string | null {
  const rows = table.content;
  if (!rows?.length) return null;
  const widths: number[] = [];
  const align: string[] = [];
  let changed = false;
  const body: string[][] = [];
  for (const row of rows) {
    const cells = row.content ?? [];
    const fields = cells.map((cell) => cellFields(cell, table, checks));
    const before = fields.map((f) => f.before);
    const after = fields.map((f) => f.after);
    let selected = before;
    if (
      fields.some((f) => f.before !== f.after) &&
      !sameRow(cells, before) &&
      sameRow(cells, after)
    ) {
      selected = after;
      changed = true;
    }
    for (const [i, value] of selected.entries()) {
      widths[i] = Math.max(3, widths[i] ?? 0, value.length);
      align[i] ||= cells[i].attrs?.align;
    }
    body.push(selected);
  }
  if (!changed) return null;
  if (!rows[0].content?.some((cell) => cell.type === "tableHeader"))
    body.unshift([]);
  const lines = body.map((fields) =>
    rowLine(widths.map((w, i) => (fields[i] ?? "").padEnd(w))),
  );
  lines.splice(
    1,
    0,
    rowLine(
      widths.map((w, i) => {
        const left = align[i] === "left" || align[i] === "center";
        const right = align[i] === "right" || align[i] === "center";
        return (left ? ":" : "") + "-".repeat(w) + (right ? ":" : "");
      }),
    ),
  );
  return "\n" + lines.join("\n") + "\n";
}

class ExportManager extends MarkdownManager {
  private checks = new MarkBudget();

  override serialize(doc: JSONContent) {
    try {
      return super.serialize(doc);
    } finally {
      this.checks = new MarkBudget();
    }
  }

  override renderNodeToMarkdown(
    ...args: Parameters<MarkdownManager["renderNodeToMarkdown"]>
  ): string {
    const [node] = args;
    if (node.type === "table")
      return (
        repairedTable(node, this.checks) ?? base.renderNodeToMarkdown(...args)
      );
    return super.renderNodeToMarkdown(...args);
  }

  override renderNodes(
    ...args: Parameters<MarkdownManager["renderNodes"]>
  ): string {
    const [nodes, parent] = args;
    if (
      Array.isArray(nodes) &&
      (parent?.type === "paragraph" || parent?.type === "heading") &&
      nodes.every((node) => node.type === "text") &&
      nodes.some((node) => node.marks?.length)
    ) {
      const run = serializeTextRunWith(nodes, exportPolicy(parent), {
        inTableCell: false,
        inHeading: parent.type === "heading",
        inListItem: false,
        checks: this.checks,
      });
      if (run.repaired) {
        const original = super.renderNodes(...args);
        const prefix =
          parent.type === "heading"
            ? "#".repeat(
                typeof parent.attrs?.level === "number"
                  ? parent.attrs.level
                  : 1,
              ) + " "
            : "";
        const stored = bundle.schema.nodeFromJSON(parent);
        const matches = (md: string) => {
          const blocks = base.parse(prefix + md).content;
          return (
            blocks?.length === 1 &&
            stored.eq(bundle.schema.nodeFromJSON(blocks[0]))
          );
        };
        return !matches(original) && matches(run.markdown)
          ? run.markdown
          : original;
      }
    }
    return super.renderNodes(...args);
  }
}

const exportMarkdown = new ExportManager({
  extensions: bundle.extensions,
  marked: createIsolatedMarked(),
});

/** Take the validated snapshot while the export still holds the page lease. */
export function serializeArtifactMarkdown(fragment: Y.XmlFragment): string {
  return exportMarkdown.serialize(bundle.snapshot(fragment));
}
