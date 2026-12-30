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

function matchesBlock(block: JSONContent, md: string) {
  const prefix =
    block.type === "heading" && typeof block.attrs?.level === "number"
      ? "#".repeat(block.attrs.level) + " "
      : "";
  const blocks = base.parse(prefix + md).content;
  return (
    blocks?.length === 1 &&
    bundle.schema.nodeFromJSON(block).eq(bundle.schema.nodeFromJSON(blocks[0]))
  );
}

function separateStacks(left: JSONContent | undefined, right: JSONContent) {
  const previous = left?.marks;
  if (!previous?.length || !right.marks?.length) return false;
  return !right.marks.some((mark) =>
    previous.some(
      (other) =>
        other.type === mark.type &&
        (mark.type !== "link" ||
          (mark.attrs?.href === other.attrs?.href &&
            mark.attrs?.title === other.attrs?.title)),
    ),
  );
}

// Keep each connected mark stack together with its plain text boundaries.
// If two stacks share a single unmarked scalar, neither owns it alone.
function separateRuns(nodes: JSONContent[]) {
  const groups: JSONContent[][] = [[]];
  for (const [i, node] of nodes.entries()) {
    if (separateStacks(nodes[i - 1], node)) groups.push([]);
    const current = groups[groups.length - 1];
    if (i === 0 || i === nodes.length - 1 || node.marks?.length) {
      current.push(node);
      continue;
    }
    const chars = Array.from(node.text ?? "");
    const space = chars.findIndex((c) => /\s/.test(c));
    if (space < 0 && chars.length < 2) return null;
    const cut = space < 0 ? 1 : space;
    if (cut) current.push({ ...node, text: chars.slice(0, cut).join("") });
    let right = cut;
    while (right < chars.length && /\s/.test(chars[right])) right++;
    if (right > cut)
      groups.push([{ ...node, text: chars.slice(cut, right).join("") }]);
    groups.push(
      right < chars.length
        ? [{ ...node, text: chars.slice(right).join("") }]
        : [],
    );
  }
  return groups;
}

function repairText(
  block: JSONContent,
  original: string,
  inTableCell: boolean,
  checks: MarkBudget,
) {
  const nodes = block.content ?? [];
  const policy = exportPolicy(block);
  const context = {
    inTableCell,
    inHeading: block.type === "heading",
    inListItem: false,
    checks,
  };
  const render = (content: JSONContent[]) => {
    const linked =
      inTableCell &&
      content.some((n) => n.marks?.some((m) => m.type === "link"));
    // Try the original link spelling for a formatting repair. A destination
    // needs the page writer's table escapes only when that cannot work.
    if (
      !linked ||
      content.some((n) =>
        n.marks?.some((m) => m.type !== "link" && m.type !== "code"),
      )
    ) {
      const run = serializeTextRunWith(content, policy, context);
      if (run.repaired) return run.markdown;
      if (!linked) return null;
    }
    return serializeTextRunWith(content, artifactTableCellEscaping, context)
      .markdown;
  };
  // The full run owns the scope checks and the page allowance. Its spelling
  // can be used directly only when there is one connected group of marks.
  const candidate = render(nodes);
  if (candidate === null || candidate === original) return original;
  const groups = separateRuns(nodes);
  if (!groups) return original;
  if (groups.length === 1) return candidate;
  const before = groups.map((group) => base.renderNodes(group, block));
  if (before.join("") !== original) return original;
  const replacements = groups.map((content, i) =>
    content.some((n) => n.marks?.length)
      ? (render(content) ?? before[i])
      : before[i],
  );
  // If only one run differs, the enclosing table or paragraph decides whether
  // that edit is necessary. A tick can break a row even if it parses alone.
  const changes = replacements.filter((value, i) => value !== before[i]);
  if (
    changes.length === 1 &&
    (!inTableCell ||
      before.every(
        (value, i) =>
          value !== replacements[i] || cellText(value) === value.trim(),
      ))
  )
    return replacements.join("");
  if (inTableCell && cellText(original) !== original) return original;
  return replacements
    .map((value, i) =>
      value !== before[i] &&
      matchesBlock({ ...block, content: groups[i] }, before[i])
        ? before[i]
        : value,
    )
    .join("");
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
      if (blocks.length > 1 && matchesBlock(block, prior)) return prior;
      const candidate = repairText(block, original[i], true, checks);
      return candidate === original[i] ? prior : candidate;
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
  if (cell.type !== parsed.type) return false;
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

// The file schema drops alignment, the table reader synthesizes missing
// headers and adjacent paragraphs become a single paragraph with a break.
// Only a block picture between paragraphs restores their separation.
function stableCell(cell: JSONContent, header: boolean) {
  if (
    cell.type !== (header ? "tableHeader" : "tableCell") ||
    cell.attrs?.align ||
    (cell.attrs?.colspan ?? 1) !== 1 ||
    (cell.attrs?.rowspan ?? 1) !== 1
  )
    return false;
  const blocks = cell.content ?? [];
  return blocks.every(
    (block, i) =>
      block.type === "image" ||
      (block.type === "paragraph" &&
        blocks[i - 1]?.type !== "paragraph" &&
        block.content?.every(
          (node) =>
            node.type === "text" &&
            // The file reader resolves raw references in unlinked text, even in code.
            (node.marks?.some((mark) => mark.type === "link") ||
              !/[a-z]:\S/.test(node.text ?? "")),
        )),
  );
}

function layout(fields: string[][]) {
  const widths = fields[0].map(() => 3);
  for (const row of fields)
    for (const [i, value] of row.entries())
      widths[i] = Math.max(widths[i], value.length);
  const lines = fields.map((row) =>
    rowLine(row.map((value, i) => value.padEnd(widths[i]))),
  );
  lines.splice(1, 0, rowLine(widths.map((w) => "-".repeat(w))));
  return "\n" + lines.join("\n") + "\n";
}

function parseTable(md: string) {
  const blocks = base.parse(md).content;
  return blocks?.length === 1 && blocks[0].type === "table"
    ? blocks[0].content
    : undefined;
}

function workingCell(
  cell: JSONContent,
  parsed: JSONContent | undefined,
  field: string,
) {
  if (!parsed) return false;
  const pictures: JSONContent[] = [];
  return (
    sameCell(cell, parsed, pictures) &&
    (!pictures.length ||
      samePictureLinks(rowLine([field]) + "\n| --- |", pictures))
  );
}

function repairedTable(
  table: JSONContent,
  original: string,
  checks: MarkBudget,
) {
  const rows = table.content;
  if (!rows?.length) return original;
  const cells = rows.map((row) => row.content ?? []);
  const width = cells[0].length;
  if (
    !width ||
    !cells.every(
      (row, i) =>
        row.length === width && row.every((cell) => stableCell(cell, i === 0)),
    )
  )
    return original;
  const fields = cells.map((row) =>
    row.map((cell) => cellFields(cell, table, checks)),
  );
  if (!fields.some((row) => row.some((f) => f.after !== f.before)))
    return original;
  // Refuse to change a table when our layout differs from the exporter's.
  if (layout(fields.map((row) => row.map((f) => f.before))) !== original)
    return original;
  const before = parseTable(original);
  if (before?.length !== cells.length) return original;
  const selected = fields.map((row, i) => {
    let changed = false;
    return row.map(({ before: prior, after }, j) => {
      const cell = cells[i][j];
      if (prior === after || workingCell(cell, before[i].content?.[j], prior))
        return prior;
      // A broken field can swallow later columns. Keep their original bytes
      // when they work alone, then verify their positions in the full table.
      if (changed) {
        const single = layout(i === 0 ? [[prior]] : [["column"], [prior]]);
        if (workingCell(cell, parseTable(single)?.at(-1)?.content?.[0], prior))
          return prior;
      }
      changed = true;
      return after;
    });
  });
  const candidate = layout(selected);
  if (candidate === original) return original;
  const parsed = parseTable(candidate);
  const pictures: JSONContent[] = [];
  // Check every cell in the actual padded table, including untouched columns.
  // Matching the stored nodes in schema order makes the next export identical.
  if (
    parsed?.length !== cells.length ||
    !cells.every((row, i) => {
      const actual = parsed[i].content;
      return (
        actual?.length === width &&
        row.every((cell, j) => sameCell(cell, actual[j], pictures))
      );
    })
  )
    return original;
  return !pictures.length || samePictureLinks(candidate, pictures)
    ? candidate
    : original;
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
      return repairedTable(
        node,
        base.renderNodeToMarkdown(...args),
        this.checks,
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
      const original = super.renderNodes(...args);
      const candidate = repairText(parent, original, false, this.checks);
      return candidate !== original &&
        !matchesBlock(parent, original) &&
        matchesBlock(parent, candidate)
        ? candidate
        : original;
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
