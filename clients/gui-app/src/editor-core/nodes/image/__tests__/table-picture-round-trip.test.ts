import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { Marked, type Token, type Tokens } from "marked";
import { expect, it } from "vitest";
import {
  jsonContentToArtifactMarkdown as artifact,
  jsonContentToMarkdown as prompt,
} from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { createIsolatedMarked } from "@/lib/markdown/isolated-marked";

const options = { gfm: true, breaks: true, pedantic: false };
const lexer = new Marked(options);
const reader = new MarkdownManager({
  extensions: [StarterKit, TableKit, Image],
  marked: createIsolatedMarked(),
  markedOptions: options,
});
const output = { platform: "POSIX", mentionFormat: "llm" } as const;

type Picture = {
  alt: string;
  src: string;
  title: string | null;
  href: string | null;
  linkTitle: string | null;
};

const plain: Picture = {
  alt: "",
  src: "x",
  title: null,
  href: null,
  linkTitle: null,
};
const titled = { ...plain, title: "t" };
const linked = { ...plain, href: "h" };
const both = { ...linked, title: "t", linkTitle: "l" };
const fields = ["alt", "src", "title", "href", "linkTitle"] as const;
const alphabet = [
  "a",
  " ",
  "\\",
  "\\\\",
  "\\\\\\",
  "|",
  "`",
  "``",
  "[",
  "]",
  "(",
  ")",
  '"',
];
const values = new Set([
  ...alphabet.flatMap((char) => [char, char + "|", char + "`"]),
  "a b",
  "a[b]",
  "a\\b",
  "a\\|b",
  "a`b`c",
  "\\`|a`b``",
]);

function* pictures() {
  for (const shape of [plain, titled, linked, both]) {
    yield shape;
    yield { ...shape, alt: "`a``" };
    yield { ...shape, alt: "a" + "\\".repeat(3) + "|b\\" };
    yield { ...shape, alt: "a\\\\|b`" };
    for (const field of fields) {
      if (shape[field] === null) continue;
      for (const value of values) yield { ...shape, [field]: value };
    }
  }
  for (const value of alphabet) {
    yield {
      ...both,
      alt: value + "|",
      src: value + "`",
      title: value,
      href: value,
      linkTitle: value,
    };
  }
}

// Keep the linked-label conventions, then require the minimum extra slashes
// for literal pipes, trailing runs and backticks outside a complete code span.
function expectedAlt({ alt, href }: Picture): string {
  // The two paired controls need no changes. All other delimiters in this
  // alphabet are unmatched or belong to runs of different lengths.
  if (alt === "a`b`c" || alt === "a[b]") return alt;
  if (href !== null) {
    alt = alt.replace("[", "(").replace("]", ")");
    if (alt.endsWith("\\")) alt += " ";
  }
  return alt.replace(
    /(\\*)([|`]|$)/g,
    (run: string, slashes: string, end: string) =>
      slashes.length % 2 === (end === "`" ? 1 : 0) ? run : "\\" + run,
  );
}

const original = [...pictures()];

// Frozen at 7f9107c132. IDs refer to the original generator above, independent
// of which characters the current writer chooses to escape.
const labelIds = new Set([
  1, 2, 3, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27,
  28, 29, 30, 31, 32, 35, 38, 41, 43, 44, 45, 47, 93, 94, 95, 107, 108, 139,
  229, 231, 243, 275, 365, 367, 379, 411,
]);
const tickOffsets = [
  2, 5, 8, 11, 14, 17, 18, 19, 20, 21, 22, 25, 28, 31, 34, 37, 42, 43,
];
const metadataIds = new Set([
  ...[48, 140, 184, 320, 500, 544].flatMap((start) =>
    tickOffsets.map((i) => start + i),
  ),
  594,
  595,
]);
const batches = [
  {
    name: "plain",
    start: 0,
    count: 92,
    pinned: 41,
    table: "2d39949d69d955fa049bc06355e1bdfde305c135e348bc37229b6c84de01b784",
    outside: "1fcde78e7546298b51a40b454bac994813e28316111f4c9d4ba4d9dfaa8135dc",
    prompts: "5b747890c9ed9d861b23ca8262195c8ab3b7fdb5479e8300531ddde479f81ab0",
  },
  {
    name: "titled",
    start: 92,
    count: 136,
    pinned: 94,
    table: "e49ee8c34f21ad32c80a57ff4af107ed260f45998311d91064cd01c18b8419db",
    outside: "6ef90622682180e46f3a4892d6122fd5251749a18fe0992a1c9ebc9b40b4eb55",
    prompts: "abd792d41da151db4d46a743d1bc1dcfd7da4f2dfff40d9a0f49cab336a58a55",
  },
  {
    name: "linked",
    start: 228,
    count: 136,
    pinned: 114,
    table: "9dea184803bbb41a069f8e7894db78a60430286068d218883e02262001e8295c",
    outside: "33084c9ec59558588b5833e4dda4f3b4091ec9929c0b3648d25492c95dbe6e44",
    prompts: "0ec5c82e34de554c6e52e04e37e5f91c729608246fbe7cae4cc9deebcad4c8cf",
  },
  {
    name: "both",
    start: 364,
    count: 237,
    pinned: 195,
    table: "e593ea74f4423ebf8b409eff5d31c5b6546864d1400d84626559d4ccfe5b8fcf",
    outside: "03ea6f077f2df849a3430b86215dd075ebd310b131ad234c11cf1305f4a3f07f",
    prompts: "7814bc0a6ffbc3807e933a982b6f40c569a03423690925ffba9a1760bec30a73",
  },
];

const text = (value: string): JsonContent => ({ type: "text", text: value });
const code = (value: string): JsonContent => ({
  ...text(value),
  marks: [{ type: "code" }],
});
const image = (attrs: Picture): JsonContent => ({
  type: "image",
  attrs,
  content: undefined,
});
const paragraph = (content: JsonContent[]): JsonContent => ({
  type: "paragraph",
  content,
});
function row(type: string, cells: JsonContent[][]): JsonContent {
  return {
    type: "tableRow",
    content: cells.map((content) => ({ type, content: [paragraph(content)] })),
  };
}
function table(header: JsonContent[][], body: JsonContent[][]): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "table",
        content: [row("tableHeader", header), row("tableCell", body)],
      },
    ],
  };
}

const last = (attrs: Picture) =>
  table([[text("h")], [text("i")]], [[image(attrs)], [text("LAST")]]);
const digest = (values: unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");

it("partitions the original 601 pictures into three disjoint sets", () => {
  expect(original).toHaveLength(601);
  expect(labelIds.size).toBe(47);
  expect(metadataIds.size).toBe(110);
  expect(
    original.filter((_, id) => !labelIds.has(id) && !metadataIds.has(id)),
  ).toHaveLength(444);
});

it.each(batches)(
  "preserves $name picture bytes in unaffected contexts",
  (batch) => {
    const entries = original
      .slice(batch.start, batch.start + batch.count)
      .map((attrs, i) => {
        const id = batch.start + i;
        const tuple = fields.map((field) => attrs[field]);
        const outside = { type: "doc", content: [paragraph([image(attrs)])] };
        return { id, tuple, doc: last(attrs), outside };
      });
    const pinned = entries.filter(
      ({ id }) => !labelIds.has(id) && !metadataIds.has(id),
    );
    expect(pinned).toHaveLength(batch.pinned);
    expect(
      digest(pinned.map(({ tuple, doc }) => [tuple, artifact(doc, output)])),
    ).toBe(batch.table);
    expect(
      digest(
        entries.map(({ tuple, outside }) => [tuple, artifact(outside, output)]),
      ),
    ).toBe(batch.outside);
    expect(
      digest(
        entries.map(({ tuple, doc, outside }) => [
          tuple,
          prompt(doc, output),
          prompt(outside, output),
        ]),
      ),
    ).toBe(batch.prompts);
  },
);

const before = "| h | i |\n| --- | --- |\n| ";
const after = " | LAST |";
function fragment(attrs: Picture): string {
  const md = artifact(last(attrs), output);
  if (!md.startsWith(before) || !md.endsWith(after)) throw new Error(md);
  return md.slice(before.length, -after.length);
}
it("keeps ordinary pipes and self-contained code spans", () => {
  expect(fragment({ ...plain, alt: "|" })).toBe("![\\|](x)");
  expect(fragment({ ...linked, alt: "a`b`c" })).toBe("[![a`b`c](x)](h)");
  expect(fragment({ ...titled, src: "a b" })).toBe('![](<a b> "t")');
});

const other = { ...plain, alt: "other", src: "y" };
const tickPicture = { ...plain, src: "`" };
const secondLink = {
  ...other,
  href: "https://example.test/b",
  linkTitle: "Second",
};
const slot = "PICTURE";
const layouts = [
  ["text", last, before + slot + after],
  ...[
    ["code after", "LAST", "`LAST`"],
    ["double code after", "a`b", "``a`b``"],
    ["triple code after", "a`b``c", "```a`b``c```"],
  ].map(
    ([name, value, md]) =>
      [
        name,
        (p: Picture) =>
          table([[text("h")], [text("i")]], [[image(p)], [code(value)]]),
        before + slot + " | " + md + " |",
      ] as const,
  ),
  [
    "code before",
    (p: Picture) =>
      table([[text("h")], [text("i")]], [[code("FIRST")], [image(p)]]),
    before + "`FIRST` | " + slot + " |",
  ],
  ...[other, tickPicture].map(
    (neighbour) =>
      [
        "picture " + neighbour.src,
        (p: Picture) =>
          table([[text("h")], [text("i")]], [[image(p)], [image(neighbour)]]),
        before + slot + " | " + fragment(neighbour) + " |",
      ] as const,
  ),
  [
    "header",
    (p: Picture) => table([[image(p)]], [[text("LAST")]]),
    "| " + slot + " |\n| --- |\n| LAST |",
  ],
  [
    "single column",
    (p: Picture) => table([[text("h")]], [[image(p)]]),
    "| h |\n| --- |\n| " + slot + " |",
  ],
  [
    "middle",
    (p: Picture) =>
      table(
        [[text("h")], [text("i")], [text("j")]],
        [[code("FIRST")], [image(p)], [code("LAST")]],
      ),
    "| h | i | j |\n| --- | --- | --- |\n| `FIRST` | " + slot + " | `LAST` |",
  ],
  [
    "shared cell",
    (p: Picture) =>
      table(
        [[text("h")]],
        [
          [
            text("A "),
            image(p),
            text(" and "),
            image(secondLink),
            text(" end"),
          ],
        ],
      ),
    "| h |\n| --- |\n| A " + slot + " and " + fragment(secondLink) + " end |",
  ],
] as const;

function readImage(outer: Token): Picture | undefined {
  const link = outer.type === "link" ? (outer as Tokens.Link) : undefined;
  if (link && link.tokens.length !== 1) return;
  const token = link ? link.tokens[0] : outer;
  if (token.type !== "image") return;
  const image = token as Tokens.Image;
  return {
    alt: image.text,
    src: image.href,
    title: image.title,
    href: link?.href ?? null,
    linkTitle: link?.title ?? null,
  };
}

function readInline(token: Token): JsonContent {
  if (token.type === "text") return text((token as Tokens.Text).text);
  if (token.type === "codespan") return code((token as Tokens.Codespan).text);
  const attrs = readImage(token);
  return attrs ? image(attrs) : { type: token.type };
}
function read(markdown: string) {
  const document = reader.parse(markdown);
  const first = lexer.lexer(markdown)[0];
  if (first.type !== "table") return { document, marked: undefined };
  const block = first as Tokens.Table;
  if (block.rows.length !== 1) return { document, marked: undefined };
  const cells = (items: Tokens.TableCell[], index: number) =>
    items.map((cell, col) => {
      const nodes = cell.tokens.map(readInline);
      const paragraphNodes =
        document.content?.[0].content?.[index]?.content?.[col]?.content?.[0]
          ?.content;
      // Tiptap drops image links. Restore just those fields from the same marked token.
      nodes.forEach((node, i) => {
        const tip = paragraphNodes?.[i];
        if (node.type === "image" && tip?.type === "image") {
          tip.attrs = {
            ...tip.attrs,
            href: node.attrs?.href,
            linkTitle: node.attrs?.linkTitle,
          };
        }
      });
      return nodes;
    });
  return {
    document,
    marked: table(cells(block.header, 0), cells(block.rows[0], 1)),
  };
}

type Sample = { input: Picture; expected: Picture };
const cases: Sample[] = original.map((input) => ({
  input,
  expected: { ...input, alt: expectedAlt(input) },
}));

function extraCases() {
  const extra: Sample[] = [];
  function add(input: Picture, changes: Partial<Picture>) {
    extra.push({ input, expected: { ...input, ...changes } });
  }
  for (const shape of [plain, titled, linked, both]) {
    for (const alt of [
      "a\tb",
      "<br>",
      "<br/>",
      "a<b>c",
      "&amp; & &#91;",
      "!*_~",
      "海🌊",
      "[a][b]",
      "``a``",
      "\\`".repeat(128),
    ])
      add({ ...shape, alt }, {});
    for (const newline of ["\n", "\r\n"])
      add({ ...shape, alt: "a" + newline + "b" }, { alt: "a<br>b" });
    for (const [alt, unlinkedAlt, linkedAlt] of [
      ["[[a]]", "[[a]]", "((a))"],
      ["\\[a\\]", "\\[a\\]", "[a]"],
      ["\\[", "\\\\[", "("],
      ["a\\]b", "a\\\\]b", "a)b"],
      ["\\[a\\]\\[b\\]", "\\[a\\]\\[b\\]", "[a][b]"],
      ["a\\\\[b]", "a\\\\[b]", "a[b]"],
    ] as const) {
      add({ ...shape, alt }, { alt: shape.href ? linkedAlt : unlinkedAlt });
    }
    const ticks = "`".repeat(64) + "a" + "`".repeat(65);
    add(
      { ...shape, alt: ticks },
      { alt: "\\`".repeat(64) + "a" + "\\`".repeat(65) },
    );
    for (const field of ["src", "title", "href", "linkTitle"] as const) {
      if (shape[field] === null) continue;
      for (const value of [
        "a\tb",
        "<br>",
        "a<b>&amp;",
        "!_*~海",
        "https://example.test/a b|c`d)",
        "a'\"b",
        "a[b][c]",
      ])
        add({ ...shape, [field]: value }, {});
    }
  }
  for (const newline of ["\n", "\r\n"]) {
    add(
      { ...both, title: "a" + newline + "b", linkTitle: "c" + newline + "d" },
      { title: "a b", linkTitle: "c d" },
    );
  }
  for (const newline of ["\n", "\r", "\r\n"]) {
    for (const shape of [plain, titled, linked, both]) {
      add({ ...shape, src: "a" + newline + "b" }, { src: "a<br>b" });
      if (shape.href)
        add({ ...shape, href: "a" + newline + "b" }, { href: "a<br>b" });
    }
  }
  add({ ...both, src: "", href: "" }, {});
  add({ ...both, title: "", linkTitle: "" }, { title: null, linkTitle: null });
  return extra;
}

const allCases = [...cases, ...extraCases()];
it.each(layouts)("round-trips each picture in %s", (name, build, template) => {
  const failures: string[] = [];
  for (const [id, { input, expected }] of allCases.entries()) {
    const target = build(expected);
    const first = artifact(build(input), output);
    const one = read(first);
    const second = artifact(one.document, output);
    const two = read(second);
    const third = artifact(two.document, output);
    const identical = first === template.replace(slot, () => fragment(input));
    const exact = [one, two].every(
      ({ document, marked }) =>
        isDeepStrictEqual(document, target) &&
        isDeepStrictEqual(marked, target),
    );
    if (!identical || !exact || first !== second || second !== third) {
      failures.push(JSON.stringify({ id, input, expected, first, second }));
    }
  }
  expect(failures.length, name + "\n" + failures.slice(0, 2).join("\n")).toBe(
    0,
  );
});

it("omits a plain picture with no source", () => {
  expect(fragment({ ...plain, src: "" })).toBe("");
});
it("preserves what the reader can recover from old tables", () => {
  const body = (row: string) =>
    reader.parse(before + row).content?.[0].content?.[1].content;
  expect(body("![](`) | `LAST` |")?.[1].content?.[0].content).toEqual([]);
  expect(body("![\\\\[](x) | LAST |")?.[0].content?.[0].content?.[0].type).toBe(
    "text",
  );
  expect(
    body("![a\\\\b](x) | LAST |")?.[0].content?.[0].content?.[0].attrs?.alt,
  ).toBe("a\\\\b");
  expect(reader.parse("![map](<a b.png>)").content?.[0].attrs).toMatchObject({
    src: "a b.png",
    alt: "map",
  });
});
