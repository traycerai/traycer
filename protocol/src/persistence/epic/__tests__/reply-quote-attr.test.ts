import { describe, expect, it } from "vitest";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";

/**
 * The client stores `courierReplyTo` on the blockquote a reply leads with, so
 * the message the quote answers can be found again. A typed or strict schema
 * for message content must keep that attr when it parses a user message.
 */

function replyRow(replyTo: Record<string, unknown>): unknown {
  return {
    role: "user",
    messageId: "reply-1",
    sender: { type: "user", userId: "user-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "blockquote",
            attrs: { courierReplyTo: replyTo },
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: "Release helper",
                    marks: [{ type: "bold" }],
                  },
                ],
              },
              { type: "paragraph", content: [{ type: "text", text: "Done." }] },
            ],
          },
          { type: "paragraph", content: [{ type: "text", text: "Thanks" }] },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 2,
    sessionAnchor: null,
  };
}

function quoteAttrs(message: Message): unknown {
  if (message.role !== "user" || message.message.kind !== "user") {
    throw new Error("not a person's message");
  }
  return message.message.content.content?.[0].attrs;
}

describe("a user message whose first node is a reply's quote", () => {
  it.each([
    { name: "a bot's send", replyTo: { kind: "block", blockId: "b-1" } },
    {
      name: "a person's message",
      replyTo: { kind: "message", messageId: "m-1" },
    },
  ])("keeps the id of $name", ({ replyTo }) => {
    const parsed = messageSchema.parse(replyRow(replyTo));

    expect(quoteAttrs(parsed)).toEqual({ courierReplyTo: replyTo });
  });
});
