/** A webhook's requests and the events of the turns that took them in. */
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/schemas";
import {
  DAY_ONE,
  turn,
  words,
  type ContentBlock,
  type UserRow,
} from "@/components/courier/__tests__/courier-outside-folds-support";

export interface Request {
  readonly id: string;
  readonly at: number;
  readonly title: string | null;
  readonly bindingId: string;
  readonly ended: boolean;
}

export function alert(id: string, at: number, title: string | null): Request {
  return { id, at, title, bindingId: "b1", ended: false };
}

export function requestRow(request: Request): UserRow {
  const message: Extract<UserRow["message"], { kind: "external" }> = {
    kind: "external",
    content: { type: "doc", content: [] },
    sender: { displayName: null, provider: "webhook" },
    replyable: false,
    late: false,
    webhook: {
      bindingId: request.bindingId,
      name: "Alerts",
      title: request.title,
      fields: [{ label: "Host", value: "quince-7" }],
      raw: "{}",
      cut: false,
      test: false,
    },
  };
  return {
    role: "user",
    messageId: request.id,
    sender: { type: "user", userId: "owner-1" },
    message: request.ended ? { ...message, ended: true } : message,
    timestamp: request.at,
    sessionAnchor: null,
  };
}

/** The message `messageId` taken into the turn that is running. */
export function steer(messageId: string, at: number): ContentBlock {
  return {
    type: "steer",
    blockId: `steer-${messageId}`,
    status: "completed",
    timestamp: at,
    queueItemId: `queue-${messageId}`,
    messageId,
    content: { type: "doc", content: [] },
    mode: "safe_point",
    sender: { type: "user", userId: "owner-1" },
  };
}

export function event(
  type: ChatEvent["type"],
  turnId: string,
  messageId: string | null,
  at: number,
): ChatEvent {
  return {
    eventId: `${type}-${turnId}-${String(at)}`,
    type,
    timestamp: at,
    clientActionId: null,
    actor: null,
    message: null,
    turnId,
    messageId,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: {},
  };
}

/** The turn `turnId` started on `messageId` and ended by itself. */
export function ran(
  turnId: string,
  messageId: string,
  at: number,
): ReadonlyArray<ChatEvent> {
  return [
    event("turn.started", turnId, messageId, at),
    event("turn.completed", turnId, null, at + 1),
  ];
}

export interface Scene {
  readonly messages: ReadonlyArray<Message>;
  readonly events: ReadonlyArray<ChatEvent>;
}

/** Each request taken by its own finished turn, which the bot answers in words. */
export function answered(requests: ReadonlyArray<Request>): Scene {
  return {
    messages: requests.flatMap((request, index) => [
      requestRow(request),
      turn(`t${String(index + 1)}`, request.at + 1, [
        words(`w${String(index + 1)}`, request.at + 1, null),
      ]),
    ]),
    events: requests.flatMap((request, index) =>
      ran(`t${String(index + 1)}`, request.id, request.at + 1),
    ),
  };
}

/** `count` requests a few milliseconds apart, with the given titles. */
export function inARow(titles: ReadonlyArray<string>): ReadonlyArray<Request> {
  return titles.map((title, index) =>
    alert(`r${String(index + 1)}`, DAY_ONE + index * 10, title),
  );
}
