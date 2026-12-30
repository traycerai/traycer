import { expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import { READERS } from "@/editor-core/__tests__/artifact-ingest-readers";
import {
  inline,
  lexer,
  row,
} from "@/editor-core/nodes/image/__tests__/link-round-trip";
import { exported, paragraph, text } from "./export-fixtures";

function table(...blocks: JsonContent[]): JsonContent {
  const header = row("tableHeader", [[text("A")], [text("B")]]);
  const body = {
    type: "tableRow",
    content: [
      { type: "tableCell", content: blocks },
      { type: "tableCell", content: [paragraph(text("LAST", "code"))] },
    ],
  };
  return { type: "table", content: [header, body] };
}

it("keeps ticks, pipes and repeated spaces in the target before measuring the column", () => {
  const link = inline("go", false, { href: "a`|b", title: "two  words" });
  const block = table(paragraph(link));
  const md = exported(block);
  expect(md).toContain('[go](a\\`\\|b "two  words") | `LAST` |');
  const original = bundle.schema.nodeFromJSON({
    type: "doc",
    content: [block],
  });
  for (const reader of READERS) {
    const stored = reader.parse(md);
    expect(bundle.schema.nodeFromJSON(stored).eq(original), reader.name).toBe(
      true,
    );
    expect(exported(...(stored.content ?? []))).toBe(md);
  }
});

it("preserves a linked picture between cell paragraphs and the code in the next column", () => {
  const attrs = {
    src: "a  b.png",
    alt: "two  words",
    title: "a|b",
    href: "h`",
    linkTitle: "go  now",
  };
  const block = table(
    paragraph(text("first")),
    { type: "image", attrs },
    paragraph(text("last")),
  );
  const md = exported(block);
  expect(md).toContain(
    'first<br>[![two  words](<a  b.png> "a\\|b")](h\\` "go  now")<br>last | `LAST` |',
  );
  const tokens = lexer.lexer(md.trim());
  expect([...tokens]).toMatchObject([
    {
      type: "table",
      rows: [
        [
          {
            tokens: [
              { type: "text" },
              { type: "html" },
              { type: "link", href: attrs.href, title: attrs.linkTitle },
              { type: "html" },
              { type: "text" },
            ],
          },
          { tokens: [{ type: "codespan", text: "LAST" }] },
        ],
      ],
    },
  ]);
  for (const reader of READERS) {
    const cells = reader.parse(md).content?.[0].content?.[1].content;
    expect(cells).toMatchObject([
      {
        content: [
          {
            content: [
              { text: "first" },
              { type: "hardBreak" },
              {
                type: "image",
                attrs: { src: attrs.src, title: attrs.title, alt: attrs.alt },
              },
              { type: "hardBreak" },
              { text: "last" },
            ],
          },
        ],
      },
      { content: [{ content: [{ text: "LAST", marks: [{ type: "code" }] }] }] },
    ]);
  }
});

it("keeps a headerless table whose alignment would disappear in storage", () => {
  const block = {
    type: "table",
    content: [
      {
        type: "tableRow",
        content: [
          {
            type: "tableCell",
            attrs: { align: "center" },
            content: [paragraph(text("🙂a"), text("!", "bold"))],
          },
          {
            type: "tableCell",
            attrs: { align: "right" },
            content: [paragraph(text("B"))],
          },
        ],
      },
    ],
  };
  expect(exported(block)).toBe(
    bundle.markdownManager.serialize({ type: "doc", content: [block] }),
  );
});

it("leaves a picture spelling alone if the proposed alt would grow a backslash", () => {
  const block = table({
    type: "image",
    attrs: { src: "x", alt: "a\\|b", title: "t`" },
  });
  expect(exported(block)).toBe(
    bundle.markdownManager.serialize({ type: "doc", content: [block] }),
  );
});

const edge = paragraph(text("a"), text("!", "bold"));

it.each([
  {
    name: "link",
    first: paragraph(inline("test", false, { href: "a`b", title: null })),
  },
  { name: "mark", first: edge },
])(
  "keeps both paragraphs' original spelling when storage would join them ($name)",
  ({ first }) => {
    const block = table(first, paragraph(text("more")));
    expect(exported(block)).toBe(
      bundle.markdownManager.serialize({ type: "doc", content: [block] }),
    );
  },
);

it("keeps the whole table when storage would drop the column alignment", () => {
  const block = table(edge);
  for (const line of block.content ?? [])
    for (const cell of line.content ?? []) cell.attrs = { align: "center" };
  expect(exported(block)).toBe(
    bundle.markdownManager.serialize({ type: "doc", content: [block] }),
  );
});

function besideDocs(first: JsonContent) {
  const block = table(first);
  const [header, body] = block.content ?? [];
  header.content?.splice(1, 0, {
    type: "tableHeader",
    content: [paragraph(text("docs"))],
  });
  body.content?.splice(1, 0, {
    type: "tableCell",
    content: [paragraph(inline("docs", false, { href: "a(b)", title: null }))],
  });
  return block;
}

it("measures columns from the repaired cell and the untouched link", () => {
  const block = besideDocs(edge);
  const md = exported(block);
  expect(md).toBe(
    "\n| A          | docs         | B      |\n| ---------- | ------------ | ------ |\n| &#97;**!** | [docs](a(b)) | `LAST` |\n",
  );
  for (const reader of READERS) {
    const stored = reader.stored(md);
    expect(
      stored.content?.[0].content?.[1].content?.map((cell) => cell.content),
    ).toMatchObject([
      [{ content: [{ text: "a" }, { text: "!", marks: [{ type: "bold" }] }] }],
      [
        {
          content: [
            {
              text: "docs",
              marks: [{ type: "link", attrs: { href: "a(b)" } }],
            },
          ],
        },
      ],
      [{ content: [{ text: "LAST", marks: [{ type: "code" }] }] }],
    ]);
    expect(exported(...(stored.content ?? []))).toBe(md);
  }
});

it("preserves a working field swallowed by a backtick in the previous column", () => {
  const block = besideDocs(
    paragraph(inline("one", false, { href: "a`b", title: null })),
  );
  expect(exported(block)).toContain("[one](a\\`b) | [docs](a(b)) | `LAST`");
});

it("keeps the next link's target when two links touch in a cell", () => {
  const block = table(
    paragraph(
      inline("one", false, { href: "a b", title: null }),
      inline("docs", false, { href: "a(b)", title: null }),
    ),
  );
  expect(exported(block)).toContain("[one](<a b>)[docs](a(b))");
});
