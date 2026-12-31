import { describe, expect, it } from "vitest";

import type { JsonContent } from "../registry";
import {
  jsonContentToArtifactMarkdown,
  jsonContentToMarkdown,
  unresolvedArtifactImageText,
} from "../json-content-serializer";

/**
 * `jsonContentToArtifactMarkdown` escapes plain text wherever the parser would
 * otherwise read markup, so the md -> doc -> md pass every artifact write runs
 * is a fixed point (traycer#1563). `jsonContentToMarkdown` keeps the raw text:
 * prompts are read by a model or a person, who gains nothing from a backslash.
 */

type Mark = { type: string; attrs?: Record<string, unknown> };

const OPTIONS = { mentionFormat: "llm", platform: "POSIX" } as const;

function text(value: string, marks: Mark[] | undefined): JsonContent {
  return marks
    ? { type: "text", text: value, marks }
    : { type: "text", text: value };
}

function plain(value: string): JsonContent {
  return text(value, undefined);
}

function paragraph(content: JsonContent[]): JsonContent {
  return { type: "paragraph", content };
}

function doc(content: JsonContent[]): JsonContent {
  return { type: "doc", content };
}

function paragraphDoc(content: JsonContent[]): JsonContent {
  return doc([paragraph(content)]);
}

function listItem(content: JsonContent[]): JsonContent {
  return { type: "listItem", content };
}

function bulletList(items: JsonContent[]): JsonContent {
  return { type: "bulletList", content: items };
}

function artifact(content: JsonContent): string {
  return jsonContentToArtifactMarkdown(content, OPTIONS);
}

function prompt(content: JsonContent): string {
  return jsonContentToMarkdown(content, OPTIONS);
}

function artifactOf(value: string): string {
  return artifact(paragraphDoc([plain(value)]));
}

function tableDoc(content: JsonContent[]): JsonContent {
  const cell = (body: JsonContent[], header: boolean): JsonContent => ({
    type: header ? "tableHeader" : "tableCell",
    content: [paragraph(body)],
  });
  return doc([
    {
      type: "table",
      content: [
        { type: "tableRow", content: [cell([plain("h")], true)] },
        { type: "tableRow", content: [cell(content, false)] },
      ],
    },
  ]);
}

describe("artifact text escaping: inline characters", () => {
  it("escapes an asterisk", () => {
    expect(artifactOf("a * b")).toBe("a \\* b");
  });

  it("escapes a backtick", () => {
    expect(artifactOf("a ` b")).toBe("a \\` b");
  });

  it("escapes a tilde", () => {
    expect(artifactOf("a ~ b")).toBe("a \\~ b");
  });

  it("escapes an opening bracket and leaves a closing bracket alone outside a link", () => {
    expect(artifactOf("a [b] c")).toBe("a \\[b] c");
  });

  it("escapes an underscore that is not intraword", () => {
    expect(artifactOf("a _b_ c")).toBe("a \\_b\\_ c");
  });

  it("escapes an angle bracket only before a letter, slash, bang or question mark", () => {
    expect(artifactOf("a <b> c < d")).toBe("a \\<b> c < d");
    expect(artifactOf("a </b> c")).toBe("a \\</b> c");
    expect(artifactOf("a <!-- c")).toBe("a \\<!-- c");
    expect(artifactOf("a <?x c")).toBe("a \\<?x c");
    expect(artifactOf("a <3 c")).toBe("a <3 c");
  });

  it("escapes an ampersand only before a complete entity reference", () => {
    expect(artifactOf("&amp; and AT&T")).toBe("\\&amp; and AT&T");
  });

  it("escapes a backslash before ASCII punctuation and at the end of a text segment", () => {
    expect(artifactOf("a\\*b")).toBe("a\\\\\\*b");
    expect(artifactOf("a\\")).toBe("a\\\\");
  });

  it("leaves a backslash before a letter alone", () => {
    expect(artifactOf("a\\b")).toBe("a\\b");
  });

  it("escapes a closing bracket inside link text", () => {
    const linked = paragraphDoc([
      text("a]b", [{ type: "link", attrs: { href: "https://example.com/x" } }]),
    ]);
    expect(artifact(linked)).toBe("[a\\]b](https://example.com/x)");
  });
});

describe("artifact text escaping: text that must not change", () => {
  it("leaves intraword underscores in identifiers alone", () => {
    expect(artifactOf("foo_bar_baz and snake_case_name")).toBe(
      "foo_bar_baz and snake_case_name",
    );
  });

  it("leaves text inside a code mark literal", () => {
    expect(artifact(paragraphDoc([text("_ * \\ [", [{ type: "code" }])]))).toBe(
      "`_ * \\ [`",
    );
  });

  it("leaves a code block's text literal", () => {
    const codeBlock: JsonContent = {
      type: "codeBlock",
      attrs: { language: "" },
      content: [plain("_ * \\ [ # x")],
    };
    expect(artifact(doc([codeBlock]))).toBe("```\n_ * \\ [ # x\n```");
  });

  it("escapes a link's text but not its href", () => {
    const linked = paragraphDoc([
      text("a_b *c*", [
        { type: "link", attrs: { href: "https://example.com/_x_" } },
      ]),
    ]);
    expect(artifact(linked)).toBe("[a_b \\*c\\*](https://example.com/_x_)");
  });

  it("writes a link whose text is its absolute URL as an autolink without escapes", () => {
    const linked = paragraphDoc([
      text("https://example.com/_x_", [
        { type: "link", attrs: { href: "https://example.com/_x_" } },
      ]),
    ]);
    expect(artifact(linked)).toBe("<https://example.com/_x_>");
  });
});

describe("artifact text escaping: line-start block markers", () => {
  it("escapes an ATX heading marker", () => {
    expect(artifactOf("# x")).toBe("\\# x");
  });

  it("escapes a dash bullet marker", () => {
    expect(artifactOf("- x")).toBe("\\- x");
  });

  it("escapes a plus bullet marker", () => {
    expect(artifactOf("+ x")).toBe("\\+ x");
  });

  it("escapes a block quote marker", () => {
    expect(artifactOf("> x")).toBe("\\> x");
  });

  it("escapes an ordered list marker after the digits", () => {
    expect(artifactOf("1. x")).toBe("1\\. x");
  });

  it("escapes a long ordered list marker", () => {
    expect(artifactOf("2024. A year")).toBe("2024\\. A year");
  });

  it("escapes a thematic break", () => {
    expect(artifactOf("---")).toBe("\\---");
  });

  it("leaves a hashtag without a space alone", () => {
    expect(artifactOf("#hashtag")).toBe("#hashtag");
  });

  it("leaves a dash without a space alone", () => {
    expect(artifactOf("-x")).toBe("-x");
  });

  it("escapes a heading marker inside a bullet list item", () => {
    const list = doc([bulletList([listItem([paragraph([plain("# kept")])])])]);
    expect(artifact(list)).toBe("- \\# kept");
  });

  it("escapes a task checkbox inside a bullet list item", () => {
    const list = doc([
      bulletList([listItem([paragraph([plain("[ ] not a task")])])]),
    ]);
    expect(artifact(list)).toBe("- \\[ ] not a task");
  });
});

describe("artifact text escaping: later lines of a paragraph", () => {
  it("escapes an ordered marker of 1 on a later line", () => {
    expect(artifactOf("a\n1. b")).toBe("a\n1\\. b");
  });

  it("leaves an ordered marker other than 1 on a later line alone", () => {
    expect(artifactOf("a\n2. b")).toBe("a\n2. b");
  });

  it("escapes a setext underline on a later line", () => {
    expect(artifactOf("a\n===")).toBe("a\n\\===");
  });

  // marked reads a later line of only `:`, `-` and `|` as a GFM delimiter row
  // that turns the line above into a table header, with or without a pipe:
  // `a\n:-:` is a one-column table. The first dash is escaped.
  it.each([
    { name: "a centred cell", input: "a\n:-:", expected: "a\n:\\-:" },
    { name: "a right-aligned cell", input: "a\n-:", expected: "a\n\\-:" },
    { name: "a left-aligned cell", input: "a\n:-", expected: "a\n:\\-" },
    { name: "a longer centred cell", input: "a\n:--:", expected: "a\n:\\--:" },
    {
      name: "the third line",
      input: "x\na\n:-:",
      expected: "x\na\n:\\-:",
    },
    { name: "leading space", input: "a\n :-:", expected: "a\n :\\-:" },
    {
      name: "a header line holding a pipe",
      input: "a | b\n:-:",
      expected: "a | b\n:\\-:",
    },
    { name: "a space inside (control)", input: "a\n: -", expected: "a\n: -" },
    { name: "a lone colon (control)", input: "a\n:", expected: "a\n:" },
    {
      name: "text after the row (control)",
      input: "a\n:-:x",
      expected: "a\n:-:x",
    },
  ])(
    "writes a later line that is a delimiter row without a pipe: $name",
    ({ input, expected }) => {
      expect(artifactOf(input)).toBe(expected);
    },
  );

  it("leaves a colon delimiter row raw in the prompt serializer", () => {
    expect(prompt(paragraphDoc([plain("a\n:-:")]))).toBe("a\n:-:");
  });

  it("does not escape a line start inside an inline code span", () => {
    const content = paragraphDoc([
      plain("a "),
      text("x\n# y", [{ type: "code" }]),
    ]);
    expect(artifact(content)).toBe("a `x\n# y`");
  });
});

describe("artifact text escaping: table cells", () => {
  it("escapes a cell's markup characters as well as its pipes", () => {
    const content = tableDoc([plain("*x* p_q _r | s")]);
    expect(artifact(content)).toBe(
      "| h |\n| --- |\n| \\*x\\* p_q \\_r \\| s |",
    );
  });

  it("doubles a backslash in front of an escaped pipe so the cell does not split", () => {
    const content = tableDoc([plain("a\\|b")]);
    expect(artifact(content)).toBe("| h |\n| --- |\n| a\\\\\\|b |");
  });

  it("leaves code text in a cell to the pipe-only code rule", () => {
    const content = tableDoc([text("c_d*e\\f|g", [{ type: "code" }])]);
    expect(artifact(content)).toBe(prompt(content));
    expect(artifact(content)).toBe("| h |\n| --- |\n| `c_d*e\\f\\|g` |");
  });

  it("keeps the prompt serializer's cell escaping", () => {
    const content = tableDoc([plain("p_q and * | \\")]);
    expect(prompt(content)).toBe("| h |\n| --- |\n| p_q and * \\| \\\\ |");
  });
});

describe("artifact block quotes", () => {
  const quoteOf = (blocks: JsonContent[]): JsonContent =>
    doc([{ type: "blockquote", content: blocks }]);

  it("writes a quote as a markdown block quote with its marks", () => {
    const content = quoteOf([
      paragraph([plain("quote "), text("b", [{ type: "bold" }])]),
    ]);
    expect(artifact(content)).toBe("> quote **b**");
  });

  it("separates two paragraphs of a quote with an empty quote line", () => {
    const content = quoteOf([paragraph([plain("a")]), paragraph([plain("b")])]);
    expect(artifact(content)).toBe("> a\n>\n> b");
  });

  it("quotes a bullet list inside a quote", () => {
    const content = quoteOf([
      bulletList([
        listItem([paragraph([plain("x")])]),
        listItem([paragraph([plain("y")])]),
      ]),
    ]);
    expect(artifact(content)).toBe("> - x\n> - y");
  });

  it("keeps the prompt serializer's user_quoted_section form", () => {
    const content = quoteOf([
      paragraph([plain("quote "), text("b", [{ type: "bold" }])]),
    ]);
    expect(prompt(content)).toBe(
      "<user_quoted_section>quote **b**</user_quoted_section>",
    );
  });
});

describe("prompt serializer leaves plain text raw", () => {
  it("does not escape emphasis characters", () => {
    expect(prompt(paragraphDoc([plain("a *b* c")]))).toBe("a *b* c");
  });
});

// A later paragraph's blank line belongs to traycerai/traycer#2574, which
// adds it for every caller; these pin only what stays artifact-specific.
describe("artifact list items with several blocks", () => {
  it("keeps a first block's later lines inside the item", () => {
    const list = doc([
      bulletList([
        listItem([
          {
            type: "blockquote",
            content: [paragraph([plain("a")]), paragraph([plain("b")])],
          },
        ]),
      ]),
    ]);
    expect(artifact(list)).toBe("- > a\n  >\n  > b");
  });

  it("puts every line of a later block at the item's content column", () => {
    const list = doc([
      bulletList([
        listItem([
          paragraph([plain("a")]),
          {
            type: "blockquote",
            content: [paragraph([plain("q")]), paragraph([plain("r")])],
          },
        ]),
      ]),
    ]);
    expect(artifact(list)).toBe("- a\n  > q\n  >\n  > r");
  });
});

describe("artifact hard breaks", () => {
  const hardBreak: JsonContent = { type: "hardBreak" };
  const brokenParagraph = (): JsonContent =>
    paragraph([plain("First"), hardBreak, plain("Second")]);

  it("writes a hard break as a backslash and newline in an artifact and a bare newline in a prompt", () => {
    const content = doc([brokenParagraph()]);
    expect(artifact(content)).toBe("First\\\nSecond");
    expect(prompt(content)).toBe("First\nSecond");
  });

  it("indents the line after a hard break under the bullet item's marker", () => {
    const content = doc([bulletList([listItem([brokenParagraph()])])]);
    expect(artifact(content)).toBe("- First\\\n  Second");
  });

  it("escapes a block marker at the start of the line after a hard break", () => {
    const after = (value: string): string =>
      artifact(
        doc([paragraph([plain("First"), { type: "hardBreak" }, plain(value)])]),
      );
    expect(after("# not a heading")).toBe("First\\\n\\# not a heading");
    expect(after("- x")).toBe("First\\\n\\- x");
    expect(after("> q")).toBe("First\\\n\\> q");
  });

  it("keeps one to three spaces after a hard break and escapes the marker behind them", () => {
    const after = (value: string): string =>
      artifact(
        doc([paragraph([plain("First"), { type: "hardBreak" }, plain(value)])]),
      );
    expect(after("  - x")).toBe("First\\\n  \\- x");
    expect(after("  # x")).toBe("First\\\n  \\# x");
    expect(after("   > x")).toBe("First\\\n   \\> x");
  });

  it("escapes a literal backslash before a newline in text so it is not read back as a hard break", () => {
    expect(artifactOf("a\\\nb")).toBe("a\\\\\nb");
  });

  it("writes a hard break in a task item as a backslash and newline, like any other list item", () => {
    const content = doc([
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [brokenParagraph()],
          },
        ],
      },
    ]);
    expect(artifact(content)).toBe("- [ ] First\\\n  Second");
  });

  // traycer#1563: a hard break in a task item is a backslash and newline like
  // any other list item's, and the line after it keeps its escape.
  const taskDoc = (checked: boolean, next: string): JsonContent =>
    doc([
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked },
            content: [paragraph([plain("a"), hardBreak, plain(next)])],
          },
        ],
      },
    ]);

  it("writes a hard break in a task item as a backslash and newline, and escapes the next line", () => {
    expect(artifact(taskDoc(false, "- s"))).toBe("- [ ] a\\\n  \\- s");
    expect(artifact(taskDoc(true, "# h"))).toBe("- [x] a\\\n  \\# h");
    expect(artifact(taskDoc(false, "plain"))).toBe("- [ ] a\\\n  plain");
  });

  it("still writes a plain newline for a task item's hard break in a prompt", () => {
    expect(prompt(taskDoc(false, "s"))).toBe("- [ ] a\n  s");
  });

  it("keeps the bare newline in a table cell, as the prompt serializer does", () => {
    const content = tableDoc([plain("First"), hardBreak, plain("Second")]);
    expect(artifact(content)).toBe(prompt(content));
    expect(artifact(content)).not.toContain("\\");
  });
});

describe("artifact unresolved image source text", () => {
  // What the host writes for an image it cannot resolve yet; kept raw so the
  // next read parses it as an image again and retries it.
  const verbatim = (value: string): void => {
    expect(artifactOf(value)).toBe(value);
  };

  it("writes an image whose source is not a portable name verbatim", () => {
    verbatim("![not-portable](images/not-a-64hex-name.png)");
  });

  it("writes the bracketed destination form verbatim", () => {
    verbatim("![a b](<images/a b (1).png>)");
  });

  it("writes an image with an empty alt verbatim and leaves its underscore alone", () => {
    verbatim("![](https://example.com/x_y.png)");
  });

  it("escapes it behind a bullet item's marker, where the readers drop an image", () => {
    const content = doc([
      bulletList([listItem([paragraph([plain("![a](b.png)")])])]),
    ]);
    expect(artifact(content)).toBe("- !\\[a](b.png)");
  });

  it("escapes one text node that is an image followed by a link, which is not one image", () => {
    expect(artifactOf("![x](a) [y](b)")).toBe("!\\[x](a) \\[y](b)");
  });

  it("still escapes the text when more text follows in the same node", () => {
    expect(artifactOf("![a](b.png) tail")).toBe("!\\[a](b.png) tail");
  });

  it("still escapes the text when it carries a mark", () => {
    const content = paragraphDoc([text("![a](b.png)", [{ type: "bold" }])]);
    expect(artifact(content)).toBe("**!\\[a](b.png)**");
  });

  it("still escapes the text when the paragraph holds another text node", () => {
    const content = paragraphDoc([
      plain("![a](b.png)"),
      text("x", [{ type: "italic" }]),
    ]);
    expect(artifact(content)).toBe("!\\[a](b.png)*x*");
  });

  it("still escapes a bare destination that contains a space", () => {
    expect(artifactOf("![a](b c.png)")).toBe("!\\[a](b c.png)");
  });

  it("leaves the prompt serializer's output for the image text unchanged", () => {
    const content = paragraphDoc([plain("![not-portable](images/x_y.png)")]);
    expect(prompt(content)).toBe("![not-portable](images/x_y.png)");
  });
});

describe("artifact block quote inside nested list items", () => {
  it("writes a list inside a quote in a third-level item right after the quote marker", () => {
    const innerList = bulletList([listItem([paragraph([plain("x")])])]);
    const quote: JsonContent = { type: "blockquote", content: [innerList] };
    const content = doc([
      bulletList([
        listItem([
          paragraph([plain("a")]),
          bulletList([
            listItem([
              paragraph([plain("b")]),
              bulletList([listItem([paragraph([plain("c")]), quote])]),
            ]),
          ]),
        ]),
      ]),
    ]);
    expect(artifact(content)).toBe("- a\n  - b\n    - c\n      > - x");
  });
});

describe("artifact block markers behind leading spaces", () => {
  it("escapes in front of the marker on a later line indented one to three spaces", () => {
    expect(artifactOf("a\n  # h")).toBe("a\n  \\# h");
    expect(artifactOf("a\n  - x")).toBe("a\n  \\- x");
    expect(artifactOf("a\n   > q")).toBe("a\n   \\> q");
    expect(artifactOf("a\n  1. x")).toBe("a\n  1\\. x");
    expect(artifactOf("a\n  ===")).toBe("a\n  \\===");
  });

  it("keeps one to three leading spaces on a paragraph's first line and escapes the marker behind them", () => {
    const second = (value: string): string =>
      artifact(doc([paragraph([plain("first")]), paragraph([plain(value)])]));
    expect(second("  # h")).toBe("first\n\n  \\# h");
    expect(second("   - x")).toBe("first\n\n   \\- x");
    expect(second("  plain")).toBe("first\n\n  plain");
  });

  // The artifact form trims only the line breaks at the start of the document:
  // one to three leading spaces of the first paragraph are its own text, and
  // the parser reads them back at the document start.
  it("keeps one to three leading spaces of a paragraph that opens the document", () => {
    expect(artifactOf(" code")).toBe(" code");
    expect(artifactOf("  code")).toBe("  code");
    expect(artifactOf("   code")).toBe("   code");
  });

  it("keeps one to three leading spaces before a heading marker that opens the document, and escapes the marker", () => {
    expect(artifactOf(" # h")).toBe(" \\# h");
    expect(artifactOf("  # h")).toBe("  \\# h");
    expect(artifactOf("   # h")).toBe("   \\# h");
  });

  it("still trims leading line breaks at the start of the document", () => {
    expect(artifact(doc([paragraph([plain("\n\n  code")])]))).toBe("  code");
  });

  it("leaves the prompt serializer trimming the leading spaces of the document", () => {
    expect(prompt(paragraphDoc([plain("  code")]))).toBe("code");
    expect(prompt(paragraphDoc([plain("   # h")]))).toBe("# h");
  });

  // Four or more spaces (or a tab) open an indented code block, which nothing
  // can escape, so a paragraph's first line drops them once. The same goes for
  // the paragraph that opens the document.
  it("drops the leading whitespace of a paragraph that would make an indented code block", () => {
    expect(artifactOf("    code-looking")).toBe("code-looking");
    expect(artifactOf("\tcode-looking")).toBe("code-looking");
    const second = (value: string): string =>
      artifact(doc([paragraph([plain("first")]), paragraph([plain(value)])]));
    expect(second("    code-looking")).toBe("first\n\ncode-looking");
    expect(second("\tcode-looking")).toBe("first\n\ncode-looking");
    expect(second("  # h")).toBe("first\n\n  \\# h");
  });

  it("drops it in a bullet item's second paragraph too", () => {
    const item = (value: string): string =>
      artifact(
        doc([
          bulletList([
            listItem([paragraph([plain("a")]), paragraph([plain(value)])]),
          ]),
        ]),
      );
    expect(item("    code-looking")).toBe("- a\n\n  code-looking");
    expect(item("  # h")).toBe("- a\n\n    \\# h");
  });
});

describe("artifact hard breaks in a quote inside a task item", () => {
  it("writes the break as a backslash and newline, because the quote is not the task item's text", () => {
    const quote: JsonContent = {
      type: "blockquote",
      content: [
        paragraph([plain("First"), { type: "hardBreak" }, plain("Second")]),
      ],
    };
    const content = doc([
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [quote],
          },
        ],
      },
    ]);
    // The quote is the item's first child, so its first line follows the task
    // marker, and every quote line carries `> ` with its hard break written as
    // one.
    expect(artifact(content)).toBe("- [ ] > First\\\n  > Second");
  });
});

describe("artifact line after a hard break in a list item with four or more leading columns", () => {
  type Kind = "bullet" | "ordered" | "task";
  const item = (kind: Kind, next: string): string => {
    const content = paragraph([
      plain("First"),
      { type: "hardBreak" },
      plain(next),
    ]);
    return artifact(
      doc([
        kind === "bullet"
          ? bulletList([listItem([content])])
          : kind === "ordered"
            ? {
                type: "orderedList",
                attrs: { start: 10, type: null },
                content: [listItem([content])],
              }
            : {
                type: "taskList",
                content: [
                  {
                    type: "taskItem",
                    attrs: { checked: false },
                    content: [content],
                  },
                ],
              },
      ]),
    );
  };

  // The item's parser takes exactly four columns off a line indented four or
  // more past the item's content column, so four more are written in front
  // and the line reads back with exactly the spaces it had.
  it("writes four extra spaces in front of a line indented four or more, so the spaces are kept", () => {
    // bullet: 2 (content column) + 4 (extra) + 4 (the text's own)
    expect(item("bullet", "    code")).toBe(
      "- First\\\n" + " ".repeat(10) + "code",
    );
    // ordered 10: 4 + 4 + 4
    expect(item("ordered", "    code")).toBe(
      "10. First\\\n" + " ".repeat(12) + "code",
    );
    // task: the content column is the bullet's, 2, as for a bullet
    expect(item("task", "    code")).toBe(
      "- [ ] First\\\n" + " ".repeat(10) + "code",
    );
  });

  it("keeps five spaces", () => {
    expect(item("bullet", "     x")).toBe("- First\\\n" + " ".repeat(11) + "x");
    expect(item("ordered", "     x")).toBe(
      "10. First\\\n" + " ".repeat(13) + "x",
    );
  });

  it("keeps four spaces before a heading marker as text, which is not a heading at that depth", () => {
    expect(item("bullet", "    # h")).toBe(
      "- First\\\n" + " ".repeat(10) + "# h",
    );
  });

  it("writes a tab as it is, behind the item's indent and the four extra spaces", () => {
    expect(item("bullet", "\tcode")).toBe(
      "- First\\\n" + " ".repeat(6) + "\tcode",
    );
    expect(item("bullet", "  \tcode")).toBe(
      "- First\\\n" + " ".repeat(8) + "\tcode",
    );
  });

  it("keeps one to three leading spaces as text there, escaping the marker behind them", () => {
    expect(item("bullet", "   # h")).toBe("- First\\\n     \\# h");
  });

  it("keeps all the spaces on the line after a hard break in a top-level paragraph", () => {
    expect(
      artifact(
        doc([
          paragraph([plain("First"), { type: "hardBreak" }, plain("    code")]),
        ]),
      ),
    ).toBe("First\\\n    code");
  });

  it("leaves the prompt serializer's output for the same item unchanged", () => {
    const content = doc([
      bulletList([
        listItem([
          paragraph([plain("First"), { type: "hardBreak" }, plain("    code")]),
        ]),
      ]),
    ]);
    expect(prompt(content)).toBe("- First\n      code");
  });
});

describe("artifact paragraph ends", () => {
  const hardBreak: JsonContent = { type: "hardBreak" };

  // CommonMark has no way to write a hard break that ends a paragraph: the
  // backslash would read back as a literal one the person never typed.
  it("drops a trailing hard break", () => {
    expect(artifact(paragraphDoc([plain("First"), hardBreak]))).toBe("First");
    expect(artifact(paragraphDoc([plain("First"), hardBreak, hardBreak]))).toBe(
      "First",
    );
  });

  it("keeps a hard break in the middle and drops the trailing one", () => {
    expect(
      artifact(paragraphDoc([plain("a"), hardBreak, plain("b"), hardBreak])),
    ).toBe("a\\\nb");
  });

  // Unmarked text of only spaces and tabs renders as nothing, so a hard break
  // before it ends the paragraph's text all the same.
  it("drops a trailing hard break that is followed by only a space", () => {
    expect(artifact(paragraphDoc([plain("a"), hardBreak, plain(" ")]))).toBe(
      "a",
    );
  });

  it("drops a trailing hard break that is followed by only a tab", () => {
    expect(artifact(paragraphDoc([plain("a"), hardBreak, plain("\t")]))).toBe(
      "a",
    );
  });

  it("keeps the middle hard break when whitespace follows the trailing one", () => {
    expect(
      artifact(
        paragraphDoc([
          plain("a"),
          hardBreak,
          plain("b"),
          hardBreak,
          plain(" "),
        ]),
      ),
    ).toBe("a\\\nb");
  });

  it("drops a trailing hard break and whitespace in a list item too", () => {
    expect(
      artifact(
        doc([
          bulletList([
            listItem([paragraph([plain("a"), hardBreak, plain(" ")])]),
          ]),
        ]),
      ),
    ).toBe("- a");
  });

  it("drops a trailing hard break in a list item too", () => {
    expect(
      artifact(
        doc([bulletList([listItem([paragraph([plain("First"), hardBreak])])])]),
      ),
    ).toBe("- First");
  });

  it("leaves the prompt serializer's trailing hard break to its own trim", () => {
    expect(prompt(paragraphDoc([plain("First"), hardBreak]))).toBe("First");
  });

  // CommonMark drops the spaces and tabs that end a line, and two or more
  // before a line break would read as a hard break.
  it("drops spaces and tabs that end a paragraph", () => {
    expect(artifactOf("code  ")).toBe("code");
    expect(artifactOf("code ")).toBe("code");
    expect(artifactOf("code\t")).toBe("code");
  });

  it("keeps the spaces before a hard break, which the backslash holds in place", () => {
    expect(
      artifact(paragraphDoc([plain("First  "), hardBreak, plain("x")])),
    ).toBe("First  \\\nx");
  });

  it("writes a paragraph of only whitespace as an empty one", () => {
    expect(artifactOf("    ")).toBe("");
    expect(artifactOf("  ")).toBe("");
  });
});

describe("artifact empty list markers inside a block quote", () => {
  const emptyTask: JsonContent = {
    type: "taskList",
    content: [
      { type: "taskItem", attrs: { checked: false }, content: [paragraph([])] },
    ],
  };
  const emptyOrdered: JsonContent = {
    type: "orderedList",
    attrs: { start: 10, type: null },
    content: [listItem([paragraph([])])],
  };
  const quote = (inner: JsonContent): JsonContent => ({
    type: "blockquote",
    content: [inner],
  });
  // Private-use and noncharacter code points the serializer could use to hold
  // a marker's trailing space through its trim.
  const PLACEHOLDER = new RegExp(String.raw`[\uFDD0-\uFDEF\uE000-\uF8FF]`, "u");

  it("keeps the space after an empty task marker in a quote", () => {
    const md = artifact(doc([quote(emptyTask)]));
    expect(md).toBe("> - [ ] ");
    expect(md).not.toMatch(PLACEHOLDER);
  });

  it("keeps the space after an empty ordered marker in a quote", () => {
    const md = artifact(doc([quote(emptyOrdered)]));
    expect(md).toBe("> 10. ");
    expect(md).not.toMatch(PLACEHOLDER);
  });

  it("keeps the space after the marker in a nested quote", () => {
    const md = artifact(doc([quote(quote(emptyTask))]));
    expect(md).toBe("> > - [ ] ");
    expect(md).not.toMatch(PLACEHOLDER);
  });

  it("keeps the space when the quote follows a paragraph inside a list item", () => {
    const md = artifact(
      doc([
        bulletList([listItem([paragraph([plain("a")]), quote(emptyTask)])]),
      ]),
    );
    expect(md).toBe("- a\n  > - [ ] ");
    expect(md).not.toMatch(PLACEHOLDER);
  });

  it("keeps the space when the quote is a list item's first block", () => {
    const task = artifact(doc([bulletList([listItem([quote(emptyTask)])])]));
    expect(task).toBe("- > - [ ] ");
    expect(task).not.toMatch(PLACEHOLDER);
    const ordered = artifact(
      doc([bulletList([listItem([quote(emptyOrdered)])])]),
    );
    expect(ordered).toBe("- > 10. ");
    expect(ordered).not.toMatch(PLACEHOLDER);
  });
});

describe("artifact quote output compatibility", () => {
  it("keeps the previous output for blockquote and sourcedQuote nodes together", () => {
    expect(
      artifact(
        doc([
          {
            type: "blockquote",
            content: [
              paragraph([plain("ordinary "), text("bold", [{ type: "bold" }])]),
            ],
          },
          {
            type: "sourcedQuote",
            attrs: {
              sourceType: "spec",
              sourceId: "spec-1",
              sourceEpicId: "epic-1",
            },
            content: [
              paragraph([plain("source "), text("bold", [{ type: "bold" }])]),
            ],
          },
        ]),
      ),
    ).toBe(
      '> ordinary **bold**\n\n<quoted_artifact artifact_type="spec" artifact_id="spec-1" epic_id="epic-1">source bold</quoted_artifact>',
    );
  });
});

describe("artifact heading hard breaks", () => {
  const heading = (level: number, content: JsonContent[]): JsonContent => ({
    type: "heading",
    attrs: { level },
    content,
  });
  const hardBreak: JsonContent = { type: "hardBreak" };

  it("writes a hard break in a heading as <br>", () => {
    expect(
      artifact(doc([heading(1, [plain("First"), hardBreak, plain("Second")])])),
    ).toBe("# First<br>Second");
  });

  it("writes each of two breaks, and levels 2 and 6, the same way", () => {
    expect(
      artifact(
        doc([
          heading(2, [
            plain("a"),
            hardBreak,
            plain("b"),
            hardBreak,
            plain("c"),
          ]),
        ]),
      ),
    ).toBe("## a<br>b<br>c");
    expect(
      artifact(doc([heading(6, [plain("a"), hardBreak, plain("b")])])),
    ).toBe("###### a<br>b");
  });

  it("escapes a typed <br> in heading text so it stays text", () => {
    expect(artifact(doc([heading(1, [plain("a<br>b")])]))).toBe("# a\\<br>b");
  });

  it("leaves the prompt serializer's heading break as a bare newline", () => {
    expect(
      prompt(doc([heading(1, [plain("First"), hardBreak, plain("Second")])])),
    ).toBe("# First\nSecond");
  });
});

describe("artifact heading closing sequence", () => {
  const heading = (level: number, value: string): JsonContent => ({
    type: "heading",
    attrs: { level },
    content: [plain(value)],
  });

  // A run of `#` at the end of an ATX heading, set off by a space or standing
  // alone, is the closing sequence the parser drops: `## Title #` reads back
  // as `Title`. The run's first `#` is escaped so it stays text.
  it.each([
    ["a hash after a space", "Title #", "## Title \\#"],
    ["two hashes after a space", "Title ##", "## Title \\##"],
    ["a lone hash", "#", "## \\#"],
    ["two lone hashes", "##", "## \\##"],
    ["a hash after a tab", "Title\t#", "## Title\t\\#"],
    ["a hash after a space, with trailing spaces", "Title #  ", "## Title \\#"],
  ])("escapes the closing run: %s", (_name, value, expected) => {
    expect(artifact(doc([heading(2, value)]))).toBe(expected);
  });

  it.each([
    ["a hash inside a word", "a#", "## a#"],
    ["a hash with text after it", "Title # x", "## Title # x"],
    ["a hash after a backslash", "Title \\#", "## Title \\\\#"],
  ])(
    "leaves a run that is not a closing sequence: %s",
    (_name, value, expected) => {
      expect(artifact(doc([heading(2, value)]))).toBe(expected);
    },
  );

  it("keeps the closing run escaped when a block follows", () => {
    expect(
      artifact(doc([heading(2, "Title #"), paragraph([plain("after")])])),
    ).toBe("## Title \\#\n\nafter");
  });

  it("escapes only the run at the end of the heading", () => {
    expect(artifact(doc([heading(2, "# a #")]))).toBe("## # a \\#");
  });

  it("leaves the prompt serializer's heading text raw", () => {
    expect(prompt(doc([heading(2, "Title #")]))).toBe("## Title #");
    expect(prompt(doc([heading(2, "#")]))).toBe("## #");
  });
});

// The artifact path needs no reader at runtime: a fallback is raw when it
// decodes as the producer's exact text AND the container keeps the image the
// readers read it back as (`imageKept`). What the real readers do with each
// container is pinned in the gui-app differential tests; these rows pin the
// serializer's side of that rule.
describe("artifact unresolved image text: raw by the decoder and the container", () => {
  const fallback = unresolvedArtifactImageText("a", "images/x.png");
  const hardBreak: JsonContent = { type: "hardBreak" };
  const at = (value: string): JsonContent => paragraph([plain(value)]);
  const task = (content: JsonContent[]): JsonContent => ({
    type: "taskList",
    content: [{ type: "taskItem", attrs: { checked: false }, content }],
  });
  const ordered = (items: JsonContent[]): JsonContent => ({
    type: "orderedList",
    attrs: { start: 1, type: null },
    content: items,
  });
  const quote = (content: JsonContent[]): JsonContent => ({
    type: "blockquote",
    content,
  });
  const cellDoc = (body: JsonContent): JsonContent =>
    doc([
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [{ type: "tableHeader", content: [at("h")] }],
          },
          {
            type: "tableRow",
            content: [{ type: "tableCell", content: [body] }],
          },
        ],
      },
    ]);

  it("builds the host's text from the alt and the source", () => {
    expect(unresolvedArtifactImageText("a", "x.png")).toBe("![a](x.png)");
    expect(unresolvedArtifactImageText("", "x")).toBe("![](x)");
    expect(unresolvedArtifactImageText("a [b] c", "x")).toBe(
      "![a \\[b\\] c](x)",
    );
    expect(unresolvedArtifactImageText("a b", "images/a b.png")).toBe(
      "![a b](<images/a b.png>)",
    );
    expect(unresolvedArtifactImageText("a", "x(1).png")).toBe(
      "![a](<x(1).png>)",
    );
  });

  it.each([
    "![not-portable](images/not-a-64hex-name.png)",
    "![a b](<images/a b (1).png>)",
    "![](https://example.com/x_y.png)",
    "![a \\[b\\] c](x)",
    "![a|b](x)",
    "![a\nb](x)",
    unresolvedArtifactImageText("a `]` b", "x"),
    unresolvedArtifactImageText("a ``]`` b", "x"),
  ])("writes the decoded fallback %j raw at the top level", (value) => {
    expect(artifactOf(value)).toBe(value);
  });

  it.each([
    ["a bare destination holding a space", "![a](b c.png)", "!\\[a](b c.png)"],
    ["a bracketed destination of a bare source", "![a](<x>)", "!\\[a](\\<x>)"],
    ["a label line that opens a heading", "![a\n# b](x)", "!\\[a\n\\# b](x)"],
    ["an unescaped bracket in the label", "![a [b] c](x)", "!\\[a \\[b] c](x)"],
    ["a lone backtick in the label", "![a`b](x)", "!\\[a\\`b](x)"],
    ["a carriage return", "![a\r\nb](x)", "!\\[a\r\nb](x)"],
  ])("escapes %s as text", (_name, value, expected) => {
    expect(artifactOf(value)).toBe(expected);
  });

  it("writes a multiline alt whose later line starts with an escaped bracket raw", () => {
    expect(artifactOf(unresolvedArtifactImageText("a\n[b]", "x"))).toBe(
      "![a\n\\[b\\]](x)",
    );
  });

  it("escapes one text node that is an image followed by a link, which is not one image", () => {
    expect(artifactOf("![x](a) [y](b)")).toBe("!\\[x](a) \\[y](b)");
  });

  it("escapes the text when more text follows in the same node", () => {
    expect(artifactOf("![a](b.png) tail")).toBe("!\\[a](b.png) tail");
  });

  it("escapes the text when it carries a mark", () => {
    const content = paragraphDoc([text("![a](b.png)", [{ type: "bold" }])]);
    expect(artifact(content)).toBe("**!\\[a](b.png)**");
  });

  it("escapes the text when the paragraph holds another text node", () => {
    const content = paragraphDoc([
      plain("![a](b.png)"),
      text("x", [{ type: "italic" }]),
    ]);
    expect(artifact(content)).toBe("!\\[a](b.png)*x*");
  });

  it("escapes two fallbacks in one paragraph", () => {
    expect(artifact(paragraphDoc([plain(fallback), plain(fallback)]))).toBe(
      "!\\[a](images/x.png)!\\[a](images/x.png)",
    );
  });

  it("escapes a fallback next to a hard break", () => {
    expect(
      artifact(paragraphDoc([plain(fallback), hardBreak, plain("y")])),
    ).toBe("!\\[a](images/x.png)\\\ny");
  });

  it("escapes a fallback with leading or trailing text", () => {
    expect(artifactOf(`x ${fallback}`)).toBe("x !\\[a](images/x.png)");
    expect(artifactOf(`${fallback} x`)).toBe("!\\[a](images/x.png) x");
  });

  it("escapes a fallback inside a heading", () => {
    expect(
      artifact(
        doc([
          { type: "heading", attrs: { level: 1 }, content: [plain(fallback)] },
        ]),
      ),
    ).toBe("# !\\[a](images/x.png)");
  });

  it.each([
    ["the top level", doc([at(fallback)]), "![a](images/x.png)"],
    [
      "a bullet item's marker line",
      doc([bulletList([listItem([at(fallback)])])]),
      "- !\\[a](images/x.png)",
    ],
    [
      "a bullet item's later block",
      doc([bulletList([listItem([at("t"), at(fallback)])])]),
      "- t\n\n  ![a](images/x.png)",
    ],
    [
      "an ordered item's marker line",
      doc([ordered([listItem([at(fallback)])])]),
      "1. !\\[a](images/x.png)",
    ],
    [
      "an ordered item's later block",
      doc([ordered([listItem([at("t"), at(fallback)])])]),
      "1. t\n\n   ![a](images/x.png)",
    ],
    [
      "a task item's marker line",
      doc([task([at(fallback)])]),
      "- [ ] !\\[a](images/x.png)",
    ],
    [
      "a task item's later block",
      doc([task([at("t"), at(fallback)])]),
      "- [ ] t\n\n  !\\[a](images/x.png)",
    ],
    ["a block quote", doc([quote([at(fallback)])]), "> ![a](images/x.png)"],
    [
      "a block quote on a bullet item's marker line",
      doc([bulletList([listItem([quote([at(fallback)])])])]),
      "- > !\\[a](images/x.png)",
    ],
    [
      "a block quote in a bullet item's later block",
      doc([bulletList([listItem([at("t"), quote([at(fallback)])])])]),
      "- t\n  > ![a](images/x.png)",
    ],
    [
      "a bullet list in a bullet item, later block",
      doc([
        bulletList([
          listItem([at("t"), bulletList([listItem([at("t"), at(fallback)])])]),
        ]),
      ]),
      "- t\n  - t\n\n    ![a](images/x.png)",
    ],
    [
      "an ordered list in a bullet item, later block",
      doc([
        bulletList([
          listItem([at("t"), ordered([listItem([at("t"), at(fallback)])])]),
        ]),
      ]),
      "- t\n  1. t\n\n     !\\[a](images/x.png)",
    ],
    [
      "a bullet list in an ordered item, later block",
      doc([
        ordered([
          listItem([at("t"), bulletList([listItem([at("t"), at(fallback)])])]),
        ]),
      ]),
      "1. t\n   - t\n\n     !\\[a](images/x.png)",
    ],
    [
      "a table cell",
      cellDoc(at(fallback)),
      "| h |\n| --- |\n| !\\[a](images/x.png) |",
    ],
    [
      "a table cell with a pipe in the alt",
      cellDoc(at(unresolvedArtifactImageText("a|b", "images/x.png"))),
      "| h |\n| --- |\n| !\\[a\\|b](images/x.png) |",
    ],
    [
      "a table cell with a multiline alt",
      cellDoc(at(unresolvedArtifactImageText("a\nb", "images/x.png"))),
      "| h |\n| --- |\n| !\\[a<br>b](images/x.png) |",
    ],
  ])("writes a fallback in %s", (_where, content, expected) => {
    expect(artifact(content)).toBe(expected);
  });

  it("writes identical text raw at the top level and escaped in a bullet item, in one document", () => {
    const same = "![a](images/x.png)";
    expect(artifact(doc([at(same), bulletList([listItem([at(same)])])]))).toBe(
      "![a](images/x.png)\n\n- !\\[a](images/x.png)",
    );
  });

  it("leaves the prompt serializer's output for the same text unchanged", () => {
    expect(prompt(paragraphDoc([plain("![a [b] c](x)")]))).toBe(
      "![a [b] c](x)",
    );
    expect(prompt(doc([bulletList([listItem([at("![a](b.png)")])])]))).toBe(
      "- ![a](b.png)",
    );
  });
});

describe("artifact image node: written as the fallback text", () => {
  const image = (alt: string, src: string): JsonContent =>
    doc([{ type: "image", attrs: { src, alt } }]);

  const linkedImage = (alt: string, src: string, href: string): JsonContent =>
    doc([{ type: "image", attrs: { src, alt, href } }]);

  it("keeps ordinary image bytes unchanged when href is absent or null", () => {
    expect(artifact(image("a", "x"))).toBe("![a](x)");
    expect(
      artifact(
        doc([{ type: "image", attrs: { src: "x", alt: "a", href: null } }]),
      ),
    ).toBe("![a](x)");
  });

  it.each([
    ["ordinary", "x", "address", "[![ordinary](x)](address)"],
    ["", "", "u", "[![]()](u)"],
    ["a", "s", "", "[![a](s)]()"],
    ["a", "s", "a (b)", "[![a](s)](<a (b)>)"],
    ["A", "s]", "a", "[![A](s\\])](a)"],
    ["A", "s[", "a", "[![A](s\\[)](a)"],
    ["A", "s", "br a", "[![A](s)](<br a>)"],
    ["A", "s", "a\\b", "[![A](s)](<a\\\\b>)"],
  ])(
    "writes a linked image with alt=%j, src=%j and href=%j",
    (alt, src, href, expected) => {
      expect(artifact(linkedImage(alt, src, href))).toBe(expected);
    },
  );

  it("escapes only table-cell pipes on an already escaped linked image", () => {
    const markdown = artifact(
      tableDoc([
        {
          type: "image",
          attrs: { src: "s|x", alt: "a[b]", href: "br a|u" },
        },
      ]),
    );
    expect(markdown).toContain("[![a\\[b\\]](s\\|x)](<br a\\|u>)");
  });

  it.each([
    ["a", "images/x.png", "![a](images/x.png)"],
    ["", "x", "![](x)"],
    ["a [b] c", "x", "![a \\[b\\] c](x)"],
    ["a\\b", "x", "![a\\b](x)"],
    ["a|b", "x", "![a|b](x)"],
    ["a\nb", "x", "![a\nb](x)"],
    ["a b", "images/a b.png", "![a b](<images/a b.png>)"],
    ["a", "images/a*b.png", "![a](images/a*b.png)"],
    ["a", "images/a\\*b.png", "![a](<images/a\\\\*b.png>)"],
    ["a", "images/a_b.png", "![a](images/a_b.png)"],
  ])("writes alt %j and src %j as %j", (alt, src, expected) => {
    expect(artifact(image(alt, src))).toBe(expected);
    expect(artifact(image(alt, src))).toBe(
      unresolvedArtifactImageText(alt, src),
    );
  });

  it.each([
    ["a carriage return, normalized", "a\r\nb", "![a\nb](x)"],
    ["a lone carriage return, normalized", "a\rb", "![a\nb](x)"],
    ["a later line that opens a heading, joined", "a\n# b", "![a # b](x)"],
    ["a later line that opens a list, joined", "a\n- b", "![a - b](x)"],
    ["a later line that starts with a digit, kept", "a\n1 b", "![a\n1 b](x)"],
    [
      "a later line that starts with a bracket, kept",
      "a\n[b]",
      "![a\n\\[b\\]](x)",
    ],
    ["a blank later line, joined", "a\n\nb", "![a  b](x)"],
    ["a later line that starts with spaces, joined", "a\n  b", "![a b](x)"],
    ["a line that ends in a space, joined", "a \nb", "![a b](x)"],
    ["a trailing backslash, escaped", "a\\", "![a\\\\](x)"],
    ["a backslash before a bracket, escaped", "a\\]b", "![a\\\\\\]b](x)"],
    ["a lone backtick, escaped", "a`b", "![a\\`b](x)"],
  ])("settles %s", (_name, alt, expected) => {
    expect(artifact(image(alt, "x"))).toBe(expected);
  });

  it("writes the same bytes again for what it settled on", () => {
    // `a\` is kept as `a\\`, which is the alt it reads back as and which
    // writes the same bytes.
    expect(artifact(image("a\\\\", "x"))).toBe("![a\\\\](x)");
  });

  it("leaves the prompt serializer's spelling alone", () => {
    expect(prompt(image("a [b] c", "x"))).toBe("![a \\[b\\] c](x)");
    expect(prompt(image("a\\b", "x"))).toBe("![a\\\\b](x)");
  });
});

describe("unresolvedArtifactImageText: destinations", () => {
  it.each([
    ["images/a<b.png", "![a](<images/a\\<b.png>)"],
    ["images/a b>.png", "![a](<images/a b\\>.png>)"],
    ["images/a\\b.png", "![a](<images/a\\\\b.png>)"],
    ["images/a\\\\b c.png", "![a](<images/a\\\\\\\\b c.png>)"],
    ["images/a\tb.png", "![a](<images/a\tb.png>)"],
    ["images/a(b).png", "![a](<images/a(b).png>)"],
  ])("brackets and escapes %j", (src, expected) => {
    expect(unresolvedArtifactImageText("a", src)).toBe(expected);
  });

  it.each([
    "images/x.png",
    "images/a*b.png",
    "images/a_b.png",
    "images/a&amp;b.png",
    "images/a%20b.png",
  ])("leaves %j bare", (src) => {
    expect(unresolvedArtifactImageText("a", src)).toBe(`![a](${src})`);
  });
});

describe("artifact fences are longer than their content", () => {
  const code = (value: string, language: string | null): JsonContent => ({
    type: "codeBlock",
    attrs: { language },
    content: [{ type: "text", text: value }],
  });
  const mermaid = (value: string): JsonContent => ({
    type: "mermaidBlock",
    attrs: { code: value },
  });
  const wireframe = (value: string): JsonContent => ({
    type: "uiPreviewBlock",
    attrs: { htmlContent: value, title: "UI Preview", isCompleteHtml: true },
  });
  const quote = (content: JsonContent[]): JsonContent => ({
    type: "blockquote",
    content,
  });

  it.each([
    ["a line of three backticks", "a\n```\nb", "````\na\n```\nb\n````"],
    ["a line of four backticks", "a\n````\nb", "`````\na\n````\nb\n`````"],
    ["a line of tildes", "a\n~~~\nb", "```\na\n~~~\nb\n```"],
    ["a backtick inside a line", "a`b", "```\na`b\n```"],
    ["a run of two backticks", "a``b", "```\na``b\n```"],
    ["no backtick at all", "plain", "```\nplain\n```"],
  ])("writes a code block holding %s", (_name, value, expected) => {
    expect(artifact(doc([code(value, null)]))).toBe(expected);
  });

  it("keeps the language behind a longer fence", () => {
    expect(artifact(doc([code("a\n```\nb", "ts")]))).toBe(
      "````ts\na\n```\nb\n````",
    );
  });

  it("writes a language holding a backtick behind a tilde fence", () => {
    expect(artifact(doc([code("x", "a`b")]))).toBe("~~~a`b\nx\n~~~");
  });

  it("makes that tilde fence longer than the tildes in the content", () => {
    expect(artifact(doc([code("x\n~~~\ny", "a`b")]))).toBe(
      "~~~~a`b\nx\n~~~\ny\n~~~~",
    );
  });

  it("writes a mermaid block holding a line of three backticks behind four", () => {
    expect(artifact(doc([mermaid("graph\n```\nx")]))).toBe(
      "````mermaid\ngraph\n```\nx\n````",
    );
  });

  it("writes a wireframe block holding a line of three backticks behind four", () => {
    expect(artifact(doc([wireframe("<p>\n```\n</p>")]))).toBe(
      "````wireframe\n<p>\n```\n</p>\n````",
    );
  });

  it("writes the same blocks with three backticks when nothing in them needs more", () => {
    expect(artifact(doc([mermaid("graph\nx")]))).toBe(
      "```mermaid\ngraph\nx\n```",
    );
    expect(artifact(doc([wireframe("<p></p>")]))).toBe(
      "```wireframe\n<p></p>\n```",
    );
  });

  it("indents the longer fence inside a bullet item and a quote", () => {
    expect(
      artifact(
        doc([
          bulletList([
            listItem([paragraph([plain("t")]), code("a\n```\nb", null)]),
          ]),
        ]),
      ),
    ).toBe("- t\n  ````\n  a\n  ```\n  b\n  ````");
    expect(artifact(doc([quote([code("a\n```\nb", null)])]))).toBe(
      "> ````\n> a\n> ```\n> b\n> ````",
    );
  });

  it("leaves the prompt serializer's three backticks alone", () => {
    expect(prompt(doc([code("a\n```\nb", null)]))).toBe("```\na\n```\nb\n```");
    expect(prompt(doc([code("x", "a`b")]))).toBe("```a`b\nx\n```");
    expect(prompt(doc([mermaid("graph\n```\nx")]))).toBe(
      "```mermaid\ngraph\n```\nx\n```",
    );
    expect(prompt(doc([wireframe("<p>\n```\n</p>")]))).toBe(
      "```wireframe\n<p>\n```\n</p>\n```",
    );
  });
});

describe("artifact link destinations", () => {
  const link = (label: string, href: string): JsonContent =>
    text(label, [{ type: "link", attrs: { href } }]);
  const linked = (href: string): JsonContent => paragraphDoc([link("t", href)]);
  const inCell = (content: JsonContent[]): JsonContent => tableDoc(content);

  it.each([
    [
      "a closing parenthesis (the review case)",
      "https://example.test/a)b",
      "[t](<https://example.test/a)b>)",
    ],
    ["a space", "https://example.test/a b", "[t](<https://example.test/a b>)"],
    [
      "an opening parenthesis",
      "https://example.test/a(b",
      "[t](<https://example.test/a(b>)",
    ],
    [
      "a backslash",
      "https://example.test/a\\*b",
      "[t](<https://example.test/a\\\\*b>)",
    ],
    [
      "an opening angle bracket",
      "https://example.test/a<b",
      "[t](<https://example.test/a\\<b>)",
    ],
    [
      "a closing angle bracket",
      "https://example.test/a>b",
      "[t](<https://example.test/a\\>b>)",
    ],
    ["nothing unsafe", "https://example.test/p", "[t](https://example.test/p)"],
  ])("writes a destination with %s", (_name, href, expected) => {
    expect(artifact(linked(href))).toBe(expected);
  });

  it("writes the same destinations in a table cell", () => {
    expect(artifact(inCell([link("t", "https://example.test/a)b")]))).toBe(
      "| h |\n| --- |\n| [t](<https://example.test/a)b>) |",
    );
    expect(artifact(inCell([link("t", "https://example.test/a b")]))).toBe(
      "| h |\n| --- |\n| [t](<https://example.test/a b>) |",
    );
    expect(artifact(inCell([link("t", "https://example.test/a\\*b")]))).toBe(
      "| h |\n| --- |\n| [t](<https://example.test/a\\\\*b>) |",
    );
    expect(artifact(inCell([link("t", "https://example.test/p")]))).toBe(
      "| h |\n| --- |\n| [t](https://example.test/p) |",
    );
  });

  it("gives each pipe in a cell's destination one more backslash", () => {
    expect(artifact(inCell([link("t", "https://example.test/a|b")]))).toBe(
      "| h |\n| --- |\n| [t](https://example.test/a\\|b) |",
    );
    expect(artifact(inCell([link("t", "https://example.test/a\\|b")]))).toBe(
      "| h |\n| --- |\n| [t](<https://example.test/a\\\\\\|b>) |",
    );
  });

  it("preserves a link title when the label would otherwise become an autolink", () => {
    const href = "https://a.example/";
    expect(
      artifact(
        paragraphDoc([
          text(href, [{ type: "link", attrs: { href, title: "A title" } }]),
        ]),
      ),
    ).toBe('[https\\://a.example/](https://a.example/ "A title")');
  });

  it("escapes a link title and its destination once in a table cell", () => {
    const label = text("Map", [
      { type: "link", attrs: { href: "a|b", title: 'A "map" | C:\\Maps' } },
    ]);
    expect(artifact(inCell([label]))).toBe(
      '| h |\n| --- |\n| [Map](a\\|b "A \\"map\\" \\| C:\\\\Maps") |',
    );
  });

  it("writes an empty destination explicitly before a link title", () => {
    expect(
      artifact(
        paragraphDoc([
          text("A", [{ type: "link", attrs: { href: "", title: "A title" } }]),
        ]),
      ),
    ).toBe('[A](<> "A title")');
  });

  it("still writes a link whose text is its own URL as an autolink", () => {
    expect(
      artifact(
        paragraphDoc([
          link("https://example.test/p", "https://example.test/p"),
        ]),
      ),
    ).toBe("<https://example.test/p>");
  });

  it("leaves the prompt serializer's destination alone", () => {
    expect(prompt(linked("https://example.test/a)b"))).toBe(
      "[t](https://example.test/a)b)",
    );
    expect(prompt(linked("https://example.test/a b"))).toBe(
      "[t](https://example.test/a b)",
    );
  });
});

describe("artifact inline code delimiters fit the text", () => {
  const code = (value: string, extra: Mark[]): JsonContent =>
    text(value, [{ type: "code" }, ...extra]);
  const around = (value: string, extra: Mark[]): JsonContent =>
    paragraphDoc([plain("x "), code(value, extra), plain(" y")]);

  it.each([
    ["a backtick inside (the review case)", "a`b", "x ``a`b`` y"],
    ["a run of two backticks only", "``", "x ` `` ` y"],
    ["a leading backtick", "`a", "x `` `a `` y"],
    ["a trailing backtick", "a`", "x `` a` `` y"],
    ["a space at both ends", " a ", "x `  a  ` y"],
    ["two spaces", "  ", "x `  ` y"],
    ["one space", " ", "x ` ` y"],
    ["runs of one and two backticks", "a``b`c", "x ```a``b`c``` y"],
    ["no backtick", "plain", "x `plain` y"],
  ])("writes code holding %s", (_name, value, expected) => {
    expect(artifact(around(value, []))).toBe(expected);
  });

  it("writes code and bold together", () => {
    expect(artifact(around("a`b", [{ type: "bold" }]))).toBe("x **``a`b``** y");
  });

  it("writes code holding a pipe and a backtick in a table cell", () => {
    expect(artifact(tableDoc([code("a|b`c", [])]))).toBe(
      "| h |\n| --- |\n| ``a\\|b`c`` |",
    );
  });

  it("leaves the prompt serializer's single backticks alone", () => {
    expect(prompt(around("a`b", []))).toBe("x `a`b` y");
    expect(prompt(around("plain", []))).toBe("x `plain` y");
  });
});

describe("artifact text escaping: text a GFM reader would autolink", () => {
  it.each([
    ["an https URL", "https://example.com", "https\\://example.com"],
    ["an http URL", "http://example.com", "http\\://example.com"],
    ["an ftp URL", "ftp://example.com", "ftp\\://example.com"],
    ["a scheme in capitals", "HTTPS://A", "HTTPS\\://A"],
    ["a scheme in the middle of a word", "xhttps://a", "xhttps\\://a"],
    [
      "a URL inside a sentence",
      "see https://a.com now",
      "see https\\://a.com now",
    ],
    ["a www host", "www.example.com", "www\\.example.com"],
    ["a www host in capitals", "WWW.A.COM", "WWW\\.A.COM"],
    ["an email address", "a@example.com", "a\\@example.com"],
    ["an email local part with a plus", "a+b@c.dev", "a+b\\@c.dev"],
    [
      "the text of an email autolink",
      "<123@example.com>",
      "<123\\@example.com>",
    ],
    [
      "the text of an email autolink with a plus",
      "<+user@example.com>",
      "<+user\\@example.com>",
    ],
  ])("escapes %s", (_name, value, expected) => {
    expect(artifactOf(value)).toBe(expected);
  });

  it.each([
    ["spaces around an at sign", "a @ b"],
    ["a colon before two slashes without a scheme", "x:y//z"],
    ["a scheme with no slashes", "https:"],
    ["a scheme with one slash", "http:/a"],
    ["www without a dot", "www"],
    ["a colon after another word", "foo:bar"],
    ["an at sign that ends the text", "a@"],
    ["an at sign that starts the text", "@a"],
    ["an at sign before a dot", "a@.b"],
  ])("leaves %s alone", (_name, value) => {
    expect(artifactOf(value)).toBe(value);
  });

  it("escapes the same characters in a table cell", () => {
    expect(artifact(tableDoc([plain("https://a.com www.a.com a@b.com")]))).toBe(
      "| h |\n| --- |\n| https\\://a.com www\\.a.com a\\@b.com |",
    );
  });

  it("keeps the prompt serializer's text raw", () => {
    for (const value of [
      "https://example.com",
      "www.example.com",
      "a@example.com",
      "<123@example.com>",
    ]) {
      expect(prompt(paragraphDoc([plain(value)]))).toBe(value);
    }
  });
});

describe("artifact link whose text is its URL", () => {
  const link = (value: string, href: string): JsonContent =>
    paragraphDoc([text(value, [{ type: "link", attrs: { href } }])]);

  it("writes a plain URL as an autolink", () => {
    expect(artifact(link("https://a.com", "https://a.com"))).toBe(
      "<https://a.com>",
    );
  });

  it.each([
    [
      "an entity-looking ampersand (the review case)",
      "https://example.com/?a=&amp;",
      "[https\\://example.com/?a=\\&amp;](https://example.com/?a=&amp;)",
    ],
    [
      "a bare ampersand",
      "https://a.com/?a=&b=1",
      "[https\\://a.com/?a=&b=1](https://a.com/?a=&b=1)",
    ],
    [
      "a backslash",
      "https://a.com/a\\b",
      "[https\\://a.com/a\\b](<https://a.com/a\\\\b>)",
    ],
  ])("writes a URL with %s as an ordinary link", (_name, value, expected) => {
    expect(artifact(link(value, value))).toBe(expected);
  });

  it("writes the same link in the prompt serializer as it did before", () => {
    expect(
      prompt(
        link("https://example.com/?a=&amp;", "https://example.com/?a=&amp;"),
      ),
    ).toBe("[https://example.com/?a=&amp;](https://example.com/?a=&amp;)");
  });
});

describe("picture titles", () => {
  it("writes each title beside its own destination, even an empty one", () => {
    const picture = {
      type: "image",
      attrs: { src: "", alt: "Map", title: "Harbor" },
    };
    expect(artifact(picture)).toBe('![Map](<> "Harbor")');
    const linked = {
      type: "image",
      attrs: { ...picture.attrs, href: "", linkTitle: "View" },
    };
    expect(artifact(linked)).toBe('[![Map](<> "Harbor")](<> "View")');
    expect(prompt(linked)).toBe(artifact(linked));
  });

  it.each([{ title: 't\\|"x"' }, { href: "https://e.test/a|b" }])(
    "keeps a picture with %j in one table cell",
    (extra) => {
      const picture = {
        type: "image",
        attrs: { alt: "a\\|b", src: "x.png", ...extra },
      };
      for (const write of [artifact, prompt]) {
        const row = write(tableDoc([picture])).split("\n")[2];
        const separators = [...row.matchAll(/(\\*)\|/g)].filter(
          (match) => match[1].length % 2 === 0,
        );
        expect(separators, row).toHaveLength(2);
      }
    },
  );

  it("escapes a plain picture title once in a table", () => {
    const picture = {
      type: "image",
      attrs: { src: "x", alt: "Map", title: 'A "chart" | B' },
    };
    expect(artifact(tableDoc([picture]))).toContain(
      '![Map](x "A \\"chart\\" \\| B")',
    );
  });

  it("keeps line breaks in titles from starting another block or row", () => {
    const link = text("Map", [
      { type: "link", attrs: { href: "page", title: "A\r\n# B" } },
    ]);
    expect(artifact(paragraphDoc([link]))).toBe('[Map](page "A # B")');
    const picture = {
      type: "image",
      attrs: {
        src: "s",
        alt: "a",
        title: "A\nB",
        href: "h",
        linkTitle: "C\rD",
      },
    };
    expect(artifact(tableDoc([picture]))).toContain('[![a](s "A B")](h "C D")');
  });
});
