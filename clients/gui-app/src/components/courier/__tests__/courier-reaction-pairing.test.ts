import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  personReactionContent,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  NO_COURIER_REACTIONS,
  type CourierReactions,
  courierSendKey,
  courierReactionsEqual,
  pairCourierReactions,
  sendRecordIdOf,
} from "@/components/courier/courier-reaction-pairing";
import { transientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import type {
  ChatMessage,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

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

/** An assistant row (`recordId`) holding the bot's sends to the person, one per block id. */
function botSends(
  index: number,
  recordId: string,
  blockIds: ReadonlyArray<string>,
): ChatMessage {
  return {
    ...makeMessage(index, "assistant"),
    persistentMessageId: recordId,
    segments: blockIds.map((blockId) =>
      toolSegment(blockId, {
        toolName: "mcp__traycer_a2a__traycer_send_message",
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: "Hello",
          responseId: null,
          expectReply: false,
        },
      }),
    ),
  };
}

/** The sends the people's reactions below name: a reaction counts only on one the rows hold. */
const SENDS: ReadonlyArray<ChatMessage> = [
  botSends(100, "record-1", ["block-1", "block-2"]),
  botSends(101, "record-2", ["block-1"]),
];

function pairWithSends(rows: ReadonlyArray<ChatMessage>) {
  return pairCourierReactions([...SENDS, ...rows]);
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
    const reactions = pairWithSends([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
      personReacts(2, { ...ON_SEND, emoji: "🎉" }, "ada"),
    ]);

    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["ada", "🎉"],
    ]);
  });

  it("lists people in the order of their latest reaction", () => {
    const reactions = pairWithSends([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
      personReacts(2, { ...ON_SEND, emoji: "😄" }, "grace"),
      personReacts(3, { ...ON_SEND, emoji: "🎉" }, "ada"),
    ]);

    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["grace", "😄"],
      ["ada", "🎉"],
    ]);
  });

  it("removes a person's reaction when their last row clears it", () => {
    const reactions = pairWithSends([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
      personReacts(2, { ...ON_SEND, emoji: null }, "ada"),
    ]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
  });

  it("keeps two people's reactions on the same send, each their own", () => {
    const reactions = pairWithSends([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
      personReacts(2, { ...ON_SEND, emoji: "😄" }, "grace"),
      personReacts(3, { ...ON_SEND, emoji: null }, "ada"),
    ]);

    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["grace", "😄"],
    ]);
  });

  it("keeps reactions on different sends apart", () => {
    const reactions = pairWithSends([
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
    const reactions = pairWithSends([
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

    const reactions = pairWithSends([pending]);

    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["ada", "❤️"],
    ]);
  });

  it("takes the bot's and the person's marks from one transcript", () => {
    const reactions = pairWithSends([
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

describe("sendRecordIdOf", () => {
  it("is the persistent message id for a single-record turn", () => {
    const row: ChatMessage = {
      ...makeMessage(1, "assistant"),
      persistentMessageId: "record-9",
    };

    expect(
      sendRecordIdOf(row.persistentMessageId, row.sendRecordIds, "block-1"),
    ).toBe("record-9");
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

    expect(
      sendRecordIdOf(row.persistentMessageId, row.sendRecordIds, "block-1"),
    ).toBe("record-first");
    expect(
      sendRecordIdOf(row.persistentMessageId, row.sendRecordIds, "block-2"),
    ).toBe("record-last");
  });

  it("falls back to the last record for a block the map does not name", () => {
    const row: ChatMessage = {
      ...makeMessage(1, "assistant"),
      persistentMessageId: "record-last",
      sendRecordIds: new Map([["block-1", "record-first"]]),
    };

    expect(
      sendRecordIdOf(row.persistentMessageId, row.sendRecordIds, "block-other"),
    ).toBe("record-last");
  });

  it("is null for the live turn's transient row, whatever its map holds", () => {
    const row: ChatMessage = {
      ...makeMessage(1, "assistant"),
      persistentMessageId: transientLiveAssistantMessageId("turn-1"),
      sendRecordIds: new Map([["block-1", "record-first"]]),
    };

    expect(
      sendRecordIdOf(row.persistentMessageId, row.sendRecordIds, "block-1"),
    ).toBeNull();
  });

  it("is null for a row with no persistent message id", () => {
    expect(sendRecordIdOf(null, undefined, "block-1")).toBeNull();
  });
});

/** The reaction content as a newer client or a malformed row stores it: any short emoji string. */
function rawReactionContent(reaction: {
  readonly onMessageId: string;
  readonly onBlockId: string;
  readonly emoji: string;
}): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "personReaction",
            attrs: reaction,
            content: [{ type: "text", text: reaction.emoji }],
          },
        ],
      },
    ],
  };
}

const UNKNOWN_EMOJI = "🦄";

describe("pairCourierReactions: an emoji outside the six", () => {
  it("draws no mark for the bot's reaction, and it hides the bot's earlier one", () => {
    const reactions = pairCourierReactions([
      botReacts(1, [["person-1", "👍"]]),
      {
        ...makeMessage(2, "assistant"),
        segments: [
          toolSegment("react-unknown", {
            personReaction: { messageId: "person-1", emoji: UNKNOWN_EMOJI },
          }),
        ],
      },
    ]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
  });

  it("brings the bot's reaction back when it reacts again with one of the six", () => {
    const reactions = pairCourierReactions([
      {
        ...makeMessage(1, "assistant"),
        segments: [
          toolSegment("react-unknown", {
            personReaction: { messageId: "person-1", emoji: UNKNOWN_EMOJI },
          }),
        ],
      },
      botReacts(2, [["person-1", "🎉"]]),
    ]);

    expect(reactions.botReactionByMessageId.get("person-1")).toBe("🎉");
  });

  it("draws no mark for a person's reaction, and it hides their earlier one", () => {
    const reactions = pairWithSends([
      personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
      {
        ...makeMessage(2, "user"),
        senderUserId: "ada",
        structuredContent: rawReactionContent({
          ...ON_SEND,
          emoji: UNKNOWN_EMOJI,
        }),
      },
    ]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
  });

  it("leaves another person's reaction on the same send standing", () => {
    const reactions = pairWithSends([
      personReacts(1, { ...ON_SEND, emoji: "😄" }, "grace"),
      {
        ...makeMessage(2, "user"),
        senderUserId: "ada",
        structuredContent: rawReactionContent({
          ...ON_SEND,
          emoji: UNKNOWN_EMOJI,
        }),
      },
    ]);

    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["grace", "😄"],
    ]);
  });
});

describe("pairCourierReactions: a person's reaction names a send to the person", () => {
  it("drops one naming a block the record does not hold, and keeps the matching one", () => {
    const reactions = pairWithSends([
      personReacts(
        1,
        { onMessageId: "record-1", onBlockId: "block-missing", emoji: "👍" },
        "ada",
      ),
      personReacts(2, { ...ON_SEND, emoji: "🎉" }, "ada"),
    ]);

    expect([...reactions.personReactionsBySend.keys()]).toEqual([SEND_KEY]);
    expect([...(reactions.personReactionsBySend.get(SEND_KEY) ?? [])]).toEqual([
      ["ada", "🎉"],
    ]);
  });

  it("drops one naming a record the transcript does not hold", () => {
    const reactions = pairWithSends([
      personReacts(
        1,
        { onMessageId: "record-gone", onBlockId: "block-1", emoji: "👍" },
        "ada",
      ),
    ]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
  });

  it("drops one naming a tool call that is not a send to the person", () => {
    const reactions = pairCourierReactions([
      {
        ...makeMessage(1, "assistant"),
        persistentMessageId: "record-1",
        segments: [
          toolSegment("block-1", {
            toolName: "mcp__traycer_a2a__traycer_send_message",
            agentMessageSend: {
              receiverAgentId: "another-agent",
              message: "Hello",
              responseId: null,
              expectReply: false,
            },
          }),
          toolSegment("block-2", {}),
        ],
      },
      personReacts(2, { ...ON_SEND, emoji: "👍" }, "ada"),
      personReacts(
        3,
        { onMessageId: "record-1", onBlockId: "block-2", emoji: "👍" },
        "ada",
      ),
    ]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
  });

  it("counts a send inside a subagent's card", () => {
    const send = toolSegment("block-nested", {
      toolName: "mcp__traycer_a2a__traycer_send_message",
      agentMessageSend: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message: "Hello",
        responseId: null,
        expectReply: false,
      },
    });
    const card: SubagentSegment = {
      id: "card-1",
      kind: "subagent",
      toolImageResults: [],
      name: null,
      agentType: null,
      task: null,
      progressUpdates: [],
      result: null,
      isStreaming: false,
      endState: null,
      stopped: false,
      startedAt: 1,
      durationMs: null,
      spawnToolCallId: null,
      parentId: null,
      workflowMeta: null,
      children: [send],
    };
    const reactions = pairCourierReactions([
      {
        ...makeMessage(1, "assistant"),
        persistentMessageId: "record-1",
        segments: [card],
      },
      personReacts(
        2,
        { onMessageId: "record-1", onBlockId: "block-nested", emoji: "👍" },
        "ada",
      ),
    ]);

    expect(
      reactions.personReactionsBySend.get(
        courierSendKey("record-1", "block-nested"),
      ),
    ).toEqual(new Map([["ada", "👍"]]));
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

  it("pairs nothing", () => {
    expect(pairWithSends([fromAgent])).toBe(NO_COURIER_REACTIONS);
  });
});

describe("pairCourierReactions: pending, names and whose message", () => {
  it("marks a reaction pending while its row says Sending, and not once it is stored", () => {
    const sending: ChatMessage = {
      ...personReacts(1, { ...ON_SEND, emoji: "❤️" }, null),
      statusLabel: "Sending",
    };
    const stored: ChatMessage = {
      ...personReacts(1, { ...ON_SEND, emoji: "❤️" }, null),
      statusLabel: null,
    };

    expect(
      pairWithSends([sending]).pendingReactionsBySend.get(SEND_KEY),
    ).toEqual(new Set([""]));
    expect(pairWithSends([stored]).pendingReactionsBySend.size).toBe(0);
  });

  it("holds no mark at all once a refused row is gone", () => {
    const sending: ChatMessage = {
      ...personReacts(1, { ...ON_SEND, emoji: "❤️" }, null),
      statusLabel: "Sending",
    };

    expect(pairWithSends([sending]).personReactionsBySend.size).toBe(1);
    expect(pairWithSends([])).toBe(NO_COURIER_REACTIONS);
  });

  it("is not pending when a later stored row replaces the sending one", () => {
    const reactions = pairWithSends([
      {
        ...personReacts(1, { ...ON_SEND, emoji: "❤️" }, null),
        statusLabel: "Sending",
      },
      personReacts(2, { ...ON_SEND, emoji: "🎉" }, null),
    ]);

    expect(reactions.pendingReactionsBySend.size).toBe(0);
  });

  it("names another person for what their rows say, and never the viewer", () => {
    const reactions = pairWithSends([
      {
        ...personReacts(1, { ...ON_SEND, emoji: "👍" }, "ada"),
        senderLabel: "Ada",
      },
      {
        ...personReacts(2, { ...ON_SEND, emoji: "🎉" }, null),
        senderLabel: "Me",
      },
      {
        ...personReacts(3, { ...ON_SEND, emoji: "😄" }, "grace"),
        senderLabel: "",
      },
    ]);

    expect(reactions.personNames).toEqual(new Map([["ada", "Ada"]]));
  });

  it("records who wrote each message the bot reacted to or took a reaction back from", () => {
    const reactions = pairCourierReactions([
      { ...makeMessage(1, "user"), id: "mine" },
      {
        ...makeMessage(2, "user"),
        id: "ada-says",
        senderUserId: "ada",
        senderLabel: "Ada",
      },
      { ...makeMessage(3, "user"), id: "unreacted", senderUserId: "grace" },
      botReacts(4, [
        ["mine", "👍"],
        ["ada-says", "🎉"],
        ["not-loaded", "👍"],
      ]),
    ]);

    expect(reactions.reactedMessageSenders).toEqual(
      new Map([
        ["mine", ""],
        ["ada-says", "ada"],
      ]),
    );
    expect(reactions.personNames.get("ada")).toBe("Ada");
  });

  it("records no sender for a message an agent wrote", () => {
    const reactions = pairCourierReactions([
      {
        ...makeMessage(1, "user"),
        id: "from-agent",
        agentSenderInfo: {
          agentId: "agent-1",
          senderTitle: "Another agent",
          expectReply: false,
          responseId: null,
        },
      },
      botReacts(2, [["from-agent", "👍"]]),
    ]);

    expect(reactions.reactedMessageSenders.size).toBe(0);
  });
});

describe("courierReactionsEqual", () => {
  /** A transcript holding one of everything: a bot reaction, a pending one and another person's. */
  function transcript(overrides: {
    readonly botEmoji?: "👍" | "✅";
    readonly viewerSending?: boolean;
    readonly otherName?: string;
    readonly otherSender?: string;
    readonly order?: "viewer-first" | "other-first";
  }): ChatMessage[] {
    const viewer: ChatMessage = {
      ...personReacts(11, { ...ON_SEND, emoji: "❤️" }, null),
      statusLabel: overrides.viewerSending === true ? "Sending" : null,
    };
    const other: ChatMessage = {
      ...personReacts(
        12,
        { ...ON_SEND, emoji: "🎉" },
        overrides.otherSender ?? "ada",
      ),
      senderLabel: overrides.otherName ?? "Ada",
    };
    return [
      ...SENDS,
      { ...makeMessage(10, "user"), id: "said" },
      botReacts(13, [["said", overrides.botEmoji ?? "👍"]]),
      ...(overrides.order === "other-first"
        ? [other, viewer]
        : [viewer, other]),
    ];
  }

  it("is true for pairings of different row arrays holding the same reactions", () => {
    const first = pairCourierReactions(transcript({}));
    // New row objects and an extra unrelated row: nothing a reaction holds differs.
    const second = pairCourierReactions([
      ...transcript({}).map((row) => ({ ...row })),
      { ...makeMessage(99, "assistant"), id: "streamed-token" },
    ]);

    expect(first).not.toBe(second);
    expect(courierReactionsEqual(first, second)).toBe(true);
  });

  it("is true for the very same pairing and for two empty ones", () => {
    const paired = pairCourierReactions(transcript({}));

    expect(courierReactionsEqual(paired, paired)).toBe(true);
    expect(
      courierReactionsEqual(NO_COURIER_REACTIONS, pairCourierReactions([])),
    ).toBe(true);
  });

  it.each([
    ["an emoji", { botEmoji: "✅" as const }],
    ["a pending mark", { viewerSending: true }],
    ["a name", { otherName: "Ada Lovelace" }],
    ["a sender", { otherSender: "grace" }],
    ["an order", { order: "other-first" as const }],
  ])("is false when %s differs", (_what, overrides) => {
    const base = pairCourierReactions(transcript({}));
    const changed = pairCourierReactions(transcript(overrides));

    expect(courierReactionsEqual(base, changed)).toBe(false);
    expect(courierReactionsEqual(changed, base)).toBe(false);
  });

  it("is false against no reactions at all", () => {
    expect(
      courierReactionsEqual(
        pairCourierReactions(transcript({})),
        NO_COURIER_REACTIONS,
      ),
    ).toBe(false);
  });
});

describe("pairCourierReactions: after the host cuts the transcript at an edited message", () => {
  // An edit rewinds the chat: the host deletes every row from the edited
  // message on, reaction rows and a bot's reaction stamps included, and what
  // is left folds as it always does, the latest standing. The trimmed rows
  // here are the same rows with everything from the edited message removed.
  const EDITED = { ...makeMessage(50, "user"), id: "edited" };
  const PERSON_MESSAGE = { ...makeMessage(1, "user"), id: "said" };

  function trimmedAtEdit(
    rows: ReadonlyArray<ChatMessage>,
  ): ReadonlyArray<ChatMessage> {
    const cut = rows.findIndex((row) => row.id === EDITED.id);
    return cut === -1 ? rows : rows.slice(0, cut);
  }

  function viewerEmoji(reactions: CourierReactions): string | undefined {
    return reactions.personReactionsBySend.get(SEND_KEY)?.get("");
  }

  it("takes a person's reaction after the cut away with the trim", () => {
    const rows = [
      ...SENDS,
      PERSON_MESSAGE,
      EDITED,
      personReacts(51, { ...ON_SEND, emoji: "❤️" }, null),
    ];

    expect(viewerEmoji(pairCourierReactions(rows))).toBe("❤️");
    expect(pairCourierReactions(trimmedAtEdit(rows))).toBe(
      NO_COURIER_REACTIONS,
    );
  });

  it("shows an earlier reaction again once the row that replaced it is trimmed", () => {
    const rows = [
      ...SENDS,
      personReacts(10, { ...ON_SEND, emoji: "👍" }, null),
      EDITED,
      personReacts(51, { ...ON_SEND, emoji: "🎉" }, null),
    ];

    expect(viewerEmoji(pairCourierReactions(rows))).toBe("🎉");
    expect(viewerEmoji(pairCourierReactions(trimmedAtEdit(rows)))).toBe("👍");
  });

  it("shows an earlier reaction again once the row that cleared it is trimmed", () => {
    const rows = [
      ...SENDS,
      personReacts(10, { ...ON_SEND, emoji: "👍" }, null),
      EDITED,
      personReacts(51, { ...ON_SEND, emoji: null }, null),
    ];

    expect(pairCourierReactions(rows)).toBe(NO_COURIER_REACTIONS);
    expect(viewerEmoji(pairCourierReactions(trimmedAtEdit(rows)))).toBe("👍");
  });

  it("takes the bot's stamp after the cut away with the trim, and shows the earlier one again", () => {
    const rows = [
      PERSON_MESSAGE,
      botReacts(10, [["said", "👍"]]),
      EDITED,
      botReacts(51, [["said", "✅"]]),
    ];

    expect(pairCourierReactions(rows).botReactionByMessageId.get("said")).toBe(
      "✅",
    );
    expect(
      pairCourierReactions(trimmedAtEdit(rows)).botReactionByMessageId.get(
        "said",
      ),
    ).toBe("👍");
  });

  it("shows the bot's earlier stamp again once the stamp that took it back is trimmed", () => {
    const rows = [
      PERSON_MESSAGE,
      botReacts(10, [["said", "👍"]]),
      EDITED,
      botReacts(51, [["said", null]]),
    ];

    expect(pairCourierReactions(rows).botReactionByMessageId.has("said")).toBe(
      false,
    );
    expect(
      pairCourierReactions(trimmedAtEdit(rows)).botReactionByMessageId.get(
        "said",
      ),
    ).toBe("👍");
  });

  it("drops a bot's stamp on the edited message itself with the trim, and leaves no sender for it", () => {
    const rows = [PERSON_MESSAGE, EDITED, botReacts(51, [[EDITED.id, "👍"]])];

    expect(
      pairCourierReactions(rows).botReactionByMessageId.get(EDITED.id),
    ).toBe("👍");
    expect(pairCourierReactions(trimmedAtEdit(rows))).toBe(
      NO_COURIER_REACTIONS,
    );
  });
});

describe("pairCourierReactions: a send the person received", () => {
  const SEND_INPUT = {
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: "Hello",
      responseId: null,
      expectReply: false,
    },
  } as const;

  function rowOf(...sends: ReadonlyArray<ToolSegment>): ChatMessage {
    return {
      ...makeMessage(1, "assistant"),
      persistentMessageId: "record-1",
      segments: sends,
    };
  }

  function reactionTo(blockId: string, index: number): ChatMessage {
    return personReacts(
      index,
      { onMessageId: "record-1", onBlockId: blockId, emoji: "👍" },
      "ada",
    );
  }

  it.each([
    ["refused: errored, with no error text", { status: "errored" as const }],
    [
      "refused: completed, with an error",
      { status: "completed" as const, error: "not delivered" },
    ],
    ["still running", { status: "streaming" as const, isStreaming: true }],
  ])("takes no reaction on a send that was %s", (_what, state) => {
    const reactions = pairCourierReactions([
      rowOf(toolSegment("block-1", { ...SEND_INPUT, ...state })),
      reactionTo("block-1", 2),
    ]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
  });

  it("takes a reaction on the retry that reached the person, not on the refused send before it", () => {
    const reactions = pairCourierReactions([
      rowOf(
        toolSegment("refused", { ...SEND_INPUT, status: "errored" }),
        toolSegment("retry", SEND_INPUT),
      ),
      reactionTo("refused", 2),
      reactionTo("retry", 3),
    ]);

    expect([...reactions.personReactionsBySend.keys()]).toEqual([
      courierSendKey("record-1", "retry"),
    ]);
  });
});

describe("pairCourierReactions: the bot's calls inside a subagent's card", () => {
  function card(...children: ReadonlyArray<ToolSegment>): SubagentSegment {
    return {
      id: "card-1",
      kind: "subagent",
      toolImageResults: [],
      name: null,
      agentType: null,
      task: null,
      progressUpdates: [],
      result: null,
      isStreaming: false,
      endState: null,
      stopped: false,
      startedAt: 1,
      durationMs: null,
      spawnToolCallId: null,
      parentId: null,
      workflowMeta: null,
      children,
    };
  }

  function stamp(
    id: string,
    startedAt: number,
    emoji: PersonReactionEmoji | null,
    messageId: string,
  ): ToolSegment {
    return toolSegment(id, {
      startedAt,
      personReaction: { messageId, emoji },
    });
  }

  function row(...segments: ChatMessage["segments"]): ChatMessage {
    return { ...makeMessage(1, "assistant"), segments };
  }

  it("draws the bot's mark for a stamped call nested in the card, and a later nested clear removes it", () => {
    const reacted = pairCourierReactions([
      row(card(stamp("nested-react", 10, "👍", "person-1"))),
    ]);
    const cleared = pairCourierReactions([
      row(
        card(
          stamp("nested-react", 10, "👍", "person-1"),
          stamp("nested-clear", 20, null, "person-1"),
        ),
      ),
    ]);

    expect(reacted.botReactionByMessageId.get("person-1")).toBe("👍");
    expect(cleared).toBe(NO_COURIER_REACTIONS);
  });

  it("uses saved order for a reaction, clear and reaction even when the clock goes backwards", () => {
    const reactions = pairCourierReactions([
      row(
        stamp("first", 10, "👍", "person-1"),
        stamp("clear", 30, null, "person-1"),
        stamp("last", 20, "👍", "person-1"),
      ),
    ]);

    expect(reactions.botReactionByMessageId.get("person-1")).toBe("👍");
  });

  it("keeps a clear that is saved after the reaction even when its clock is earlier", () => {
    const reactions = pairCourierReactions([
      row(
        stamp("react", 20, "👍", "person-1"),
        stamp("clear", 10, null, "person-1"),
      ),
    ]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
  });

  it("keeps interleaved turns' reactions on their own messages", () => {
    const reactions = pairCourierReactions([
      row(stamp("first-turn-first", 10, "👍", "person-1")),
      row(stamp("second-turn-first", 20, "✅", "person-2")),
      row(stamp("first-turn-again", 30, "😄", "person-1")),
      row(stamp("second-turn-again", 40, "❤️", "person-2")),
    ]);

    expect(reactions.botReactionByMessageId).toEqual(
      new Map([
        ["person-1", "😄"],
        ["person-2", "❤️"],
      ]),
    );
  });

  it("returns the empty result when a clear has nothing to clear", () => {
    expect(
      pairCourierReactions([row(stamp("clear", 1, null, "person-1"))]),
    ).toBe(NO_COURIER_REACTIONS);
  });
});

describe("pairCourierReactions: what it costs", () => {
  /** A row whose listed fields count their reads. */
  function counted<K extends keyof ChatMessage>(
    row: ChatMessage,
    fields: ReadonlyArray<K>,
  ): { readonly row: ChatMessage; readonly reads: (field: K) => number } {
    const reads = new Map<K, number>();
    const copy: ChatMessage = { ...row };
    for (const field of fields) {
      Object.defineProperty(copy, field, {
        enumerable: true,
        get: () => {
          reads.set(field, (reads.get(field) ?? 0) + 1);
          return row[field];
        },
      });
    }
    return { row: copy, reads: (field) => reads.get(field) ?? 0 };
  }

  it("reads each row's segments once for a chat with no reaction, and stops there", () => {
    const sender = counted(
      { ...makeMessage(1, "user"), senderUserId: "ada", senderLabel: "Ada" },
      ["senderUserId", "senderLabel"],
    );
    const bot = counted(botSends(2, "record-1", ["block-1"]), ["segments"]);

    const reactions = pairCourierReactions([sender.row, bot.row]);

    expect(reactions).toBe(NO_COURIER_REACTIONS);
    expect(bot.reads("segments")).toBe(1);
    expect(sender.reads("senderUserId")).toBe(0);
    expect(sender.reads("senderLabel")).toBe(0);
  });

  it("walks no row again for a second pairing over the same row objects", () => {
    const bot = counted(botSends(1, "record-1", ["block-1"]), ["segments"]);
    const stamped = counted(botReacts(2, [["person-1", "👍"]]), ["segments"]);
    const reaction = counted(
      personReacts(3, { ...ON_SEND, emoji: "❤️" }, "ada"),
      ["structuredContent"],
    );
    const rows = [bot.row, stamped.row, reaction.row];

    const first = pairCourierReactions(rows);
    const readsAfterFirst = [
      bot.reads("segments"),
      stamped.reads("segments"),
      reaction.reads("structuredContent"),
    ];
    const second = pairCourierReactions(rows);

    expect(courierReactionsEqual(first, second)).toBe(true);
    expect(first.personReactionsBySend.size).toBe(1);
    expect([
      bot.reads("segments"),
      stamped.reads("segments"),
      reaction.reads("structuredContent"),
    ]).toEqual(readsAfterFirst);
  });

  it("walks only the row that changed when a streamed token replaces one row", () => {
    const bot = counted(botSends(1, "record-1", ["block-1"]), ["segments"]);
    const streaming = counted(
      { ...makeMessage(2, "assistant"), segments: [toolSegment("plain", {})] },
      ["segments"],
    );
    pairCourierReactions([bot.row, streaming.row]);
    const next = counted(
      { ...makeMessage(2, "assistant"), segments: [toolSegment("plain", {})] },
      ["segments"],
    );

    pairCourierReactions([bot.row, next.row]);

    expect(bot.reads("segments")).toBe(1);
    expect(next.reads("segments")).toBe(1);
  });
});
