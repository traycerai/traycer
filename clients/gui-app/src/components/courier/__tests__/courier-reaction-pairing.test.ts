import { describe, expect, it } from "vitest";
import {
  personReactionContent,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { personReactionOfRow } from "@/components/courier/courier-reaction-pairing";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** A user row carrying the person's reaction on a bot send. */
function personReacts(
  index: number,
  reaction: {
    readonly onMessageId: string;
    readonly onBlockId: string;
    readonly emoji: PersonReactionEmoji | null;
  },
  senderUserId: string | null,
): ChatMessage {
  const row: ChatMessage = {
    ...makeMessage(index, "user"),
    structuredContent: personReactionContent(reaction),
  };
  return senderUserId === null ? row : { ...row, senderUserId };
}

const ON_SEND = { onMessageId: "record-1", onBlockId: "block-1" } as const;

describe("personReactionOfRow", () => {
  const reaction = { ...ON_SEND, emoji: "👍" } as const;

  it("reads the reaction a user row carries", () => {
    expect(personReactionOfRow(personReacts(1, reaction, "ada"))).toEqual(
      reaction,
    );
  });

  it("reads a clear as a reaction with no emoji", () => {
    expect(
      personReactionOfRow(personReacts(1, { ...ON_SEND, emoji: null }, "ada")),
    ).toEqual({ ...ON_SEND, emoji: null });
  });

  it("is null for an assistant row, even one holding reaction content", () => {
    expect(
      personReactionOfRow({
        ...makeMessage(1, "assistant"),
        structuredContent: personReactionContent(reaction),
      }),
    ).toBeNull();
  });

  it("is null for a user row of plain text and for one without content", () => {
    expect(
      personReactionOfRow({
        ...makeMessage(1, "user"),
        structuredContent: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "hello" }] },
          ],
        },
      }),
    ).toBeNull();
    expect(personReactionOfRow(makeMessage(2, "user"))).toBeNull();
  });

  it("is null for a reaction node mixed with words", () => {
    const [paragraph] = personReactionContent(reaction).content ?? [];
    const node = paragraph.content?.[0];
    if (node === undefined) throw new Error("the content has no reaction node");
    expect(
      personReactionOfRow({
        ...makeMessage(1, "user"),
        structuredContent: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "nice " }, node],
            },
          ],
        },
      }),
    ).toBeNull();
  });
});

describe("a reaction-shaped row an agent sent", () => {
  const agent = {
    agentId: "agent-1",
    senderTitle: "Another agent",
    expectReply: false,
    responseId: null,
  } as const;
  const fromAgent: ChatMessage = {
    ...personReacts(2, { ...ON_SEND, emoji: "👍" }, null),
    agentSenderInfo: agent,
  };

  it("is not a reaction", () => {
    expect(personReactionOfRow(fromAgent)).toBeNull();
  });
});
