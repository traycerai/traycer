import { describe, expect, it } from "vitest";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { unpostedOutsideTexts } from "@/components/courier/outside-events";
import {
  sendToPerson,
  subagent,
} from "@/components/courier/__tests__/courier-send-fixtures";
import type {
  ChatMessage,
  MessageSegment,
  SubagentChildSegment,
} from "@/stores/composer/chat-store";

const FAILED_POST: ConnectorPostStamp = {
  sendId: "send-1",
  provider: "slack",
  place: { id: "C-eng", name: "#eng", kind: "public" },
  thread: null,
  status: "failed",
  cause: "no_answer",
  reason: null,
  text: "Sent words",
  files: [],
  url: null,
  dismissed: false,
};

/** A message from outside, under its own id. */
function outside(id: string, ended: boolean): ChatMessage {
  return {
    ...makeMessage(0, "user"),
    id,
    externalMessage: {
      sender: { displayName: "Priya Shah", provider: "slack" },
      replyable: true,
      late: false,
      ...(ended ? { ended: true as const } : {}),
    },
  };
}

/** A message from Traycer itself. */
const FROM_TRAYCER: ChatMessage = makeMessage(1, "user");

function turn(segments: ReadonlyArray<MessageSegment>): ChatMessage {
  return {
    ...makeMessage(2, "assistant"),
    id: "assistant:turn-1",
    segments: [...segments],
  };
}

function words(id: string, event: string): MessageSegment {
  return {
    id,
    kind: "text",
    markdown: id,
    isStreaming: false,
    answersEvent: { messageId: event },
  };
}

/** A post into the service, naming `event`, or no message when it is `null`. */
function post(event: string | null): SubagentChildSegment {
  return {
    ...sendToPerson({
      id: "post",
      message: "Sent words",
      status: "completed",
      parentId: null,
    }),
    agentMessageSend: null,
    connectorPost: FAILED_POST,
    ...(event === null ? {} : { answersEvent: { messageId: event } }),
  };
}

describe("unpostedOutsideTexts", () => {
  it("attributes an unnamed post to the only proven target", () => {
    const row = turn([words("a", "ask"), post(null)]);
    const messages = [
      outside("ask", true),
      {
        ...row,
        outsideInputs: {
          origins: undefined,
          byRow: new Map([[row.id, { outsideOnly: true, target: "ask" }]]),
        },
      },
    ];
    expect([...unpostedOutsideTexts(messages)]).toEqual([]);
  });

  it.each<{
    readonly when: string;
    readonly messages: ReadonlyArray<ChatMessage>;
    readonly left: ReadonlyArray<string>;
  }>([
    {
      when: "only the last of several texts on a finished message",
      messages: [
        outside("ask", true),
        turn([words("a", "ask"), words("b", "ask"), words("c", "ask")]),
      ],
      left: ["c"],
    },
    {
      when: "none while the message has not ended",
      messages: [outside("ask", false), turn([words("a", "ask")])],
      left: [],
    },
    {
      when: "none once a post names the message, though it failed",
      messages: [outside("ask", true), turn([words("a", "ask"), post("ask")])],
      left: [],
    },
    {
      when: "none when a subagent posted for the message",
      messages: [
        outside("ask", true),
        turn([words("a", "ask"), subagent("scout", null, [post("ask")])]),
      ],
      left: [],
    },
    {
      when: "both texts when an unnamed post has two possible targets",
      messages: [
        outside("ask", true),
        outside("more", true),
        turn([words("a", "ask"), words("b", "more"), post(null)]),
      ],
      left: ["a", "b"],
    },
    {
      when: "the text, where a post names none and Traycer wrote in the turn too",
      messages: [
        outside("ask", true),
        FROM_TRAYCER,
        turn([words("a", "ask"), post(null)]),
      ],
      left: ["a"],
    },
    {
      when: "none once a text was itself the reply written there",
      messages: [
        outside("ask", true),
        turn([
          words("a", "ask"),
          {
            id: "b",
            kind: "text",
            markdown: "b",
            isStreaming: false,
            answersEvent: { messageId: "ask" },
            externalReply: { sendId: "send-2", status: "posted" },
          },
        ]),
      ],
      left: [],
    },
  ])("leaves $when", ({ messages, left }) => {
    expect([...unpostedOutsideTexts(messages)].map((text) => text.id)).toEqual(
      left,
    );
  });
});
