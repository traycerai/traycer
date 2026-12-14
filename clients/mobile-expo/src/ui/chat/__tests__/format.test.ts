import { expect, it } from "vitest";
import { blocks, inline } from "../parse-markdown";
import { quote, splitReply } from "../reply";

it("keeps Markdown inside a streaming code fence literal before the closing fence arrives", () => {
  expect(blocks("Example\n```md\n# Title\n  - partial")).toEqual([
    { kind: "paragraph", text: "Example" },
    { kind: "code", language: "md", text: "# Title\n  - partial" },
  ]);
});

it("skips the table alignment row and resumes prose after the last row", () => {
  expect(
    blocks("| Task | Status |\n| :--- | ---: |\n| Build | Done |\nNext steps"),
  ).toEqual([
    {
      kind: "table",
      rows: [
        ["Task", "Status"],
        ["Build", "Done"],
      ],
    },
    { kind: "paragraph", text: "Next steps" },
  ]);
});

it("keeps an escaped pipe inside its table cell as literal text", () => {
  expect(
    blocks("| Input | Result |\n| --- | --- |\n| A \\| B | Both |"),
  ).toEqual([
    {
      kind: "table",
      rows: [
        ["Input", "Result"],
        ["A | B", "Both"],
      ],
    },
  ]);
});

it("tracks nested bullets and returns to the parent indentation", () => {
  expect(blocks("- Files\n  - Source\n    - Main\n- Tests")).toEqual([
    { kind: "item", prefix: "•", text: "Files", indent: 0 },
    { kind: "item", prefix: "•", text: "Source", indent: 1 },
    { kind: "item", prefix: "•", text: "Main", indent: 2 },
    { kind: "item", prefix: "•", text: "Tests", indent: 0 },
  ]);
});

it("preserves inline code inside bold text", () => {
  expect(inline("**Open `file.ts`**")).toEqual([
    {
      kind: "bold",
      text: "Open `file.ts`",
      children: [
        { kind: "text", text: "Open " },
        { kind: "code", text: "file.ts" },
      ],
    },
  ]);
});

it("recognizes double underscores as bold", () => {
  expect(inline("__bold__")).toMatchObject([{ kind: "bold", text: "bold" }]);
});

it("keeps balanced parentheses in web links and leaves local links literal", () => {
  const url = "https://example.com/wiki/Guide_(mobile)";
  const local = "[Draft](file:///tmp/Guide_(draft))";
  expect(inline(`[Guide](${url}) and ${local}`)).toEqual([
    { kind: "link", text: "Guide", url },
    { kind: "text", text: ` and ${local}` },
  ]);
});

it("links web URLs while leaving other schemes and inline code inert", () => {
  expect(
    inline(
      "[Docs](https://example.com) [Local](file:///tmp) `http://example.org`",
    ),
  ).toEqual([
    { kind: "link", text: "Docs", url: "https://example.com" },
    { kind: "text", text: " [Local](file:///tmp) " },
    { kind: "code", text: "http://example.org" },
  ]);
});

it("round-trips a plain-text reply with paragraph breaks in both the quote and body", () => {
  const original = "First line\n\nLast line";
  const body = "My reply\n\nMore detail";
  expect(splitReply(quote("Ada", original) + body)).toEqual({
    author: "Ada",
    quote: original,
    body,
    prefix: "> **Ada**\n> First line\n> \n> Last line\n\n",
  });
});

it("keeps a bold blockquote followed by unquoted prose as an ordinary draft", () => {
  expect(splitReply("> **Note**\nStill writing\n\nNext paragraph")).toBeNull();
});
