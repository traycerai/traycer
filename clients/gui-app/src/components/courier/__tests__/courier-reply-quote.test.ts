import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import {
  courierPersonName,
  courierReplyExcerpt,
  courierReplyQuoteAuthor,
  courierReplyQuoteFirstBlock,
  courierReplyQuoteNode,
  courierReplyQuoteOf,
  type CourierReplyQuote,
  replyQuoteTargetOf,
} from "@/components/courier/courier-reply-quote";
import { composerClipboardPlainText } from "@/lib/composer/composer-clipboard";
import type { CourierQuotedMessage } from "@/stores/courier/courier-reply-store";

/**
 * The quote a person's reply leads with, read back from the message as sent:
 * what lets the sent bubble draw it as a strip that takes the reader to the
 * message answered, and the body below it as only what they wrote.
 */

const QUOTED = "The deploy is green.\n\nRollback is ready if needed.";
/** This chat's bot, whom a reply names before replies carried an id. */
const BOT = "Release helper";
const SEND: CourierQuotedMessage = { kind: "block", blockId: "send-1" };

function paragraphOf(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function replyQuoteBlock(author: string, text: string): JsonContent {
  return courierReplyQuoteNode({ author, text, quoted: SEND });
}

/** The doc a reply sends: the quote, then what the person typed. */
function replyContent(input: {
  readonly author: string;
  readonly quoted: string;
  readonly typed: ReadonlyArray<string>;
}): JsonContent {
  return {
    type: "doc",
    content: [
      replyQuoteBlock(input.author, input.quoted),
      ...input.typed.map(paragraphOf),
    ],
  };
}

/** A reply's quote as stored, with `attrs` in place of what the send wrote. */
function replyWithAttrs(attrs: JsonContent["attrs"]): JsonContent {
  return {
    type: "doc",
    content: [{ ...replyQuoteBlock("Release helper", "Quoted"), attrs }],
  };
}

describe("courierReplyQuoteOf: a real reply", () => {
  it("reads the author, every line (an empty one kept) and what was typed", () => {
    const doc = replyContent({
      author: "Release helper",
      quoted: QUOTED,
      typed: ["Thanks, ship it."],
    });

    const quote = courierReplyQuoteOf(doc, BOT);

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
      BOT,
    );

    expect(quote?.author).toBe("You");
    expect(quote?.lines).toEqual(["Hello"]);
  });

  it("leaves a reply with nothing typed an empty rest", () => {
    const quote = courierReplyQuoteOf(
      replyContent({ author: "You", quoted: "Hello", typed: [] }),
      BOT,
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

    const quote = courierReplyQuoteOf(doc, BOT);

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
              content: [{ type: "text", text: BOT, marks: [{ type: "bold" }] }],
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

    expect(courierReplyQuoteOf(doc, BOT)?.lines).toEqual(["ab"]);
  });
});

describe("courierReplyQuoteOf: not a reply's quote", () => {
  it("is null for no content", () => {
    expect(courierReplyQuoteOf(null, BOT)).toBeNull();
  });

  it("is null for a doc with nothing in it", () => {
    expect(courierReplyQuoteOf({ type: "doc" }, BOT)).toBeNull();
    expect(courierReplyQuoteOf({ type: "doc", content: [] }, BOT)).toBeNull();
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

    expect(courierReplyQuoteOf(doc, BOT)).toBeNull();
  });

  it("is null for a message that does not start with a blockquote", () => {
    const doc: JsonContent = {
      type: "doc",
      content: [
        paragraphOf("What they wrote first"),
        replyQuoteBlock("Release helper", "Quoted after the text"),
      ],
    };

    expect(courierReplyQuoteOf(doc, BOT)).toBeNull();
  });

  it("is null for a first node that is not a blockquote, though it holds the same paragraphs", () => {
    const boldAuthor: JsonContent = {
      type: "paragraph",
      content: [{ type: "text", text: BOT, marks: [{ type: "bold" }] }],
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

    expect(courierReplyQuoteOf(doc, BOT)).toBeNull();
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

    expect(courierReplyQuoteOf(doc, BOT)).toBeNull();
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

    expect(courierReplyQuoteOf(doc, BOT)).toBeNull();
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

    expect(courierReplyQuoteOf(doc, BOT)).toBeNull();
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
              content: [{ type: "text", text: BOT, marks: [{ type: "bold" }] }],
            },
            paragraphOf("Quoted"),
          ],
        },
      ],
    };

    expect(courierReplyQuoteOf(doc, BOT)).toBeNull();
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
              content: [{ type: "text", text: BOT, marks: [{ type: "bold" }] }],
            },
            {
              type: "codeBlock",
              content: [{ type: "text", text: "const a = 1;" }],
            },
          ],
        },
      ],
    };

    expect(courierReplyQuoteOf(doc, BOT)).toBeNull();
  });
});

describe("courierReplyQuoteOf: the message it names", () => {
  it.each<CourierQuotedMessage>([
    { kind: "block", blockId: "send-1" },
    { kind: "message", messageId: "message-1" },
  ])("reads back the $kind the reply was built with", (quoted) => {
    const node = courierReplyQuoteNode({
      author: "Release helper",
      text: "Quoted",
      quoted,
    });

    expect(
      courierReplyQuoteOf({ type: "doc", content: [node] }, BOT)?.quoted,
    ).toEqual(quoted);
  });

  it.each<{ readonly name: string; readonly attrs: JsonContent["attrs"] }>([
    { name: "no attrs at all", attrs: undefined },
    { name: "a null value", attrs: { courierReplyTo: null } },
    { name: "a string", attrs: { courierReplyTo: "send-1" } },
    { name: "no kind", attrs: { courierReplyTo: { blockId: "send-1" } } },
    {
      name: "an unknown kind",
      attrs: { courierReplyTo: { kind: "event", blockId: "send-1" } },
    },
    {
      name: "a block with no id",
      attrs: { courierReplyTo: { kind: "block" } },
    },
    {
      name: "a block with a number for an id",
      attrs: { courierReplyTo: { kind: "block", blockId: 7 } },
    },
    {
      name: "a block with an empty id",
      attrs: { courierReplyTo: { kind: "block", blockId: "" } },
    },
    {
      name: "a block carrying a message id",
      attrs: { courierReplyTo: { kind: "block", messageId: "message-1" } },
    },
    {
      name: "a message with no id",
      attrs: { courierReplyTo: { kind: "message" } },
    },
    {
      name: "a message with a number for an id",
      attrs: { courierReplyTo: { kind: "message", messageId: 7 } },
    },
    {
      name: "a message with an empty id",
      attrs: { courierReplyTo: { kind: "message", messageId: "" } },
    },
  ])("names none for $name, and is still a reply's quote", ({ attrs }) => {
    const quote = courierReplyQuoteOf(replyWithAttrs(attrs), BOT);

    expect(quote?.author).toBe("Release helper");
    expect(quote?.quoted).toBeNull();
  });
});

describe("courierReplyQuoteOf: which quote is a reply's", () => {
  const PASTED = (attrs: JsonContent["attrs"]): JsonContent => ({
    type: "doc",
    content: [
      {
        ...courierReplyQuoteNode({
          author: "Release notes",
          text: "Fixed a crash.\nAdded a flag.",
          quoted: SEND,
        }),
        attrs,
      },
      paragraphOf("Thoughts?"),
    ],
  });

  it.each([BOT, "You"])(
    "is a reply for a quote without an id that names %s",
    (author) => {
      const quote = courierReplyQuoteOf(
        {
          type: "doc",
          content: [{ ...replyQuoteBlock(author, "Done."), attrs: undefined }],
        },
        BOT,
      );

      expect(quote?.author).toBe(author);
      expect(quote?.quoted).toBeNull();
    },
  );

  it("is not a reply for a quote without an id that names another author", () => {
    expect(courierReplyQuoteOf(PASTED(undefined), BOT)).toBeNull();
  });

  it("is not a reply for such a quote when the chat names no bot either", () => {
    expect(courierReplyQuoteOf(PASTED(undefined), null)).toBeNull();
  });

  it("is a reply for a quote with an id, whoever it names", () => {
    const quote = courierReplyQuoteOf(PASTED({ courierReplyTo: SEND }), BOT);

    expect(quote?.author).toBe("Release notes");
    expect(quote?.quoted).toEqual(SEND);
  });
});

describe("replyQuoteTargetOf", () => {
  it("is the message the reply names, whoever it names as the author", () => {
    const quote = courierReplyQuoteOf(
      {
        type: "doc",
        content: [
          courierReplyQuoteNode({
            author: "You",
            text: "Done.",
            quoted: { kind: "message", messageId: "message-1" },
          }),
        ],
      },
      BOT,
    );
    if (quote === null) throw new Error("not read as a reply");

    expect(replyQuoteTargetOf(quote, 5_000)).toEqual({
      kind: "message",
      messageId: "message-1",
    });
  });

  it("finds an older reply's message by its whole text, at or before the reply", () => {
    const quote = courierReplyQuoteOf(replyWithAttrs(undefined), BOT);
    if (quote === null) throw new Error("not read as a reply");

    expect(
      replyQuoteTargetOf({ ...quote, lines: ["a", "", "b"] }, 5_000),
    ).toEqual({
      kind: "sent-text",
      receiverAgentId: "person",
      messageText: "a\n\nb",
      repliedAt: 5_000,
    });
  });

  it("names nothing for an older reply to a person's message", () => {
    const quote = courierReplyQuoteOf(replyWithAttrs(undefined), BOT);
    if (quote === null) throw new Error("not read as a reply");

    expect(replyQuoteTargetOf({ ...quote, author: "You" }, 5_000)).toBeNull();
  });
});

describe("courierReplyQuoteAuthor", () => {
  const MESSAGE: CourierQuotedMessage = {
    kind: "message",
    messageId: "message-1",
  };

  function quoteBy(
    author: string,
    quoted: CourierQuotedMessage,
  ): CourierReplyQuote {
    return { author, lines: ["Done."], quoted, rest: { type: "doc" } };
  }

  it("says You for a loaded message of the reader's own, whoever it was stored as", () => {
    expect(courierReplyQuoteAuthor(quoteBy("Dana", MESSAGE), null, false)).toBe(
      "You",
    );
  });

  it("names the writer of a loaded message of another person", () => {
    expect(
      courierReplyQuoteAuthor(quoteBy("You", MESSAGE), "Dana", false),
    ).toBe("Dana");
  });

  it("keeps the stored name while the message is not loaded", () => {
    expect(
      courierReplyQuoteAuthor(quoteBy("Dana", MESSAGE), undefined, false),
    ).toBe("Dana");
  });

  it("keeps You that the reader's own reply stored", () => {
    expect(
      courierReplyQuoteAuthor(quoteBy("You", MESSAGE), undefined, true),
    ).toBe("You");
  });

  it("says Teammate for You that another person's reply stored", () => {
    expect(
      courierReplyQuoteAuthor(quoteBy("You", MESSAGE), undefined, false),
    ).toBe("Teammate");
  });

  it("leaves a quote of the bot's block as stored", () => {
    expect(courierReplyQuoteAuthor(quoteBy(BOT, SEND), "Dana", false)).toBe(
      BOT,
    );
  });

  it("says Teammate for a loaded message whose writer the chat cannot name", () => {
    expect(courierReplyQuoteAuthor(quoteBy("Dana", MESSAGE), "", false)).toBe(
      "Teammate",
    );
  });

  it("says Teammate for You that another person stored in a reply carrying no message id", () => {
    const idless: CourierReplyQuote = {
      author: "You",
      lines: ["Done."],
      quoted: null,
      rest: { type: "doc" },
    };

    expect(courierReplyQuoteAuthor(idless, undefined, false)).toBe("Teammate");
    expect(courierReplyQuoteAuthor(idless, undefined, true)).toBe("You");
  });
});

describe("courierPersonName", () => {
  it("is the label, trimmed", () => {
    expect(courierPersonName("  Dana Okafor ", "user-2")).toBe("Dana Okafor");
  });

  it("is Teammate for an empty label, no label, or the member id itself", () => {
    expect(courierPersonName("", "user-2")).toBe("Teammate");
    expect(courierPersonName(null, "user-2")).toBe("Teammate");
    expect(courierPersonName("user-2", "user-2")).toBe("Teammate");
  });
});

describe("courierReplyExcerpt and courierReplyQuoteFirstBlock", () => {
  function quoteOf(markdown: string): CourierReplyQuote {
    const quote = courierReplyQuoteOf(
      {
        type: "doc",
        content: [
          { ...replyQuoteBlock(BOT, markdown), attrs: undefined },
          paragraphOf("Got it."),
        ],
      },
      BOT,
    );
    if (quote === null) throw new Error("not read as a reply");
    return quote;
  }

  it.each<{
    readonly name: string;
    readonly markdown: string;
    readonly excerpt: string;
    readonly firstBlock: string;
  }>([
    {
      name: "bold with asterisks",
      markdown: "**The database change** (cloud, staging first):",
      excerpt: "The database change (cloud, staging first):",
      firstBlock: "The database change (cloud, staging first):",
    },
    {
      name: "bold with underscores",
      markdown: "__Staging__ is ready",
      excerpt: "Staging is ready",
      firstBlock: "Staging is ready",
    },
    {
      name: "italic with asterisks",
      markdown: "Run *before* deploy",
      excerpt: "Run before deploy",
      firstBlock: "Run before deploy",
    },
    {
      name: "italic with underscores",
      markdown: "Check _every_ region",
      excerpt: "Check every region",
      firstBlock: "Check every region",
    },
    {
      name: "inline code",
      markdown: "Run `bun run setup` first",
      excerpt: "Run bun run setup first",
      firstBlock: "Run bun run setup first",
    },
    {
      name: "a heading followed by a paragraph",
      markdown: "## Migration plan\n\nDetails follow.",
      excerpt: "Migration plan · Details follow.",
      firstBlock: "Migration plan",
    },
    {
      name: "a bullet list",
      markdown: "- first step\n- second step",
      excerpt: "first step · second step",
      firstBlock: "first step",
    },
    {
      name: "a numbered list",
      markdown: "1. build image\n2. deploy service",
      excerpt: "build image · deploy service",
      firstBlock: "build image",
    },
    {
      name: "a link (shows its label, not its URL)",
      markdown: "See [the runbook](https://example.com/runbook) for details",
      excerpt: "See the runbook for details",
      firstBlock: "See the runbook for details",
    },
    {
      name: "an image (shows its alt text)",
      markdown: "![Architecture diagram](https://example.com/arch.png)",
      excerpt: "Architecture diagram",
      firstBlock: "Architecture diagram",
    },
    {
      name: "a table row (no pipes)",
      markdown: "| Service | Status |\n| --- | --- |\n| API | green |",
      excerpt: "Service Status API green",
      firstBlock: "Service Status API green",
    },
    {
      name: "a blockquote",
      markdown: "> Quoted line\n\nFollow-up",
      excerpt: "Quoted line · Follow-up",
      firstBlock: "Quoted line",
    },
    {
      name: "an inline HTML tag",
      markdown: "Before <strong>label</strong> after",
      excerpt: "Before label after",
      firstBlock: "Before label after",
    },
    {
      name: "a code-fence-only message",
      markdown: "```ts\nconst ready = true;\n```",
      excerpt: "Code",
      firstBlock: "Code",
    },
    {
      name: "literal multiplication",
      markdown: "2 * 3 * 4",
      excerpt: "2 * 3 * 4",
      firstBlock: "2 * 3 * 4",
    },
    {
      name: "literal snake_case identifier",
      markdown: "snake_case_name",
      excerpt: "snake_case_name",
      firstBlock: "snake_case_name",
    },
    {
      name: "literal path with underscore",
      markdown: "src/lib/a_b.ts",
      excerpt: "src/lib/a_b.ts",
      firstBlock: "src/lib/a_b.ts",
    },
  ])(
    "formats $name as clean plain text",
    ({ markdown, excerpt, firstBlock }) => {
      expect(
        courierReplyExcerpt({ author: BOT, text: markdown, quoted: SEND }),
      ).toBe(excerpt);
      expect(courierReplyQuoteFirstBlock(quoteOf(markdown))).toBe(firstBlock);
    },
  );

  it.each(["1. first", "src/*/foo/*.ts", "<T>"])(
    "keeps a person's literal text %s as written through composer plain text, quote node, first block and excerpt",
    (raw) => {
      const plain = composerClipboardPlainText({
        type: "doc",
        content: [paragraphOf(raw)],
      });
      const reply = {
        author: "You",
        text: plain,
        quoted: { kind: "message" as const, messageId: "person-message-1" },
      };
      const quote = courierReplyQuoteOf(
        {
          type: "doc",
          content: [courierReplyQuoteNode(reply), paragraphOf("Noted.")],
        },
        BOT,
      );
      if (quote === null) throw new Error("not read as a reply");

      expect(courierReplyQuoteFirstBlock(quote)).toBe(raw);
      expect(courierReplyExcerpt(reply)).toBe(raw);
    },
  );

  it("keeps raw markdown in quote.lines and replyQuoteTargetOf messageText", () => {
    const raw = "**The database change** (cloud, staging first):\n\n- step one";
    const quote = quoteOf(raw);

    expect(quote.lines).toEqual([
      "**The database change** (cloud, staging first):",
      "",
      "- step one",
    ]);
    expect(replyQuoteTargetOf(quote, 5_000)).toEqual({
      kind: "sent-text",
      receiverAgentId: "person",
      messageText: raw,
      repliedAt: 5_000,
    });
  });
});
