import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  attachPrQuote,
  splitAttachedPrQuotes,
} from "@/lib/composer/attached-pr-quotes";

const FIRST = quote("PR acme/garden#1", "first");
const SECOND = quote("PR acme/garden#1", "second");
const CHAT = quote("I moved the sun.");
const TYPED = paragraph("Fix these");

describe("attached pull request quotes", () => {
  it("go above what is typed, in the order they were quoted", () => {
    const one = attachPrQuote(doc(TYPED), FIRST);
    expect(attachPrQuote(one, SECOND)).toEqual(doc(FIRST, SECOND, TYPED));
  });

  it("leave a line to type on in an empty box", () => {
    expect(attachPrQuote({ type: "doc" }, FIRST)).toEqual(
      doc(FIRST, { type: "paragraph" }),
    );
  });

  it.each([
    ["typed", paragraph("/review this")],
    [
      "picked",
      {
        type: "paragraph",
        content: [{ type: "slashCommand", attrs: { commandName: "review" } }],
      },
    ],
  ])("go after a %s command, which runs only at the start", (_, command) => {
    expect(attachPrQuote(doc(command), FIRST)).toEqual(
      doc(command, FIRST, { type: "paragraph" }),
    );
  });

  it("stay in the text when a card could not draw all they hold", () => {
    const withChip: JsonContent = {
      type: "blockquote",
      content: [
        paragraph("PR acme/garden#1"),
        { type: "paragraph", content: [{ type: "mention", attrs: {} }] },
      ],
    };
    const code: JsonContent = {
      type: "blockquote",
      content: [
        {
          type: "codeBlock",
          content: [{ type: "text", text: "PR acme/garden#1" }],
        },
      ],
    };
    for (const held of [withChip, code]) {
      expect(splitAttachedPrQuotes(doc(held, TYPED)).quotes).toEqual([]);
    }
  });

  it("leave a quote between the person's own lines where it is", () => {
    const { quotes, text } = splitAttachedPrQuotes(
      doc(FIRST, CHAT, TYPED, SECOND),
    );
    expect(quotes.map((attached) => attached.text)).toEqual(["first"]);
    expect(text).toEqual(doc(CHAT, TYPED, SECOND));
  });
});

function doc(...content: JsonContent[]): JsonContent {
  return { type: "doc", content };
}

function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function quote(...lines: string[]): JsonContent {
  return { type: "blockquote", content: lines.map(paragraph) };
}
