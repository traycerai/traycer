import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ExternalUserMessage } from "@traycer/protocol/persistence/epic/messages";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { mountFixturePage } from "./chat-tree-fixture-session";
import { OutsideEventBot } from "./outside-event-bot";
import { SavedConversation } from "./saved-conversation";
import { savedToolCall, savedTurn } from "./saved-conversation-messages";

/**
 * What a trigger brings into a chat, and what the bot says about it:
 * `?scene=worker` is a worker's chat, `?scene=incident` the bot's own,
 * `?scene=paused` that one with its trigger paused, `?scene=missed` several
 * events in one message.
 */

const BOT_NAME = "Incident triage";
const EVENT_ID = "event-1";
const TRIGGER_ID = "trigger-1";
const EVENT_TEXT =
  "Sentry issue CHECKOUT-42 was created in checkout-web. Read it before you answer.";

const EVENT: ExternalUserMessage = {
  kind: "external",
  content: {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: EVENT_TEXT }] },
    ],
  },
  sender: { displayName: null, provider: "sentry" },
  replyable: false,
  late: false,
  event: {
    title: "TypeError: Cannot read properties of undefined (reading ‘total’)",
    url: "https://acme.sentry.io/issues/42",
    reference: "CHECKOUT-42",
    facts: ["Issue created", "Error", "checkout-web"],
    triggers: [
      {
        bindingId: TRIGGER_ID,
        line: "All projects · Issue created · All levels",
      },
    ],
    batch: null,
  },
};

function arrival(message: ExternalUserMessage): Message {
  return {
    role: "user",
    messageId: EVENT_ID,
    sender: { type: "user", userId: "system" },
    message,
    timestamp: 1_000,
    sessionAnchor: null,
  };
}

function answer(message: string): Message {
  return savedTurn("turn-1", BOT_NAME, [
    savedToolCall("reply-1", "traycer_reply", 1_020, {
      detail: "Reply",
      stamps: {
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message,
          responseId: null,
          expectReply: false,
        },
      },
    }),
  ]);
}

const MISSED_ISSUES = [
  "CHECKOUT-42 · Fatal · TypeError: Cannot read properties of undefined https://acme.sentry.io/issues/42",
  "CHECKOUT-43 · Error · Payment was refused, see https://pay.example/help https://acme.sentry.io/issues/43",
  "CHECKOUT-44 · Error · Request timed out https://acme.sentry.io/issues/44",
  "CHECKOUT-45 · Warning · Slow query https://acme.sentry.io/issues/45",
];
const MISSED: ExternalUserMessage = {
  ...EVENT,
  content: {
    type: "doc",
    // One text with line breaks, as the computer writes it.
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: MISSED_ISSUES.join("\n") }],
      },
    ],
  },
  event: {
    title: "4 issues",
    url: null,
    reference: null,
    facts: [],
    triggers: [],
    batch: {
      count: 4,
      firstAt: new Date(2026, 11, 25, 9, 10).getTime(),
      lastAt: new Date(2026, 11, 25, 11, 40).getTime(),
    },
  },
};

const scene = new URLSearchParams(window.location.search).get("scene");
const worker = scene === "worker";
const messages =
  scene === "missed"
    ? [
        arrival(MISSED),
        answer(
          "4 issues came in while Sentry was disconnected. 1 is fatal, so I’m starting with it.",
        ),
      ]
    : [
        arrival(EVENT),
        answer(
          "Carts with a removed coupon reach the summary page without a total. It started with today’s 14:20 release.\n\nI can open a pull request that handles the empty total.",
        ),
      ];
mountFixturePage(() => (
  <OutsideEventBot bindingId={TRIGGER_ID} paused={scene === "paused"} added>
    <SavedConversation
      botName={worker ? "Sentry triage" : BOT_NAME}
      kind={worker ? "agent" : "bot"}
      messages={messages}
    />
  </OutsideEventBot>
));
