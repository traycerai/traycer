import type {
  IStreamSession,
  StatusChangeHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  ChatStreamClient,
  type ChatStreamCallbacks,
} from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  stubClientAtVersion,
  snapshotEnvelope,
} from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import {
  CHAT_SUBSCRIBE_RECORDS_MINOR,
  CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptTail,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatAttachmentReadClient } from "@/components/chat/chat-attachment-scope-context";
import { EPIC_ID, TASK_ID } from "./chat-scroll-model-support";

const params = new URLSearchParams(location.search);
const legacy = params.has("legacy");
const version = {
  major: 1,
  minor: legacy
    ? CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR
    : CHAT_SUBSCRIBE_RECORDS_MINOR,
};

const base = { epicId: EPIC_ID, chatId: TASK_ID, hasBinaryPayload: false };
const bytes = new Map<string, string>();
export const attachmentClient: ChatAttachmentReadClient = {
  requestWithSignal() {
    return Promise.reject(new Error("Unexpected artifact read"));
  },
  requestWithOptions(_, { hash }) {
    const bytesBase64 = bytes.get(hash);
    if (!bytesBase64)
      return Promise.reject(new Error("Unexpected chart hash " + hash));
    return Promise.resolve({
      ok: true as const,
      bytesBase64,
      mediaType: "image/png" as const,
    });
  },
};
function publication(messages: Message[], activeTurnId: string | null) {
  const input = { messages, events: [], chatId: TASK_ID, activeTurnId };
  const rows = projectTranscriptRows(input);
  const entries = buildRowSkeleton(input, transcriptPreviewProjection, null);
  const tail = sliceTranscriptTail(
    rows,
    buildTranscriptRecordLookup(messages, []),
    4 * 1024 * 1024,
    null,
  );
  return { entries, tail };
}

export function paintStream(
  callbacks: ChatStreamCallbacks,
  send: (text: string) => string,
  side: "primary" | "beside",
): ChatStreamClient {
  const { session, wsStreamClient } = stubClientAtVersion(version);
  let subscribe = (): void => {
    throw new Error("Missing chat subscription");
  };
  let wireBytes = 0;
  function deliver(frame: { kind: string; [key: string]: unknown }): void {
    const wire = JSON.stringify({ ...frame, ...base });
    wireBytes += new TextEncoder().encode(wire).length;
    session.deliver({ ...frame, ...base });
  }

  const socket: IStreamSession = session;
  let notify: StatusChangeHandler = () => {};
  socket.onStatusChange = (handler) => {
    notify = handler;
  };
  const client = new ChatStreamClient({
    ...base,
    wsStreamClient: {
      ...wsStreamClient,
      subscribeWithParamsProvider: (_, provider) => {
        subscribe = () => {
          provider(version);
          notify("open", null, null, null);
        };
        return session;
      },
    },
    callbacks,
  });
  session.requestReconnect = () => {
    throw new Error("Chat stream rejected the frame");
  };
  const opening = snapshotEnvelope([], []).snapshot;
  if (!opening || typeof opening !== "object")
    throw new Error("Missing snapshot");
  const port: RecordHost = {
    send,
    deliver,
    subscribe,
    opening,
    publication,
    disconnect: () => notify("reconnecting", null, null, null),
    sent: () => session.sent,
    bytes: () => wireBytes,
    register: (hash, value) => bytes.set(hash, value),
  };
  if (side === "primary") window.__recordHost = port;
  else window.__beside = port;
  return client;
}

interface RecordHost {
  send: (text: string) => string;
  deliver: (frame: { kind: string; [key: string]: unknown }) => void;
  publication: typeof publication;
  subscribe: () => void;
  disconnect: () => void;
  opening: object;
  sent: () => readonly {
    readonly kind: string;
    readonly [key: string]: unknown;
  }[];
  bytes: () => number;
  register: (hash: string, value: string) => void;
}
declare global {
  interface Window {
    __recordHost: RecordHost;
    __beside: RecordHost;
  }
}
