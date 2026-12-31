import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { jsonContentToMarkdown } from "@traycer/protocol/common/json-content-serializer";
import {
  CLASSIFIED_LABELS_FOR_TESTS,
  classifyContentRecovery,
  recoveryTextFromContent,
} from "@/lib/composer/content-recovery";
import { skillReviewNode } from "@/lib/composer/skill-review";
import { parseLeadingSlashCommand } from "@/lib/composer/tiptap-json-content";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The options this seam mirrors. `bulletMarker` / `listIndent` are left unset
 * so the serializer takes the very defaults `content-recovery` hard-codes -
 * that is the claim under test.
 */
const SERIALIZER_DEFAULTS = {
  mentionFormat: "llm" as const,
  platform: "POSIX" as const,
};

function listDoc(
  type: "bulletList" | "orderedList",
  items: ReadonlyArray<string>,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type,
        content: items.map((text) => ({
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        })),
      },
    ],
  };
}

const NESTED_ORDERED_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "orderedList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "parent" }] },
            {
              type: "orderedList",
              content: [
                {
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "child" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/**
 * `-LJlU`: a `hardBreak` in the item's FIRST paragraph. `serializeHardBreak`
 * returns a bare "\n", and the serializer writes every line after the first at
 * the item's content column - at column zero the parser moves the rest of the
 * paragraph out of the item.
 */
const HARD_BREAK_IN_FIRST_PARAGRAPH_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "foo" },
                { type: "hardBreak" },
                { type: "text", text: "bar" },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** The same break in an ordered item numbered ten: the column is four. */
const HARD_BREAK_IN_TWO_DIGIT_ORDERED_ITEM_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "orderedList",
      attrs: { start: 10 },
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "foo" },
                { type: "hardBreak" },
                { type: "text", text: "bar" },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/**
 * An item whose first paragraph is empty: the marker line stays bare and the
 * next paragraph follows directly, because a blank line after it ends the item.
 */
function emptyFirstParagraphDoc(
  listType: "bulletList" | "orderedList",
  start: number,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: listType,
        attrs: { start },
        content: [
          {
            type: "listItem",
            content: [
              { type: "paragraph" },
              { type: "paragraph", content: [{ type: "text", text: "b" }] },
            ],
          },
        ],
      },
    ],
  };
}

const EMPTY_FIRST_PARAGRAPH_BULLET_DOC = emptyFirstParagraphDoc(
  "bulletList",
  1,
);
const EMPTY_FIRST_PARAGRAPH_ORDERED_DOC = emptyFirstParagraphDoc(
  "orderedList",
  10,
);

/**
 * A nested bullet list that opens with an empty item writes a bare `-` right
 * under the parent's paragraph, which reads as a setext heading underline, so
 * a blank line goes before the nested list.
 */
function nestedEmptyBulletDoc(
  nestedItemContent: ReadonlyArray<JsonContent>,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "a" }] },
              {
                type: "bulletList",
                content: [
                  { type: "listItem", content: [...nestedItemContent] },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

const NESTED_EMPTY_BULLET_DOC = nestedEmptyBulletDoc([]);
const NESTED_EMPTY_FIRST_PARAGRAPH_DOC = nestedEmptyBulletDoc([
  { type: "paragraph" },
  { type: "paragraph", content: [{ type: "text", text: "b" }] },
]);

/**
 * A list as an item's FIRST child: the item's marker line stays bare (an
 * ordered marker keeps its trailing space) and the nested list starts on the
 * next line at the item's content column.
 */
function listFirstChildDoc(
  outer: "bulletList" | "orderedList",
  outerStart: number,
  inner: JsonContent,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: outer,
        attrs: { start: outerStart },
        content: [{ type: "listItem", content: [inner] }],
      },
    ],
  };
}

function simpleList(
  type: "bulletList" | "orderedList",
  texts: ReadonlyArray<string>,
): JsonContent {
  return {
    type,
    content: texts.map((text): JsonContent => ({
      type: "listItem",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    })),
  };
}

const LIST_FIRST_CHILD_TWO_ITEMS_DOC = listFirstChildDoc(
  "bulletList",
  1,
  simpleList("bulletList", ["x", "y"]),
);
const LIST_FIRST_CHILD_THREE_DEEP_DOC = listFirstChildDoc("bulletList", 1, {
  type: "bulletList",
  content: [
    {
      type: "listItem",
      content: [simpleList("bulletList", ["x"])],
    },
  ],
});
const LIST_FIRST_CHILD_UNDER_TEN_DOC = listFirstChildDoc(
  "orderedList",
  10,
  simpleList("bulletList", ["x"]),
);

/** A nested ordered list that starts above 1 sits behind a blank line. */
const NESTED_ORDERED_TEN_UNDER_TEXT_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "t" }] },
            {
              type: "orderedList",
              attrs: { start: 10 },
              content: [
                {
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "a" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

function ruleParagraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

const RULE: JsonContent = { type: "horizontalRule" };

function ruleItemDoc(
  type: "bulletList" | "orderedList",
  start: number,
  ...children: JsonContent[]
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type,
        ...(type === "orderedList" ? { attrs: { start } } : {}),
        content: [{ type: "listItem", content: children }],
      },
    ],
  };
}

/** A rule between two paragraphs at the top level. */
const RULE_BETWEEN_PARAGRAPHS_DOC: JsonContent = {
  type: "doc",
  content: [ruleParagraph("a"), RULE, ruleParagraph("b")],
};

/** A rule after an item's text takes a blank line before it. */
const RULE_AFTER_TEXT_IN_ITEM_DOC = ruleItemDoc(
  "bulletList",
  1,
  ruleParagraph("a"),
  RULE,
);

/** A rule behind an empty first paragraph goes on the line below the marker. */
const RULE_AFTER_EMPTY_PARAGRAPH_IN_ITEM_DOC = ruleItemDoc(
  "bulletList",
  1,
  { type: "paragraph" },
  RULE,
);

/** A rule under text in an ordered item sits at the marker's content column. */
const RULE_AFTER_TEXT_IN_ORDERED_ITEM_DOC = ruleItemDoc(
  "orderedList",
  10,
  ruleParagraph("a"),
  RULE,
);

/** Empty first paragraphs three levels deep: no blank line anywhere. */
const EMPTY_FIRST_PARAGRAPH_THREE_DEEP_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph" },
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [
                    { type: "paragraph" },
                    {
                      type: "bulletList",
                      content: [
                        {
                          type: "listItem",
                          content: [
                            {
                              type: "paragraph",
                              content: [{ type: "text", text: "x" }],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** ...and the same break in a LATER block, which does take the indent. */
const HARD_BREAK_IN_CONTINUATION_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "orderedList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "step" }] },
            {
              type: "paragraph",
              content: [
                { type: "text", text: "one" },
                { type: "hardBreak" },
                { type: "text", text: "two" },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/**
 * The corner the mirrored loop settles by construction: the first-child slot
 * is consumed by whatever the first child IS, including a nested list.
 */
const NESTED_LIST_AS_FIRST_CHILD_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "inner" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/**
 * `-LV74`: a continuation fence goes out at the item's content column - two
 * columns under a top-level bullet - on every line. The serializer renders a
 * fence child at depth zero and indents it by the item, so a parse and
 * re-serialize leaves it where it was.
 */
const FENCE_AS_CONTINUATION_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "run" }] },
            {
              type: "codeBlock",
              attrs: { language: "ts" },
              content: [{ type: "text", text: "const a = 1;\nconst b = 2;" }],
            },
          ],
        },
      ],
    },
  ],
};

/** One level in, the inner item's content column is four. */
const FENCE_IN_NESTED_ITEM_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "outer" }] },
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "inner" }],
                    },
                    {
                      type: "codeBlock",
                      attrs: { language: "" },
                      content: [{ type: "text", text: "deep()" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** ...and as the FIRST child it starts on the line after an empty marker line. */
const FENCE_AS_FIRST_CHILD_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "codeBlock",
              attrs: { language: "sh" },
              content: [{ type: "text", text: "echo hi" }],
            },
          ],
        },
      ],
    },
  ],
};

/** A sub-list under an ordered marker starts at the marker's content column. */
const ORDERED_PARENT_SUBLIST_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "orderedList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "step" }] },
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "detail" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** A later paragraph of an item sits behind a blank line. */
const TWO_PARAGRAPH_ORDERED_ITEM_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "orderedList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "First item" }],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Second paragraph" }],
            },
          ],
        },
      ],
    },
  ],
};

/** An item with no children still writes its marker line, space included. */
const EMPTY_ORDERED_ITEM_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "orderedList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "a" }] },
          ],
        },
        { type: "listItem" },
      ],
    },
  ],
};

/** Under `10. ` the content column is four, and a fence body follows it. */
const FENCE_UNDER_TWO_DIGIT_MARKER_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "orderedList",
      attrs: { start: 10 },
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "run" }] },
            {
              type: "codeBlock",
              attrs: { language: "ts" },
              content: [{ type: "text", text: "a();\nb();" }],
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Match the agent's table rows. After escaping backslashes and pipes, the
 * serializer escapes typed <br> and writes hard breaks as <br> to keep
 * cells on one line.
 * Use plain text here because recovery handles mention formatting itself.
 */
const TABLE_WITH_HARD_BREAK_CELL_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "h1" }] },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "one" },
                    { type: "hardBreak" },
                    { type: "text", text: "two" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** A `<br>` the user typed in a cell is text, escaped by the serializer. */
const TABLE_WITH_TYPED_BR_CELL_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "h" }] },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "a<br>b" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** Two block children in one cell - whatever the join is, the byte test says. */
const TABLE_WITH_MULTI_BLOCK_CELL_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "h" }] },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "a" }] },
                { type: "paragraph", content: [{ type: "text", text: "b" }] },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/**
 * `-MlZs`: `serializeHeading` sends `#`-markers, so a heading recovered as
 * bare text is a different request. Top-level only - the composer schema does
 * not put headings inside list items.
 */
const HEADING_LEVELS_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Title" }],
    },
    { type: "paragraph", content: [{ type: "text", text: "body" }] },
    {
      type: "heading",
      attrs: { level: 4 },
      content: [{ type: "text", text: "Deeper" }],
    },
  ],
};

/** Indent the continuation by the parent marker width plus its space. */
const NESTED_MIXED_WITH_CONTINUATION_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "orderedList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "step" }] },
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "detail" }],
                    },
                  ],
                },
              ],
            },
            { type: "paragraph", content: [{ type: "text", text: "after" }] },
          ],
        },
      ],
    },
  ],
};

// Classify every label in json-content-serializer and every node named by
// composer-plain-text so partial recovery cannot be reported as complete.
describe("content recovery classification", () => {
  it("classifies every label the serializer enumerates", () => {
    const source = readFileSync(
      resolve(
        HERE,
        "../../../../../../protocol/src/common/json-content-serializer.ts",
      ),
      "utf8",
    );
    // Scan all case labels for both marks and nodes. Depending on brace
    // indentation could silently exclude additions after reformatting.
    const enumerated = [...source.matchAll(/case "([^"]+)":/g)].map(
      (match) => match[1],
    );

    expect(enumerated.length).toBeGreaterThan(15);
    const unclassified = enumerated.filter(
      (label) => !CLASSIFIED_LABELS_FOR_TESTS.has(label),
    );
    expect(unclassified).toEqual([]);
  });

  it("classifies every node kind the text projection names", () => {
    // Follows the projection, which now lives in protocol so the host can run
    // the same one. `tiptap-json-content.ts` re-exports it and still names a
    // few node kinds of its own, so reading THAT file would keep passing while
    // silently no longer guarding the enumeration this test is about.
    const source = readFileSync(
      resolve(
        HERE,
        "../../../../../../protocol/src/common/composer-plain-text.ts",
      ),
      "utf8",
    );
    const named = [...source.matchAll(/node\.type === "([^"]+)"/g)].map(
      (match) => match[1],
    );

    expect(named.length).toBeGreaterThan(4);
    const unclassified = named.filter(
      (type) => !CLASSIFIED_LABELS_FOR_TESTS.has(type),
    );
    expect(unclassified).toEqual([]);
  });

  it("survives reformatting of the enumeration it reads", () => {
    // The same extraction against a source whose indentation and line breaks
    // have been mangled must still find every label.
    const mangled = `switch(node.type){case "doc":return a(node);\n\ncase "mention":\n      return b(node);}`;
    const enumerated = [...mangled.matchAll(/case "([^"]+)":/g)].map(
      (match) => match[1],
    );

    expect(enumerated).toEqual(["doc", "mention"]);
  });

  it("fails closed on a kind nobody has classified", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [{ type: "someFutureEmbed" }],
    });

    expect(report.get("unknown")).toBe(1);
  });

  it("classifies a task list as unknown, as it was before it was named", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: false },
              content: [
                { type: "paragraph", content: [{ type: "text", text: "t" }] },
              ],
            },
          ],
        },
      ],
    });

    // One for the list, one for the item.
    expect(report.get("unknown")).toBe(2);
    expect(report.size).toBe(1);
  });

  it("counts a loss nested inside another lossy node", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "sourcedQuote",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "mention",
                  attrs: { contextType: "file", path: "a.ts" },
                },
              ],
            },
          ],
        },
      ],
    });

    expect(report.get("quote")).toBe(1);
    expect(report.get("mention")).toBe(1);
  });

  it("counts an attachment group's images once, not once per level", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "attachmentGroup",
          content: [
            { type: "imageAttachment", attrs: { id: "a" } },
            { type: "imageAttachment", attrs: { id: "b" } },
          ],
        },
      ],
    });

    // Two images. The container is scaffolding - counting it as a third
    // attachment tells the user to re-add something that never existed.
    expect(report.get("attachment")).toBe(2);
  });

  it("reports nothing for an empty attachment group", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [{ type: "attachmentGroup", content: [] }],
    });

    expect(report.size).toBe(0);
  });

  // Once the optimistic row is gone, only the serializer's delimiters
  // identify which spans were marked. Emitting them avoids a loss.
  it("emits inline mark delimiters, matching the serializer", () => {
    const marked: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Use " },
            { type: "text", text: "not", marks: [{ type: "bold" }] },
            { type: "text", text: " production, " },
            { type: "text", text: "ever", marks: [{ type: "italic" }] },
            { type: "text", text: " run " },
            { type: "text", text: "rm -rf", marks: [{ type: "code" }] },
            { type: "text", text: " or ", marks: [] },
            { type: "text", text: "sudo", marks: [{ type: "strike" }] },
          ],
        },
      ],
    };

    expect(recoveryTextFromContent(marked)).toBe(
      "Use **not** production, *ever* run `rm -rf` or ~~sudo~~",
    );
    expect(classifyContentRecovery(marked).size).toBe(0);
  });

  // Match the serializer's blank line between blocks. A single newline
  // would make a paragraph break look like a hard break.
  it("separates top-level blocks with a blank line, matching the serializer", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "first" }] },
        { type: "paragraph", content: [{ type: "text", text: "second" }] },
      ],
    });

    expect(text).toBe("first\n\nsecond");
  });

  // ...but a list is ONE block. Its items are lines within it, so they keep
  // the single newline the serializer gives them - spacing them out would be
  // the same parity error in the other direction.
  it("keeps a list's items on single newlines inside their block", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "steps:" }] },
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "one" }] },
              ],
            },
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "two" }] },
              ],
            },
          ],
        },
      ],
    });

    expect(text).toBe("steps:\n\n1. one\n2. two");
  });

  // Both atom types allow empty sources. Dropping their labelled fences
  // could leave an atom-only draft with no recoverable content.
  it("emits an empty atom block's fence, because its serializer does", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [{ type: "mermaidBlock", attrs: { code: "" } }],
    });

    expect(text).toBe("```mermaid\n\n```");
  });

  // `-H2a9`: convertibility first, then parity - and the composer settles the
  // first outright. `buildComposerExtensions` has no table extension
  // (`@tiptap/extension-table` is in the ARTIFACT bundle only), so the schema
  // cannot hold a table node and no paste rebuilds one. It is a loss.
  //
  // The emission is the worse half: the default container walk joins children
  // with `""`, so this table projected to `envurlproda.test` - the `foobar`
  // list mangling one level up, quoting back something nobody wrote.
  it("emits a table as its markdown grid, and counts the grid as lost", () => {
    const table: JsonContent = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "env" }],
                    },
                  ],
                },
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "url" }],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "prod" }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "a.test" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    expect(recoveryTextFromContent(table)).toBe(
      "| env | url |\n| --- | --- |\n| prod | a.test |",
    );
    expect(classifyContentRecovery(table).get("table")).toBe(1);
  });

  it("reports no loss for a link whose label hides its target", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "the runbook",
              marks: [
                { type: "link", attrs: { href: "https://example.test/rb" } },
              ],
            },
          ],
        },
      ],
    });

    // Retired category: the target now travels IN the text.
    expect(report.size).toBe(0);
  });

  it("reports no loss for a link split across text nodes", () => {
    const href = "https://example.test/rb";
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "the ",
              marks: [{ type: "link", attrs: { href } }],
            },
            {
              type: "text",
              text: "bold",
              marks: [{ type: "bold" }, { type: "link", attrs: { href } }],
            },
            {
              type: "text",
              text: " runbook",
              marks: [{ type: "link", attrs: { href } }],
            },
          ],
        },
      ],
    });

    expect(report.size).toBe(0);
  });

  it("reports no loss for separate links to the same target", () => {
    const href = "https://example.test/rb";
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "see here",
              marks: [{ type: "link", attrs: { href } }],
            },
            { type: "text", text: " and also " },
            {
              type: "text",
              text: "over here",
              marks: [{ type: "link", attrs: { href } }],
            },
          ],
        },
      ],
    });

    expect(report.size).toBe(0);
  });

  it("reports nothing for a link whose label IS its target", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "https://example.test/rb",
              marks: [
                { type: "link", attrs: { href: "https://example.test/rb" } },
              ],
            },
          ],
        },
      ],
    });

    // Retypeable: the text and the target are the same string.
    expect(report.size).toBe(0);
  });

  // Skills are legal anywhere, but the raw-text converter can only
  // rebuild a leading slash command.
  it("counts a non-leading skill chip as a loss", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "first do this then " },
            {
              type: "slashCommand",
              attrs: { kind: "skill", name: "review" },
            },
          ],
        },
      ],
    });

    expect(report.get("command")).toBe(1);
  });

  it("reports nothing for a leading skill chip", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "slashCommand",
              attrs: { kind: "skill", name: "review" },
            },
            { type: "text", text: " the diff" },
          ],
        },
      ],
    });

    // Leading round-trips through `parseLeadingSlashCommand`, so warning here
    // would be noise on the common case.
    expect(report.size).toBe(0);
  });

  // `-CUdW`: "leading" is a claim about the RECOVERY TEXT, not about node
  // position. A skill chip is legal inside a blockquote, and it is genuinely
  // the document's first inline node there - but the seam emits `> /review`,
  // and `LEADING_SLASH_COMMAND_REGEX` accepts only spaces and tabs before the
  // trigger. So it pastes back as prose, silently.
  it("counts a leading skill chip inside a blockquote as a loss", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "slashCommand",
                  attrs: { kind: "skill", name: "review" },
                },
              ],
            },
          ],
        },
      ],
    });

    expect(report.get("command")).toBe(1);
  });

  // Same criterion, the other wrapper that prefixes its first line: an ordered
  // item recovers as `1. /review`.
  it("counts a leading skill chip inside an ordered list as a loss", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    {
                      type: "slashCommand",
                      attrs: { kind: "skill", name: "review" },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    expect(report.get("command")).toBe(1);
  });

  // Pin the outcome explicitly. The serializer's bullet prefix makes
  // `- /review` ineligible for leading-command conversion.
  it("counts a leading skill chip in a bullet item as a loss", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    {
                      type: "slashCommand",
                      attrs: { kind: "skill", name: "review" },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    expect(report.get("command")).toBe(1);
  });

  // Use recoveryTextFromContent and parseLeadingSlashCommand directly.
  // Mirroring either could miss new prefixes or legal leading whitespace.
  describe("a chip's classification agrees with the seam and the parser", () => {
    const CHIP: JsonContent = {
      type: "slashCommand",
      attrs: { kind: "skill", name: "review" },
    };
    const inParagraph = (
      ...content: ReadonlyArray<JsonContent>
    ): JsonContent => ({ type: "paragraph", content: [...content] });
    const inItem = (type: "bulletList" | "orderedList"): JsonContent => ({
      type,
      content: [{ type: "listItem", content: [inParagraph(CHIP)] }],
    });

    const SHAPES: ReadonlyArray<{
      readonly label: string;
      readonly doc: JsonContent;
    }> = [
      {
        label: "a leading chip followed by punctuation",
        doc: {
          type: "doc",
          content: [inParagraph(CHIP, { type: "text", text: ", please" })],
        },
      },
      {
        label: "a bare leading chip",
        doc: { type: "doc", content: [inParagraph(CHIP)] },
      },
      {
        label: "a chip behind spaces in their own text node",
        doc: {
          type: "doc",
          content: [inParagraph({ type: "text", text: "  " }, CHIP)],
        },
      },
      {
        label: "a chip behind a tab",
        doc: {
          type: "doc",
          content: [inParagraph({ type: "text", text: "\t" }, CHIP)],
        },
      },
      {
        label: "a chip behind a word",
        doc: {
          type: "doc",
          content: [inParagraph({ type: "text", text: "please " }, CHIP)],
        },
      },
      {
        label: "a chip behind an inline image attachment",
        doc: {
          type: "doc",
          content: [
            inParagraph(
              { type: "imageAttachment", attrs: { src: "blob:x" } },
              CHIP,
            ),
          ],
        },
      },
      {
        label: "a chip after a leading attachment group",
        doc: {
          type: "doc",
          content: [
            {
              type: "attachmentGroup",
              content: [{ type: "imageAttachment", attrs: { src: "blob:x" } }],
            },
            inParagraph(CHIP),
          ],
        },
      },
      {
        label: "a chip in a leading blockquote",
        doc: {
          type: "doc",
          content: [{ type: "blockquote", content: [inParagraph(CHIP)] }],
        },
      },
      {
        label: "a chip in a leading sourced quote",
        doc: {
          type: "doc",
          content: [{ type: "sourcedQuote", content: [inParagraph(CHIP)] }],
        },
      },
      {
        label: "a chip in the first bullet item",
        doc: { type: "doc", content: [inItem("bulletList")] },
      },
      {
        label: "a chip in the first ordered item",
        doc: { type: "doc", content: [inItem("orderedList")] },
      },
      {
        label: "a chip in a leading heading",
        doc: {
          type: "doc",
          content: [{ type: "heading", attrs: { level: 2 }, content: [CHIP] }],
        },
      },
    ];

    it.each(SHAPES)("$label", ({ doc }) => {
      // What the user would actually be handed back, and what the converter
      // would actually do with it. No restatement of either rule.
      const recovered = recoveryTextFromContent(doc);
      const rebuilt = parseLeadingSlashCommand(recovered)?.name === "review";
      expect(classifyContentRecovery(doc).get("command") ?? 0).toBe(
        rebuilt ? 0 : 1,
      );
    });
  });

  // `-G8sl`: a blockquote is not text-complete, because BOTH paste paths
  // deliberately dissolve it - `normalizeComposerMarkdownNode` hoists a parsed
  // blockquote's children into the doc, and `sanitizeMarkdownHtml` unwraps
  // `<blockquote>` via STRIP_TAGS. So a resend never rebuilds the node and
  // never reaches the serializer's `<user_quoted_section>` branch: the agent
  // stops being told which part was quoted.
  it("counts a blockquote as a loss, because pasting it back cannot rebuild it", () => {
    const quoted: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "the part I am asking about" }],
            },
          ],
        },
      ],
    };

    // Quote structure is lost even though the text survives.
    expect(classifyContentRecovery(quoted).get("quotedBlock")).toBe(1);
    expect(recoveryTextFromContent(quoted)).toContain(
      "the part I am asking about",
    );
  });

  // `-IfOW`: the native exemption was unconditional because the editor holds a
  // native command at the leading position - but `isLegalSlashChip` asks
  // `leadingTokenBefore`, which is DOCUMENT-WIDE, so a native command as the
  // first token inside a leading blockquote is legal. The editor's "leading"
  // and the raw converter's are different questions, and only the converter's
  // decides whether a copy-back rebuilds the chip.
  it("counts a native command inside a leading blockquote as a loss", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "slashCommand",
                  attrs: { kind: "slash-command", name: "compact" },
                },
              ],
            },
          ],
        },
      ],
    });

    expect(report.get("command")).toBe(1);
  });

  it("reports nothing for a native slash-command chip", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "slashCommand",
              attrs: { kind: "slash-command", name: "compact" },
            },
          ],
        },
      ],
    });

    // The leading-only guard still holds for native commands.
    expect(report.size).toBe(0);
  });

  // A bold word can split one link into three adjacent text nodes.
  it("emits a link split across text nodes as one link", () => {
    const href = "https://example.test/rb";
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "the ",
              marks: [{ type: "link", attrs: { href } }],
            },
            {
              type: "text",
              text: "bold",
              marks: [{ type: "bold" }, { type: "link", attrs: { href } }],
            },
            {
              type: "text",
              text: " runbook",
              marks: [{ type: "link", attrs: { href } }],
            },
          ],
        },
      ],
    });

    // Preserve the serializer's bold delimiters inside the single link.
    expect(text).toBe("[the **bold** runbook](https://example.test/rb)");
  });

  it("emits two separated links to the same target separately", () => {
    const href = "https://example.test/rb";
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "see here",
              marks: [{ type: "link", attrs: { href } }],
            },
            { type: "text", text: " and also " },
            {
              type: "text",
              text: "over here",
              marks: [{ type: "link", attrs: { href } }],
            },
          ],
        },
      ],
    });

    expect(text).toBe(
      "[see here](https://example.test/rb) and also [over here](https://example.test/rb)",
    );
  });

  it("fails closed on an unrecognised slash-chip kind", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "slashCommand", attrs: { name: "mystery" } }],
        },
      ],
    });

    // No kind, no assumption that it round-trips.
    expect(report.get("command")).toBe(1);
  });

  it("emits a link's target into the recovery text", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "the runbook",
              marks: [
                { type: "link", attrs: { href: "https://example.test/rb" } },
              ],
            },
          ],
        },
      ],
    });

    // Parity with `serializeLink`, which is also what makes the loss category
    // unnecessary: the target comes back WITH the text.
    expect(text).toBe("[the runbook](https://example.test/rb)");
  });

  it("reports nothing for visible formatting marks", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "loud", marks: [{ type: "bold" }] },
            { type: "text", text: "quiet", marks: [{ type: "italic" }] },
            { type: "text", text: "x", marks: [{ type: "code" }] },
            { type: "text", text: "y", marks: [{ type: "strike" }] },
          ],
        },
      ],
    });

    expect(report.size).toBe(0);
  });

  it("reports nothing for attached skills to review, whose text is their names", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        skillReviewNode({
          environmentId: "env-acme",
          environmentName: "Acme",
          skills: [
            {
              skillId: "deploy",
              name: "deploy",
              what: "new skill",
              kind: "New skill",
              changes: 1,
              included: true,
            },
          ],
        }),
      ],
    });

    expect(report.size).toBe(0);
  });

  it("reports nothing for ordinary prose", () => {
    const report = classifyContentRecovery({
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "just words" }],
                },
              ],
            },
          ],
        },
      ],
    });

    expect(report.size).toBe(0);
  });

  // `mermaidBlock` and `uiPreviewBlock` are ATOMS (`atom: true`) whose source
  // lives in `attrs.code` / `attrs.htmlContent`. The shared projection walks
  // children, so it emits nothing for them - classifying them text-complete
  // while the projection skips them is the defect: a diagram-only send was
  // told it had "no recoverable content" while its source was deleted.
  it("carries a mermaid block's source into the recovery text", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        { type: "mermaidBlock", attrs: { code: "graph TD;\n  A-->B;" } },
      ],
    });

    // Fenced with the serializer's own label, so the reader can tell what the
    // block was and the text round-trips closer to what the agent received.
    expect(text).toBe("```mermaid\ngraph TD;\n  A-->B;\n```");
  });

  it("carries a UI preview block's source into the recovery text", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "uiPreviewBlock",
          attrs: { htmlContent: "<section>hello</section>" },
        },
      ],
    });

    expect(text).toBe("```wireframe\n<section>hello</section>\n```");
  });

  // Preserve item boundaries even inside quotes to avoid joining words.
  it("keeps list boundaries for a list nested in a blockquote", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "foo" }],
                    },
                  ],
                },
                {
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "bar" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    // Exact, so a wrong separator or ordering cannot pass: the blockquote
    // prefix is applied per line by `quotePrefixLines`.
    expect(text).toBe("> - foo\n> - bar");
  });

  it("preserves a code block's leading indentation", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "codeBlock",
          content: [{ type: "text", text: "    if True:\n        pass" }],
        },
      ],
    });

    // Trimming the copied code could invalidate Python indentation.
    expect(text).toBe("```\n    if True:\n        pass\n```");
  });

  // `-AdAM`: a list marker is visible in its absence, but a NUMBER is not.
  // The composer preserves non-default `attrs.start`, so dissolving the list
  // silently renumbered the user's steps from 1.
  it("keeps ordered-list numbering, including a non-default start", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "orderedList",
          attrs: { start: 2 },
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "First" }],
                },
              ],
            },
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Second" }],
                },
              ],
            },
          ],
        },
      ],
    });

    expect(text).toBe("2. First\n3. Second");
  });

  // `-A8bL`: depth and association are structure, not decoration - a
  // nested step read as a sibling of its parent.
  it("indents a nested list under its parent item", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "parent" }],
                },
                {
                  type: "orderedList",
                  content: [
                    {
                      type: "listItem",
                      content: [
                        {
                          type: "paragraph",
                          content: [{ type: "text", text: "child" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    // Numbering restarts per level, and the child sits under its parent.
    expect(text).toBe("1. parent\n   1. child");
  });

  // A continuation must stay after the steps it describes.
  it("keeps an item's children in document order", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "step" }],
                },
                {
                  type: "bulletList",
                  content: [
                    {
                      type: "listItem",
                      content: [
                        {
                          type: "paragraph",
                          content: [{ type: "text", text: "detail" }],
                        },
                      ],
                    },
                  ],
                },
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "after" }],
                },
              ],
            },
          ],
        },
      ],
    });

    expect(text).toBe("1. step\n   - detail\n\n   after");
  });

  // Check against the serializer independently of literal expectations,
  // including indentation under markers of different widths.
  it("matches jsonContentToMarkdown byte for byte on list shapes", () => {
    const shapes: ReadonlyArray<JsonContent> = [
      listDoc("bulletList", ["one", "two"]),
      listDoc("orderedList", ["one", "two"]),
      NESTED_ORDERED_DOC,
      NESTED_MIXED_WITH_CONTINUATION_DOC,
      HARD_BREAK_IN_FIRST_PARAGRAPH_DOC,
      HARD_BREAK_IN_TWO_DIGIT_ORDERED_ITEM_DOC,
      EMPTY_FIRST_PARAGRAPH_BULLET_DOC,
      EMPTY_FIRST_PARAGRAPH_ORDERED_DOC,
      NESTED_EMPTY_BULLET_DOC,
      NESTED_EMPTY_FIRST_PARAGRAPH_DOC,
      LIST_FIRST_CHILD_TWO_ITEMS_DOC,
      LIST_FIRST_CHILD_THREE_DEEP_DOC,
      LIST_FIRST_CHILD_UNDER_TEN_DOC,
      NESTED_ORDERED_TEN_UNDER_TEXT_DOC,
      EMPTY_FIRST_PARAGRAPH_THREE_DEEP_DOC,
      RULE_BETWEEN_PARAGRAPHS_DOC,
      RULE_AFTER_TEXT_IN_ITEM_DOC,
      RULE_AFTER_EMPTY_PARAGRAPH_IN_ITEM_DOC,
      RULE_AFTER_TEXT_IN_ORDERED_ITEM_DOC,
      HARD_BREAK_IN_CONTINUATION_DOC,
      NESTED_LIST_AS_FIRST_CHILD_DOC,
      FENCE_AS_CONTINUATION_DOC,
      FENCE_IN_NESTED_ITEM_DOC,
      FENCE_AS_FIRST_CHILD_DOC,
      ORDERED_PARENT_SUBLIST_DOC,
      FENCE_UNDER_TWO_DIGIT_MARKER_DOC,
      EMPTY_ORDERED_ITEM_DOC,
      TWO_PARAGRAPH_ORDERED_ITEM_DOC,
      TABLE_WITH_HARD_BREAK_CELL_DOC,
      TABLE_WITH_MULTI_BLOCK_CELL_DOC,
      TABLE_WITH_TYPED_BR_CELL_DOC,
      HEADING_LEVELS_DOC,
    ];
    for (const doc of shapes) {
      expect(recoveryTextFromContent(doc)).toBe(
        jsonContentToMarkdown(doc, SERIALIZER_DEFAULTS),
      );
    }
  });

  it("indents the line after a hard break in an item's first paragraph at the item's content column", () => {
    expect(recoveryTextFromContent(HARD_BREAK_IN_FIRST_PARAGRAPH_DOC)).toBe(
      "- foo\n  bar",
    );
    expect(
      recoveryTextFromContent(HARD_BREAK_IN_TWO_DIGIT_ORDERED_ITEM_DOC),
    ).toBe("10. foo\n    bar");
  });

  it("puts no blank line between the marker line of an item with an empty first paragraph and the next paragraph", () => {
    expect(recoveryTextFromContent(EMPTY_FIRST_PARAGRAPH_BULLET_DOC)).toBe(
      "-\n  b",
    );
    expect(recoveryTextFromContent(EMPTY_FIRST_PARAGRAPH_ORDERED_DOC)).toBe(
      "10. \n    b",
    );
  });

  it("puts a blank line before a nested bullet list that opens with an empty item", () => {
    expect(recoveryTextFromContent(NESTED_EMPTY_BULLET_DOC)).toBe("- a\n\n  -");
    expect(recoveryTextFromContent(NESTED_EMPTY_FIRST_PARAGRAPH_DOC)).toBe(
      "- a\n\n  -\n    b",
    );
  });

  it("writes a horizontal rule as the serializer does and reports no loss", () => {
    expect(recoveryTextFromContent(RULE_BETWEEN_PARAGRAPHS_DOC)).toBe(
      "a\n\n---\n\nb",
    );
    expect(recoveryTextFromContent(RULE_AFTER_TEXT_IN_ITEM_DOC)).toBe(
      "- a\n\n  ---",
    );
    expect(
      recoveryTextFromContent(RULE_AFTER_EMPTY_PARAGRAPH_IN_ITEM_DOC),
    ).toBe("-\n  ---");
    expect(recoveryTextFromContent(RULE_AFTER_TEXT_IN_ORDERED_ITEM_DOC)).toBe(
      "10. a\n\n    ---",
    );
    for (const doc of [
      RULE_BETWEEN_PARAGRAPHS_DOC,
      RULE_AFTER_TEXT_IN_ITEM_DOC,
      RULE_AFTER_EMPTY_PARAGRAPH_IN_ITEM_DOC,
      RULE_AFTER_TEXT_IN_ORDERED_ITEM_DOC,
    ]) {
      expect(classifyContentRecovery(doc).size).toBe(0);
    }
  });

  it("writes three levels of empty first paragraphs without a blank line", () => {
    expect(recoveryTextFromContent(EMPTY_FIRST_PARAGRAPH_THREE_DEEP_DOC)).toBe(
      "-\n  -\n    - x",
    );
  });

  it("puts a blank line before a nested ordered list that starts above 1", () => {
    expect(recoveryTextFromContent(NESTED_ORDERED_TEN_UNDER_TEXT_DOC)).toBe(
      "- t\n\n  10. a",
    );
  });

  it("opens an item whose first child is a list with a bare marker line", () => {
    expect(recoveryTextFromContent(LIST_FIRST_CHILD_TWO_ITEMS_DOC)).toBe(
      "-\n  - x\n  - y",
    );
  });

  // The agent receives a dash distinguishing bullets from continuations.
  it("emits bullet markers, matching the serializer", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "one" }] },
              ],
            },
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "two" }] },
              ],
            },
          ],
        },
      ],
    });

    // A `- ` is visible in its absence and retypeable; a number is not.
    expect(text).toBe("- one\n- two");
  });

  // Ordinary code blocks drop one trailing newline before joining the
  // closing fence to avoid adding a blank line. Atom blocks preserve it.
  it("preserves an atom block's terminal newline, matching its serializer", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [{ type: "mermaidBlock", attrs: { code: "graph TD;\n" } }],
    });

    // PARITY: the atom serializers keep a terminal newline, so this does. The
    // source attrs are byte-exact user data the agent received; trimming them
    // for tidiness would be mutating content to improve its looks.
    expect(text).toBe("```mermaid\ngraph TD;\n\n```");
  });

  it("does not double a code block's terminal newline", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "codeBlock",
          attrs: { language: "sh" },
          content: [{ type: "text", text: "echo hi\n" }],
        },
      ],
    });

    expect(text).toBe("```sh\necho hi\n```");
  });

  it("carries a code block's language into the fence", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "codeBlock",
          attrs: { language: "python" },
          content: [{ type: "text", text: "print(1)" }],
        },
      ],
    });

    // The language lives in `attrs` and nowhere in the child text, so without
    // the fence a copy-back submitted prose with the language gone.
    expect(text).toBe("```python\nprint(1)\n```");
  });

  it("keeps a blank first line the USER typed", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        {
          type: "codeBlock",
          attrs: { language: "sh" },
          content: [{ type: "text", text: "\n#!/bin/sh" }],
        },
      ],
    });

    // Stripping at the LINE level could not tell this newline from an editor
    // wrapper; stripping at the node level never sees it.
    expect(text).toBe("```sh\n\n#!/bin/sh\n```");
  });

  it("still drops editor-generated blank lines at the edges", () => {
    const text = recoveryTextFromContent({
      type: "doc",
      content: [
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "  real" }] },
        { type: "paragraph" },
      ],
    });

    // The empty wrapper PARAGRAPHS go; the content line keeps its own spaces.
    expect(text).toBe("  real");
  });
});
