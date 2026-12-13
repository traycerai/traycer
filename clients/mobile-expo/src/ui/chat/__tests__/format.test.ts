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
