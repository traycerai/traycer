import { describe, expect, it } from "vitest";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptTail,
  TRANSCRIPT_TAIL_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createHarness,
  streamAt,
  viewsOf,
  answer,
} from "./chat-transcript-views-harness";
import { chatOf, deliver } from "./focused-exchange-chat-fixtures";
import {
  CHAT_ID,
  createViewportHarness,
  hostAnswer,
  hostSkeleton,
  indexChanged,
  snapshot,
  userMessage,
  type HostTranscript,
  type ViewportHarness,
} from "./held-records-host-fixture";

const TURN = "turn-live";
const AGENT = {
  type: "agent",
  harnessId: "claude",
  agentId: "agent-1",
  displayName: "Bot",
  reply: { expectsReply: false },
  inReplyTo: null,
} as const;

function text(blockId: string) {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp: 11,
    text: blockId,
    providerNotice: null,
  } as const;
}

/** A message another agent steers into the turn. */
function steer(at: number) {
  return {
    block: {
      type: "steer",
      blockId: `steer-${at}`,
      status: "completed",
      timestamp: 11 + at,
      queueItemId: `queue-${at}`,
      messageId: `steered-${at}`,
      content: { type: "doc" },
      mode: "safe_point",
      sender: AGENT,
    },
    message: {
      role: "user",
      messageId: `steered-${at}`,
      sender: AGENT,
      message: {
        kind: "agent",
        content: { type: "text", text: "steer" },
        fromAgentId: "agent-1",
        senderTitle: null,
        senderHarnessId: null,
        reply: { expectsReply: false },
      },
      timestamp: 11 + at,
      sessionAnchor: null,
    },
  };
}

/**
 * Five old rows, a prompt and the running turn, split by `steers`: its first
 * part, and each steer with the part written after it.
 */
function liveChat(steers: number, after: readonly Message[]): HostTranscript {
  const steered = Array.from({ length: steers }, (_, at) => steer(at + 1));
  const turn = {
    role: "assistant",
    messageId: TURN,
    sender: AGENT,
    blocks: [
      text("part-0"),
      ...steered.flatMap(({ block }, at) => [block, text(`part-${at + 1}`)]),
    ],
    startedAt: 10,
    timestamp: 19,
    turnId: TURN,
    blocksVersion: 1,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
  const messages = [
    ...Array.from({ length: 5 }, (_, at) => userMessage(`u-${at}`, at)),
    userMessage("prompt", 9),
    ...steered.map(({ message }) => message),
    turn,
    ...after,
  ].map((message) => messageSchema.parse(message));
  const input = {
    messages,
    events: [],
    activeTurnId: TURN,
    chatId: CHAT_ID,
  };
  return {
    rows: projectTranscriptRows(input),
    entries: buildRowSkeleton(input, () => "", null),
    lookup: buildTranscriptRecordLookup(messages, []),
  };
}

/** Every row of `chat`, as a snapshot carries them. */
function sliceOf(chat: HostTranscript) {
  const tail = sliceTranscriptTail(
    chat.rows,
    chat.lookup,
    TRANSCRIPT_TAIL_MAX_BYTES,
    null,
  );
  return {
    fromOrdinal: tail.fromOrdinal,
    rowIds: [...tail.rowIds],
    messages: [...tail.messages],
    events: [...tail.events],
    rowContext: tail.rowContext,
  };
}

/**
 * A snapshot of the running turn that carries no row's body. A `null`
 * revision announces a rebuilt index, which only the first one does.
 */
function running(
  rowCount: number,
  indexRevision: number | null,
): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const base = snapshot({
    rowCount,
    tailFromOrdinal: rowCount,
    tailMessages: [],
  });
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      indexRevision,
      runStatus: "running",
      activeTurn: {
        agentMode: "regular",
        sameTurnSteeringSupported: false,
        turnId: TURN,
        status: "running",
        harnessId: "claude",
        model: "claude-sonnet",
        profileId: null,
        userMessageId: "prompt",
        startedAt: 10,
        updatedAt: 10,
        reasoningEffort: null,
        serviceTier: null,
      },
    },
  };
}

/** The rows of `chat` past `from`: the snapshot, then the index frame. */
function grow(
  harness: ViewportHarness,
  chat: HostTranscript,
  from: number,
  indexRevision: number,
): void {
  harness.deliverSnapshot(running(chat.rows.length, indexRevision - 1));
  harness.deliverIndexChanged(
    indexChanged({
      epoch: 1,
      rowCount: chat.rows.length,
      indexRevision,
      changes: [{ type: "appended", entries: chat.entries.slice(from) }],
    }),
  );
}

/**
 * A loaded chat whose turn has just grown: the range for its new rows, the
 * newest among them, is on its way.
 */
function awaitingTheTurnsRows(): {
  readonly harness: ViewportHarness;
  readonly grown: HostTranscript;
} {
  const loaded = liveChat(1, []);
  const harness = createViewportHarness();
  const frame = running(loaded.rows.length, null);
  harness.deliverSnapshot({
    ...frame,
    snapshot: {
      ...frame.snapshot,
      tail: sliceOf(loaded),
    },
  });
  harness.deliverSkeleton(
    hostSkeleton(loaded, 1, { fromOrdinal: 0, toOrdinal: loaded.rows.length }),
  );
  expect(harness.rangeRequests).toEqual([]);
  const grown = liveChat(2, []);
  grow(harness, grown, loaded.rows.length, 1);
  expect(harness.rangeRequests).toEqual([
    expect.objectContaining({ fromOrdinal: 9, toOrdinal: 10 }),
  ]);
  return { harness, grown };
}

describe("chat-session-store - one read at a time for a running turn", () => {
  it("asks for the rows the turn grew by together, after the read on its way", () => {
    const { harness, grown } = awaitingTheTurnsRows();
    const further = liveChat(3, []);
    expect(further.rows).toHaveLength(grown.rows.length + 2);

    grow(harness, further, grown.rows.length, 2);
    expect(harness.rangeRequests).toHaveLength(1);

    harness.deliverRange(hostAnswer(grown, harness.rangeRequests[0], 1));

    expect(harness.rangeRequests.slice(1)).toEqual([
      expect.objectContaining({ fromOrdinal: 11, toOrdinal: 12 }),
    ]);
    harness.handle.dispose();
  });

  it("asks at once for a person's message that starts another turn", () => {
    const { harness, grown } = awaitingTheTurnsRows();
    const next = liveChat(2, [messageSchema.parse(userMessage("next", 40))]);

    grow(harness, next, grown.rows.length, 2);

    expect(harness.rangeRequests.slice(1)).toEqual([
      expect.objectContaining({ toOrdinal: 11 }),
    ]);
    harness.handle.dispose();
  });
});

describe("chat-session-store - the first read of the window beside", () => {
  const chat = chatOf(40, () => false);

  /** Detailed behind Focused, its snapshot in and no body with it. */
  function emptyBehind() {
    const harness = createHarness("focused", true);
    deliver(streamAt(harness.session, 0), "focused", chat, 30);
    viewsOf(harness).openBehind("detailed");
    const beside = streamAt(harness.beside, 0);
    answer(
      beside,
      snapshot({ rowCount: 40, tailFromOrdinal: 40, tailMessages: [] }),
    );
    const detailed = viewsOf(harness).storeOf("detailed");
    const index = (fromOrdinal: number, toOrdinal: number): void => {
      beside.callbacks.onSkeletonChunk(
        hostSkeleton(chat, 1, { fromOrdinal, toOrdinal }),
      );
    };
    return { harness, beside, detailed, index };
  }

  it("asks once for the held rows up to the newest, when the index is complete", () => {
    const { harness, beside, detailed, index } = emptyBehind();
    expect(beside.ranges).toEqual([]);
    detailed.getState().holdTranscriptOrdinals([37, 38, 39]);
    index(0, 20);
    expect(beside.ranges).toEqual([]);

    index(20, 40);

    expect(beside.ranges).toEqual([
      expect.objectContaining({ fromOrdinal: 37, toOrdinal: 39 }),
    ]);
    harness.handle.dispose();
  });

  it("asks for the newest row alone, then for a place far up in one read", () => {
    const { harness, beside, detailed, index } = emptyBehind();
    detailed.getState().holdTranscriptOrdinals([5, 6]);
    index(0, 40);
    expect(beside.ranges).toEqual([
      expect.objectContaining({ fromOrdinal: 39, toOrdinal: 39 }),
    ]);

    beside.callbacks.onRange(hostAnswer(chat, beside.ranges[0], 1));

    expect(beside.ranges).toHaveLength(2);
    expect(beside.ranges[1]).toMatchObject({ fromOrdinal: 5, toOrdinal: 6 });
    harness.handle.dispose();
  });
});
