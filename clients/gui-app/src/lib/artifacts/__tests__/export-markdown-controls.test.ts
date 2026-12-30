import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  inline,
  row,
} from "@/editor-core/nodes/image/__tests__/link-round-trip";
import { READERS } from "@/editor-core/__tests__/artifact-ingest-readers";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import { exported, paragraph, text } from "./export-fixtures";

const link = inline("docs", false, {
  href: "https://e.test/a(b)",
  title: null,
});
const mention = {
  type: "mention",
  attrs: {
    contextType: "spec",
    epicId: "e",
    id: "s",
    label: "Plan",
    relPath: "dir/file.md",
  },
};
const edge = [text("a"), text("!", "bold")];

it("changes only the failing span between code and a link, leaving the other blocks as exported", () => {
  const mixed = paragraph(
    text("code", "code"),
    text(" a"),
    text("!", "bold"),
    text(" "),
    link,
  );
  const picture = { type: "image", attrs: { src: "a b.png", alt: "chart" } };
  const md = exported(paragraph(mention), mixed, picture);
  expect(md).toBe(
    "@dir/file.md\n\n`code` &#97;**!** [docs](https://e.test/a(b))\n\n![chart](a b.png)",
  );
  for (const reader of READERS) {
    const block = reader.stored(md.split("\n\n")[1]).content?.[0];
    expect(
      block &&
        bundle.schema.nodeFromJSON(block).eq(bundle.schema.nodeFromJSON(mixed)),
    ).toBe(true);
  }
});

it("preserves working spellings and out-of-scope blocks from attached documents", () => {
  const cells = row("tableCell", [
    [text("one  two")],
    [inline("tick", false, { href: "a`b", title: null })],
  ]);
  const cases = {
    word: paragraph(text("hello", "bold"), text(".")),
    paired: paragraph(
      text("a"),
      text("x", "bold", "italic"),
      text("b", "strike"),
    ),
    escaping: paragraph(text("1. a_b *x* & <tag> \\ / !")),
    code: paragraph(text(" a ", "code"), text(" "), link),
    mixed: paragraph(link, text(" a"), text("!", "bold"), text(" "), mention),
    atom: paragraph(mention, text("!", "bold")),
    breaks: paragraph(...edge, { type: "hardBreak" }, text("now")),
    tab: paragraph(
      ...edge,
      text(" "),
      inline("go", false, { href: "a\tb", title: null }),
    ),
    control: paragraph(text("\u0080"), text("!", "italic")),
    numbered: paragraph(text("1. a"), text("!", "bold")),
    leading: paragraph(text(" a"), text("!", "bold")),
    trailing: paragraph(...edge, text(" ", "italic")),
    image: {
      type: "image",
      attrs: { src: "pic.png", alt: "chart", href: "h`", title: "a  b" },
    },
    headerless: { type: "table", content: [cells] },
    tabbed: {
      type: "table",
      content: [
        row("tableHeader", [[text("A")], [text("B")]]),
        row("tableCell", [
          [inline("go", false, { href: "x", title: "a\tb" })],
          [text("NEXT", "code")],
        ]),
      ],
    },
  };
  const output = Object.entries(cases).map(([id, block]) => [
    id,
    exported(block),
  ]);
  expect(
    createHash("sha256").update(JSON.stringify(output)).digest("hex"),
  ).toBe("2fcd3489fdc299dfc4c8ffefff825ddf934659d3ab2ac58e923071dfcdbefda9");
});

it("leaves the order and destination of a working bold link beside a repair intact", () => {
  const block = paragraph(
    ...edge,
    text(" and "),
    {
      type: "text",
      text: "text",
      marks: [{ type: "bold" }, { type: "link", attrs: { href: "a(b)" } }],
    },
    text("b"),
  );
  const md = exported(block);
  expect(md).toBe("&#97;**!** and [**text**](a(b))b");
  for (const reader of READERS) {
    const stored = reader.stored(md);
    expect(
      bundle.schema
        .nodeFromJSON(stored)
        .eq(bundle.schema.nodeFromJSON({ type: "doc", content: [block] })),
    ).toBe(true);
    expect(exported(...(stored.content ?? []))).toBe(md);
  }
});
