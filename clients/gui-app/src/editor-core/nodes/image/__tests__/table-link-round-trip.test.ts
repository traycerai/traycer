import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import {
  jsonContentToArtifactMarkdown as artifact,
  jsonContentToMarkdown as prompt,
} from "@traycer/protocol/common/json-content-serializer";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";

import {
  output,
  lexer,
  type Target,
  inline,
  row,
  markedDocument,
  incremental,
  places,
  shapes,
  labelDoc,
  labelLayout,
  checkLabel,
  checkSplit,
  testLinkLabels,
} from "./link-round-trip";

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

const neighbours = ["plain", "code", "double", "triple", "escaped"] as const;
const positions = ["first", "middle", "last"] as const;
const layouts = ["body", "header", "quoted", "consecutive"] as const;
type Layout = (typeof layouts)[number];
function sizedCodeText(value: string) {
  const runs = [...value.matchAll(/`+/g)].map(([run]) => run.length);
  const delimiter = "`".repeat(Math.max(1, ...runs) + 1);
  return `${delimiter}${value}${delimiter}`;
}

function linkText(
  { label, href, title }: Sample,
  quotedTableExpected: boolean,
) {
  const value = { text: "Link", code: "Link", embedded: "a`b", auto: href }[
    label
  ];
  if (quotedTableExpected && label === "embedded")
    return inline(sizedCodeText(value), false, { href, title });
  return inline(value, label === "code" || label === "embedded", {
    href,
    title,
  });
}

function fixture(
  sample: Sample,
  layout: Layout | "expectedQuotedBody",
  position: (typeof positions)[number],
  neighbour: (typeof neighbours)[number],
) {
  const quotedTableExpected = layout === "expectedQuotedBody";
  const target = [linkText(sample, quotedTableExpected)];
  if (layout === "consecutive")
    target.push(inline("Next", false, { href: "next", title: "Second" }));
  const fence = {
    plain: "",
    code: "",
    double: "`",
    triple: "`b``",
    escaped: "`",
  }[neighbour];
  const adjacent = (id: string) => {
    if (neighbour === "escaped") return [inline(fence, false, null)];
    const value = id + fence + "Y";
    if (
      quotedTableExpected &&
      (neighbour === "double" || neighbour === "triple")
    )
      return [inline(sizedCodeText(value), false, null)];
    return [inline(value, neighbour !== "plain", null)];
  };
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

const digest = (bytes: unknown[]) =>
  createHash("sha256").update(JSON.stringify(bytes)).digest("hex");

const escapeXmlContent = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Frozen at 09ce37fe89. Unquoted prompt bytes and non-table artifacts retain their bytes.
it("preserves all unquoted prompt and outside-table bytes", () => {
  const unquotedPrompts = [];
  const quotedFailures: string[] = [];
  let quotedCount = 0;
  for (const { sample, layout, position, neighbour, input } of examples(
    samples,
  )) {
    const key = [sample, layout, position, neighbour];
    const rendered = prompt(input, output);
    if (layout !== "quoted") {
      unquotedPrompts.push([...key, rendered]);
      continue;
    }

    quotedCount += 1;
    const normalizedSample = {
      ...sample,
      href: sample.href.replace(/\r\n?/g, "\n"),
    };
    const outside = prompt(
      fixture(normalizedSample, "expectedQuotedBody", position, neighbour),
      output,
    );
    const expected = `<user_quoted_section>${escapeXmlContent(outside)}</user_quoted_section>`;
    if (rendered !== expected)
      quotedFailures.push(
        JSON.stringify({ sample, position, neighbour, rendered, expected }),
      );
  }
  const outside = samples.map((sample) => {
    const block = { type: "paragraph", content: [linkText(sample, false)] };
    const doc = { type: "doc", content: [block] };
    return [
      sample,
      artifact(doc, output),
      incremental(block),
      prompt(doc, output),
    ];
  });
  expect(unquotedPrompts).toHaveLength(8685);
  expect(digest(unquotedPrompts)).toBe(
    "6112d0d092cc31663ee0cec821e4d1b4a4afc3b3332156ff7b973593169c5c21",
  );
  expect(quotedCount).toBe(2895);
  expect(quotedFailures.length, quotedFailures.slice(0, 1).join("\n")).toBe(0);
  expect(outside).toHaveLength(193);
  expect(digest(outside)).toBe(
    "fc007d7ff40bb8777ec297d47b218c7befe05001c0b2b2bcec835c814adc3a41",
  );
});

it.each(["control", "href", "title", "both", "auto", "LF", "CR", "CRLF"])(
  "keeps %s links and neighbouring cells through both table readers",
  (kind) => {
    const failures: string[] = [];
    const pins = [];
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
      if (kind === "control")
        pins.push([sample, layout, position, neighbour, first]);
      const document = bundle.markdownManager.parse(first);
      const marked = markedDocument(lexer.lexer(first));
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
    if (kind === "control") {
      expect(pins).toHaveLength(4380);
      expect(digest(pins)).toBe(
        "70ed901109cf7fd711d5b95d9ee630be186b463a1e7a84725bf2ae5eab35ced2",
      );
    }
    expect(failures.length, failures.slice(0, 1).join("\n")).toBe(0);
  },
);

testLinkLabels("paragraph", {
  short: "b2cfdf6bc1b18e99443c650c0721c3ac016804f7c630a0a42b0056028319299a",
  split: "feac8d4535b819f6d64c06af0d94338310ed3c45f33341bc8cfb762ff0004d25",
});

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
        checkSplit({
          text,
          href: "h",
          prefix: "",
          place,
          start,
          end: start + piece.length,
        });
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
