import { describe, expect, it } from "vitest";
import {
  personReactionContent,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  NO_COURIER_REACTIONS,
  courierSendKey,
  pairCourierReactions,
  personReactionOfRow,
  sendRecordIdOf,
} from "@/components/courier/courier-reaction-pairing";
import { transientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";

function toolSegment(id: string, extra: Partial<ToolSegment>): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_react",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: 1,
    durationMs: null,
    parentId: null,
    ...extra,
  };
}

/** An assistant row holding the bot's `traycer_react` calls, in order. */
function botReacts(
  index: number,
  calls: ReadonlyArray<readonly [string, PersonReactionEmoji | null]>,
): ChatMessage {
  return {
    ...makeMessage(index, "assistant"),
    segments: calls.map(([messageId, emoji], call) =>
      toolSegment(`react-${String(index)}-${String(call)}`, {
        personReaction: { messageId, emoji },
      }),
    ),
  };
}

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
const SEND_KEY = courierSendKey("record-1", "block-1");

describe("pairCourierReactions: the bot's reactions", () => {
  it("keeps the bot's last call per person message", () => {
    const reactions = pairCourierReactions([
      botReacts(1, [["person-1", "👍"]]),
      botReacts(2, [
        ["person-1", "✅"],
        ["person-2", "👀"],
      ]),
    ]);

    expect(reactions.botReactionByMessageId.get("person-1")).toBe("✅");
    expect(reactions.botReactionByMessageId.get("person-2")).toBe("👀");
  });

  it("clears the reaction when the later call carries no emoji", () => {
    const reactions = pairCourierReactions([
      botReacts(1, [
        ["person-1", "👍"],
        ["person-2", "🎉"],
      ]),
      botReacts(2, [["person-1", null]]),
    ]);

    expect(reactions.botReactionByMessageId.has("person-1")).toBe(false);
    expect(reactions.botReactionByMessageId.get("person-2")).toBe("🎉");
  });

  it("brings a cleared reaction back when the bot reacts again", () => {
    const reactions = pairCourierReactions([
      botReacts(1, [["person-1", "👍"]]),
      botReacts(2, [["person-1", null]]),
      botReacts(3, [["person-1", "❤️"]]),
    ]);

    expect(reactions.botReactionByMessageId.get("person-1")).toBe("❤️");
  });

  it("ignores a tool call without a reaction and a reaction on a user row", () => {
    const reactions = pairCourierReactions([
      {
        ...makeMessage(1, "assistant"),
        segments: [toolSegment("plain", {})],
      },
      {
        ...makeMessage(2, "user"),
        segments: [
          toolSegment("odd", {
            personReaction: { messageId: "x", emoji: "👍" },
          }),
        ],
      },
    ]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
  });
});

describe("pairCourierReactions: the people's reactions", () => {
  it("keeps a person's last row per send", () => {
    const reactions = pairCourierReactions([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
      personReacts(2, { ...ON_SEND, emoji: "🎉" }, "ada"),
    ]);

    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["ada", "🎉"],
    ]);
  });

  it("removes a person's reaction when their last row clears it", () => {
    const reactions = pairCourierReactions([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
      personReacts(2, { ...ON_SEND, emoji: null }, "ada"),
    ]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
  });

  it("keeps two people's reactions on the same send, each their own", () => {
    const reactions = pairCourierReactions([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
      personReacts(2, { ...ON_SEND, emoji: "😄" }, "grace"),
      personReacts(3, { ...ON_SEND, emoji: null }, "ada"),
    ]);

    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["grace", "😄"],
    ]);
  });

  it("keeps reactions on different sends apart", () => {
    const reactions = pairCourierReactions([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
      personReacts(
        2,
        { onMessageId: "record-1", onBlockId: "block-2", emoji: "✅" },
        "ada",
      ),
      personReacts(
        3,
        { onMessageId: "record-2", onBlockId: "block-1", emoji: "👀" },
        "ada",
      ),
    ]);

    expect(reactions.personReactionsBySend.size).toBe(3);
  });

  it("files a row that names no sender under the empty person id", () => {
    const reactions = pairCourierReactions([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, null),
    ]);

    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["", "👍"],
    ]);
  });

  it("counts a pending or optimistic row with reaction content", () => {
    const pending: ChatMessage = {
      ...personReacts(1, { ...ON_SEND, emoji: "❤️" }, "ada"),
      statusLabel: "Sending",
    };

    const reactions = pairCourierReactions([pending]);

    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["ada", "❤️"],
    ]);
  });

  it("takes the bot's and the person's marks from one transcript", () => {
    const reactions = pairCourierReactions([
      botReacts(1, [["person-1", "👍"]]),
      personReacts(2, { ...ON_SEND, emoji: "🎉" }, "ada"),
    ]);

    expect(reactions.botReactionByMessageId.get("person-1")).toBe("👍");
    expect(reactions.personReactionsBySend.has(SEND_KEY)).toBe(true);
  });
});

describe("pairCourierReactions: no reactions", () => {
  it("returns NO_COURIER_REACTIONS itself for an empty transcript and for one without any", () => {
    expect(pairCourierReactions([])).toBe(NO_COURIER_REACTIONS);
    expect(
      pairCourierReactions([
        makeMessage(1, "user"),
        makeMessage(2, "assistant"),
      ]),
    ).toBe(NO_COURIER_REACTIONS);
  });

  it("returns NO_COURIER_REACTIONS itself when every reaction has been cleared", () => {
    expect(
      pairCourierReactions([
        botReacts(1, [["person-1", "👍"]]),
        botReacts(2, [["person-1", null]]),
      ]),
    ).toBe(NO_COURIER_REACTIONS);
  });
});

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

describe("sendRecordIdOf", () => {
  it("is the persistent message id for a single-record turn", () => {
    const row: ChatMessage = {
      ...makeMessage(1, "assistant"),
      persistentMessageId: "record-9",
    };

    expect(sendRecordIdOf(row, "block-1")).toBe("record-9");
  });

  it("is the mapped record for a send in an earlier record of a folded turn", () => {
    const row: ChatMessage = {
      ...makeMessage(1, "assistant"),
      persistentMessageId: "record-last",
      sendRecordIds: new Map([
        ["block-1", "record-first"],
        ["block-2", "record-last"],
      ]),
    };

    expect(sendRecordIdOf(row, "block-1")).toBe("record-first");
    expect(sendRecordIdOf(row, "block-2")).toBe("record-last");
  });

  it("falls back to the last record for a block the map does not name", () => {
    const row: ChatMessage = {
      ...makeMessage(1, "assistant"),
      persistentMessageId: "record-last",
      sendRecordIds: new Map([["block-1", "record-first"]]),
    };

    expect(sendRecordIdOf(row, "block-other")).toBe("record-last");
  });

  it("is null for the live turn's transient row, whatever its map holds", () => {
    const row: ChatMessage = {
      ...makeMessage(1, "assistant"),
      persistentMessageId: transientLiveAssistantMessageId("turn-1"),
      sendRecordIds: new Map([["block-1", "record-first"]]),
    };

    expect(sendRecordIdOf(row, "block-1")).toBeNull();
  });

  it("is null for a row with no persistent message id", () => {
    expect(
      sendRecordIdOf(
        { ...makeMessage(1, "assistant"), persistentMessageId: null },
        "block-1",
      ),
    ).toBeNull();
  });
});
