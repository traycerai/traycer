import type { JsonContent } from "@traycer/protocol/common/registry";

export const PLACE = { id: "C1", name: "#eng", kind: "public" } as const;

export const STAMPS = {
  connectorPost: {
    sendId: "send-1",
    provider: "slack",
    place: PLACE,
    thread: "1700.1",
    status: "failed",
    cause: "not_in_place",
    reason: null,
    text: "Deployed.",
    files: ["notes.md"],
    url: null,
    dismissed: false,
  },
  connectorLine: {
    kind: "place",
    provider: "slack",
    place: PLACE,
    thread: null,
    threadTitle: null,
    level: "everything",
    receiver: { chatId: "chat-2", name: "Sentry triage" },
  },
  answersEvent: { messageId: "connector-delivery:one" },
} as const;

const CONTENT: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "take a look" }] },
  ],
};

export const EXTERNAL_MESSAGE = {
  kind: "external",
  content: CONTENT,
  sender: {
    displayName: "Priya",
    provider: "slack",
    standing: "outside",
    detail: "in Acme's Slack, not a guest",
    accountId: "U0PRIYA",
  },
  replyable: true,
  late: false,
  deliveryId: "delivery-1",
  place: {
    ...PLACE,
    shared: true,
    thread: "1700.1",
    threadTitle: "Checkout is down",
    answerIn: "1700.1#note",
    message: "1700.2",
    asked: true,
    botsInARow: 2,
    url: "https://acme.slack.com/archives/C1/p17002",
  },
  note: { kind: "reaction", emoji: "eyes", removed: false },
  event: {
    title: "TypeError in checkout",
    url: null,
    reference: "CHECKOUT-42",
    facts: ["12 users"],
    triggers: [{ bindingId: "binding-1", line: "New fatal issues" }],
    batch: { count: 3, firstAt: 1000, lastAt: 2000 },
  },
  ended: true,
} as const;

/** The stored user row that holds an outside message. */
export function externalRow(message: Record<string, unknown>) {
  return {
    role: "user",
    messageId: "connector-delivery:one",
    sender: { type: "user", userId: "user-1" },
    message,
    timestamp: 5,
    sessionAnchor: null,
  };
}
