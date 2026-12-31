import type { JsonContent } from "../registry";

export const PARITY_OPTIONS = {
  mentionFormat: "llm",
  platform: "POSIX",
} as const;

function text(value: string, marks: JsonContent["marks"]): JsonContent {
  return marks
    ? { type: "text", text: value, marks }
    : { type: "text", text: value };
}

function paragraph(value: string, marks: JsonContent["marks"]): JsonContent {
  return { type: "paragraph", content: [text(value, marks)] };
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

function randomizedBlock(next: () => number, index: number): JsonContent {
  const values = [
    "",
    " ",
    "\t",
    "\n",
    "\n\n",
    "  lead  ",
    "tail  ",
    "a\r\nb",
    "a\u2028b",
    "a\u2029b",
    "left\u00a0right",
    "literal \ufdd0 placeholder collision",
    "plain **bold** and \x60code\x60",
    `block-${index}`,
  ];
  const value = values[next() % values.length];
  const marks = [
    undefined,
    [{ type: "bold" }],
    [{ type: "italic" }],
    [{ type: "strike" }],
    [{ type: "code" }],
    [{ type: "link", attrs: { href: "https://example.test/a?x=1&y=2" } }],
    [{ type: "bold" }, { type: "code" }],
  ][next() % 7];
  switch (next() % 8) {
    case 0:
      return paragraph(value, marks);
    case 1:
      return {
        type: "heading",
        attrs: { level: (next() % 3) + 1 },
        content: [text(value, marks)],
      };
    case 2:
      return {
        type: "bulletList",
        content: [
          { type: "listItem", content: [paragraph(value, marks)] },
          { type: "listItem", content: [paragraph("", undefined)] },
        ],
      };
    case 3:
      return {
        type: "orderedList",
        attrs: { start: (next() % 5) + 1 },
        content: [{ type: "listItem", content: [paragraph(value, marks)] }],
      };
    case 4:
      return {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: next() % 2 === 0 },
            content: [paragraph(value, marks)],
          },
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [paragraph("", undefined)],
          },
        ],
      };
    case 5:
      return {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [paragraph("head", undefined)] },
              { type: "tableHeader", content: [paragraph(value, marks)] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [paragraph(value, marks)] },
              { type: "tableCell", content: [paragraph("tail", undefined)] },
            ],
          },
        ],
      };
    case 6:
      return {
        type: "codeBlock",
        attrs: { language: "ts" },
        content: [text(value, undefined)],
      };
    default:
      return { type: "image", attrs: { src: "images/photo.png", alt: value } };
  }
}

export function randomizedWindow(window: number): JsonContent[] {
  const next = seeded(0x5eed + window);
  return Array.from({ length: window }, (_, index) =>
    randomizedBlock(next, index),
  );
}

export function boundaryFixtures(): JsonContent[] {
  const longBoundaryText =
    "a".repeat(16_380) +
    " \t\\\x60https://example.test/a?x=1&y=2\n" +
    "b".repeat(16_410) +
    "\n    indented\n|- table-like\n![unresolved](images/missing.png)";
  return [
    paragraph(longBoundaryText, undefined),
    paragraph("URL https://example.test/path?q=a&v=b", undefined),
    paragraph(
      "four spaces\n    indentation\nand a tab\tbefore text",
      undefined,
    ),
    paragraph("table | delimiters \\| and \\ \x60 adjacency", undefined),
    paragraph("NBSP\u00a0CR\rLF\nLS\u2028PS\u2029", undefined),
    paragraph("placeholder U+FDD0: \ufdd0", undefined),
    {
      type: "image",
      attrs: { src: "images/missing.png", alt: "unresolved image" },
    },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [paragraph("head | one", undefined)],
            },
            {
              type: "tableCell",
              content: [paragraph("cell\\| \x60code\x60", [{ type: "code" }])],
            },
          ],
        },
      ],
    },
    {
      type: "codeBlock",
      attrs: { language: "ts" },
      content: [
        text("\x60\x60", undefined),
        text("\x60\n", undefined),
        text("sibling code", undefined),
        text("\n\x60\x60\x60", undefined),
      ],
    },
    paragraph("before late heading", undefined),
    {
      type: "heading",
      attrs: { level: 3 },
      content: [text("late header", undefined)],
    },
    {
      type: "bulletList",
      content: [{ type: "listItem", content: [paragraph("", undefined)] }],
    },
    paragraph(" \t ", undefined),
    {
      type: "orderedList",
      content: [{ type: "listItem", content: [paragraph("", undefined)] }],
    },
    {
      type: "bulletList",
      content: [{ type: "listItem", content: [paragraph("", undefined)] }],
    },
  ];
}

// Where a text can stand, each with escapes of its own.
export const ESCAPE_CONTEXTS: Readonly<
  Record<string, (value: string) => JsonContent>
> = {
  paragraph: (value) => paragraph(value, undefined),
  "paragraph with bold text behind it": (value) => ({
    type: "paragraph",
    content: [text(value, undefined), text("bold", [{ type: "bold" }])],
  }),
  link: (value) =>
    paragraph(value, [{ type: "link", attrs: { href: "https://e.test/a" } }]),
  code: (value) => ({
    type: "paragraph",
    content: [
      text("before ", undefined),
      text(value, [{ type: "code" }]),
      text("\n# after", undefined),
    ],
  }),
  heading: (value) => ({
    type: "heading",
    attrs: { level: 2 },
    content: [text(value, undefined)],
  }),
  "list item": (value) => ({
    type: "bulletList",
    content: [
      {
        type: "listItem",
        content: [paragraph(value, undefined), paragraph("next", undefined)],
      },
    ],
  }),
  "table cell": (value) => ({
    type: "table",
    content: [
      {
        type: "tableRow",
        content: [
          { type: "tableHeader", content: [paragraph(value, undefined)] },
        ],
      },
    ],
  }),
};

const TICK = "\x60";
const ESCAPED_TEXTS: readonly string[] = [
  // A backslash before a line break, and before the place of a line's escape.
  "a\\\nb",
  "a\\\n# b",
  "a\n\\# b",
  "a\n\\- b\\",
  "a\n \\\\1. b",
  // Code marks of several lengths over a line break.
  `a${TICK}b\n# c${TICK}${TICK}d`,
  `${TICK}${TICK}a\n${TICK}- b\n${TICK}${TICK}${TICK}`,
  `\\${TICK}a\n+ b${TICK}`,
  // A line start behind spaces or tabs.
  "   # a\n   # b",
  "    # a\n    # b",
  "\t- a\n\t- b",
  " \t> a\n  \t1) b",
  "a\n    \n     - b",
  // Spaces before a line's end, also where only some readers end it.
  "a  \nb\t\nc ",
  "a \u2028b\t\u2029c \rd \r\ne",
  "a \u00a0\nb\u00a0 ",
  "a\n---\nb\n===\nc\n| - | :-: |",
  "https://a.test ftp://b http:/ xhttps://c www.d.test WWW.e ww.f",
  "a@b.test 1@2 @c d@ foo_bar_baz _a_ a__b",
  "&amp; &#65; &#x41; & &a &; <b> </b> <!-- < b <3 [a](b) ![c](d) a | b",
];

const ESCAPED_CHARS = " \t\n\\\x60*~[]|_<>:./@&;#-+=!()1aW\u2028é";

/** Every ASCII character at the start, in the middle and at the end of a text
 * and of its line, the texts above, and texts made of what can form markup. */
export function escapedTexts(): string[] {
  const texts = [...ESCAPED_TEXTS];
  for (let code = 0; code < 128; code++) {
    const char = String.fromCharCode(code);
    texts.push(
      char,
      `${char}ab`,
      `a${char}b`,
      `ab${char}`,
      `a ${char} b`,
      `a\n${char} b${char}\nc`,
    );
  }
  const next = seeded(0xe5cae);
  for (let n = 0; n < 1_000; n++) {
    // The low bits of this generator repeat quickly.
    const char = () => ESCAPED_CHARS[(next() >>> 8) % ESCAPED_CHARS.length];
    texts.push(Array.from({ length: 1 + (n % 40) }, char).join(""));
  }
  return texts;
}
