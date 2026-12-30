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

function readInline(token: Token): JsonContent {
  const link = token.type === "link" ? (token as Tokens.Link) : undefined;
  if (
    link &&
    link.tokens.every(
      (t) => t.type === "text" || t.type === "escape" || t.type === "br",
    )
  ) {
    const value = link.tokens
      .map((t) =>
        t.type === "br" ? "\n" : (t as Tokens.Text | Tokens.Escape).text,
      )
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

// Marked splits escapes from plain text. Join only unmarked neighbours,
// leaving every link, image and code boundary visible to the comparison.
function readTokens(tokens: Token[]): JsonContent[] {
  const content: JsonContent[] = [];
  for (const token of tokens) {
    const node = readInline(token);
    const last = content.at(-1);
    if (
      last?.type === "text" &&
      !last.marks &&
      node.type === "text" &&
      !node.marks
    )
      last.text = (last.text ?? "") + (node.text ?? "");
    else content.push(node);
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
function labelDoc(
  tail: string,
  shape: (typeof shapes)[number],
  prefix: string,
  place: (typeof places)[number],
) {
  const text = shape === "self" ? "https://e.test/" + tail : tail;
  const href = { ordinary: "h", ticked: "h`", self: text }[shape];
  const content = [inline(text, false, { href, title: null })];
  if (prefix) content.unshift(inline(prefix, false, null));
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
const labelPins = [
  [
    "paragraph",
    "ordinary",
    "",
    masks[0],
    "7d3cdcc56ae97bdde22bb14a2ba8902a79c8cd055f487fd98767c91d276959a4",
  ],
  [
    "paragraph",
    "ordinary",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "paragraph",
    "ordinary",
    "a",
    masks[0],
    "000f6689b554950495695813aae96efaa9825caad034032a41dc15d26a6ef5e0",
  ],
  [
    "paragraph",
    "ticked",
    "",
    masks[0],
    "b86aa4b06859b69f6d4bbd454ab93b6e324e1bcd48970463e4ca10021aa5cc27",
  ],
  [
    "paragraph",
    "ticked",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "paragraph",
    "ticked",
    "a",
    masks[0],
    "4d558ca1e01c492abda3b6967459dce6b641985263210f9262d66db42dff8a36",
  ],
  [
    "paragraph",
    "self",
    "",
    masks[2],
    "328bb93b0bfa6f59d636c0d78dd0948295ea902f9d91a3d436a7c6a0a0b9f1d5",
  ],
  [
    "paragraph",
    "self",
    "!",
    masks[3],
    "b6ef38da1b52503039b171511e7fdde91882f481eef86d48962d0fd56eae893a",
  ],
  [
    "paragraph",
    "self",
    "a",
    masks[2],
    "36f1ab50b802ed68409b94fab3d3c125b8bad08d25633325747cdad0b9b02cf9",
  ],
  [
    "plain",
    "ordinary",
    "",
    masks[0],
    "dec979c4e41fe9c45a08364a19e5a723b537043a3776f371f5af457dada9e70a",
  ],
  [
    "plain",
    "ordinary",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "plain",
    "ordinary",
    "a",
    masks[0],
    "5b5682f008e69cdc68ff438bed1df53082aabdf4fd266c90cddd69ab4dfefda3",
  ],
  [
    "plain",
    "ticked",
    "",
    masks[0],
    "e4c75efa5d91d1cfc869d83e417b66362bf6d9edf6c8c67b5b72e3335a473b0a",
  ],
  [
    "plain",
    "ticked",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "plain",
    "ticked",
    "a",
    masks[0],
    "ae9909e03863782daae5857ffb247790d0aeb912fa26ddb4ac791d4b1734993c",
  ],
  [
    "plain",
    "self",
    "",
    masks[2],
    "72bd6e4783213f1bd9e8c7bb4c91a8eda94fbe9b6abcde783e0f8596f171360e",
  ],
  [
    "plain",
    "self",
    "!",
    masks[3],
    "af65e2fd96e8dfb3cae3441074f0a42d4b3a9472c8e6ab394301896126c48e31",
  ],
  [
    "plain",
    "self",
    "a",
    masks[2],
    "456942bcfc0a87d0f091243e32bb1d285b7d3433a81a9b4e8c004548cdc19288",
  ],
  [
    "code",
    "ordinary",
    "",
    masks[0],
    "c0c4bb028b0b2885b657f0f9c75b996c324af0d21d7390a4ad723d2cfbc806e5",
  ],
  [
    "code",
    "ordinary",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "code",
    "ordinary",
    "a",
    masks[0],
    "a33703bcd30f26598483bf641516f840d41c9fda010ddf6ae6e901b53b9683b5",
  ],
  [
    "code",
    "ticked",
    "",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "code",
    "ticked",
    "!",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "code",
    "ticked",
    "a",
    masks[1],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "code",
    "self",
    "",
    masks[4],
    "7168289b462f9e4d2bd62977730dd26127546f5e77d2135b2c0726bcb4037368",
  ],
  [
    "code",
    "self",
    "!",
    masks[5],
    "84e6e1f073943927e5132297e9faa062470a72cf22fa664760dab88d0ab53702",
  ],
  [
    "code",
    "self",
    "a",
    masks[4],
    "e64eed320175389cee4b61a4f81ab1734890516cc77fdd61539c96c4ec82099a",
  ],
] as const;

it("pins the rows both readers kept on main in each layout", () => {
  const exact = { paragraph: 0, plain: 0, code: 0 };
  for (const [place, , , mask] of labelPins) {
    for (const status of inflateSync(Buffer.from(mask, "base64"))) {
      if (status) exact[place]++;
    }
  }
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

for (const [place, shape, prefix, mask, hash] of labelPins) {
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
          if (tail === "](") expect(md).not.toContain("\\(");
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
