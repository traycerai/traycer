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
