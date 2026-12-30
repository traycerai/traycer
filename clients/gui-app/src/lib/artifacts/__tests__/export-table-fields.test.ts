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

it("pads an aligned headerless column to the UTF-16 width of its repaired text", () => {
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
    "\n|              |     |\n| :------------: | ---: |\n| 🙂&#97;**!** | B   |\n",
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
