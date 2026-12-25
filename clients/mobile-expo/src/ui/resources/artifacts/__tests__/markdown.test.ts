import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { expect, it } from "vitest";
import { documentMarkdown } from "../document/markdown";

const { markdownManager, schema } = artifactDocumentBundle;

function words(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

/** The nodes with every attribute filled in, so two spellings compare. */
function normal(content: readonly JsonContent[]): unknown {
  return schema.nodeFromJSON({ type: "doc", content: [...content] }).toJSON();
}

function item(...content: JsonContent[]): JsonContent {
  return { type: "listItem", content };
}

function cell(type: string, text: string): JsonContent {
  return { type, content: [words(text)] };
}

it.each<[string, JsonContent[]]>([
  [
    "nested lists",
    [
      {
        type: "bulletList",
        content: [
          item(words("outer"), {
            type: "orderedList",
            content: [item(words("first")), item(words("second"))],
          }),
          item(words("last")),
        ],
      },
    ],
  ],
  [
    "a table with a pipe",
    [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [cell("tableHeader", "a"), cell("tableHeader", "b")],
          },
          {
            type: "tableRow",
            content: [cell("tableCell", "x | y"), cell("tableCell", "z")],
          },
        ],
      },
    ],
  ],
  [
    "code that contains a fence",
    [
      {
        type: "codeBlock",
        attrs: { language: "md" },
        content: [{ type: "text", text: "```ts\nconst a = 1;\n```" }],
      },
    ],
  ],
  [
    "text that looks like markdown",
    [
      words("# not a heading"),
      words("- not a list"),
      words("1. not numbered"),
      words("*plain* [a](b) `c` <div>"),
    ],
  ],
])("reads back %s", (_, nodes) => {
  const read = markdownManager.parse(documentMarkdown(nodes)).content ?? [];
  expect(normal(read)).toEqual(normal(nodes));
});
