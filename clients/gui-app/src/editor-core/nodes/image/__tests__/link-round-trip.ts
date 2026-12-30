import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { Marked, type Token, type Tokens } from "marked";
import { expect, it } from "vitest";
import {
  createArtifactMarkdownSerializer,
  jsonContentToArtifactMarkdown as artifact,
} from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";

export const output = { platform: "POSIX", mentionFormat: "llm" } as const;
export const lexer = new Marked({ gfm: true, breaks: true, pedantic: false });

export type Target = { href: string; title: string | null };
export function inline(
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

export function row(type: string, cells: JsonContent[][]): JsonContent {
  return {
    type: "tableRow",
    content: cells.map((content) => ({
      type,
      content: [{ type: "paragraph", content }],
    })),
  };
}

function readSpan(
  span: Tokens.Link | Tokens.Strong | Tokens.Em,
): JsonContent[] {
  const mark =
    span.type === "link"
      ? {
          type: "link",
          attrs: { href: span.href, title: span.title ?? null },
        }
      : { type: span.type === "strong" ? "bold" : "italic" };
  return readTokens(span.tokens).map((child) => ({
    ...child,
    marks: [...(child.marks ?? []), mark],
  }));
}

// Join marked's adjacent text and escapes within the same formatting span.
// Keep link boundaries and reject unexpected nodes such as pictures.
function readTokens(tokens: Token[]): JsonContent[] {
  const content: JsonContent[] = [];
  for (const token of tokens) {
    if (
      token.type === "link" ||
      token.type === "strong" ||
      token.type === "em"
    ) {
      content.push(
        ...readSpan(token as Tokens.Link | Tokens.Strong | Tokens.Em),
      );
    } else if (token.type === "codespan") {
      content.push(inline((token as Tokens.Codespan).text, true, null));
    } else if (
      token.type === "text" ||
      token.type === "escape" ||
      token.type === "br"
    ) {
      const value =
        token.type === "br"
          ? "\n"
          : (token as Tokens.Text | Tokens.Escape).text;
      const last = content.at(-1);
      if (last?.type === "text" && !last.marks)
        last.text = (last.text ?? "") + value;
      else content.push(inline(value, false, null));
    } else {
      content.push({ type: "unexpected" });
    }
  }
  return content;
}

export function markedDocument(tokens: Token[]): JsonContent | undefined {
  const blocks = tokens.filter((token) => token.type !== "space");
  if (blocks.length !== 1) return;
  const quote =
    blocks[0].type === "blockquote"
      ? (blocks[0] as Tokens.Blockquote)
      : undefined;
  const inner = quote ? quote.tokens.filter((t) => t.type !== "space") : blocks;
  if (inner.length !== 1 || inner[0].type !== "table") return;
  const token = inner[0] as Tokens.Table;
  const cells = (items: Tokens.TableCell[]) =>
    items.map((cell) => readTokens(cell.tokens));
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

export function incremental(block: JsonContent) {
  const chunks: string[] = [];
  const writer = createArtifactMarkdownSerializer(output, (chunk) =>
    chunks.push(chunk),
  );
  writer.block(block);
  writer.finish();
  return chunks.join("");
}

const tails: string[] = [];
let shorter = [""];
// Three characters put a formatting boundary on either side of ](.
// Also try the shortest complete link and image in every layout.
for (let i = 1; i <= 3; i++) {
  shorter = shorter.flatMap((prefix) =>
    ["[", "]", "(", ")", "!", "\\", "`", "a"].map((c) => prefix + c),
  );
  tails.push(...shorter);
}
tails.push("[]()", "![]()");
export const places = ["paragraph", "plain", "code"] as const;
export const shapes = ["ordinary", "ticked", "self"] as const;
type Place = (typeof places)[number];
type Shape = (typeof shapes)[number];

function labelFields(tail: string, shape: Shape) {
  const text = shape === "self" ? "https://e.test/" + tail : tail;
  const href = { ordinary: "h", ticked: "h`", self: text }[shape];
  return { text, href };
}

export function labelDoc(
  tail: string,
  shape: Shape,
  prefix: string,
  place: Place,
) {
  const { text, href } = labelFields(tail, shape);
  const content = [inline(text, false, { href, title: null })];
  if (prefix) content.unshift(inline(prefix, false, null));
  return labelLayout(content, place);
}
export function labelLayout(content: JsonContent[], place: Place) {
  const body =
    place === "paragraph"
      ? { type: "paragraph", content }
      : {
          type: "table",
          content: [
            row("tableHeader", [
              [inline("x", false, null)],
              [inline("y", false, null)],
            ]),
            row("tableCell", [
              content,
              [inline("NEXT", place === "code", null)],
            ]),
          ],
        };
  return { type: "doc", content: [body] };
}
function splitLabel(text: string, href: string, start: number, end: number) {
  const pieces: JsonContent[] = [];
  for (const [i, value] of [
    text.slice(0, start),
    text.slice(start, end),
    text.slice(end),
  ].entries()) {
    if (!value) continue;
    const node = inline(value, false, { href, title: null });
    if (i === 1) node.marks?.unshift({ type: "bold" });
    pieces.push(node);
  }
  return pieces;
}
function fromMarked(tokens: Token[], place: string) {
  if (place !== "paragraph") return markedDocument(tokens);
  if (tokens.length !== 1 || tokens[0].type !== "paragraph") return;
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: readTokens((tokens[0] as Tokens.Paragraph).tokens),
      },
    ],
  };
}
// Each compressed byte is 1 if both readers recovered the input on
// 09ce37fe89. Paragraphs and plain neighbours had identical membership.
// Pin the current Markdown for those rows, including intentional escapes.
const plainMembership = {
  short: {
    mask: "eNrt1SEOADAIBDD4/6enZxaSXYJpDQoB2bhu+FcQ4jeRuUl2gHRDuiHd4PWg5vW6ZaU/1R/Jlu35IeAAtvIPRg==",
    exact: 3909,
  },
  split: {
    mask: "eNrt2UEKhDAQRcHf97+0BBTMpl0FCak3yDA4mxKEpFP1LlWrf2f6fJTt7w9xc/Hz8/Pzn+pPd2X/+/0/7gcxer4lSZL+a/ksxGzE3oCfn5+f32yknY1YjXgb+fn5+fmtRpzUSJIkJzVmI/YG/Pz8/PxmI05qvI38/Pz8/FYjTmokSZKc1Ngb8PPz8/ObjZw2G7kA084thQ==",
    exact: 11652,
  },
};
const codeMembership = {
  short: {
    mask: "eNrt1jEKwDAMQ1H7/pfukhQaSusSDx3eX0QGgQO2UCawTwBNuCbIJAAAnnrSrEt1HW7+n/jnu6rXfvN9jntfngv1rsseBn+PvykXijoGimWTdv/vpmVSQyYdAFEI+Q==",
    exact: 2296,
  },
  split: {
    mask: "eNrt2tEOgjAMBdDu/3/akCEyw7oXiAPPMWQhRc3dG11L2YtSrr6P5jMQt68viZNLfvnll1/+f80f2RX3r+dPrBuxeK8AAL9zeS9Eb8S7gfzyyy+//HojeiMAAAAAAABTak65vk7yzrhv/yuaqZHs4HB9fvp6tq+f0AdXpPHll19++R+ff/j9yevDuZH+D9SlM1FRa/25jFnq3Xix7c/xRMm2h+ZGAAC9Eb0R70byyy+/3ojeiN5IXV/GUhn1",
    exact: 6644,
  },
};

function* labels() {
  for (const shape of shapes)
    for (const prefix of ["", "!", "a"])
      for (const tail of tails) yield { shape, prefix, tail };
}

function membership(place: Place, kind: "short" | "split") {
  const pin = (place === "code" ? codeMembership : plainMembership)[kind];
  const exact = inflateSync(Buffer.from(pin.mask, "base64"));
  expect(exact.reduce((sum, flag) => sum + flag, 0)).toBe(pin.exact);
  return exact;
}

export function checkLabel(
  input: JsonContent & { content: JsonContent[] },
  place: string,
  md: string,
): string | undefined {
  const parsed = bundle.markdownManager.parse(md);
  if (!isDeepStrictEqual(parsed, input)) return "GUI read";
  if (!isDeepStrictEqual(fromMarked(lexer.lexer(md), place), input))
    return "marked read";
  if (artifact(parsed, output) !== md) return "second write";
  if (incremental(input.content[0]) !== md) return "incremental";
  return undefined;
}

type Split = {
  text: string;
  href: string;
  prefix: string;
  place: Place;
  start: number;
  end: number;
};

// Punctuation on the bold side and a letter on the plain side can make
// the emphasis delimiter literal, even without a link.
function punctuationBoundary({ text, start, end }: Split) {
  return (
    (start > 0 &&
      /[a-z]/i.test(text[start - 1]) &&
      !/[a-z]/i.test(text[start])) ||
    (end < text.length &&
      /[a-z]/i.test(text[end]) &&
      !/[a-z]/i.test(text[end - 1]))
  );
}

function carriesLinkedText(label: JsonContent[], text: string, href: string) {
  let typed = 0;
  for (const run of label) {
    const links = run.marks?.filter((mark) => mark.type === "link");
    if (
      run.type !== "text" ||
      !run.text ||
      links?.length !== 1 ||
      !isDeepStrictEqual(links[0].attrs, { href, title: null })
    )
      return false;
    for (const char of run.text) if (char === text[typed]) typed++;
  }
  return typed === text.length;
}

function keepsLink(
  doc: JsonContent | undefined,
  { text, href, prefix, place }: Split,
) {
  const block = doc?.content?.[0];
  const paragraph =
    place === "paragraph"
      ? block
      : block?.content?.[1]?.content?.[0]?.content?.[0];
  const runs = paragraph?.content;
  if (!runs) return false;
  const label = runs.slice(prefix ? 1 : 0);
  if (!carriesLinkedText(label, text, href)) return false;
  if (prefix) label.unshift(inline(prefix, false, null));
  return isDeepStrictEqual(doc, labelLayout(label, place));
}

export function checkSplit(input: Split, exactOnMain: boolean) {
  const { text, href, start, end, prefix, place } = input;
  const content = splitLabel(text, href, start, end);
  if (prefix) content.unshift(inline(prefix, false, null));
  const doc = labelLayout(content, place);
  const md = artifact(doc, output);
  const limited = punctuationBoundary(input);
  if (!limited || exactOnMain) {
    const failure = checkLabel(doc, place, md);
    if (failure) throw new Error(failure + " for " + md);
  } else {
    let links = 0;
    const tokens = lexer.lexer(md);
    void lexer.walkTokens(tokens, (token) => {
      if (token.type === "link") links++;
    });
    if (
      links !== 1 ||
      !keepsLink(bundle.markdownManager.parse(md), input) ||
      !keepsLink(fromMarked(tokens, place), input)
    )
      throw new Error("Changed link in " + md);
    if (incremental(doc.content[0]) !== md)
      throw new Error("Incremental mismatch for " + md);
  }
  return { md, limited };
}

export function testLinkLabels(
  place: Place,
  pins: { short: string; split: string },
) {
  it(`preserves split link labels in ${place}`, () => {
    const exact = membership(place, "split");
    const bytes = createHash("sha256");
    let index = 0;
    let limited = 0;
    for (const { shape, prefix, tail } of labels()) {
      const { text, href } = labelFields(tail, shape);
      for (let at = 1; at < tail.length; at++) {
        const cut = text.length - tail.length + at;
        for (const left of [true, false]) {
          const start = left ? 0 : cut;
          const end = left ? cut : text.length;
          const wasExact = exact[index++] === 1;
          const result = checkSplit(
            { text, href, start, end, prefix, place },
            wasExact,
          );
          if (result.limited) limited++;
          if (wasExact)
            bytes.update(
              JSON.stringify([shape, prefix, tail, at, left, result.md]),
            );
        }
      }
    }
    expect(index).toBe(exact.length);
    expect(limited).toBe(2142);
    expect(bytes.digest("hex")).toBe(pins.split);
  }, 30000);

  it(`preserves short link labels in ${place}`, () => {
    const exact = membership(place, "short");
    const bytes = createHash("sha256");
    let index = 0;
    for (const { shape, prefix, tail } of labels()) {
      const input = labelDoc(tail, shape, prefix, place);
      const md = artifact(input, output);
      const failure = checkLabel(input, place, md);
      if (failure) throw new Error(failure + " for " + md);
      if (exact[index++])
        bytes.update(JSON.stringify([shape, prefix, tail, md]));
    }
    expect(index).toBe(exact.length);
    expect(bytes.digest("hex")).toBe(pins.short);
  }, 30000);
}
