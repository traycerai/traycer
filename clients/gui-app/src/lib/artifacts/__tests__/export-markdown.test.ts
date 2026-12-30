import { unzipSync } from "fflate";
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
  "uses the same verified file for a download and a ZIP entry with %s",
  async (_, blocks, repair) => {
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
    const leaf = {
      id: "leaf",
      title: "Note",
      parentId: "root",
      markdown,
    };
    const common = { format: "markdown", archiveTitle: "Pages" } as const;
    const single = await createArtifactExport({
      ...common,
      archive: false,
      artifacts: [leaf],
    });
    const zip = await createArtifactExport({
      ...common,
      archive: true,
      artifacts: [
        { id: "root", title: "Plan", parentId: null, markdown: "index" },
        leaf,
      ],
    });
    expect(await single.blob.text()).toBe(markdown);
    expect(
      unzipSync(new Uint8Array(await zip.blob.arrayBuffer()))["Plan/Note.md"],
    ).toEqual(new Uint8Array(await single.blob.arrayBuffer()));
  },
);

it("skips parsing when every eligible block already has the page spelling", () => {
  const reader = vi.spyOn(bundle.markdownManager, "parse");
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
