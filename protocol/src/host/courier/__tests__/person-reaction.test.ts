import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  extractPlainTextFromComposerJSONContent,
  extractPlainTextFromComposerNodes,
} from "@traycer/protocol/common/composer-plain-text";
import {
  PERSON_REACTION_EMOJI,
  PERSON_REACTION_NODE_TYPE,
  personReactionContent,
  personReactionEmojiSchema,
  personReactionOfContent,
  type PersonReactionWrite,
} from "@traycer/protocol/host/courier/person-reaction";

/**
 * A person's reaction to one of the bot's sends is an ordinary person send whose
 * content is exactly one `personReaction` node. These tests pin the two helpers
 * that write and read it: what round-trips, and the shapes that are never
 * read as a reaction (a reaction is never mixed with words).
 */

const ON = { onMessageId: "assistant-1", onBlockId: "block-1" } as const;

function reaction(emoji: PersonReactionWrite["emoji"]): PersonReactionWrite {
  return { ...ON, emoji };
}

/** A well-formed node: its text child is exactly its emoji, none for a clear. */
const node = (emoji: string | null): JsonContent => ({
  type: PERSON_REACTION_NODE_TYPE,
  attrs: { ...ON, emoji },
  ...(emoji === null ? {} : { content: [{ type: "text", text: emoji }] }),
});

/** A node whose attrs say `emoji` and whose children are `content`. */
const nodeWith = (
  emoji: string | null,
  content: JsonContent[] | undefined,
): JsonContent => ({
  type: PERSON_REACTION_NODE_TYPE,
  attrs: { ...ON, emoji },
  ...(content === undefined ? {} : { content }),
});
const text = (
  value: string,
  marks: JsonContent["marks"] | undefined,
): JsonContent => ({
  type: "text",
  text: value,
  ...(marks === undefined ? {} : { marks }),
});

const doc = (...paragraphs: JsonContent[]): JsonContent => ({
  type: "doc",
  content: paragraphs,
});
const paragraph = (...nodes: JsonContent[]): JsonContent => ({
  type: "paragraph",
  content: nodes,
});

describe("the emoji set", () => {
  it("is the six exact code points, in order", () => {
    expect([...PERSON_REACTION_EMOJI]).toEqual([
      "\u{1F44D}",
      "\u{1F440}",
      "✅",
      "\u{1F389}",
      "❤️",
      "\u{1F604}",
    ]);
    // The red heart carries its variation selector.
    expect(PERSON_REACTION_EMOJI[4]).toHaveLength(2);
  });

  it("is what the schema accepts, and nothing else", () => {
    for (const emoji of PERSON_REACTION_EMOJI) {
      expect(personReactionEmojiSchema.safeParse(emoji).success).toBe(true);
    }
    for (const other of ["❤", "\u{1F44E}", "", "thumbs up", 7, null]) {
      expect(personReactionEmojiSchema.safeParse(other).success).toBe(false);
    }
  });
});

describe("personReactionContent / personReactionOfContent", () => {
  it.each(PERSON_REACTION_EMOJI)("round-trips %s", (emoji) => {
    const content = personReactionContent(reaction(emoji));

    expect(personReactionOfContent(content)).toEqual(reaction(emoji));
    // The emoji is the node's text, so a reader that does not know the node
    // still draws it.
    expect(content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "personReaction",
              attrs: { ...ON, emoji },
              content: [{ type: "text", text: emoji }],
            },
          ],
        },
      ],
    });
  });

  it("round-trips a clear (null), with no text child", () => {
    const content = personReactionContent(reaction(null));

    expect(personReactionOfContent(content)).toEqual(reaction(null));
    const clear = content.content?.[0]?.content?.[0];
    expect(clear).toEqual({
      type: "personReaction",
      attrs: { ...ON, emoji: null },
    });
    expect(clear).not.toHaveProperty("content");
  });

  it.each([
    [
      "a reaction beside words",
      doc(paragraph(node("\u{1F44D}"), { type: "text", text: "thanks" })),
    ],
    [
      "a reaction after words",
      doc(paragraph({ type: "text", text: "thanks" }, node("\u{1F44D}"))),
    ],
    [
      "two reactions in one paragraph",
      doc(paragraph(node("\u{1F44D}"), node("\u{1F440}"))),
    ],
    [
      "two paragraphs",
      doc(paragraph(node("\u{1F44D}")), paragraph(node("\u{1F44D}"))),
    ],
    [
      "a reaction and a paragraph of words",
      doc(
        paragraph(node("\u{1F44D}")),
        paragraph({ type: "text", text: "hi" }),
      ),
    ],
    ["an empty paragraph", doc(paragraph())],
    ["an empty doc", doc()],
    ["words only", doc(paragraph({ type: "text", text: "\u{1F44D}" }))],
  ])("is not a reaction: %s", (_name, content) => {
    expect(personReactionOfContent(content)).toBeNull();
  });

  it.each([
    ["an empty emoji", node("")],
    [
      "a number for the emoji",
      { type: "personReaction", attrs: { ...ON, emoji: 7 } },
    ],
    ["no emoji attribute", { type: "personReaction", attrs: ON }],
    ["missing attrs", { type: "personReaction" }],
    [
      "an empty onMessageId",
      {
        type: "personReaction",
        attrs: { ...ON, onMessageId: "", emoji: "\u{1F44D}" },
      },
    ],
    [
      "no onBlockId",
      {
        type: "personReaction",
        attrs: { onMessageId: "assistant-1", emoji: "\u{1F44D}" },
      },
    ],
    [
      "another node type",
      { type: "mention", attrs: { ...ON, emoji: "\u{1F44D}" } },
    ],
  ])("is not a reaction: %s", (_name, inner) => {
    expect(personReactionOfContent(doc(paragraph(inner)))).toBeNull();
  });

  it("reads an emoji outside the six and keeps its value: the reader is lenient", () => {
    expect(personReactionOfContent(doc(paragraph(node("\u{1F44E}"))))).toEqual({
      ...ON,
      emoji: "\u{1F44E}",
    });
  });

  it.each([
    [
      "text that differs from its emoji",
      nodeWith("\u{1F44D}", [text("\u{1F440}", undefined)]),
    ],
    ["no text for an emoji", nodeWith("\u{1F44D}", undefined)],
    [
      "marks on its text",
      nodeWith("\u{1F44D}", [text("\u{1F44D}", [{ type: "bold" }])]),
    ],
    [
      "two text children",
      nodeWith("\u{1F44D}", [
        text("\u{1F44D}", undefined),
        text("\u{1F44D}", undefined),
      ]),
    ],
    [
      "nested content under its text",
      nodeWith("\u{1F44D}", [
        { type: "text", text: "\u{1F44D}", content: [text("x", undefined)] },
      ]),
    ],
    ["text on a clear", nodeWith(null, [text("\u{1F44D}", undefined)])],
    ["empty text on a clear", nodeWith(null, [text("", undefined)])],
  ])("is not a reaction with %s", (_name, inner) => {
    expect(personReactionOfContent(doc(paragraph(inner)))).toBeNull();
  });

  it("reads a clear with an empty children list", () => {
    expect(personReactionOfContent(doc(paragraph(nodeWith(null, []))))).toEqual(
      { ...ON, emoji: null },
    );
  });

  it.each([
    ["a non-doc root", { type: "paragraph", content: [node("\u{1F44D}")] }],
    ["a bare reaction node as the root", node("\u{1F44D}")],
    ["a text root", { type: "text", text: "\u{1F44D}" }],
  ])("is not a reaction: %s", (_name, content) => {
    expect(personReactionOfContent(content)).toBeNull();
  });

  it("is not a reaction when the reaction sits in something other than a paragraph", () => {
    expect(
      personReactionOfContent(
        doc({ type: "blockquote", content: [node("\u{1F44D}")] }),
      ),
    ).toBeNull();
  });
});

describe("plain text of a reaction", () => {
  it.each(PERSON_REACTION_EMOJI)(
    "is %s for a reader that does not know the node",
    (emoji) => {
      const content = personReactionContent(reaction(emoji));

      expect(extractPlainTextFromComposerJSONContent(content)).toBe(emoji);
      expect(extractPlainTextFromComposerNodes(content.content ?? [])).toBe(
        emoji,
      );
    },
  );

  it("is empty for a clear", () => {
    expect(
      extractPlainTextFromComposerJSONContent(
        personReactionContent(reaction(null)),
      ),
    ).toBe("");
  });
});
