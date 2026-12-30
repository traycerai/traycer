import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { Marked, type Tokens } from "marked";
import { expect, it } from "vitest";
import {
  jsonContentToArtifactMarkdown,
  jsonContentToMarkdown,
} from "@traycer/protocol/common/json-content-serializer";
import { createIsolatedMarked } from "@/lib/markdown/isolated-marked";

const options = { gfm: true, breaks: true, pedantic: false };
const lexer = new Marked(options);
const reader = new MarkdownManager({
  extensions: [StarterKit, TableKit, Image],
  marked: createIsolatedMarked(),
  markedOptions: options,
});
const output = { platform: "POSIX", mentionFormat: "llm" } as const;

function readPictureAttrs(markdown: string) {
  const tokens: (Tokens.Link | Tokens.Image)[] = [];
  void lexer.walkTokens(lexer.lexer(markdown), (token) => {
    if (token.type === "link" || token.type === "image") {
      tokens.push(token as Tokens.Link | Tokens.Image);
    }
  });
  // The outermost comes first. An alt can hold what looks like another link.
  const outer = tokens.at(0);
  if (!outer) throw new Error("Lost the picture in " + markdown);
  const link = outer.type === "link" ? outer : undefined;
  if (link) expect(link.tokens, markdown).toHaveLength(1);
  const image = (link ? link.tokens[0] : outer) as Tokens.Image;
  expect(image.type, markdown).toBe("image");
  return {
    alt: image.text,
    src: image.href,
    href: link?.href,
    title: image.title,
    linkTitle: link?.title,
  };
}

function read(markdown: string, cell: boolean) {
  const attrs = readPictureAttrs(markdown);
  const document = reader.parse(markdown);
  const table = document.content?.[0];
  const holder = cell
    ? table?.content?.[1].content?.[0].content?.[0]
    : document.content?.[0];
  // The original reader keeps the image, but drops the surrounding link.
  expect(holder?.content, markdown).toMatchObject([
    { type: "image", attrs: { alt: attrs.alt, src: attrs.src } },
  ]);
  const picture = holder?.content?.[0];
  if (picture === undefined) throw new Error("Missing picture");
  picture.attrs = attrs;
  return { document, attrs, picture };
}

const cases = [
  ["\\[link\\](target)", "s", "a", "[link](target)"],
  ["a\\[b\\]", "s\\[", "a\\]", "a[b]"],
  ["&#91;b&#93; &amp;", "s\\]", "a\\[", "&#91;b&#93; &amp;"],
  ["a\\b", "<s\\\\x>", "<a\\\\x>", "a\\b"],
  ["a\\|b", "s\\|x", "h\\|x", "a|b"],
  ["a(b)", "<s (x)>", "<h (x)>", "a(b)"],
  ["a<b>", "<s\\<>", "<h\\>>", "a<b>"],
  ["图", "s\\`", "a", "图"],
  ["a\\`b", "s", "a", "a\\`b"],
  ["", "", "h", ""],
  ["x", "s", "", "x"],
  ["x", "s", "javascript:alert(1)", "x"],
];

it.each([false, true])(
  "keeps the image and both destinations through two reads (cell %s)",
  (cell) => {
    const wrap = (value: string) =>
      cell ? "| h |\n| --- |\n| " + value + " |" : value.replaceAll("\\|", "|");
    for (const [label, source, address, alt] of cases) {
      const raw = wrap("[![" + label + "](" + source + ")](" + address + ")");
      const first = read(raw, cell);
      expect(first.attrs.href, raw).toBeDefined();
      expect(first.attrs.alt).toBe(alt);
      for (const write of [
        jsonContentToArtifactMarkdown,
        jsonContentToMarkdown,
      ]) {
        const saved = write(first.document, output);
        const next = read(saved, cell);
        expect(next.attrs).toEqual(first.attrs);
        expect(write(next.document, output)).toBe(saved);
      }
    }
  },
);

it.each([
  "a\\[b",
  "a\\[b\\]",
  "a" + "\\".repeat(3) + "[b]",
  "a[b",
  "a]b",
  "[a[b]]",
  "a\\",
  "a\\\\",
  "a`b",
])(
  "keeps both destinations when the stored label %j needs escaping inside a link",
  (alt) => {
    for (const cell of [false, true]) {
      const { document, picture } = read(
        cell ? "| h |\n| --- |\n| [![x](s)](a) |" : "[![x](s)](a)",
        cell,
      );
      if (!picture.attrs) throw new Error("Missing picture");
      picture.attrs.alt = alt;
      const saved = jsonContentToArtifactMarkdown(document, output);
      const next = read(saved, cell);
      expect(next.attrs).toMatchObject({ src: "s", href: "a" });
      expect(jsonContentToArtifactMarkdown(next.document, output)).toBe(saved);
    }
  },
);

it.each([false, true])(
  "reads both escaped picture titles twice (cell %s)",
  (cell) => {
    const { document, picture } = read(
      cell ? "| h |\n| --- |\n| [![x](s)](a) |" : "[![x](s)](a)",
      cell,
    );
    const title = 'A ] "map" ` C:\\|Dock';
    const linkTitle = 'See "dock" | C:\\Maps';
    picture.attrs = { ...picture.attrs, title, linkTitle };
    const saved = jsonContentToArtifactMarkdown(document, output);
    const next = read(saved, cell);
    expect(next.attrs).toMatchObject({ title, linkTitle });
    expect(jsonContentToArtifactMarkdown(next.document, output)).toBe(saved);
  },
);

it.each([
  {
    attrs: { alt: "a\\|b", src: "x.png", title: 't\\|"x"' },
    expectedAlt: "a\\\\|b",
  },
  {
    attrs: {
      alt: "a\\|b",
      src: "x.png",
      title: null,
      href: "https://e.test/a|b",
      linkTitle: null,
    },
    expectedAlt: "a\\\\|b",
  },
  { attrs: { alt: "a", src: "p\\|q r.png", title: null }, expectedAlt: "a" },
  // The table strips one backslash and image text keeps the rest. Odd runs get longer, never shorter, then stay stable.
  ...[
    [0, 0],
    [1, 2],
    [2, 2],
    [3, 4],
  ].map(([run, kept]) => {
    const pipe = "\\".repeat(run) + "|";
    return {
      attrs: {
        alt: `a${pipe}b`,
        src: `p${pipe}q r.png`,
        title: `t${pipe}u`,
        href: `https://e.test/a${pipe}b`,
        linkTitle: `l${pipe}m`,
      },
      expectedAlt: "a" + "\\".repeat(kept) + "|b",
    };
  }),
])("keeps the picture in its own cell for $attrs", ({ attrs, expectedAlt }) => {
  const { document, picture } = read(
    "| h | h |\n| --- | --- |\n| ![x](s) | LAST |",
    true,
  );
  picture.attrs = attrs;
  const saved = jsonContentToArtifactMarkdown(document, output);
  const next = read(saved, true);
  expect(next.attrs).toEqual({ ...attrs, alt: expectedAlt });
  const last = next.document.content?.[0].content?.[1].content?.[1];
  expect(last?.content?.[0].content).toEqual([{ type: "text", text: "LAST" }]);
  expect(jsonContentToArtifactMarkdown(next.document, output)).toBe(saved);
});

it("keeps inline code in the next cell after a plain picture with backticks", () => {
  const { document, picture } = read(
    "| h | h |\n| --- | --- |\n| ![x](s) | `LAST` |",
    true,
  );
  picture.attrs = { src: "x", alt: "\\`|a`b``" };
  // This plain label already grows on every write, so check the neighboring cell on both reads.
  let current = document;
  for (let pass = 0; pass < 2; pass++) {
    const saved = jsonContentToArtifactMarkdown(current, output);
    current = reader.parse(saved);
    const last = current.content?.[0].content?.[1].content?.[1];
    expect(last?.content?.[0].content, saved).toEqual([
      { type: "text", text: "LAST", marks: [{ type: "code" }] },
    ]);
  }
});
