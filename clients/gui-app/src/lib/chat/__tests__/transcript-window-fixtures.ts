import type { JsonContent } from "@traycer/protocol/common/registry";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

/** One of the viewer's own messages, as a transcript row. */
function ownMessage(ordinal: number): OpenMessage {
  return {
    role: "user",
    messageId: `m-${String(ordinal)}`,
    sender: { type: "user", userId: "me" },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: ordinal,
    sessionAnchor: null,
  };
}

function skeleton(count: number): RowSkeletonEntry[] {
  return Array.from({ length: count }, (_unused, index) => ({
    rowId: `row-${index}`,
    createdAt: 1000 + index,
    role: "user",
    byteLength: 128,
    bodyDigest: `d-${index}`,
  }));
}

function rangeResponse(
  fromOrdinal: number,
  messages: ReadonlyArray<OpenMessage>,
): OpenChatRangeResponse {
  return {
    requestId: `req-${fromOrdinal}`,
    epoch: 1,
    fromOrdinal,
    rowIds: messages.map((_message, index) => `row-${fromOrdinal + index}`),
    incompleteRowIds: [],
    messages: [...messages],
    events: [],
    rowContext: {},
    reachedStart: fromOrdinal === 0,
    reachedEnd: false,
  };
}

/** 30 rows: the first three and the last three held, a gap between. */
export function windowWithAGap(): {
  readonly window: TranscriptWindow;
  readonly messages: ReadonlyArray<OpenMessage>;
} {
  const seeded = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: 1,
      rowCount: 30,
      indexRevision: null,
      tail: {
        fromOrdinal: 27,
        messages: [ownMessage(27), ownMessage(28), ownMessage(29)],
        events: [],
      },
    },
    null,
    null,
  );
  const window = applyRangeResponse(
    applySkeletonChunk(seeded, {
      epoch: 1,
      fromOrdinal: 0,
      entries: skeleton(30),
      isFinal: true,
    }),
    rangeResponse(0, [ownMessage(0), ownMessage(1), ownMessage(2)]),
    null,
    null,
  );
  return { window, messages: hydratedRecords(window).messages };
}

export function fullyLoadedWindow(): {
  readonly window: TranscriptWindow;
  readonly messages: ReadonlyArray<OpenMessage>;
} {
  const loaded = [ownMessage(0), ownMessage(1)];
  const window = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: 1,
      rowCount: 2,
      indexRevision: null,
      tail: { fromOrdinal: 0, messages: loaded, events: [] },
    },
    null,
    null,
  );
  return { window, messages: hydratedRecords(window).messages };
}
