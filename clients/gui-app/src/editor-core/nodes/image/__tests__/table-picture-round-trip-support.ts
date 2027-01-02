import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { inflateSync } from "node:zlib";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { Marked, type Token, type Tokens } from "marked";
import { expect } from "vitest";
import { jsonContentToArtifactMarkdown as artifact } from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { createIsolatedMarked } from "@/lib/markdown/isolated-marked";

const options = { gfm: true, breaks: true, pedantic: false };
const lexer = new Marked(options);
export const reader = new MarkdownManager({
  extensions: [StarterKit, TableKit, Image],
  marked: createIsolatedMarked(),
  markedOptions: options,
});
export const output = { platform: "POSIX", mentionFormat: "llm" } as const;

export type Picture = {
  alt: string;
  src: string;
  title: string | null;
  href: string | null;
  linkTitle: string | null;
};

export const plain: Picture = {
  alt: "",
  src: "x",
  title: null,
  href: null,
  linkTitle: null,
};
export const titled = { ...plain, title: "t" };
export const linked = { ...plain, href: "h" };
export const both = { ...linked, title: "t", linkTitle: "l" };
const text = (value: string): JsonContent => ({ type: "text", text: value });
const code = (value: string): JsonContent => ({
  ...text(value),
  marks: [{ type: "code" }],
});
export const image = (attrs: Picture): JsonContent => ({
  type: "image",
  attrs,
  content: undefined,
});
export const paragraph = (content: JsonContent[]): JsonContent => ({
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

export const last = (attrs: Picture) =>
  table([[text("h")], [text("i")]], [[image(attrs)], [text("LAST")]]);
export const digest = (values: unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");

export const before = "| h | i |\n| --- | --- |\n| ";
const after = " | LAST |";
export function fragment(attrs: Picture): string {
  const md = artifact(last(attrs), output);
  if (!md.startsWith(before) || !md.endsWith(after)) throw new Error(md);
  return md.slice(before.length, -after.length);
}
const other = { ...plain, alt: "other", src: "y" };
const tickPicture = { ...plain, src: "`" };
const secondLink = {
  ...other,
  href: "https://example.test/b",
  linkTitle: "Second",
};
export const slot = "PICTURE";
export const layouts = [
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
export function read(markdown: string) {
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

// 7f9107c132, one compressed byte per alt in length then alphabet order.
// The byte counts consecutive exact reads with text, single, double and triple
// code fences. No input recovered exactness after its first broken layout.
const symbols = ["`", "\\", "[", "]", "a", "|"];
const alts: string[] = [];
let previous = [""];
for (let length = 1; length <= 5; length++) {
  previous = previous.flatMap((prefix) =>
    symbols.map((symbol) => prefix + symbol),
  );
  alts.push(...previous);
}
export const plainBaseline = {
  counts: [9172, 32, 0, 0, 126],
  hash: "fb7f5b23953d78ba36c03ee1db18d268cc46ddbbb43b180ecf41d0e1b24162e6",
  membership:
    "eNrt2TEOgCAMBdA24f5ndnBhATFRU/W9gYUOhcCPhoiI1mJinx3XtG6s4qjnlZrsxifloKt+n1dqoLKv5oY8vP6cZM77WamBCnJwVlfvadXvja+uCwAAADj3P+49Be7hPeVd65KHIA//locbi2oCGQ==",
};
export const titledBaseline = {
  counts: [6110, 134, 13, 1, 3072],
  hash: "f6fc60cc677a7b6118bce849ef2e34d65275bcad1750329cbd06ff9cc994ed9c",
  membership:
    "eNrtl+0KgCAMRaft/Z85GxSFuYJEZpz7Y/ZxSY7oNUW0SExbq9baVVXN49baL5fn5/sXfQ30ZKupWfWw3lE/e3S4p+/49FKvvv46D+GCKwLX4uahSi5qvd1HJhXlh++M8yTz+OwxM9zXd66Y+xdccAX6j2L/mooLzSXm4VzivMx5mf0LLrjIQ/KQ9QUXXOQhecj6ggsu8pA8ZH3BBVddVzCgMKQ=",
};
export const linkedBaseline = {
  counts: [8698, 47, 7, 1, 577],
  hash: "c8441799cc76a178ce89a8d3ce9991eef736d7f339695318734833c264f7cb8d",
  membership:
    "eNrtWdEOhCAM27j+/zcbDS9yMuZE7sQ20UTSjE2XWkBEBJANyJfk5zwKKTh7oBjf88s4NQAHoRzw5tzipK/IWtyBWu1WbudhzwU3J/B+pM7pBU8+3Sbq9FEiOXv6OdrzT8SsujFrXR9TD1dSSlrhWMoW6xzV1MynxdGNY9fu19XrGDnXb3NGSB9mxfU+/E+/MWtd/H9F6rrTHw7zkAT9Ifuw7/rrtIY7Qt1oMNz9M8i2vWnNSN144f4G920IgiAeDZ6nHPsNnqfwv0zfa3NmrIt6SD2kHlIPqYcLnlcJRQ==",
};

function linkedAlt(alt: string): string {
  let flat = alt.replace(/\\+(?=[[\]])/g, "");
  if (!/^(?:[^[\]]|\[[^[\]]*\])*$/.test(flat))
    flat = flat.replaceAll("[", "(").replaceAll("]", ")");
  return flat.endsWith("\\") ? flat + " " : flat;
}

function onlyAddedSlashes(input: string, decoded: string): boolean {
  let i = 0;
  for (const char of decoded) {
    if (input[i] === char) i++;
    else if (char !== "\\") return false;
  }
  return i === input.length;
}

function firstImageAlt(document: JsonContent): unknown {
  for (const row of document.content?.[0]?.content ?? []) {
    for (const cell of row.content ?? []) {
      const image = cell.content?.[0]?.content?.find(
        (node) => node.type === "image",
      );
      if (image) return image.attrs?.alt;
    }
  }
  return undefined;
}

function checkAlt(input: Picture, exact: boolean, mixed: boolean) {
  let firstAlt: string | undefined;
  const originalAlt = input.href ? linkedAlt(input.alt) : input.alt;
  for (const [name, build] of mixed ? layouts : layouts.slice(0, 2)) {
    const first = artifact(build(input), output);
    const { document, marked } = read(first);
    const alt = firstImageAlt(document);
    if (typeof alt !== "string") return name + " missing picture";
    const expected = build({ ...input, alt });
    if (
      !isDeepStrictEqual(document, expected) ||
      !isDeepStrictEqual(marked, expected)
    )
      return name + " picture or neighbour changed";
    // No added slash is permitted on any of the 8,704 layout-safe exact rows.
    if (exact && alt !== input.alt) return name + " unnecessary escape";
    if (!onlyAddedSlashes(originalAlt, alt)) return name + " lost character";
    if (mixed && alt.length <= input.alt.length)
      return name + " unsafe tick run";
    firstAlt ??= alt;
    if (firstAlt !== alt) return name + " layout-dependent label";
    if (artifact(document, output) !== first) return name + " unstable write";
  }
  return undefined;
}

export function checkShortLabels(
  shape: Picture,
  baseline: typeof plainBaseline,
) {
  const membership = inflateSync(Buffer.from(baseline.membership, "base64"));
  expect(membership).toHaveLength(alts.length);
  expect(digest(alts.map((alt, i) => [alt, membership[i]]))).toBe(
    baseline.hash,
  );
  expect(
    baseline.counts.map(
      (_, n) => membership.filter((value) => value === n).length,
    ),
  ).toEqual(baseline.counts);
  const failures: string[] = [];
  for (const [i, alt] of alts.entries()) {
    const n = membership[i];
    const failure = checkAlt({ ...shape, alt }, n === 4, n > 0 && n < 4);
    if (failure) failures.push(JSON.stringify([alt, failure]));
  }
  expect(failures.length, failures.slice(0, 5).join("\n")).toBe(0);
}
