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

function read(markdown: string, cell: boolean) {
  const links: Tokens.Link[] = [];
  void lexer.walkTokens(lexer.lexer(markdown), (token) => {
    if (token.type === "link") links.push(token as Tokens.Link);
  });
  // The outermost comes first. An alt can hold what looks like another link.
  const link = links.at(0);
  if (link === undefined) throw new Error("Lost the link in " + markdown);
  expect(link.tokens, markdown).toHaveLength(1);
  const image = link.tokens[0] as Tokens.Image;
  expect(image.type, markdown).toBe("image");
  const attrs = {
    alt: image.text,
    src: image.href,
    href: link.href,
    title: image.title,
    linkTitle: link.title,
  };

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
