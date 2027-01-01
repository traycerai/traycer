import { describe, expect, it } from "vitest";

import type { JsonContent } from "../registry";
import { jsonContentToMarkdown } from "../json-content-serializer";

/**
 * Prompt-path quotes wrap in XML but used to flatten through
 * `extractTextFromNode`, which drops mentions, hard breaks, and list
 * item boundaries (traycerai/traycer#7024).
 */

type MentionFormat = "user" | "llm";

const FILE_MENTION: JsonContent = {
  type: "mention",
  attrs: {
    contextType: "file",
    relPath: "src/auth.ts",
    id: "x",
    label: "auth.ts",
  },
};

function text(value: string): JsonContent {
  return { type: "text", text: value };
}

function paragraph(content: JsonContent[]): JsonContent {
  return { type: "paragraph", content };
}

function listItem(value: string): JsonContent {
  return {
    type: "listItem",
    content: [paragraph([text(value)])],
  };
}

function bulletList(values: string[]): JsonContent {
  return {
    type: "bulletList",
    content: values.map(listItem),
  };
}

function orderedList(items: JsonContent[]): JsonContent {
  return { type: "orderedList", content: items };
}

function taskList(items: JsonContent[]): JsonContent {
  return { type: "taskList", content: items };
}

function item(content: JsonContent[]): JsonContent {
  return { type: "listItem", content };
}

function taskItem(content: JsonContent[]): JsonContent {
  return { type: "taskItem", attrs: { checked: false }, content };
}

function sourcedAttrs(): Record<string, unknown> {
  return {
    sourceType: "spec",
    sourceId: "spec-1",
    sourceEpicId: "epic-1",
  };
}

function prompt(content: JsonContent, mentionFormat: MentionFormat): string {
  return jsonContentToMarkdown(content, {
    mentionFormat,
    platform: "POSIX",
  });
}

function quotedDoc(
  quoteType: "blockquote" | "sourcedQuote",
  children: JsonContent[],
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: quoteType,
        attrs: quoteType === "sourcedQuote" ? sourcedAttrs() : undefined,
        content: children,
      },
    ],
  };
}

function wrapBlockquote(body: string): string {
  return `<user_quoted_section>${body}</user_quoted_section>`;
}

function wrapSourced(body: string): string {
  return `<quoted_artifact artifact_type="spec" artifact_id="spec-1" epic_id="epic-1">${body}</quoted_artifact>`;
}

describe.each(["blockquote", "sourcedQuote"] as const)(
  "jsonContentToMarkdown %s prompt quotes (traycer#7024)",
  (quoteType) => {
    const wrap = quoteType === "blockquote" ? wrapBlockquote : wrapSourced;

    it("keeps a file mention with mentionFormat llm", () => {
      const doc = quotedDoc(quoteType, [
        paragraph([text("do not edit "), FILE_MENTION, text(" yet")]),
      ]);
      expect(prompt(doc, "llm")).toBe(wrap("do not edit @src/auth.ts yet"));
    });

    it("keeps a file mention with mentionFormat user", () => {
      const doc = quotedDoc(quoteType, [
        paragraph([text("do not edit "), FILE_MENTION, text(" yet")]),
      ]);
      expect(prompt(doc, "user")).toBe(wrap("do not edit `src/auth.ts` yet"));
    });

    it("keeps list items on separate lines", () => {
      const doc = quotedDoc(quoteType, [
        bulletList(["delete the logs", "keep the database"]),
      ]);
      expect(prompt(doc, "llm")).toBe(
        wrap("- delete the logs\n- keep the database"),
      );
    });

    it("keeps a hard break as a line break", () => {
      const doc = quotedDoc(quoteType, [
        paragraph([text("line one"), { type: "hardBreak" }, text("line two")]),
      ]);
      expect(prompt(doc, "llm")).toBe(wrap("line one\nline two"));
    });

    it("keeps nested paragraphs on separate lines", () => {
      const doc = quotedDoc(quoteType, [
        paragraph([text("first")]),
        paragraph([text("second")]),
      ]);
      expect(prompt(doc, "llm")).toBe(wrap("first\nsecond"));
    });

    it("keeps a mention inside a nested quote", () => {
      const inner: JsonContent = {
        type: "blockquote",
        content: [paragraph([text("see "), FILE_MENTION])],
      };
      const doc = quotedDoc(quoteType, [paragraph([text("outer")]), inner]);
      expect(prompt(doc, "llm")).toBe(
        wrap(
          "outer\n&lt;user_quoted_section&gt;see @src/auth.ts&lt;/user_quoted_section&gt;",
        ),
      );
    });
  },
);

describe("jsonContentToMarkdown quote combined prompt (traycer#7024)", () => {
  it("keeps a mention and a list inside one blockquote", () => {
    const doc = quotedDoc("blockquote", [
      paragraph([text("do not edit "), FILE_MENTION, text(" yet")]),
      bulletList(["delete the logs", "keep the database"]),
    ]);
    expect(prompt(doc, "llm")).toBe(
      wrapBlockquote(
        "do not edit @src/auth.ts yet\n- delete the logs\n- keep the database",
      ),
    );
  });

  it("escapes XML in quoted text after serializing structure", () => {
    const doc = quotedDoc("blockquote", [paragraph([text("a <b> & c")])]);
    expect(prompt(doc, "llm")).toBe(wrapBlockquote("a &lt;b&gt; &amp; c"));
  });
});

describe("courier reply author formatting in blockquotes", () => {
  it("keeps the valid reply author plain while preserving bold message text", () => {
    const author = paragraph([
      { type: "text", text: "A <B> & Co", marks: [{ type: "bold" }] },
    ]);
    const ownText = paragraph([
      text("My words: "),
      { type: "text", text: "keep this bold", marks: [{ type: "bold" }] },
    ]);
    const reply: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          attrs: {
            courierReplyTo: { kind: "message", messageId: "message-1" },
          },
          content: [author, ownText],
        },
      ],
    };
    const ordinaryQuote: JsonContent = {
      type: "doc",
      content: [{ type: "blockquote", content: [author, ownText] }],
    };

    expect(prompt(reply, "llm")).toBe(
      "<user_quoted_section>A &lt;B&gt; &amp; Co\nMy words: **keep this bold**</user_quoted_section>",
    );
    expect(prompt(ordinaryQuote, "llm")).toBe(
      "<user_quoted_section>**A &lt;B&gt; &amp; Co**\nMy words: **keep this bold**</user_quoted_section>",
    );
  });
});

describe.each(["blockquote", "sourcedQuote"] as const)(
  "jsonContentToMarkdown %s quote boundary cases",
  (quoteType) => {
    const wrap = quoteType === "blockquote" ? wrapBlockquote : wrapSourced;

    it("keeps code selections intact and separates following instructions", () => {
      const quote: JsonContent = {
        type: quoteType,
        attrs: quoteType === "sourcedQuote" ? sourcedAttrs() : undefined,
        content: [
          {
            type: "codeBlock",
            attrs: { language: "sh" },
            content: [text("write\n\n```\nread\nlast  ")],
          },
          paragraph([
            text("inline "),
            { type: "text", text: "a`b", marks: [{ type: "code" }] },
          ]),
        ],
      };
      const doc: JsonContent = {
        type: "doc",
        content: [quote, paragraph([text("Keep this instruction outside.")])],
      };
      expect(prompt(doc, "llm")).toBe(
        `${wrap("````sh\nwrite\n\n```\nread\nlast  \n````\ninline ``a`b``")}\n\nKeep this instruction outside.`,
      );
    });

    it("escapes fenced code pipes in a quoted list without splitting the adjacent cell", () => {
      const quote: JsonContent = {
        type: quoteType,
        attrs: quoteType === "sourcedQuote" ? sourcedAttrs() : undefined,
        content: [
          {
            type: "bulletList",
            content: [
              item([
                paragraph([text("do")]),
                { type: "codeBlock", content: [text("a|b\\c")] },
              ]),
            ],
          },
        ],
      };
      const table: JsonContent = {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [paragraph([text("quoted")])] },
              { type: "tableHeader", content: [paragraph([text("sentinel")])] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [quote] },
              { type: "tableCell", content: [paragraph([text("end")])] },
            ],
          },
        ],
      };
      const body = wrap("- do<br>  ```<br>  a\\|b\\c<br>  ```");
      expect(prompt(table, "llm")).toBe(
        `| quoted | sentinel |\n| --- | --- |\n| ${body} | end |`,
      );
    });

    it("protects nested table separators inside a quoted table cell", () => {
      const nested: JsonContent = {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                content: [paragraph([text("inner|head")])],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [paragraph([text("inner|value")])],
              },
            ],
          },
        ],
      };
      const quote: JsonContent = {
        type: quoteType,
        attrs: quoteType === "sourcedQuote" ? sourcedAttrs() : undefined,
        content: [nested],
      };
      const outer: JsonContent = {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [paragraph([text("quote")])] },
              { type: "tableHeader", content: [paragraph([text("sentinel")])] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [quote] },
              { type: "tableCell", content: [paragraph([text("end")])] },
            ],
          },
        ],
      };
      const escaped = wrap(
        "\\| inner\\|head \\|<br>\\| --- \\|<br>\\| inner\\|value \\|",
      );
      expect(prompt(outer, "llm")).toBe(
        `| quote | sentinel |\n| --- | --- |\n| ${escaped} | end |`,
      );
    });

    it("keeps adjacent paragraphs and link breaks inside a quoted table", () => {
      const quotedTable: JsonContent = {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [paragraph([text("quoted")])] },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  paragraph([text("first")]),
                  paragraph([
                    text("second "),
                    {
                      type: "text",
                      text: "link",
                      marks: [
                        {
                          type: "link",
                          attrs: { href: "https://e.test/a\r\nb\rc\nd" },
                        },
                      ],
                    },
                  ]),
                ],
              },
            ],
          },
        ],
      };
      expect(prompt(quotedDoc(quoteType, [quotedTable]), "llm")).toBe(
        wrap(
          "| quoted |\n| --- |\n| first&lt;br&gt;second [link](https://e.test/a&lt;br&gt;b&lt;br&gt;c&lt;br&gt;d) |",
        ),
      );
    });

    const nestedReview = {
      type: "orderedList",
      content: [
        item([
          paragraph([text("Review")]),
          {
            type: "bulletList",
            content: [
              item([paragraph([text("check "), FILE_MENTION])]),
              item([paragraph([text("check the audit log")])]),
            ],
          },
        ]),
        item([paragraph([text("Ship")])]),
      ],
    } satisfies JsonContent;

    it.each([
      {
        name: "reader format",
        mentionFormat: "user" as const,
        mention: "`src/auth.ts`",
      },
      {
        name: "agent format",
        mentionFormat: "llm" as const,
        mention: "@src/auth.ts",
      },
    ])(
      "keeps nested lists and a mention in $name",
      ({ mentionFormat, mention }) => {
        const doc = quotedDoc(quoteType, [nestedReview]);
        expect(prompt(doc, mentionFormat)).toBe(
          wrap(
            `1. Review\n   - check ${mention}\n   - check the audit log\n2. Ship`,
          ),
        );
      },
    );

    it("keeps empty ordered and task markers at both nested list boundaries", () => {
      const content = orderedList([
        item([taskList([taskItem([paragraph([])])])]),
        item([paragraph([text("middle")])]),
        item([taskList([taskItem([paragraph([])])])]),
      ]);
      expect(prompt(quotedDoc(quoteType, [content]), "llm")).toBe(
        wrap("1. \n   - [ ] \n2. middle\n3. \n   - [ ] "),
      );
    });

    it("escapes either quote type directly in a table cell once", () => {
      const quotedCell: JsonContent = {
        type: quoteType,
        attrs:
          quoteType === "sourcedQuote"
            ? {
                sourceType: "spec|x&y/z",
                sourceId: 'a|b"c',
                sourceEpicId: "epic|d",
              }
            : undefined,
        content: [
          paragraph([
            text("a|b "),
            { type: "text", text: "c\\d", marks: [{ type: "code" }] },
            { type: "hardBreak" },
            text("next|row"),
          ]),
          {
            type: "codeBlock",
            attrs: { language: "ts" },
            content: [text("const key = `a|b`;\\")],
          },
        ],
      };
      const table: JsonContent = {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [paragraph([text("source")])] },
            ],
          },
          {
            type: "tableRow",
            content: [{ type: "tableCell", content: [quotedCell] }],
          },
        ],
      };
      const expectedQuote =
        quoteType === "blockquote"
          ? "<user_quoted_section>a\\|b `c\\d`<br>next\\|row<br>```ts<br>const key = `a\\|b`;\\<br>```</user_quoted_section>"
          : '<quoted_artifact artifact_type="spec\\|x&amp;y/z" artifact_id="a\\|b&quot;c" epic_id="epic\\|d">a\\|b `c\\d`<br>next\\|row<br>```ts<br>const key = `a\\|b`;\\<br>```</quoted_artifact>';
      expect(prompt(table, "llm")).toBe(
        `| source |\n| --- |\n| ${expectedQuote} |`,
      );
    });

    it("preserves source attributes, closing-tag text, breaks, and outside instructions", () => {
      const doc: JsonContent = {
        type: "doc",
        content: [
          {
            type: quoteType,
            attrs: quoteType === "sourcedQuote" ? sourcedAttrs() : undefined,
            content: [
              paragraph([
                text(
                  quoteType === "blockquote"
                    ? "</user_quoted_section> & <br>"
                    : "</quoted_artifact> & <br>",
                ),
                { type: "hardBreak" },
                text("done"),
              ]),
            ],
          },
          paragraph([text("Keep this instruction outside.")]),
        ],
      };
      expect(prompt(doc, "llm")).toBe(
        `${wrap(`&lt;/${quoteType === "blockquote" ? "user_quoted_section" : "quoted_artifact"}&gt; &amp; &lt;br&gt;\ndone`)}\n\nKeep this instruction outside.`,
      );
    });

    it("keeps link destinations and fenced blocks inside the quote", () => {
      const link: JsonContent = {
        type: "text",
        text: "open",
        marks: [
          { type: "link", attrs: { href: "https://example.test/a?b=1" } },
        ],
      };
      const code: JsonContent = {
        type: "codeBlock",
        attrs: { language: "ts" },
        content: [text("const path = `a|b`;\\")],
      };
      expect(
        prompt(quotedDoc(quoteType, [paragraph([link]), code]), "llm"),
      ).toBe(
        wrap(
          "[open](https://example.test/a?b=1)\n```ts\nconst path = `a|b`;\\\n```",
        ),
      );
    });

    it("escapes nested quote content once per wrapper and keeps the following text outside", () => {
      const inner: JsonContent = {
        type: "sourcedQuote",
        attrs: {
          sourceType: "spec&team",
          sourceId: "id|one",
          sourceEpicId: "epic/one",
        },
        content: [
          paragraph([
            text("a&b "),
            {
              ...FILE_MENTION,
              attrs: {
                ...FILE_MENTION.attrs,
                relPath: "src/a&b.ts",
                path: "src/a&b.ts",
              },
            },
            text(" </quoted_artifact> </user_quoted_section>"),
            { type: "hardBreak" },
            text("tail"),
          ]),
        ],
      };
      const outer: JsonContent = {
        type: "doc",
        content: [
          {
            type: quoteType,
            attrs: quoteType === "sourcedQuote" ? sourcedAttrs() : undefined,
            content: [inner],
          },
          paragraph([text("after")]),
        ],
      };
      expect(prompt(outer, "llm")).toBe(
        `${wrap('&lt;quoted_artifact artifact_type="spec&amp;amp;team" artifact_id="id|one" epic_id="epic/one"&gt;a&amp;amp;b @src/a&amp;amp;b.ts &amp;lt;/quoted_artifact&amp;gt; &amp;lt;/user_quoted_section&amp;gt;\ntail&lt;/quoted_artifact&gt;')}\n\nafter`,
      );
    });

    it("keeps empty and long nested quote bodies", () => {
      expect(
        prompt(
          quotedDoc(quoteType, [{ type: "blockquote", content: [] }]),
          "llm",
        ),
      ).toBe(wrap("&lt;user_quoted_section&gt;&lt;/user_quoted_section&gt;"));
      const inner: JsonContent = {
        type: "blockquote",
        content: [paragraph([text("x".repeat(4096))])],
      };
      const doc = quotedDoc(quoteType, [inner]);
      expect(prompt(doc, "llm")).toBe(
        wrap(
          `&lt;user_quoted_section&gt;${"x".repeat(4096)}&lt;/user_quoted_section&gt;`,
        ),
      );
    });

    it("keeps a leading empty task item and trailing nested ordered markers", () => {
      const content = taskList([
        taskItem([paragraph([]), orderedList([item([]), item([])])]),
      ]);
      expect(prompt(quotedDoc(quoteType, [content]), "llm")).toBe(
        wrap("- [ ] \n  1. \n  2. "),
      );
    });
  },
);
