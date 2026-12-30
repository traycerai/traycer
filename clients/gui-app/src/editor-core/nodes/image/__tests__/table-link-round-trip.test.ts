import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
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
const places = ["paragraph", "plain", "code"] as const;
const shapes = ["ordinary", "ticked", "self"] as const;
type Place = (typeof places)[number];
type Shape = (typeof shapes)[number];

function labelFields(tail: string, shape: Shape) {
  const text = shape === "self" ? "https://e.test/" + tail : tail;
  const href = { ordinary: "h", ticked: "h`", self: text }[shape];
  return { text, href };
}

function labelDoc(tail: string, shape: Shape, prefix: string, place: Place) {
  const { text, href } = labelFields(tail, shape);
  const content = [inline(text, false, { href, title: null })];
  if (prefix) content.unshift(inline(prefix, false, null));
  return labelLayout(content, place);
}
function labelLayout(content: JsonContent[], place: Place) {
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
function fromMarked(md: string, place: string) {
  if (place !== "paragraph") return markedDocument(md);
  const tokens = lexer.lexer(md);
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
const labelPins = {
  paragraph: {
    short: "b2cfdf6bc1b18e99443c650c0721c3ac016804f7c630a0a42b0056028319299a",
    split: "feac8d4535b819f6d64c06af0d94338310ed3c45f33341bc8cfb762ff0004d25",
  },
  plain: {
    short: "5e896e283653dad4787d53d7085463c896f5b3802737edc71a3291906598909c",
    split: "d1c4cab3d2def958dbdb3fe589b899a5fab2aded75802e3e2339e76e3e9fff90",
  },
  code: {
    short: "8d7c4a6ebc55847860c6c0c524df18a08d2ca0b364fc134f672c0372ef338814",
    split: "56ac3d8bf6093a8b2409452033a4b8c26f947fb74591b2e9d36b40497affa9c9",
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

function checkLabel(
  input: JsonContent & { content: JsonContent[] },
  place: string,
  md: string,
): string | undefined {
  const parsed = bundle.markdownManager.parse(md);
  if (!isDeepStrictEqual(parsed, input)) return "GUI read";
  if (!isDeepStrictEqual(fromMarked(md, place), input)) return "marked read";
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

function checkSplit(input: Split, exactOnMain: boolean) {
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
    void lexer.walkTokens(lexer.lexer(md), (token) => {
      if (token.type === "link") links++;
    });
    if (
      links !== 1 ||
      !keepsLink(bundle.markdownManager.parse(md), input) ||
      !keepsLink(fromMarked(md, place), input)
    )
      throw new Error("Changed link in " + md);
    if (incremental(doc.content[0]) !== md)
      throw new Error("Incremental mismatch for " + md);
  }
  return { md, limited };
}

for (const place of places) {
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
    expect(bytes.digest("hex")).toBe(labelPins[place].split);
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
    expect(bytes.digest("hex")).toBe(labelPins[place].short);
  }, 30000);
}

it.each(["[x](y)", "![x](y)", "](", "a`b", "a`[x](hi)", "a`![x](hi)"])(
  "keeps %s literal in ordinary and URL labels",
  (tail) => {
    for (const shape of shapes)
      for (const prefix of ["", "!", "a", "see!", "\\!"])
        for (const place of places) {
          const input = labelDoc(tail, shape, prefix, place);
          const md = artifact(input, output);
          expect(checkLabel(input, place, md), md).toBeUndefined();
        }
  },
);

it("leaves a bang in the previous cell or block untouched", () => {
  const bang = [inline("!", false, null)];
  const link = [inline("x", false, { href: "h", title: null })];
  const table = {
    type: "table",
    content: [
      row("tableHeader", [
        [inline("x", false, null)],
        [inline("y", false, null)],
      ]),
      row("tableCell", [bang, link]),
    ],
  };
  const doc = { type: "doc", content: [table] };
  const md = artifact(doc, output);
  expect(md).toBe("| x | y |\n| --- | --- |\n| ! | [x](h) |");
  expect(checkLabel(doc, "plain", md)).toBeUndefined();
  const blocks = {
    type: "doc",
    content: [bang, link].map((content) => ({ type: "paragraph", content })),
  };
  expect(artifact(blocks, output)).toBe("!\n\n[x](h)");
});

it.each([
  "&amp; &#65; &#x41; & &a &; <b> </b> <!-- < b <3 [a](b) ![c](d) a | b",
  ";[(+_\n[](:<=+/\u2028)~#=+\n-+11(@:é|)__.(",
  "( *-/|>\u2028]: @  :1>.a \\[~(1:*+]([&1~)`&;",
  ">-=\\[[&>\\+\t)--\u2028_~1~|(é](]+.(\n\u2028)\\#\nW",
])("keeps punctuation in a single link mark (case %#)", (text) => {
  const input = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          inline(text, false, { href: "https://e.test/a", title: null }),
        ],
      },
    ],
  };
  const md = artifact(input, output);
  expect(checkLabel(input, "paragraph", md), md).toBeUndefined();
});

it.each(["[x](y)", "![x](y)"])(
  "keeps one link around partially bold %s",
  (text) => {
    for (const piece of ["x", "y", "](", "!"]) {
      const start = text.indexOf(piece);
      if (start < 0) continue;
      for (const place of places) {
        checkSplit(
          {
            text,
            href: "h",
            prefix: "",
            place,
            start,
            end: start + piece.length,
          },
          false,
        );
      }
    }
  },
);
it.each(["[x](<3)", '[x](a "b)', "[x](a (b)", '[x](a "b" c)'])(
  "keeps %s literal",
  (text) => {
    for (const place of places) {
      const input = labelDoc(text, "ordinary", "", place);
      const md = artifact(input, output);
      expect(checkLabel(input, place, md), md).toBeUndefined();
    }
  },
);
it("protects the bang when the link continues its italic span", () => {
  for (const place of places) {
    const content = [
      inline("!", false, null),
      inline("x", false, { href: "h", title: null }),
    ];
    for (const node of content)
      node.marks = [...(node.marks ?? []), { type: "italic" }];
    const input = labelLayout(content, place);
    const md = artifact(input, output);
    expect(checkLabel(input, place, md), md).toBeUndefined();
  }
});

it("leaves the bang alone when italic ends before the link", () => {
  const bang = { type: "text", text: "!", marks: [{ type: "italic" }] };
  const input = labelLayout(
    [bang, inline("x", false, { href: "h", title: null })],
    "paragraph",
  );
  const md = artifact(input, output);
  expect(md).toBe("*!*[x](h)");
  expect(checkLabel(input, "paragraph", md), md).toBeUndefined();
});
