import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";

export function pairCursor(id: number): HostCommunicationGraphCloudFeedCursor {
  return {
    ingestVersion: id,
    eventId: `018f2e34-1234-7abc-8def-${id.toString(16).padStart(12, "0")}`,
  };
}

/** A message the cloud holds, its cursor and row ids all numbered `id`. */
export function pairEvent(input: {
  readonly id: number;
  readonly from: string;
  readonly to: string;
  readonly messageText: string;
  readonly originRefId: string;
}): HostCommunicationGraphCloudFeedEvent & { readonly kind: "a2a_message" } {
  const { id, from, to, messageText, originRefId } = input;
  return {
    eventId: pairCursor(id).eventId,
    originHostId: "host-a",
    originSequence: id,
    ingestVersion: id,
    kind: "a2a_message",
    capturedAt: id * 1000,
    senderAgentId: from,
    receiverAgentId: to,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText,
    noticeReason: null,
    originKind: "gui_message",
    originChatId: to,
    originRefId,
    peerEpicId: null,
    historicalUpload: false,
  };
}

export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("deferred promise is not initialized");
  };
  let rejectPromise: (reason: Error) => void = () => {
    throw new Error("deferred promise is not initialized");
  };
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}
