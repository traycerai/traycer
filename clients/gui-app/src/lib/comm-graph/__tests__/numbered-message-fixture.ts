import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";

/** Message number `id` of a log that `a` sends `b`, one message a second. */
export function numberedMessage(id: number): CommGraphEvent {
  return {
    hostId: "host-a",
    id,
    // More than a playback step apart, so the marks are evenly spaced.
    timestamp: id * 1_000,
    kind: "a2a_message",
    senderAgentId: "a",
    receiverAgentId: "b",
    responseId: "r1",
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  };
}

/** The messages numbered `from` to `to`, oldest first. */
export function numberedMessages(from: number, to: number): CommGraphEvent[] {
  return Array.from({ length: to - from + 1 }, (_unused, index) =>
    numberedMessage(from + index),
  );
}
