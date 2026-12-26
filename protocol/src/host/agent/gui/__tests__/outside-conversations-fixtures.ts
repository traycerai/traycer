import { z } from "zod";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ProjectedChatSubscribeServerFrame } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { snapshotFrame } from "./chat-subscribe-frame-fixtures";

export const PLACE = {
  id: "C1",
  name: "#eng",
  kind: "public",
  threadKey: "ENG-42",
} as const;

export const STAMPS = {
  connectorPost: {
    sendId: "send-1",
    provider: "slack",
    place: PLACE,
    thread: "1700.1",
    threadReference: "ENG-42",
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
    threadReference: "ENG-42",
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
    batch: { count: 3, open: 2, firstAt: 1000, lastAt: 2000 },
    waited: { computer: "Sam's Mac", offAt: 1000, onAt: 3000 },
    state: { resolved: true, at: 4000 },
    incidents: [
      {
        id: "Q1T2OYMG6HVB6I",
        title: "Payments webhook retries",
        at: 1000,
        level: "High",
        place: "payments",
        url: "https://acme.pagerduty.com/incidents/Q1T2OYMG6HVB6I",
        reference: "#4211",
        priority: "P1",
        state: { resolved: true, at: 4000 },
      },
    ],
  },
  ended: true,
} as const;

/** A decided approval as the host stores it, without a connector line. */
export const APPROVAL_BLOCK = {
  type: "approval",
  blockId: "card-1",
  status: "completed",
  timestamp: 5,
  toolName: "traycer_post",
  description: "Change in a service",
  inputSummary: null,
  inputDetail: null,
  decision: null,
  request: null,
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

// A snapshot as the live line requires it.
export function liveSnapshot(
  message: Record<string, unknown>,
): ProjectedChatSubscribeServerFrame {
  const base = snapshotFrame(message);
  return {
    ...base,
    snapshot: {
      ...z.record(z.string(), z.unknown()).parse(base.snapshot),
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      history: { value: { version: 1, state: "new" }, revision: 0 },
      codexGoal: null,
    },
  };
}
