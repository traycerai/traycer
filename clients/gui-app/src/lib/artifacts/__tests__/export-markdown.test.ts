import { MarkdownManager } from "@tiptap/markdown";
import { it, expect, vi } from "vitest";
import { jsonContentToArtifactMarkdown } from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import { guiReader } from "@/editor-core/__tests__/artifact-ingest-readers";
import { createArtifactExport } from "../artifact-export";
import { exported, paragraph, text } from "./export-fixtures";

const edge = [text("a"), text("!", "bold")];
const broken = paragraph(...edge);
const last = paragraph(text("LAST", "code"));
const docs = {
  type: "text",
  text: "docs",
  marks: [{ type: "link", attrs: { href: "a(b)" } }],
};
const list = (block: JsonContent) => ({
  type: "bulletList",
  content: [{ type: "listItem", content: [block] }],
});
const quote = (value: string) => ({
  type: "blockquote",
  content: [broken, paragraph(text(value))],
});
function table(
  first: JsonContent[],
  second: JsonContent,
  align: string | null,
): JsonContent {
  const row = (type: string, cells: JsonContent[][]) => ({
    type: "tableRow",
    content: cells.map((content) => ({ type, attrs: { align }, content })),
  });
  return {
    type: "table",
    content: [
      row("tableHeader", [[paragraph(text("A"))], [paragraph(text("B"))]]),
      row("tableCell", [first, [second]]),
    ],
  };
}

const tick = paragraph({
  type: "text",
  text: "test",
  marks: [{ type: "link", attrs: { href: "a`b" } }],
});
const more = paragraph(text("more"));
const cases: [string, JsonContent[], boolean][] = [
  ["two paragraphs with a link", [table([tick, more], last, null)], false],
  ["two paragraphs with a mark", [table([broken, more], last, null)], false],
  ["centered columns", [table([broken], last, "center")], false],
  ["working docs column", [table([broken], paragraph(docs), null)], true],
  [
    "working bold link",
    [
      paragraph(
        ...edge,
        text(" and "),
        { ...docs, text: "text", marks: [{ type: "bold" }, ...docs.marks] },
        text("b"),
      ),
    ],
    true,
  ],
  [
    "empty picture source",
    [
      table(
        [{ type: "image", attrs: { src: "", alt: "chart" } }],
        broken,
        null,
      ),
    ],
    false,
  ],
  [
    "list-like suffix in a cell",
    [table([paragraph(...edge, text(" 1. "), docs)], last, null)],
    true,
  ],
  [
    "picture beside a paragraph",
    [
      table(
        [
          { type: "image", attrs: { src: "photo(1).png", alt: "chart" } },
          broken,
        ],
        last,
        null,
      ),
    ],
    false,
  ],
  [
    "two lists becoming one",
    [list(broken), list(paragraph(text("test")))],
    false,
  ],
  [
    "a paragraph absorbed by the list",
    [list(broken), paragraph(text("  indented"))],
    false,
  ],
  ["file reference in a quote", [quote("file:a.md")], false],
  [
    "chat reference in a cell",
    [table([broken], paragraph(text("chat:e/c", "code")), null)],
    false,
  ],
  ["embedded line feed", [quote("foo\nbar")], false],
  ["list marker in prose", [paragraph(text("1. foo"))], true],
  [
    "address with a space",
    [paragraph({ ...docs, marks: [{ type: "link", attrs: { href: "a b" } }] })],
    true,
  ],
  ["space in code", [paragraph(text("  ok", "code"))], true],
  [
    "code label with a spaced address",
    [
      table(
        [
          paragraph({
            ...docs,
            marks: [{ type: "code" }, { type: "link", attrs: { href: "a b" } }],
          }),
        ],
        more,
        null,
      ),
    ],
    true,
  ],
  ["backtick beside code", [table([tick], last, null)], true],
];
it.each(cases)(
  "checks a single Markdown download with %s",
  (_, blocks, repair) => {
    const doc = { type: "doc", content: blocks };
    const before = bundle.markdownManager.serialize(doc);
    const markdown = exported(...blocks);
    if (repair) {
      expect(markdown).not.toBe(before);
      expect(markdown).toBe(
        jsonContentToArtifactMarkdown(doc, {
          platform: "POSIX",
          mentionFormat: "llm",
        }),
      );
      const stored = guiReader.stored(markdown);
      expect(
        bundle.schema.nodeFromJSON(stored).eq(bundle.schema.nodeFromJSON(doc)),
      ).toBe(true);
      expect(exported(...(stored.content ?? []))).toBe(markdown);
    } else expect(markdown).toBe(before);
  },
);

it.each([
  ["a list-like paragraph", paragraph(text("\ufeff1. foo"))],
  ["a marked paragraph", paragraph(text("\ufeff"), text("!", "bold"))],
  ["an unpaired surrogate", paragraph(text("a\ud800b"))],
] satisfies [string, JsonContent][])(
  "keeps the original file when UTF-8 decoding changes %s",
  async (_, first) => {
    const original = bundle.markdownManager.serialize({
      type: "doc",
      content: [first, broken],
    });
    const { blob } = await createArtifactExport({
      format: "markdown",
      archive: false,
      archiveTitle: "Note",
      artifacts: [
        {
          id: "note",
          title: "Note",
          parentId: null,
          markdown: exported(first, broken),
        },
      ],
    });
    const bytes = new TextEncoder().encode(original);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...bytes]);
    expect(await blob.text()).toBe(new TextDecoder().decode(bytes));
  },
);

const wideTable = [
  Array(100).fill("ID").join("|"),
  Array(100).fill("---").join("|"),
  ...Array.from({ length: 1000 }, (_, i) => String(i)),
];
it.each([
  ["short rows", paragraph(text(wideTable.join("\n")))],
  [
    "hard breaks",
    paragraph(
      ...wideTable.flatMap((s, i) =>
        i ? [{ type: "hardBreak" }, text(s)] : [text(s)],
      ),
    ),
  ],
  ["nested lists", paragraph(text("- ".repeat(256) + "a".repeat(32200)))],
  ["deeper lists", paragraph(text("- ".repeat(512) + "x"))],
  ["ordered lists", paragraph(text("  1. ".repeat(33) + "x"))],
  [
    "nested quotes",
    { type: "blockquote", content: [paragraph(text("- ".repeat(32) + "x"))] },
  ],
] satisfies [string, JsonContent][])(
  "rejects %s before expanding the file",
  (_, first) => {
    const blocks = [first, paragraph(text("1. foo"))];
    const original = bundle.markdownManager.serialize({
      type: "doc",
      content: blocks,
    });
    const reader = vi.spyOn(MarkdownManager.prototype, "parse");
    try {
      expect(exported(...blocks)).toBe(original);
      expect(reader).not.toHaveBeenCalled();
    } finally {
      reader.mockRestore();
    }
  },
);

it("keeps the verification reader and replacements local to each download", () => {
  const snapshot = bundle.snapshot;
  const reader = vi.spyOn(MarkdownManager.prototype, "parse");
  let nested = "";
  const hook = vi
    .spyOn(bundle, "snapshot")
    .mockImplementationOnce(snapshot)
    .mockImplementationOnce((fragment) => {
      nested = exported(paragraph(text("x")), paragraph(text("1. foo")));
      return snapshot(fragment);
    });
  try {
    expect(exported(broken)).toBe("&#97;**!**");
    expect(nested).toBe("x\n\n1\\. foo");
    expect(reader.mock.contexts).not.toContain(bundle.markdownManager);
    expect(new Set(reader.mock.contexts).size).toBe(2);
  } finally {
    reader.mockRestore();
    hook.mockRestore();
  }
});

it("skips parsing when every eligible block already has the page spelling", () => {
  const reader = vi.spyOn(MarkdownManager.prototype, "parse");
  try {
    expect(
      exported(paragraph(text("One")), paragraph(text("Two", "bold"))),
    ).toBe("One\n\n**Two**");
    expect(reader).not.toHaveBeenCalled();
  } finally {
    reader.mockRestore();
  }
});

it("keeps working blocks and their original separators around a repair", () => {
  const before = paragraph(docs);
  expect(exported(before, paragraph(), broken)).toBe(
    bundle.markdownManager
      .serialize({
        type: "doc",
        content: [before, paragraph(), paragraph(text("PLACE"))],
      })
      .replace("PLACE", "&#97;**!**"),
  );
});

it.each([
  ["block count", Array.from({ length: 257 }, () => broken)],
  ["file length", [paragraph(text("z".repeat(32768))), broken]],
  ["block expansion", [paragraph(text("a".repeat(2043)), text("!", "bold"))]],
  ["file expansion", [paragraph(text("z".repeat(32760))), broken]],
] satisfies [string, JsonContent[]][])(
  "keeps the entire original above the %s limit",
  (_, blocks) => {
    expect(exported(...blocks)).toBe(
      bundle.markdownManager.serialize({ type: "doc", content: blocks }),
    );
  },
);
