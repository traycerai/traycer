import { describe, expect, it } from "vitest";
import {
  buildReplyQuoteIndex,
  hostLocatorForJumpTarget,
  replyQuoteLandingId,
  type ReplyQuoteTarget,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { unhydratedRowCount } from "@/stores/chats/transcript-window";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import {
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import type { MessageSegment } from "@/stores/composer/chat-store";

/**
 * Where a press on a reply's quote lands. A message named by id is jumped to
 * unless every row is held - the legacy line, or a window with no row left
 * unhydrated - and none is it. A reply sent before replies named their message
 * is matched by text, to the latest send at or before the reply.
 */

const ROWS: ReadonlyArray<ChatMessage> = [
  { ...model("user-row-1"), role: "user", persistentMessageId: null },
  {
    ...model("assistant-row-1"),
    persistentMessageId: "record-2",
    turnMessageIds: ["record-1", "record-2"],
    segments: [personSend("send-1", "The deploy is green.", 2_000)],
  },
];

/** Three rows, every one hydrated. */
function hydratedWindow(): TranscriptWindow {
  return windowOf({
    rowCount: 3,
    spans: [span(0, ["row-a", "row-b", "row-c"])],
    skeleton: [
      skeletonEntry("row-a"),
      skeletonEntry("row-b"),
      skeletonEntry("row-c"),
    ],
    skeletonComplete: true,
    invalidated: false,
  });
}

/** Three rows, one still to load: the first row's body is not here. */
function partlyHydratedWindow(): TranscriptWindow {
  return windowOf({
    rowCount: 3,
    spans: [span(1, ["row-b", "row-c"])],
    skeleton: [
      skeletonEntry("row-a"),
      skeletonEntry("row-b"),
      skeletonEntry("row-c"),
    ],
    skeletonComplete: true,
    invalidated: false,
  });
}

function landing(
  target: ReplyQuoteTarget,
  messages: ReadonlyArray<ChatMessage>,
  transcriptWindow: TranscriptWindow | null,
): string | null {
  return replyQuoteLandingId(
    target,
    buildReplyQuoteIndex(messages, transcriptWindow),
  );
}

const MISSING_BLOCK: ReplyQuoteTarget = { kind: "block", blockId: "send-gone" };
const MISSING_MESSAGE: ReplyQuoteTarget = {
  kind: "message",
  messageId: "message-gone",
};

describe("a message named by id", () => {
  it("the fixtures hold the hydration they say they do", () => {
    expect(unhydratedRowCount(hydratedWindow())).toBe(0);
    expect(unhydratedRowCount(partlyHydratedWindow())).toBe(1);
  });

  it("lands on a held send's block", () => {
    expect(landing({ kind: "block", blockId: "send-1" }, ROWS, null)).toBe(
      "send-1",
    );
  });

  it.each([
    { name: "a rendered row's id", messageId: "user-row-1" },
    { name: "an assistant row's durable record id", messageId: "record-2" },
    { name: "an earlier record of a folded turn", messageId: "record-1" },
  ])("lands on $name", ({ messageId }) => {
    expect(landing({ kind: "message", messageId }, ROWS, null)).toBe(messageId);
  });

  it("counts a row only the skeleton names as held, in a whole window", () => {
    expect(
      landing({ kind: "message", messageId: "row-c" }, [], hydratedWindow()),
    ).toBe("row-c");
  });

  it.each([
    { name: "a block", target: MISSING_BLOCK },
    { name: "a message", target: MISSING_MESSAGE },
  ])("is only text for $name missing from a chat held whole", ({ target }) => {
    expect(landing(target, ROWS, null)).toBeNull();
    expect(landing(target, ROWS, hydratedWindow())).toBeNull();
  });

  it.each([
    { name: "a block", target: MISSING_BLOCK, id: "send-gone" },
    { name: "a message", target: MISSING_MESSAGE, id: "message-gone" },
  ])(
    "still leads to $name not held while rows are left to load",
    ({ target, id }) => {
      expect(landing(target, ROWS, partlyHydratedWindow())).toBe(id);
    },
  );

  it("still leads to a row only the skeleton names while it is left to load", () => {
    expect(
      landing(
        { kind: "message", messageId: "row-a" },
        ROWS,
        partlyHydratedWindow(),
      ),
    ).toBe("row-a");
  });

  it("asks the host for the cold block a quote leads to", () => {
    const transcriptWindow = partlyHydratedWindow();
    const blockId = landing(MISSING_BLOCK, ROWS, transcriptWindow);
    if (blockId === null) throw new Error("the quote is only text");

    expect(
      hostLocatorForJumpTarget({
        target: { kind: "block", blockId },
        transcriptWindow,
        messages: ROWS,
        pendingInterviewBlockId: null,
      }),
    ).toEqual({ kind: "block", blockId: "send-gone" });
  });
});

/** 10:00 on one day, plus `minutes`. */
function at(minutes: number): number {
  return Date.UTC(2026, 11, 1, 10, minutes);
}

function turnOf(...segments: ToolSegment[]): ReadonlyArray<ChatMessage> {
  return [{ ...model("assistant-row-1"), segments }];
}

function olderReplyAt(repliedAt: number): ReplyQuoteTarget {
  return {
    kind: "sent-text",
    receiverAgentId: "person",
    messageText: "Done.",
    repliedAt,
  };
}

describe("the same line sent more than once", () => {
  const twice = turnOf(
    personSend("send-a", "Done.", at(0)),
    personSend("send-b", "Done.", at(31)),
  );

  it("goes to the send a reply names, though a later copy exists", () => {
    expect(landing({ kind: "block", blockId: "send-a" }, twice, null)).toBe(
      "send-a",
    );
  });

  it("never takes an older reply to a copy sent after it", () => {
    // The copy at 10:31 is after the reply at 10:30.
    expect(landing(olderReplyAt(at(30)), twice, null)).toBe("send-a");
  });

  it("takes an older reply to the latest copy at or before it", () => {
    const thrice = turnOf(
      personSend("send-a", "Done.", at(0)),
      personSend("send-b", "Done.", at(20)),
      personSend("send-c", "Done.", at(35)),
    );

    expect(landing(olderReplyAt(at(40)), thrice, null)).toBe("send-c");
  });

  it("is only text for an older reply sent before every copy", () => {
    expect(landing(olderReplyAt(at(-1)), twice, null)).toBeNull();
  });
});

describe("an older reply's text, as a quote holds it", () => {
  const sent = "The deploy is green.   \r\nRollback is ready.  \n\n";
  const quoted = "The deploy is green.\nRollback is ready.";

  function olderReplyTo(
    messageText: string,
    repliedAt: number,
  ): ReplyQuoteTarget {
    return {
      kind: "sent-text",
      receiverAgentId: "person",
      messageText,
      repliedAt,
    };
  }

  it("lands on a send with trailing spaces, CRLF and trailing blank lines", () => {
    expect(
      landing(
        olderReplyTo(quoted, at(30)),
        turnOf(personSend("send-a", sent, at(0))),
        null,
      ),
    ).toBe("send-a");
  });

  it("does not land on a send of other text", () => {
    expect(
      landing(
        olderReplyTo(quoted, at(30)),
        turnOf(personSend("send-a", "The deploy is red.", at(0))),
        null,
      ),
    ).toBeNull();
  });

  it("never takes a later copy that reads the same", () => {
    const rows = turnOf(
      personSend("send-a", sent, at(0)),
      personSend("send-b", quoted, at(31)),
    );

    expect(landing(olderReplyTo(quoted, at(30)), rows, null)).toBe("send-a");
  });

  it("takes the latest of the copies that read the same, at or before the reply", () => {
    const rows = turnOf(
      personSend("send-a", sent, at(0)),
      personSend("send-b", quoted, at(20)),
    );

    expect(landing(olderReplyTo(quoted, at(30)), rows, null)).toBe("send-b");
  });
});

describe("an older reply's text match", () => {
  it.each<{ readonly name: string; readonly send: ToolSegment }>([
    {
      name: "a send to someone else",
      send: {
        ...personSend("send-a", "Done.", at(0)),
        agentMessageSend: {
          receiverAgentId: "another-agent",
          message: "Done.",
          responseId: null,
          expectReply: false,
        },
      },
    },
    {
      name: "a send that was refused",
      send: { ...personSend("send-a", "Done.", at(0)), error: "refused" },
    },
    {
      name: "a send still streaming",
      send: { ...personSend("send-a", "Done.", at(0)), status: "streaming" },
    },
    {
      name: "a send of other text",
      send: personSend("send-a", "Done!", at(0)),
    },
  ])("does not match $name", ({ send }) => {
    expect(landing(olderReplyAt(at(30)), turnOf(send), null)).toBeNull();
  });

  it("stays text while the send is not among the rows held", () => {
    expect(
      landing(olderReplyAt(at(30)), ROWS, partlyHydratedWindow()),
    ).toBeNull();
  });
});

describe("buildReplyQuoteIndex: who wrote each person's message", () => {
  it("indexes a settled request's loaded answer, but not an unloaded answer or another row", () => {
    const request: Extract<MessageSegment, { kind: "tool" }> = {
      id: "request-block",
      kind: "tool",
      toolName: "traycer_request_input",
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
      request: stampOf("request-1", null, settlement({ by: "member" })),
    };
    const answerId = requestAnswerMessageId("request-1");
    const unloadedAnswerId = requestAnswerMessageId("request-not-loaded");
    const index = buildReplyQuoteIndex(
      [
        { ...model("assistant-request"), segments: [request] },
        { ...model(answerId), role: "user" },
        { ...model("ordinary-user-row"), role: "user" },
      ],
      null,
    );
    const settledBy: ChatRequestSettlement["by"] | null | undefined =
      index.answeredBy.get(answerId);

    expect(settledBy).toBe("member");
    expect(index.answeredBy.has(unloadedAnswerId)).toBe(false);
    expect(index.answeredBy.has("ordinary-user-row")).toBe(false);
  });

  it("names another person's message by its sender and the viewer's own as null, and skips an agent's", () => {
    const index = buildReplyQuoteIndex(
      [
        { ...model("mine"), role: "user" },
        {
          ...model("theirs"),
          role: "user",
          senderUserId: "member-2",
          senderLabel: "Dana Okafor",
        },
        {
          ...model("agent"),
          role: "user",
          agentSenderInfo: {
            agentId: "agent-1",
            senderTitle: "Helper",
            expectReply: false,
            responseId: null,
          },
        },
        model("bot"),
      ],
      null,
    );

    expect([...index.personAuthors]).toEqual([
      ["mine", null],
      ["theirs", "Dana Okafor"],
    ]);
  });

  it("gives an empty name for a teammate whose label is only their member id", () => {
    const index = buildReplyQuoteIndex(
      [
        {
          ...model("theirs"),
          role: "user",
          senderUserId: "member-2",
          senderLabel: "member-2",
        },
      ],
      null,
    );

    expect(index.personAuthors.get("theirs")).toBe("");
  });
});
