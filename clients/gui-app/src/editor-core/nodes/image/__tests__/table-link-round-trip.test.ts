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
for (let i = 1; i <= 5; i++) {
  shorter = shorter.flatMap((prefix) =>
    ["[", "]", "(", ")", "!", "\\", "`", "a"].map((c) => prefix + c),
  );
  tails.push(...shorter);
}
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
// A 1 marks each label both readers kept at 09ce37fe89, in length then
// alphabet order. Pin the complete output for that set in each layout.
const masks = [
  "eNrt1yESADEIBEH4/6djMFQRh0B0mxNxt4mYTDgp/AIAAADQ/zDcl/aN8jt3z7x/7I/9sT/2x/7YHwAAAND/AAAAgP4HAAAA9D8AAACg/wEAAED/AwAAAPofAAAA2PYAefGSKw==",
  "eNrtwYEAAAAAw6D5U1/hAFUBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADwGJJIAAE=",
  "eNrt3DENAAAIA0HwbxoHTIRAcre9gm7NBAAAAAB4LJoCAO6uNgAAAAAAAAAAAAAAAAAAAAAAW/y/AAAAAAAAAAAAAADAsALIbpJF",
  "eNrt2UuKBDEQA9HU/S9dBntd+LNKeLHplWBQkGbUnQwqk43PWuQwJ/+fr0f0z7/++dc///rnX//8d/r70Rv37/2X51+ef3n+5fmX51/e/of97/69//L8y/Mvz788//L8y9v/sP/dv/75559//vnnn3/++eeff/sf9r/71z///PPPP//8888///zzb//D/nf/+udf//zrn3/9869//vXPv/0P+9/9659/7z8AAAAAALjH9z++/5PnX55/ef7l/f4D//+7f++/PP/y/MvzL8+/PP/y9j/sf/fv/Zfv7/8DiDpMmA==",
  "eNrt3MGKg0AQBNDu//9pUeiDg4gzCI76cgkJVLLU23GpLCRzvUVm531st3pC/ul8Pb56n/VKgz+H/vnrn7/++eufvzx/+f/6j71/f07+OD/2e5R5l5/z6/ovz3/KfOweB3/nnz9//vz5T+sf/O1/eftf3t9/ef7y/OX5y/OX5y9v/8vb//Ku//z58+fPnz9//vz587f/7X/73/l3/efPnz9//vz58+fPn7/9b//b/84/P/76569//vrnr3/++udv/9v/9r/z7/tf+Oufv/7565+//vnrn7/9b/+7fjj/zv/bzn/UK/Hjz5+//vnrn7/++dt/n8+3+9/+c/6df5//6J+//vnrn7/++eufv/3n///2n/N/9v4L6ONb7w==",
  "eNrt2jEOgzAQRNGd+186FFBEabC9EgTeb6hGAn5YZzDJRlVy8lhfpCLfkq8WcvK4n1Alo9fBH//88c8f//zxzx//feeP/2b091cZyz09v3DnB5/f4/mfu47f8zf/rf/y/MvzL8+/PP/y+j/0f/1f/zf/rf/y/MvzL8+/PP/y+j/0f/1f/zf/rf/8888///zzzz///Ov/0P/1f/3f/Lf+888///zzzz///POv/0P/1//1f/Pf+s8///zzzz///PPPv/4P/V//1//Nf/MfAAAAAAB04P3fWn7hzk+9v5m9Dv74549//vjnj3/bP6//52//99L909X9/57zN//fOv89/77/lOdfnn95/uV9/wn7f/rfPfuf7//N/875/wFo9i5b",
];
// For each tail of length 2–4, visit each cut from left to right,
// first with the prefix bold, then the suffix.
const splitMasks = [
  "eJzt1tFuwjAQBdH1//80ggcEQjjcB3sSdtKSqs1BtaeutGO8XjXG6u/r7ePgOgLnf37f8eSFr2/1c/fv/t2/+3f/X/Zfs1dd//lchFf6lo6+ks8N6/n42eRf/4w9U3/2/v/u7c96+7Pe/qy3P+uz/pGu0h/759z/w33Deejms/O/fj3dvP1Zb3/W25/19me9/Vmf9d8wD3fzzv+oz87/+vV08/Znvf1Zb3/W25/19md91n/DPNzNO/+jPjv/69fTzduf9fZnvf1Zb3/W25/1Wf8N83A37/yP+uz8r19PN29/1tuf9fZnvf1Zb3/WZ/03zMPdvPM/6rPzv3493bz9WW9/1tuf9fZnvf1Zn/XfMA93887/qM/O//r1dPP2Z739WW9/1tuf9fZnfdZ/wzzczWfzfyX30h/6x5df7ydc/9W9/e3f2dvf/p29/S/VP/oN6V+spU/eMW7apV0P",
  "eJztwQENAAAAwqD3T20ON6AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgDcDaIAAAQ==",
  "eJztl4FuwyAMRO3//+mpSxNIV4KNsM6D65ZIGw9vfpciV7W8RER18s9SvV6/0errA//c++LTr0vjdTJH018ueWw/TX+9dfbP/tk/+x/tv7s/+XpT0GGpXePU8yvh73Wsyde1TOvN9uTy8/Xqu7s/a2/j2/FPz2D9LJZd/e+KBPR7HgFR9efy6/n/Xzz9Y3n6x/L0j+Wj/Xvr78abAivJGX2WFHyBiQFejPcKVT3Hu/bdGW1VeDvepl+Hz59s/Wbj6R/L0z+Wp38sT/9YPtq/t/5uvCmwkhzn/9m8V6hy/p/J2/Tr8PmTrd9sPP1jefrH8vSP5ekfy0f799bfjTcFVpLj/D+b9wpVzv8zeZt+HT5/svWbjad/LE//WJ7+sTz9Y/lo/976u/GmwEpynP9n816hyvl/Jm/Tr8PnT7Z+s/H0j+XpH8vTP5anfywf7d9bfzfeFFhJjvP/bN4rVDn/z+Rt+nX4/MnWbzae/rE8/WN5+sfy9I/lo/176+/GmwIryXH+n817hapv/reVz/t8RvMx55V4/p3UfqJ5+sfy9I/l6R/L0z+Wj/bvrU/+cadGfP4aeMOsw8d8Xiib5AqueS+kdMj1eJPO2673tod7RabrNxtP//Sf2Q/9r83T/9r+vfV34y15lbs1r3poNVS9SNs7ZiXe5PO+q/sXKlJ/AEW8PYM=",
];
const labelPins = [
  [
    "paragraph",
    "ordinary",
    "",
    masks[0],
    "97325ee53793304deb9348833218ee2eeeaca040b31d08ce7c3ac3ffb17e62cc",
    splitMasks[0],
    "b0e4b23ad370448a673243b0c0cd6ce4e05187497b52e71dcb8c2ae00b4c519a",
  ],
  [
    "paragraph",
    "ordinary",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "paragraph",
    "ordinary",
    "a",
    masks[0],
    "3ae32398c79322a56c1b858827d2fb3194b26270c71e018dde850c7d5e172d61",
    splitMasks[0],
    "5e7068c42dde9bc35478978d8aecff3b0f7d0baee033d0745e3e49c6b6bd089c",
  ],
  [
    "paragraph",
    "ticked",
    "",
    masks[0],
    "3a929b8990cd28b4874eece79b833c97d275e8de283c52e2818b55dfc668d161",
    splitMasks[0],
    "78168c38ad05d2b432149d99731755ad1f263cabac55e9306a720c31a40ce989",
  ],
  [
    "paragraph",
    "ticked",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "paragraph",
    "ticked",
    "a",
    masks[0],
    "94524e23a685b5e79ab1dfa5cffbd9afdef1f982dfef9e43ef717e928f8c1fff",
    splitMasks[0],
    "0539113ed28934a7ced8b210cbff678b8ea106556fb694f55c9c2a5b1be3b4ea",
  ],
  [
    "paragraph",
    "self",
    "",
    masks[2],
    "1bc9bfdc14d7a8866e7585e877cafeecb18af903a0c51d1bc25eea0cc2c2ffc1",
    splitMasks[0],
    "e373ed82337e441100f16cfa3f1ec2d86db79e93d0e0ff912ca77d05835d6a2b",
  ],
  [
    "paragraph",
    "self",
    "!",
    masks[3],
    "b6ef38da1b52503039b171511e7fdde91882f481eef86d48962d0fd56eae893a",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "paragraph",
    "self",
    "a",
    masks[2],
    "9a0df824de921cb4fa67016ecaf3edc2e8baf8b835f3e302fcefcfe1d3b69491",
    splitMasks[0],
    "d73a8b8796aa31ee2ccf17a18575c679d3c50bcd5433ebd5ee3415866741bc60",
  ],
  [
    "plain",
    "ordinary",
    "",
    masks[0],
    "de7a65087f351a55f4b20ed6a6ac7d71d1202696b2ddc577f14b497616c6faef",
    splitMasks[0],
    "9bab83f8e07e8102bf9aa6aa554dfd661d4381bc2019801c4e12c335d01af34c",
  ],
  [
    "plain",
    "ordinary",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "plain",
    "ordinary",
    "a",
    masks[0],
    "8a9be3c9b7a78e0c0448dc586dcdd57ffebf9b74ee160cd923bff51376579f29",
    splitMasks[0],
    "609ece8a2f573e94123d5e6a29dbe337e7394f3423bdcee5edd748968004fd1b",
  ],
  [
    "plain",
    "ticked",
    "",
    masks[0],
    "5c0553432e3d41004e8380a79c79fc2bbc41ec731cda04a62c38a9deb8271bb1",
    splitMasks[0],
    "536c89e03edc3809d38d5accbe2bc342e8c4a1e81bce91ec537d3857bb29dc13",
  ],
  [
    "plain",
    "ticked",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "plain",
    "ticked",
    "a",
    masks[0],
    "dbedf6398e8c644417210b30329095e24cf718cf52d27777a235fa64f346c115",
    splitMasks[0],
    "f2362bd50d0456a6d063f393548ddd352aa659cfee34ca5f4152c750e533c974",
  ],
  [
    "plain",
    "self",
    "",
    masks[2],
    "e59260e7e2b2ca271c16b90b2b7de423b93a3f3269aef7bfb8b54407fd33158f",
    splitMasks[0],
    "1a11243f33a9fe2f54048dcce11df532ac23ec514652c8a76a5d56cc9e84526a",
  ],
  [
    "plain",
    "self",
    "!",
    masks[3],
    "804847a7bf5f4ab84f5c4498b6f70e006dd12e9020b87ca5de5d5d555f685e79",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "plain",
    "self",
    "a",
    masks[2],
    "79be79a7a7cbfd34fe324db69247b86f4adbdd219ac8606cfbbb716c61887b17",
    splitMasks[0],
    "447d33ee43fd357d726c87211755eeff2e78cc44276d65c4676424b986b43abd",
  ],
  [
    "code",
    "ordinary",
    "",
    masks[0],
    "8103b5a12acde09d70d63b9793598c5f8acb4bc82ca896f1d1994d463c58fc0e",
    splitMasks[0],
    "7caad4a02cf980343081ec39b29b76ec1302ff2b5c323221507588f9a6acbe9b",
  ],
  [
    "code",
    "ordinary",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "code",
    "ordinary",
    "a",
    masks[0],
    "92402902db9b5fb768fcff2594c3841e201c0b98f3fe638512e46bc842c1981b",
    splitMasks[0],
    "488aa787fe4f7a0137e0f4aea50b32f610910eb6e4c53e2a2b5b660ce503b814",
  ],
  [
    "code",
    "ticked",
    "",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "code",
    "ticked",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "code",
    "ticked",
    "a",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "code",
    "self",
    "",
    masks[4],
    "54f49b5e1c54df9db634d7d5ced2129d3a2bfd7264c86faf8fad7b185a926dc9",
    splitMasks[2],
    "ee50295287e5faca5f3aecf333c08b4daecbfce1f6f23f85d885274bc74843cc",
  ],
  [
    "code",
    "self",
    "!",
    masks[5],
    "9dbb144d37f136052a2cb4cba1bea4b2b66bdbcbfe52da22bd5dff2796ab48c5",
    splitMasks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "code",
    "self",
    "a",
    masks[4],
    "da66cd0b8a1a3a0100de759d4d26108be6fc50099306e9b4a568d3f10e34bd11",
    splitMasks[2],
    "74eeff36d1de5fc98ecf90e6ca4594abce1df0541f000331da7b266f63070ea1",
  ],
] as const;

it("pins the rows both readers kept on main in each layout", () => {
  const exact = { paragraph: 0, plain: 0, code: 0 };
  let exactSplits = 0;
  for (const [place, , , mask, , splitMask] of labelPins) {
    for (const status of inflateSync(Buffer.from(splitMask, "base64")))
      exactSplits += status;
    for (const status of inflateSync(Buffer.from(mask, "base64"))) {
      if (status) exact[place]++;
    }
  }
  expect(exactSplits).toBe(365000);
  expect(exact).toEqual({ paragraph: 244167, plain: 244167, code: 133770 });
});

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

for (const [
  place,
  shape,
  prefix,
  mask,
  hash,
  splitMask,
  splitHash,
] of labelPins) {
  it(`preserves split labels in ${place}, ${shape} link after '${prefix}'`, () => {
    const membership = inflateSync(Buffer.from(splitMask, "base64"));
    const bytes = createHash("sha256");
    let index = 0;
    let limited = 0;
    for (const tail of tails) {
      if (tail.length > 4) break;
      const { text, href } = labelFields(tail, shape);
      for (let at = 1; at < tail.length; at++) {
        const cut = text.length - tail.length + at;
        for (const left of [true, false]) {
          const start = left ? 0 : cut;
          const end = left ? cut : text.length;
          const exact = membership[index++] === 1;
          const result = checkSplit(
            { text, href, start, end, prefix, place },
            exact,
          );
          if (result.limited) limited++;
          if (exact) bytes.update(JSON.stringify([tail, at, left, result.md]));
        }
      }
    }
    expect(index).toBe(membership.length);
    expect(limited).toBe(2926);
    expect(bytes.digest("hex")).toBe(splitHash);
  }, 30000);

  it(`preserves short labels in ${place}, ${shape} link after '${prefix}'`, () => {
    const membership = inflateSync(Buffer.from(mask, "base64"));
    expect(membership).toHaveLength(tails.length);
    const bytes = createHash("sha256");
    let count = 0;
    const failures: string[] = [];
    for (const [i, tail] of tails.entries()) {
      const input = labelDoc(tail, shape, prefix, place);
      const md = artifact(input, output);
      const failure = checkLabel(input, place, md);
      if (failure) {
        count++;
        if (failures.length < 2)
          failures.push(JSON.stringify({ tail, md, failure }));
      }
      if (membership[i]) bytes.update(JSON.stringify([tail, md]));
    }
    expect(count, failures.join("\n")).toBe(0);
    expect(bytes.digest("hex")).toBe(hash);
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
