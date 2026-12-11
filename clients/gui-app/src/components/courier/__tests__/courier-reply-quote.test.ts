import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import { courierReplyQuoteOf } from "@/components/courier/courier-reply-quote";
import {
  paragraphOf,
  replyContent,
  replyQuoteBlock,
} from "@/components/courier/__tests__/courier-reply-quote-support";

/**
 * The quote a person's reply leads with, read back from the message as sent:
 * what lets the sent bubble draw it as a strip that takes the reader to the
 * message answered, and the body below it as only what they wrote.
 */

const QUOTED = "The deploy is green.\n\nRollback is ready if needed.";

describe("courierReplyQuoteOf: a real reply", () => {
  it("reads the author, every line (an empty one kept) and what was typed", () => {
    const doc = replyContent({
      author: "Release helper",
      quoted: QUOTED,
      typed: ["Thanks, ship it."],
    });

    const quote = courierReplyQuoteOf(doc);

    expect(quote?.author).toBe("Release helper");
    expect(quote?.lines).toEqual([
      "The deploy is green.",
      "",
      "Rollback is ready if needed.",
    ]);
    expect(quote?.rest).toEqual({
      type: "doc",
      content: [paragraphOf("Thanks, ship it.")],
    });
  });

  it("reads a one-line quote", () => {
    const quote = courierReplyQuoteOf(
      replyContent({ author: "You", quoted: "Hello", typed: ["Hi"] }),
    );

    expect(quote?.author).toBe("You");
    expect(quote?.lines).toEqual(["Hello"]);
  });

  it("leaves a reply with nothing typed an empty rest", () => {
    const quote = courierReplyQuoteOf(
      replyContent({ author: "You", quoted: "Hello", typed: [] }),
    );

    expect(quote?.rest.content).toEqual([]);
  });

  it("keeps every remaining node of the message in `rest`, in order, and the doc's own fields", () => {
    const list: JsonContent = {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [paragraphOf("first")],
        },
      ],
    };
    const doc: JsonContent = {
      type: "doc",
      attrs: { kept: true },
      content: [
        replyQuoteBlock("Release helper", "One line"),
        paragraphOf("Typed one."),
        list,
        paragraphOf("Typed two."),
      ],
    };

    const quote = courierReplyQuoteOf(doc);

    expect(quote?.rest).toEqual({
      type: "doc",
      attrs: { kept: true },
      content: [paragraphOf("Typed one."), list, paragraphOf("Typed two.")],
    });
  });

  it("reads a line's text only: a hard break in it adds nothing", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Who", marks: [{ type: "bold" }] },
              ],
            },
            {
              type: "paragraph",
              content: [
                { type: "text", text: "a" },
                { type: "hardBreak" },
                { type: "text", text: "b" },
              ],
            },
          ],
        },
      ],
    };

    expect(courierReplyQuoteOf(doc)?.lines).toEqual(["ab"]);
  });
});

describe("courierReplyQuoteOf: not a reply's quote", () => {
  it("is null for no content", () => {
    expect(courierReplyQuoteOf(null)).toBeNull();
  });

  it("is null for a doc with nothing in it", () => {
    expect(courierReplyQuoteOf({ type: "doc" })).toBeNull();
    expect(courierReplyQuoteOf({ type: "doc", content: [] })).toBeNull();
  });

  it("is null for a quote of a selection, which names no author", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        buildQuoteBlockquote({
          text: "A line the person selected",
          fenceLanguage: null,
        }),
        paragraphOf("What they wrote"),
      ],
    };

    expect(courierReplyQuoteOf(doc)).toBeNull();
  });

  it("is null for a message that does not start with a blockquote", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        paragraphOf("What they wrote first"),
        replyQuoteBlock("Release helper", "Quoted after the text"),
      ],
    };

    expect(courierReplyQuoteOf(doc)).toBeNull();
  });

  it("is null for a first node that is not a blockquote, though it holds the same paragraphs", () => {
    const boldAuthor: JsonContent = {
      type: "paragraph",
      content: [{ type: "text", text: "Who", marks: [{ type: "bold" }] }],
    };
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [boldAuthor, paragraphOf("Not a quote")],
        },
      ],
    };

    expect(courierReplyQuoteOf(doc)).toBeNull();
  });

  it("is null when the author paragraph holds two inlines", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Release", marks: [{ type: "bold" }] },
                { type: "text", text: " helper" },
              ],
            },
            paragraphOf("Quoted"),
          ],
        },
      ],
    };

    expect(courierReplyQuoteOf(doc)).toBeNull();
  });

  it("is null when the author is not bold", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [paragraphOf("Release helper"), paragraphOf("Quoted")],
        },
      ],
    };

    expect(courierReplyQuoteOf(doc)).toBeNull();
  });

  it("is null when the bold author is empty", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "", marks: [{ type: "bold" }] }],
            },
            paragraphOf("Quoted"),
          ],
        },
      ],
    };

    expect(courierReplyQuoteOf(doc)).toBeNull();
  });

  it("is null when the first node of the quote is not a paragraph", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "heading",
              attrs: { level: 2 },
              content: [
                { type: "text", text: "Who", marks: [{ type: "bold" }] },
              ],
            },
            paragraphOf("Quoted"),
          ],
        },
      ],
    };

    expect(courierReplyQuoteOf(doc)).toBeNull();
  });

  it("is null for a quote of a code block, which holds no lines to draw", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Who", marks: [{ type: "bold" }] },
              ],
            },
            {
              type: "codeBlock",
              content: [{ type: "text", text: "const a = 1;" }],
            },
          ],
        },
      ],
    };

    expect(courierReplyQuoteOf(doc)).toBeNull();
  });
});
