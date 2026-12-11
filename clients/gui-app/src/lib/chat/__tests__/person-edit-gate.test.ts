import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  messagesClearedByEdit,
  ownEditableMessageIds,
} from "@/lib/chat/person-edit-gate";
import type { AuthProfile } from "@/stores/auth/auth-store";
import {
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

const ME: AuthProfile = {
  userId: "me",
  userName: "Me",
  email: "me@example.com",
};

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function sentBy(userId: string, messageId: string, at: number): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: at,
    sessionAnchor: null,
  };
}

function agentSent(messageId: string, at: number): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: at,
    sessionAnchor: null,
  };
}

function reply(messageId: string, at: number): OpenMessage {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [],
    startedAt: at,
    timestamp: at,
    turnId: null,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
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
function windowWithAGap(): {
  readonly window: TranscriptWindow;
  readonly messages: ReadonlyArray<OpenMessage>;
} {
  const own = (ordinal: number): OpenMessage =>
    sentBy("me", `m-${ordinal}`, ordinal);
  const seeded = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: 1,
      rowCount: 30,
      indexRevision: null,
      tail: {
        fromOrdinal: 27,
        messages: [own(27), own(28), own(29)],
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
    rangeResponse(0, [own(0), own(1), own(2)]),
    null,
    null,
  );
  return { window, messages: hydratedRecords(window).messages };
}

describe("which of a person's messages they may edit", () => {
  it("offers their own messages after a teammate's and not those before it", () => {
    const messages = [
      sentBy("me", "before-1", 1),
      sentBy("me", "before-2", 2),
      sentBy("teammate", "theirs", 3),
      sentBy("me", "after-1", 4),
      reply("answer", 5),
      sentBy("me", "after-2", 6),
    ];
    expect(
      ownEditableMessageIds({ messages, transcriptWindow: null, profile: ME }),
    ).toEqual(new Set(["after-1", "after-2"]));
  });

  it("never offers a teammate's own message", () => {
    const messages = [sentBy("teammate", "theirs", 1)];
    expect(
      ownEditableMessageIds({ messages, transcriptWindow: null, profile: ME }),
    ).toEqual(new Set());
  });

  it("is not blocked by a message an agent sent", () => {
    const messages = [
      sentBy("me", "mine-1", 1),
      agentSent("from-agent", 2),
      sentBy("me", "mine-2", 3),
    ];
    expect(
      ownEditableMessageIds({ messages, transcriptWindow: null, profile: ME }),
    ).toEqual(new Set(["mine-1", "mine-2"]));
  });

  it("leaves out a message whose rows below are not all loaded, and keeps the later fully loaded ones", () => {
    const { window, messages } = windowWithAGap();
    expect(
      ownEditableMessageIds({
        messages,
        transcriptWindow: window,
        profile: ME,
      }),
    ).toEqual(new Set(["m-27", "m-28", "m-29"]));
  });
});

describe("how many messages an edit clears", () => {
  it("counts the messages after it", () => {
    const messages = [
      sentBy("me", "a", 1),
      reply("b", 2),
      sentBy("me", "c", 3),
    ];
    expect(
      messagesClearedByEdit({
        messages,
        transcriptWindow: null,
        messageId: "a",
      }),
    ).toBe(2);
    expect(
      messagesClearedByEdit({
        messages,
        transcriptWindow: null,
        messageId: "c",
      }),
    ).toBe(0);
  });

  it("is unknown when the rows below are not all loaded", () => {
    const { window, messages } = windowWithAGap();
    expect(
      messagesClearedByEdit({
        messages,
        transcriptWindow: window,
        messageId: "m-1",
      }),
    ).toBeNull();
    expect(
      messagesClearedByEdit({
        messages,
        transcriptWindow: window,
        messageId: "m-27",
      }),
    ).toBe(2);
  });
});
