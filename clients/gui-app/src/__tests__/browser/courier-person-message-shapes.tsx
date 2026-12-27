import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { mountFixturePage } from "./chat-tree-fixture-session";
import { CourierTeamChatContext } from "@/components/courier/courier-thread-context";
import { SavedConversation } from "./saved-conversation";
import {
  SAVED_CONVERSATION_VIEWER_ID,
  savedToolCall,
  savedTurn,
} from "./saved-conversation-messages";

/** Saved person-message and reaction tool blocks, rendered through the real transcript projection. */

const BOT_NAME = "Release helper";
const PERSON_MESSAGE_ID = "person-message-1";
const REPLY_TEXT =
  "The saved reply is painted once from the stamped tool block.";

const CONTENT = {
  type: "doc" as const,
  content: [
    {
      type: "paragraph" as const,
      content: [
        { type: "text" as const, text: "Please check the release notes." },
      ],
    },
  ],
};

function userMessage(): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId: PERSON_MESSAGE_ID,
    sender: { type: "user", userId: SAVED_CONVERSATION_VIEWER_ID },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: 1_000,
    sessionAnchor: null,
  };
}

function savedMessages(
  shape: "today" | "new" | "reactions",
): ReadonlyArray<Message> {
  const person = userMessage();
  if (shape === "reactions") {
    return [
      person,
      savedTurn("turn-person-shapes", BOT_NAME, [
        savedToolCall(
          "harness-react-1",
          "mcp__traycer_a2a__traycer_react",
          1_020,
          {
            detail: "React",
            stamps: {},
          },
        ),
        savedToolCall(
          "traycer_react:00000000-0000-4000-8000-000000000001",
          "traycer_react",
          1_021,
          {
            detail: "React",
            stamps: {
              personReaction: { messageId: PERSON_MESSAGE_ID, emoji: "👍" },
            },
          },
        ),
        savedToolCall(
          "harness-react-2",
          "mcp__traycer_a2a__traycer_react",
          1_022,
          {
            detail: "React",
            stamps: {},
          },
        ),
        savedToolCall(
          "traycer_react:00000000-0000-4000-8000-000000000002",
          "traycer_react",
          1_025,
          {
            detail: "React",
            stamps: {
              personReaction: { messageId: PERSON_MESSAGE_ID, emoji: null },
            },
          },
        ),
        savedToolCall(
          "harness-react-3",
          "mcp__traycer_a2a__traycer_react",
          1_024,
          {
            detail: "React",
            stamps: {},
          },
        ),
        savedToolCall(
          "traycer_react:00000000-0000-4000-8000-000000000003",
          "traycer_react",
          1_023,
          {
            detail: "React",
            stamps: {
              personReaction: { messageId: PERSON_MESSAGE_ID, emoji: "👍" },
            },
          },
        ),
        savedToolCall(
          "traycer_reply:00000000-0000-4000-8000-000000000004",
          "traycer_reply",
          1_026,
          {
            detail: "Reply",
            stamps: {
              agentMessageSend: {
                receiverAgentId: COURIER_PERSON_RECIPIENT,
                message: "The reaction is visible under the message.",
                responseId: null,
                expectReply: false,
              },
            },
          },
        ),
      ]),
    ];
  }
  const blocks = [
    savedToolCall("read-file", "Read", 1_020, {
      detail: "README.md",
      stamps: {},
    }),
    savedToolCall("run-command", "Bash", 1_021, {
      detail: "bun run lint:files",
      stamps: {},
    }),
    ...(shape === "today"
      ? [
          savedToolCall(
            "harness-reply",
            "mcp__traycer_a2a__traycer_reply",
            1_022,
            {
              detail: "Reply",
              stamps: {
                agentMessageSend: {
                  receiverAgentId: COURIER_PERSON_RECIPIENT,
                  message: REPLY_TEXT,
                  responseId: "response-1",
                  expectReply: false,
                },
              },
            },
          ),
        ]
      : [
          savedToolCall(
            "harness-reply",
            "mcp__traycer_a2a__traycer_reply",
            1_022,
            {
              detail: "Reply",
              stamps: {},
            },
          ),
          savedToolCall(
            "traycer_reply:00000000-0000-4000-8000-000000000005",
            "traycer_reply",
            1_023,
            {
              detail: "Reply",
              stamps: {
                agentMessageSend: {
                  receiverAgentId: COURIER_PERSON_RECIPIENT,
                  message: REPLY_TEXT,
                  responseId: "response-1",
                  expectReply: false,
                },
              },
            },
          ),
        ]),
  ];
  return [person, savedTurn("turn-person-shapes", BOT_NAME, blocks)];
}

const shapeParam = new URLSearchParams(window.location.search).get("shape");
const messages = savedMessages(
  shapeParam === "new" || shapeParam === "reactions" ? shapeParam : "today",
);
mountFixturePage(() => (
  <CourierTeamChatContext value>
    <SavedConversation
      botName={BOT_NAME}
      kind="bot"
      messages={messages}
      hidden={null}
    />
  </CourierTeamChatContext>
));
