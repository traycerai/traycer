import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Marked, type Token, type Tokens } from "marked";
import { expect, it } from "vitest";
import {
  createArtifactMarkdownSerializer,
  jsonContentToArtifactMarkdown as artifact,
  jsonContentToMarkdown as prompt,
} from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";

const output = { platform: "POSIX", mentionFormat: "llm" } as const;
const lexer = new Marked({ gfm: true, breaks: true, pedantic: false });
const values = [
  "simple",
  "a|b",
  "a\\|b",
  "a[b]",
  "a(b)",
  "a)b",
  "a b",
  "a\\",
  "a\\\\",
  "`",
  "a`b",
  "a``b",
  "a```b",
  "`a`",
  "a``b`c",
  "a`b``c",
  "a\\`b",
  "a\\\\`b",
  "a\\\\\\`b",
  "a`|b",
  "a[`]b",
  "a(`)b",
  "a ` b",
  "a`\\",
];
type Target = { href: string; title: string | null };
type Sample = Target & {
  label: "text" | "code" | "embedded" | "auto";
  field: string;
};
const samples: Sample[] = [];
for (const label of ["text", "code", "embedded"] as const) {
  for (const value of values) {
    samples.push({ label, field: "href", href: value, title: null });
    samples.push({ label, field: "title", href: "h", title: value });
  }
  samples.push({
    label,
    field: "both",
    href: "https://e.test/a`b|c",
    title: 'a "`" b',
  });
  samples.push({ label, field: "title", href: "", title: "T`" });
  samples.push({ label, field: "title", href: "", title: "Title" });
  samples.push({ label, field: "title", href: "h", title: "" });
  for (const [field, breaks] of [
    ["LF", "\n"],
    ["CR", "\r"],
    ["CRLF", "\r\n"],
  ]) {
    samples.push({
      label,
      field: "title",
      href: "h",
      title: "a" + breaks + "b",
    });
    for (const suffix of ["b", "b c"])
      samples.push({ label, field, href: "a" + breaks + suffix, title: null });
  }
}
for (const tail of [
  "path",
  "a|b",
  "a(b)",
  "a[b]",
  "a`b",
  "a``b",
  "a```b",
  "a`b``c",
  "`a`",
  "a`|b",
]) {
  samples.push({
    label: "auto",
    field: "auto",
    href: "https://e.test/" + tail,
    title: null,
  });
}

function inline(
  value: string,
  isCode: boolean,
  target: Target | null,
): JsonContent {
  const marks: NonNullable<JsonContent["marks"]> = [];
  if (isCode) marks.push({ type: "code" });
  if (target) marks.push({ type: "link", attrs: target });
  return marks.length
    ? { type: "text", text: value, marks }
    : { type: "text", text: value };
}

function row(type: string, cells: JsonContent[][]): JsonContent {
  return {
    type: "tableRow",
    content: cells.map((content) => ({
      type,
      content: [{ type: "paragraph", content }],
    })),
  };
}

const neighbours = ["plain", "code", "double", "triple", "escaped"] as const;
const positions = ["first", "middle", "last"] as const;
const layouts = ["body", "header", "quoted", "consecutive"] as const;
type Layout = (typeof layouts)[number];
function linkText({ label, href, title }: Sample) {
  const value = { text: "Link", code: "Link", embedded: "a`b", auto: href }[
    label
  ];
  return inline(value, label === "code" || label === "embedded", {
    href,
    title,
  });
}

function fixture(
  sample: Sample,
  layout: Layout,
  position: (typeof positions)[number],
  neighbour: (typeof neighbours)[number],
) {
  const target = [linkText(sample)];
  if (layout === "consecutive")
    target.push(inline("Next", false, { href: "next", title: "Second" }));
  const fence = {
    plain: "",
    code: "",
    double: "`",
    triple: "`b``",
    escaped: "`",
  }[neighbour];
  const adjacent = (id: string) => [
    neighbour === "escaped"
      ? inline(fence, false, null)
      : inline(id + fence + "Y", neighbour !== "plain", null),
  ];
  const focus = [target];
  if (position !== "first") focus.unshift(adjacent("A"));
  if (position !== "last") focus.push(adjacent("Z"));
  const other = focus.map((_, i) => [inline("column" + i, false, null)]);
  const table = {
    type: "table",
    content: [
      row("tableHeader", layout === "header" ? focus : other),
      row("tableCell", layout === "header" ? other : focus),
    ],
  };
  return {
    type: "doc",
    content: [
      layout === "quoted" ? { type: "blockquote", content: [table] } : table,
    ],
  };
}

function readInline(token: Token): JsonContent {
  const link = token.type === "link" ? (token as Tokens.Link) : undefined;
  if (
    link &&
    link.tokens.every((t) => t.type === "text" || t.type === "escape")
  ) {
    const value = link.tokens
      .map((t) => (t as Tokens.Text | Tokens.Escape).text)
      .join("");
    return inline(value, false, { href: link.href, title: link.title ?? null });
  }
  const child = link ? link.tokens[0] : token;
  if (
    (link && link.tokens.length !== 1) ||
    (child.type !== "text" &&
      child.type !== "escape" &&
      child.type !== "codespan")
  )
    return { type: "unexpected" };
  return inline(
    (child as Tokens.Text | Tokens.Escape | Tokens.Codespan).text,
    child.type === "codespan",
    link ? { href: link.href, title: link.title ?? null } : null,
  );
}

function markedDocument(md: string): JsonContent | undefined {
  const blocks = lexer.lexer(md).filter((token) => token.type !== "space");
  if (blocks.length !== 1) return;
  const quote =
    blocks[0].type === "blockquote"
      ? (blocks[0] as Tokens.Blockquote)
      : undefined;
  const inner = quote ? quote.tokens.filter((t) => t.type !== "space") : blocks;
  if (inner.length !== 1 || inner[0].type !== "table") return;
  const token = inner[0] as Tokens.Table;
  const cells = (items: Tokens.TableCell[]) =>
    items.map((cell) => cell.tokens.map(readInline));
  const table = {
    type: "table",
    content: [
      row("tableHeader", cells(token.header)),
      ...token.rows.map((items) => row("tableCell", cells(items))),
    ],
  };
  return {
    type: "doc",
    content: [quote ? { type: "blockquote", content: [table] } : table],
  };
}

function group(sample: Sample) {
  if (/[\r\n]/.test(sample.href)) return sample.field;
  if (!sample.href.includes("`") && !sample.title?.includes("`"))
    return "control";
  return sample.field;
}

function* examples(inputs: Sample[]) {
  for (const sample of inputs)
    for (const layout of layouts)
      for (const position of positions)
        for (const neighbour of neighbours) {
          const input = fixture(sample, layout, position, neighbour);
          yield { sample, layout, position, neighbour, input };
        }
}

function incremental(block: JsonContent) {
  const chunks: string[] = [];
  const writer = createArtifactMarkdownSerializer(output, (chunk) =>
    chunks.push(chunk),
  );
  writer.block(block);
  writer.finish();
  return chunks.join("");
}

const digest = (bytes: unknown[]) =>
  createHash("sha256").update(JSON.stringify(bytes)).digest("hex");

// Frozen at 09ce37fe89. All prompts and non-table artifacts retain their bytes.
it("preserves unaffected table targets and all prompt and outside-table bytes", () => {
  const pins = [];
  const prompts = [];
  for (const { sample, layout, position, neighbour, input } of examples(
    samples,
  )) {
    const key = [sample, layout, position, neighbour];
    if (group(sample) === "control")
      pins.push([...key, artifact(input, output)]);
    prompts.push([...key, prompt(input, output)]);
  }
  const outside = samples.map((sample) => {
    const block = { type: "paragraph", content: [linkText(sample)] };
    const doc = { type: "doc", content: [block] };
    return [
      sample,
      artifact(doc, output),
      incremental(block),
      prompt(doc, output),
    ];
  });
  expect(pins).toHaveLength(4380);
  expect(digest(pins)).toBe(
    "70ed901109cf7fd711d5b95d9ee630be186b463a1e7a84725bf2ae5eab35ced2",
  );
  expect(prompts).toHaveLength(11580);
  expect(digest(prompts)).toBe(
    "ad60b5a5e932a8ad04c52bdb7a53e0abfb6df1ba91333c1f1cc46540827a40aa",
  );
  expect(outside).toHaveLength(193);
  expect(digest(outside)).toBe(
    "fc007d7ff40bb8777ec297d47b218c7befe05001c0b2b2bcec835c814adc3a41",
  );
});

it.each(["control", "href", "title", "both", "auto", "LF", "CR", "CRLF"])(
  "keeps %s links and neighbouring cells through both table readers",
  (kind) => {
    const failures: string[] = [];
    for (const { sample, layout, position, neighbour, input } of examples(
      samples.filter((sample) => group(sample) === kind),
    )) {
      const expected = fixture(
        {
          ...sample,
          href: sample.href.replace(/\r\n?|\n/g, "<br>"),
          title: sample.title?.replace(/\r\n?|\n/g, " ") || null,
        },
        layout,
        position,
        neighbour,
      );
      const first = artifact(input, output);
      const document = bundle.markdownManager.parse(first);
      const marked = markedDocument(first);
      const second = artifact(document, output);
      if (
        !isDeepStrictEqual(document, expected) ||
        !isDeepStrictEqual(marked, expected) ||
        first !== second ||
        first !== incremental(input.content[0])
      )
        failures.push(
          JSON.stringify({
            sample,
            layout,
            position,
            neighbour,
            first,
            second,
          }),
        );
    }
    expect(failures.length, failures.slice(0, 1).join("\n")).toBe(0);
  },
);
